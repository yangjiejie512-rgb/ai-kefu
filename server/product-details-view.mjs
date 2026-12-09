import {AppError}from'./assistant.mjs';
import {safeProductThumb}from'./wechat/catalog.mjs';
import {createHash}from'node:crypto';

const imageMime=bytes=>bytes.length>=24&&bytes.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex'))?'image/png'
  :bytes.length>=4&&bytes.subarray(0,3).equals(Buffer.from('ffd8ff','hex'))?'image/jpeg'
  :bytes.length>=13&&['GIF87a','GIF89a'].includes(bytes.subarray(0,6).toString())?'image/gif'
  :bytes.length>=16&&bytes.subarray(0,4).toString()==='RIFF'&&bytes.subarray(8,12).toString()==='WEBP'?'image/webp':null;
function limiter(max){
  let running=0;const queue=[];
  const pump=()=>{while(running<max&&queue.length){const job=queue.shift();running++;Promise.resolve().then(job.work).then(job.resolve,job.reject).finally(()=>{running--;pump();});}};
  return work=>new Promise((resolve,reject)=>{queue.push({work,resolve,reject});pump();});
}

// The browser sends a shop/product/index, never a URL. Only URLs freshly
// projected from that shop's authenticated product/get may be downloaded.
export function createProductDetailsView({readProduct,fetchImpl=fetch,clock=()=>Date.now(),maxImageBytes=8*1024*1024}){
  const snapshots=new Map(),pending=new Map(),images=new Map(),imageJobs=new Map(),download=limiter(4);let cachedBytes=0;
  const keyOf=(aid,pid)=>JSON.stringify([aid,pid]);
  const validate=(aid,pid)=>{if(typeof aid!=='string'||!aid||!/^\d{1,32}$/.test(pid||''))throw new AppError('店铺或商品编号无效。');};
  async function snapshot(aid,pid,{refresh=false}={}){
    validate(aid,pid);const key=keyOf(aid,pid),cached=snapshots.get(key);
    if(!refresh&&cached&&cached.until>clock())return cached.value;
    if(pending.has(key))return pending.get(key);
    const task=(async()=>{
      const card=await readProduct(aid,pid,{includeDetails:true});
      if(card?.accountId!==aid||card.id!==pid||!card.details||card.details.accountId!==aid||card.details.id!==pid||typeof card.isCurrent==='function'&&!card.isCurrent())throw new AppError('商品详情所属店铺或商品编号无法确认，请刷新后重试。',409);
      if(snapshots.size>=40)snapshots.delete(snapshots.keys().next().value);
      snapshots.set(key,{value:card.details,until:clock()+60000});return card.details;
    })().finally(()=>pending.delete(key));pending.set(key,task);return task;
  }
  async function details(aid,pid){
    const {mainImages,detailImages,...visible}=await snapshot(aid,pid,{refresh:true});
    // A verification timestamp changes on every read; only changed gallery
    // sources should make the browser discard already loaded product images.
    const imageRevision=createHash('sha256').update(JSON.stringify([aid,pid,mainImages,detailImages])).digest('hex');
    return {...visible,imageRevision};
  }
  async function imageContent(aid,pid,kind,index){
    if(!['main','detail'].includes(kind)||!/^\d{1,3}$/.test(String(index)))throw new AppError('商品图片编号无效。');
    const value=await snapshot(aid,pid),list=kind==='main'?value.mainImages:value.detailImages;
    const url=safeProductThumb(list?.[Number(index)]);if(!url)throw new AppError('该商品图片不存在或暂不可用。',404);
    const key=JSON.stringify([aid,pid,url]),cached=images.get(key);
    if(cached&&cached.until>clock())return cached.value;
    if(imageJobs.has(key))return imageJobs.get(key);
    const job=download(async()=>{
    let response;try{response=await fetchImpl(url,{redirect:'error',signal:AbortSignal.timeout(20000)});}catch{throw new AppError('商品详情图片暂时无法加载。',502);}
    if(!response.ok||response.redirected||!response.body)throw new AppError('商品详情图片暂时无法加载。',502);
    const declared=Number(response.headers.get('content-length')||0);if(declared>maxImageBytes)throw new AppError('商品详情图片超过8MB，请在微信小店查看原图。',413);
    const chunks=[];let size=0;
    for await(const chunk of response.body){size+=chunk.length;if(size>maxImageBytes)throw new AppError('商品详情图片超过8MB，请在微信小店查看原图。',413);chunks.push(Buffer.from(chunk));}
    const bytes=Buffer.concat(chunks),mimeType=imageMime(bytes);if(!mimeType)throw new AppError('商品详情图片格式无效。',502);
    const result={mimeType,bytes};
    const prior=images.get(key);if(prior){cachedBytes-=prior.bytes;images.delete(key);}
    while(images.size>=32||cachedBytes+bytes.length>48*1024*1024){const first=images.keys().next().value;if(first===undefined)break;cachedBytes-=images.get(first).bytes;images.delete(first);}
    cachedBytes+=bytes.length;images.set(key,{value:result,bytes:bytes.length,until:clock()+300000});return result;
    }).finally(()=>imageJobs.delete(key));imageJobs.set(key,job);return job;
  }
  async function image(...args){const {mimeType,bytes}=await imageContent(...args);return {mimeType,data:bytes.toString('base64')};}
  return {details,image,imageContent};
}
