import {AppError} from '../assistant.mjs';

const IMAGE_MAX=30*1024*1024;
const MEDIA_MAX=30*1024*1024;
const fail=(message,status=400)=>{throw new AppError(message,status);};

export function safeBuyerMediaUrl(input){
  if(typeof input!=='string'||input.length>16000)return null;
  let url;try{url=new URL(input);}catch{return null;}
  if(url.protocol!=='https:'||url.hostname!=='channels.weixin.qq.com'||url.port||url.username||url.password||url.pathname!=='/shop/commkf/downloadmedia')return null;
  url.hash='';return url.href;
}

export function buyerMediaKind(meta){
  if(meta?.msgType==='image')return 'image';
  if(meta?.msgType==='video')return 'video';
  if(meta?.msgType==='file')return 'file';
  return null;
}

function imageType(bytes){
  if(bytes.length>=24&&bytes.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex')))return 'image/png';
  if(bytes.length>=4&&bytes.subarray(0,3).equals(Buffer.from('ffd8ff','hex')))return 'image/jpeg';
  if(bytes.length>=13&&['GIF87a','GIF89a'].includes(bytes.subarray(0,6).toString()))return 'image/gif';
  if(bytes.length>=16&&bytes.subarray(0,4).toString()==='RIFF'&&bytes.subarray(8,12).toString()==='WEBP')return 'image/webp';
  return null;
}
function fileName(meta,mime,kind){
  const extension=({'image/png':'png','image/jpeg':'jpg','image/gif':'gif','image/webp':'webp','video/mp4':'mp4'})[mime]||'bin';
  const supplied=typeof meta.fileName==='string'?meta.fileName:typeof meta.name==='string'?meta.name:'';
  return supplied.trim().replace(/[\x00-\x1f\\/]/g,'').slice(0,120)||`买家${kind==='image'?'图片':kind==='video'?'视频':'文件'}.${extension}`;
}

// This helper intentionally accepts only a message identifier. Browser clients
// cannot turn the authenticated media proxy into an arbitrary URL fetcher.
export function createBuyerMediaStore({db,fetchImpl=fetch,clock=()=>Date.now(),imageMaxBytes=IMAGE_MAX,mediaMaxBytes=MEDIA_MAX,maxCachedBytes=256*1024*1024}){
  db.exec(`CREATE TABLE IF NOT EXISTS wechat_buyer_media(
    message_id TEXT PRIMARY KEY REFERENCES messages(id),conversation_id TEXT NOT NULL REFERENCES conversations(id),
    account_id TEXT NOT NULL,source_url TEXT NOT NULL,kind TEXT NOT NULL,mime_type TEXT NOT NULL,name TEXT NOT NULL,
    media BLOB NOT NULL,created_at TEXT NOT NULL,accessed_at TEXT NOT NULL
  );`);
  const jobs=new Map();let closed=false;
  function source(cid,mid){
    if(typeof cid!=='string'||typeof mid!=='string')fail('买家附件编号无效。');
    const row=db.prepare(`SELECT m.id,m.role,m.meta,ca.account_id FROM messages m
      JOIN conversations c ON c.id=m.conversation_id JOIN conversation_accounts ca ON ca.conversation_id=c.id
      JOIN channel_accounts a ON a.id=ca.account_id AND a.platform='wechat'
      WHERE m.id=? AND m.conversation_id=?`).get(mid,cid);
    if(!row||row.role!=='buyer')fail('只能查看当前会话的买家附件。',404);
    let meta;try{meta=JSON.parse(row.meta);}catch{fail('买家附件记录无效。');}
    const kind=buyerMediaKind(meta),url=safeBuyerMediaUrl(meta.mediaUrl);
    if(!meta.remote||!kind||!url)fail('微信没有提供可下载的买家附件，请在官方客服后台查看。',404);
    return {row,meta,kind,url};
  }
  const describe=row=>({kind:row.kind,mimeType:row.mime_type,name:row.name,bytes:row.media.length,data:Buffer.from(row.media).toString('base64')});
  function prune(){
    let total=db.prepare('SELECT coalesce(sum(length(media)),0) AS n FROM wechat_buyer_media').get().n;
    for(const row of db.prepare('SELECT message_id,length(media) AS bytes FROM wechat_buyer_media ORDER BY accessed_at,message_id').all()){
      if(total<=maxCachedBytes)break;
      db.prepare('DELETE FROM wechat_buyer_media WHERE message_id=?').run(row.message_id);total-=row.bytes;
    }
  }
  async function read(cid,mid){
    if(closed)fail('附件服务正在重启，请稍后重试。',503);
    const {row,meta,kind,url}=source(cid,mid);
    const cached=db.prepare('SELECT * FROM wechat_buyer_media WHERE message_id=? AND conversation_id=? AND account_id=? AND source_url=?').get(mid,cid,row.account_id,url);
    if(cached){db.prepare('UPDATE wechat_buyer_media SET accessed_at=? WHERE message_id=?').run(new Date(clock()).toISOString(),mid);return describe(cached);}
    const key=cid+':'+mid;if(jobs.has(key))return jobs.get(key);
    const work=(async()=>{
      let response;
      try{response=await fetchImpl(url,{method:'GET',redirect:'error',signal:AbortSignal.timeout(30000)});}catch{fail('微信附件下载失败，链接可能已过期或网络暂时不可用，请重试；仍失败时请在官方客服后台查看。',502);}
      if(!response.ok)fail([401,403,404,410].includes(response.status)?'微信附件链接已失效或无权访问，请让买家重新发送，或到官方客服后台查看。':'微信附件暂时无法下载，请重试。',502);
      const maximum=kind==='image'?imageMaxBytes:mediaMaxBytes;
      const declared=Number(response.headers.get('content-length')||0);
      if(declared>maximum){try{await response.body?.cancel();}catch{}fail('买家附件超过本系统预览大小限制，请在微信官方后台查看。',413);}
      if(!response.body)fail('微信没有返回有效的附件内容。',502);
      const chunks=[];let size=0;
      try{for await(const chunk of response.body){size+=chunk.length;if(size>maximum)fail('买家附件超过本系统预览大小限制，请在微信官方后台查看。',413);chunks.push(Buffer.from(chunk));}}
      catch(error){if(error instanceof AppError)throw error;fail('微信附件下载中断，请重试。',502);}
      const bytes=Buffer.concat(chunks);if(!bytes.length)fail('微信返回的附件为空。',502);
      const contentType=(response.headers.get('content-type')||'').split(';')[0].toLowerCase().trim();
      // Platform expiry/failure responses can return HTML or JSON with HTTP200.
      // Never deliver executable content as a picture or playable media.
      if(/^(?:text\/html|application\/(?:json|xml|xhtml\+xml)|text\/xml)$/.test(contentType)||/^\s*(?:<!doctype|<html|<script|<\?xml|\{\s*"(?:errcode|errmsg|error)")/i.test(bytes.subarray(0,256).toString()))fail('微信返回了失效的附件地址，请让买家重新发送或在官方客服后台查看。',502);
      let mime='application/octet-stream';
      if(kind==='image'){mime=imageType(bytes);if(!mime)fail('微信返回的内容不是可预览的图片，请在官方客服后台查看。',502);}
      else if(kind==='video'){if(bytes.length<12||bytes.subarray(4,8).toString()!=='ftyp')fail('该买家视频格式暂不能直接预览，请在微信官方后台查看。',502);mime='video/mp4';}
      const name=fileName(meta,mime,kind),time=new Date(clock()).toISOString();
      if(closed)fail('附件服务正在重启，请稍后重试。',503);
      // Re-check scope and source after the network await; a renamed/replaced
      // message or account association cannot inherit cached content.
      const latest=source(cid,mid);if(latest.row.account_id!==row.account_id||latest.url!==url)fail('会话或附件已更新，请重新打开。',409);
      db.prepare('INSERT INTO wechat_buyer_media VALUES (?,?,?,?,?,?,?,?,?,?) ON CONFLICT(message_id) DO UPDATE SET conversation_id=excluded.conversation_id,account_id=excluded.account_id,source_url=excluded.source_url,kind=excluded.kind,mime_type=excluded.mime_type,name=excluded.name,media=excluded.media,created_at=excluded.created_at,accessed_at=excluded.accessed_at')
        .run(mid,cid,row.account_id,url,kind,mime,name,bytes,time,time);
      prune();return {kind,mimeType:mime,name,bytes:bytes.length,data:bytes.toString('base64')};
    })().finally(()=>jobs.delete(key));jobs.set(key,work);return work;
  }
  return {read,async close(){closed=true;await Promise.allSettled([...jobs.values()]);}};
}
