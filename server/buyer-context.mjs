import {AppError} from './assistant.mjs';
const MAX_CHAT_IMAGE_BYTES=5*1024*1024;
const numeric=value=>typeof value==='string'&&/^\d{1,32}$/.test(value)?value:typeof value==='number'&&Number.isSafeInteger(value)&&value>=0?String(value):null;
const fail=(message,status=400)=>{const error=new AppError(message,status);if(status===401||status===403){error.isAccessError=true;error.code=status===401?'AUTH_REQUIRED':'ACCESS_FORBIDDEN';}throw error;};
const profileName=value=>typeof value==='string'&&value.trim()&&value.length<=80&&!/[\x00-\x1f\x7f]/.test(value)?value.trim():null;
const validEvent=v=>v&&typeof v==='object'&&!Array.isArray(v)&&v.Event==='commkf_send_msg_to_kf'&&v.msg_event==='EVENT_TYPE_SEND_MSG'&&typeof v.FromUserName==='string'&&v.FromUserName&&v.FromUserName.length<=128&&typeof v.msg_id==='string'&&v.msg_id&&v.msg_id.length<=100;
const parse=value=>{try{return JSON.parse(value);}catch{return null;}};
function avatarMime(image){
  if(image.length>=24&&image.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex')))return 'image/png';
  if(image.length>=4&&image.subarray(0,3).equals(Buffer.from('ffd8ff','hex')))return 'image/jpeg';
  if(image.length>=13&&['GIF87a','GIF89a'].includes(image.subarray(0,6).toString()))return 'image/gif';
  if(image.length>=16&&image.subarray(0,4).toString()==='RIFF'&&image.subarray(8,12).toString()==='WEBP')return 'image/webp';
  return null;
}
export function buyerEventContext(value){
  const result={};
  if(value.msg_type==='product_share'){const id=numeric(value.product_share?.product_id);if(id)result.productCard={id};}
  if(value.msg_type==='order_share'){const id=numeric(value.order_share?.order_id);if(id)result.orderCard={id};}
  if(value.msg_type==='reference'&&value.reference?.ref_msg){const r=value.reference.ref_msg;result.reference={id:typeof r.msg_id==='string'?r.msg_id:'',text:String(r.content||'').slice(0,1000),fromName:String(r.from_name||'').slice(0,80),msgType:r.msg_type};}
  return result;
}
export function createBuyerContext(db){
  db.exec('CREATE TABLE IF NOT EXISTS conversation_profiles(conversation_id TEXT PRIMARY KEY REFERENCES conversations(id),remark TEXT NOT NULL DEFAULT \'\',updated_by TEXT,updated_at TEXT NOT NULL)');
  if(!db.prepare("SELECT 1 FROM pragma_table_info('conversation_profiles') WHERE name='avatar_asset_id'").get())db.exec('ALTER TABLE conversation_profiles ADD COLUMN avatar_asset_id TEXT');
  const exists=table=>!!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table);
  function conversation(cid){if(typeof cid!=='string'||!cid||cid.length>100)fail('会话编号无效。');const c=db.prepare('SELECT * FROM conversations WHERE id=?').get(cid);if(!c)fail('会话不存在。',404);return c;}
  function imageInfo(assetId){
    if(typeof assetId!=='string'||!assetId||assetId.length>128||!exists('chat_images'))return null;
    return db.prepare('SELECT id,name,mime_type,kind,length(image) AS bytes FROM chat_images WHERE id=?').get(assetId);
  }
  const validImageInfo=row=>row&&row.kind==='image'&&Number.isSafeInteger(row.bytes)&&row.bytes>0&&row.bytes<=MAX_CHAT_IMAGE_BYTES&&['image/png','image/jpeg','image/gif','image/webp'].includes(row.mime_type);
  function readImage(assetId){
    const row=imageInfo(assetId);if(!validImageInfo(row))fail('工作台头像须为5MB以内的JPG、PNG、GIF或WebP图片，请重新上传。');
    const image=Buffer.from(db.prepare('SELECT image FROM chat_images WHERE id=?').get(assetId).image);
    if(avatarMime(image)!==row.mime_type)fail('头像文件内容与图片格式不符，请重新上传。');
    return {...row,image};
  }
  function activeWriter(value){
    // Older standalone local stores have no login tables. Once membership is
    // present, every write must use a current active store member from the DB.
    if(!exists('access_users')){if(exists('access_memberships'))fail('请先登录有效的客服账号。',401);return {id:value?.id,role:'owner'};}
    const configured=exists('access_users')&&db.prepare("SELECT 1 FROM access_users WHERE role='owner'").get();
    if(!configured&&value?.legacyLocal&&!exists('access_memberships'))return {id:value.id,role:'owner',legacyLocal:true};
    const user=exists('access_users')&&typeof value?.id==='string'?db.prepare('SELECT id,role,disabled FROM access_users WHERE id=?').get(value.id):null;
    if(!user||user.disabled||!['owner','support'].includes(user.role))fail('请先登录有效的客服账号。',401);
    if(exists('access_memberships')&&!db.prepare("SELECT 1 FROM access_memberships WHERE user_id=? AND status='active'").get(user.id))fail('请先接受有效的店铺邀请，当前账号无权修改买家资料。',403);
    return user;
  }
  function assertProfileWriter(cid,value){
    const user=activeWriter(value);
    if(user.role==='support'){
      const assigned=exists('conversation_assignments')&&db.prepare('SELECT assigned_user_id FROM conversation_assignments WHERE conversation_id=?').get(cid);
      if(!assigned||assigned.assigned_user_id!==user.id)fail('请先认领当前会话，不能修改其他客服负责的买家资料。',409);
    }
    return user;
  }
  function verifiedNicknames(rows){
    const result=new Map(),wanted=new Set(rows.map(c=>c.id));
    if(!wanted.size||!exists('wechat_callbacks')||!exists('wechat_buyers'))return result;
    // The public customer-service API currently has no buyer profile endpoint.
    // Its documented reference.from_name belongs to the quoted sender, so it
    // can name this buyer only after both native messages match this same shop
    // and buyer. Never promote a top-level nickname, recipient name, or URL.
    const callbacks=db.prepare("SELECT account_id,payload FROM wechat_callbacks WHERE status='processed' AND instr(payload,'\"from_name\"')>0 ORDER BY received_at DESC,rowid DESC").all();
    const buyer=db.prepare('SELECT conversation_id FROM wechat_buyers WHERE account_id=? AND open_id=?');
    const message=db.prepare("SELECT meta FROM messages WHERE conversation_id=? AND role='buyer' AND CASE WHEN json_valid(meta) THEN json_extract(meta,'$.wechatMsgId') END=?");
    for(const row of callbacks){
      const v=parse(row.payload);if(!validEvent(v)||v.msg_type!=='reference')continue;
      const ref=v.reference?.ref_msg,nickname=profileName(ref?.from_name);if(!nickname||typeof ref.msg_id!=='string'||!ref.msg_id||ref.msg_id.length>100)continue;
      const cid=buyer.get(row.account_id,v.FromUserName)?.conversation_id;if(!wanted.has(cid)||result.has(cid))continue;
      const current=parse(message.get(cid,v.msg_id)?.meta),quoted=parse(message.get(cid,ref.msg_id)?.meta);
      if(current?.remote!==true||quoted?.remote!==true)continue;
      result.set(cid,nickname);
    }
    return result;
  }
  function decorate(rows){const nicknames=verifiedNicknames(rows);return rows.map(c=>{
    const profile=db.prepare('SELECT remark,avatar_asset_id FROM conversation_profiles WHERE conversation_id=?').get(c.id),nickname=nicknames.get(c.id)||null,avatar=imageInfo(profile?.avatar_asset_id);
    return {...c,buyer_original:c.buyer,buyer_remark:profile?.remark||'',buyer:profile?.remark||nickname||c.buyer,platform_nickname:nickname,platform_nickname_source:nickname?'wechat-reference-sender':null,buyer_avatar:validImageInfo(avatar)?{source:'remark',assetId:avatar.id,revision:avatar.id}:null,buyer_identifier:c.buyer.includes(' · ')?c.buyer.split(' · ').at(-1):''};
  });}
  function save(cid,remark,actor){if(typeof remark!=='string'||remark.length>80||/[\x00-\x1f]/.test(remark))throw new AppError('买家备注名最多80字，不含控制字符。');const c=conversation(cid),by=assertProfileWriter(cid,actor);db.prepare('INSERT INTO conversation_profiles(conversation_id,remark,updated_by,updated_at) VALUES (?,?,?,?) ON CONFLICT(conversation_id) DO UPDATE SET remark=excluded.remark,updated_by=excluded.updated_by,updated_at=excluded.updated_at').run(cid,remark.trim(),by.id,new Date().toISOString());return decorate([c])[0];}
  function saveAvatar(cid,assetId,actor){
    const c=conversation(cid),by=assertProfileWriter(cid,actor);
    if(assetId!==null&&assetId!==''&&typeof assetId!=='string')fail('请选择已经上传的头像图片。');
    const next=assetId||null;if(next)readImage(next);
    db.prepare("INSERT INTO conversation_profiles(conversation_id,remark,updated_by,updated_at,avatar_asset_id) VALUES (?,'',?,?,?) ON CONFLICT(conversation_id) DO UPDATE SET avatar_asset_id=excluded.avatar_asset_id,updated_by=excluded.updated_by,updated_at=excluded.updated_at").run(cid,by.id,new Date().toISOString(),next);
    return decorate([c])[0];
  }
  function avatar(cid){
    conversation(cid);const assetId=db.prepare('SELECT avatar_asset_id FROM conversation_profiles WHERE conversation_id=?').get(cid)?.avatar_asset_id;if(!assetId)fail('当前会话没有设置工作台头像。',404);
    const row=readImage(assetId);return {kind:'image',mimeType:row.mime_type,data:row.image.toString('base64'),name:row.name,bytes:row.bytes,source:'remark'};
  }
  function backfill(){
    if(!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='wechat_callbacks'").get())return 0;
    let changed=0;
    for(const row of db.prepare("SELECT account_id,payload FROM wechat_callbacks WHERE status='processed'").all()){
      let v;try{v=JSON.parse(row.payload);}catch{continue;}
      if(!v||typeof v!=='object'||Array.isArray(v)||v.Event!=='commkf_send_msg_to_kf'||v.msg_event!=='EVENT_TYPE_SEND_MSG'||typeof v.FromUserName!=='string'||!v.FromUserName||v.FromUserName.length>128||typeof v.msg_id!=='string'||!v.msg_id||v.msg_id.length>100)continue;
      const extra=buyerEventContext(v);if(!Object.keys(extra).length)continue;
      const m=db.prepare("SELECT m.id,m.meta FROM messages m JOIN wechat_buyers b ON b.conversation_id=m.conversation_id WHERE b.account_id=? AND b.open_id=? AND m.role='buyer' AND json_extract(m.meta,'$.wechatMsgId')=?").get(row.account_id,v.FromUserName,v.msg_id);
      if(!m)continue;const meta=JSON.parse(m.meta);let update=false;for(const [key,value]of Object.entries(extra))if(!meta[key]){meta[key]=value;update=true;}
      if(update){db.prepare('UPDATE messages SET meta=? WHERE id=?').run(JSON.stringify(meta),m.id);changed++;}
    }
    return changed;
  }
  return {decorate,save,backfill,saveAvatar,avatar};
}
