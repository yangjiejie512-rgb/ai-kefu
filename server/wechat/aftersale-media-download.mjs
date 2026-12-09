import {isIP} from 'node:net';
import {AppError} from '../assistant.mjs';

const VIDEO_LIMIT=100*1024*1024,IMAGE_LIMIT=30*1024*1024;
const families=['weixin.qq.com','qpic.cn','wechat.com','wxapp.tc.qq.com','video.qq.com','myqcloud.com'];
const redirects=new Set([301,302,303,307,308]);
const expiredStatuses=new Set([401,403,404,410]);
const imageMimes=new Set(['image/jpeg','image/png','image/gif','image/webp']);
const videoMimes=new Set(['video/mp4','video/quicktime','video/webm']);
const safeErrors=new WeakSet();
const waiting=[];
let active=0;

function problem(message,status=502,code='AFTERSALE_MEDIA_UNAVAILABLE'){
  const error=new AppError(message,status);error.code=code;safeErrors.add(error);return error;
}
function fail(message,status,code){throw problem(message,status,code);}
const timeoutError=()=>problem('售后凭证读取超时，请刷新售后详情后重试。',504,'AFTERSALE_MEDIA_TIMEOUT');
const unavailable=()=>problem('暂时无法读取这份售后凭证，请刷新售后详情后重试。');

/** Only fresh, server-verified case ticket URLs may reach this helper.
 * This is a provider-family allowlist, not DNS pinning or a general URL proxy.
 */
export function safeAftersaleTicketUrl(input){
  if(typeof input!=='string'||!input||input.length>16000||/[\x00-\x20\x7f\\]/u.test(input)||!/^https:\/\/[^/]/iu.test(input))return null;
  let url;try{url=new URL(input);}catch{return null;}
  const host=url.hostname.toLowerCase();
  if(url.protocol!=='https:'||url.username||url.password||url.port||isIP(host.replace(/^\[|\]$/gu,''))||host==='localhost'||host.endsWith('.localhost'))return null;
  if(!families.some(family=>host===family||host.endsWith('.'+family)))return null;
  url.hash='';return url.href;
}
function cancelBody(response){
  try{const pending=response?.body?.cancel();if(pending&&typeof pending.catch==='function')pending.catch(()=>{});}catch{/* Cancellation cannot expose an upstream error. */}
}
function abortable(pending,signal,onLate){
  return new Promise((resolve,reject)=>{
    let settled=false;
    const finish=(fn,value)=>{if(settled)return;settled=true;signal.removeEventListener('abort',abort);fn(value);};
    const abort=()=>finish(reject,timeoutError());
    Promise.resolve(pending).then(value=>{
      if(settled){if(signal.aborted&&onLate)onLate(value);return;}
      finish(resolve,value);
    },error=>finish(reject,error));
    if(signal.aborted)abort();else signal.addEventListener('abort',abort,{once:true});
  });
}
function releaseSlot(){
  let released=false;
  return ()=>{
    if(released)return;released=true;active--;
    while(waiting.length){
      const job=waiting.shift();job.signal.removeEventListener('abort',job.abort);
      if(job.signal.aborted){job.reject(timeoutError());continue;}
      active++;job.resolve(releaseSlot());break;
    }
  };
}
function acquire(signal){
  if(signal.aborted)return Promise.reject(timeoutError());
  if(active<2){active++;return Promise.resolve(releaseSlot());}
  if(waiting.length>=8)return Promise.reject(problem('正在读取的售后凭证较多，请稍后再试。',503,'AFTERSALE_MEDIA_BUSY'));
  return new Promise((resolve,reject)=>{
    const job={resolve,reject,signal,abort:null};
    job.abort=()=>{const index=waiting.indexOf(job);if(index>=0)waiting.splice(index,1);reject(timeoutError());};
    waiting.push(job);signal.addEventListener('abort',job.abort,{once:true});
    if(signal.aborted)job.abort();
  });
}
function ebmlNumber(bytes,offset,{id=false}={}){
  if(offset>=bytes.length||bytes[offset]===0)return null;
  let mask=0x80,width=1;
  while(!(bytes[offset]&mask)){mask>>=1;width++;}
  if(width>(id?4:8)||offset+width>bytes.length)return null;
  let value=id?bytes[offset]:bytes[offset]&(mask-1);
  for(let index=1;index<width;index++)value=value*256+bytes[offset+index];
  if(!Number.isSafeInteger(value))return null;
  return {value,width};
}
function isWebm(bytes){
  if(bytes.length<12||!bytes.subarray(0,4).equals(Buffer.from('1a45dfa3','hex')))return false;
  const size=ebmlNumber(bytes,4);if(!size)return false;
  const end=4+size.width+size.value;
  if(end>Math.min(4096,bytes.length))return false;
  let offset=4+size.width,doctype=false;
  while(offset<end){
    const id=ebmlNumber(bytes,offset,{id:true});if(!id)return false;offset+=id.width;
    const length=ebmlNumber(bytes,offset);if(!length)return false;offset+=length.width;
    if(offset+length.value>end)return false;
    if(id.value===0x4282){
      if(doctype||length.value!==4||bytes.subarray(offset,offset+4).toString('ascii')!=='webm')return false;
      doctype=true;
    }
    offset+=length.value;
  }
  return doctype;
}
function videoMime(bytes){
  if(isWebm(bytes))return 'video/webm';
  if(bytes.length<16||bytes.subarray(4,8).toString('ascii')!=='ftyp')return null;
  let size=bytes.readUInt32BE(0),header=8;
  if(size===1){
    if(bytes.length<24)return null;
    const extended=bytes.readBigUInt64BE(8);if(extended>4096n)return null;
    size=Number(extended);header=16;
  }else if(size===0)size=bytes.length;
  if(size<header+8||size>bytes.length||size>4096||size%4!==0)return null;
  const brands=[bytes.subarray(header,header+4).toString('ascii')];
  for(let offset=header+8;offset+4<=size;offset+=4)brands.push(bytes.subarray(offset,offset+4).toString('ascii'));
  if(brands.includes('qt  '))return 'video/quicktime';
  return brands.some(brand=>/^(?:isom|iso[2-9]|mp4[12]|avc1|hvc1|hev1|dash|MSNV|M4V |M4VH|M4VP)$/u.test(brand))?'video/mp4':null;
}
function detectedMime(bytes,kind){
  if(kind==='video')return videoMime(bytes);
  if(bytes.length>=24&&bytes.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex')))return 'image/png';
  if(bytes.length>=4&&bytes.subarray(0,3).equals(Buffer.from('ffd8ff','hex')))return 'image/jpeg';
  if(bytes.length>=13&&['GIF87a','GIF89a'].includes(bytes.subarray(0,6).toString('ascii')))return 'image/gif';
  if(bytes.length>=16&&bytes.subarray(0,4).toString('ascii')==='RIFF'&&bytes.subarray(8,12).toString('ascii')==='WEBP'&&bytes.readUInt32LE(4)===bytes.length-8)return 'image/webp';
  return null;
}
function tooLarge(){return problem('这份售后凭证超过可预览大小，请在微信小店后台查看。',413,'AFTERSALE_MEDIA_TOO_LARGE');}
async function readBytes(response,limit,signal,declared){
  if(!response.body||typeof response.body.getReader!=='function')throw unavailable();
  const reader=response.body.getReader(),blocks=[];
  let total=0,block=null,used=0,finished=false,reads=0;
  try{
    while(true){
      const part=await abortable(reader.read(),signal);
      if(part.done){finished=true;break;}
      if(!(part.value instanceof Uint8Array))throw unavailable();
      const chunk=Buffer.from(part.value.buffer,part.value.byteOffset,part.value.byteLength);
      if(!chunk.length)throw unavailable();
      // A malicious stream of immediately resolved tiny chunks must not starve
      // the whole-request timeout's timer or other reception work.
      if(++reads%128===0)await abortable(new Promise(resolve=>setImmediate(resolve)),signal);
      if(chunk.length>limit-total)throw tooLarge();
      total+=chunk.length;
      // Fixed-size blocks also bound memory when an upstream emits tiny chunks.
      let offset=0;
      while(offset<chunk.length){
        if(!block)block=Buffer.allocUnsafe(Math.min(65536,limit));
        const count=Math.min(block.length-used,chunk.length-offset);
        chunk.copy(block,used,offset,offset+count);used+=count;offset+=count;
        if(used===block.length){blocks.push(block);block=null;used=0;}
      }
    }
    if(!total)throw unavailable();
    const encoding=(response.headers.get('content-encoding')||'').toLowerCase().trim();
    if(declared!==null&&(!encoding||encoding==='identity')&&declared!==total)throw unavailable();
    if(used)blocks.push(block.subarray(0,used));
    return Buffer.concat(blocks,total);
  }finally{
    if(!finished){try{const pending=reader.cancel();if(pending&&typeof pending.catch==='function')pending.catch(()=>{});}catch{/* Preserve the safe error. */}}
    try{reader.releaseLock();}catch{/* An aborted reader may already be released. */}
  }
}

export function createAftersaleMediaDownloader({fetchImpl=fetch,maxVideoBytes=VIDEO_LIMIT,maxImageBytes=IMAGE_LIMIT,timeoutMs=60000}={}){
  if(typeof fetchImpl!=='function'||!Number.isSafeInteger(maxVideoBytes)||maxVideoBytes<1||maxVideoBytes>VIDEO_LIMIT||!Number.isSafeInteger(maxImageBytes)||maxImageBytes<1||maxImageBytes>IMAGE_LIMIT||!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>60000)throw new Error('Invalid aftersale media download configuration');
  async function download(input,kind){
    let current=safeAftersaleTicketUrl(input);
    if(!current||!['image','video'].includes(kind))fail('这份售后凭证暂不支持安全读取，请在微信小店后台查看。',415);
    const controller=new AbortController();let expired=false,release,response;
    const timer=setTimeout(()=>{expired=true;controller.abort();},timeoutMs);
    try{
      release=await acquire(controller.signal);
      const limit=kind==='video'?maxVideoBytes:maxImageBytes;
      for(let hop=0;;hop++){
        if(controller.signal.aborted)throw timeoutError();
        response=await abortable(fetchImpl(current,{method:'GET',redirect:'manual',credentials:'omit',signal:controller.signal}),controller.signal,cancelBody);
        if(response.url&&!safeAftersaleTicketUrl(response.url))throw unavailable();
        if(redirects.has(response.status)){
          cancelBody(response);
          if(hop>=3)throw unavailable();
          const location=response.headers.get('location');
          if(typeof location!=='string'||!location||location.length>16000||/[\x00-\x20\x7f\\]/u.test(location))throw unavailable();
          let next;try{next=new URL(location,current).href;}catch{throw unavailable();}
          current=safeAftersaleTicketUrl(next);
          if(!current)throw unavailable();
          continue;
        }
        if(expiredStatuses.has(response.status))fail('这份售后凭证链接已过期或暂时无权读取，请刷新售后详情后重试。',409,'AFTERSALE_MEDIA_EXPIRED');
        if(response.status!==200)throw unavailable();
        const reportedContentType=(response.headers.get('content-type')||'').split(';',1)[0].trim().toLowerCase();
        const contentType=kind==='image'&&reportedContentType==='image/jpg'?'image/jpeg':reportedContentType;
        const expected=kind==='video'?videoMimes:imageMimes;
        if(contentType&&contentType!=='application/octet-stream'&&!expected.has(contentType))fail('平台未返回可预览的'+(kind==='video'?'视频':'图片')+'文件，请刷新售后详情后重试。',415);
        const length=response.headers.get('content-length');let declared=null;
        if(length!==null){
          if(!/^\d{1,16}$/u.test(length))throw unavailable();
          declared=Number(length);if(!Number.isSafeInteger(declared))throw unavailable();
          if(declared>limit)throw tooLarge();
        }
        const bytes=await readBytes(response,limit,controller.signal,declared),mimeType=detectedMime(bytes,kind);
        if(!mimeType)fail('这份售后凭证的文件格式暂不能安全预览，请在微信小店后台查看。',415);
        if(controller.signal.aborted)throw timeoutError();
        return {bytes,mimeType};
      }
    }catch(error){
      cancelBody(response);controller.abort();
      if(safeErrors.has(error))throw error;
      if(expired)throw timeoutError();
      throw unavailable();
    }finally{clearTimeout(timer);release?.();}
  }
  return {download};
}
