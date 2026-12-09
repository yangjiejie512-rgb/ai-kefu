import {randomUUID} from 'node:crypto';
import {AppError} from './assistant.mjs';
const MAX_CHAT_IMAGE_BYTES=5*1024*1024;

const imageTypes=['image/png','image/jpeg','image/gif','image/webp'];
const fail=(message,status=400)=>{
  const error=new AppError(message,status);
  if(status===401||status===403){error.isAccessError=true;error.code=status===401?'AUTH_REQUIRED':'ACCESS_FORBIDDEN';}
  throw error;
};
function imageMime(image){
  if(image.length>=24&&image.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex')))return 'image/png';
  if(image.length>=4&&image.subarray(0,3).equals(Buffer.from('ffd8ff','hex')))return 'image/jpeg';
  if(image.length>=13&&['GIF87a','GIF89a'].includes(image.subarray(0,6).toString()))return 'image/gif';
  if(image.length>=16&&image.subarray(0,4).toString()==='RIFF'&&image.subarray(8,12).toString()==='WEBP')return 'image/webp';
  return null;
}

export function createAgentProfiles({db,isMember,chatMedia,clock=()=>Date.now()}){
  db.exec(`CREATE TABLE IF NOT EXISTS agent_profiles(
    user_id TEXT PRIMARY KEY REFERENCES access_users(id),
    avatar_asset_id TEXT REFERENCES chat_images(id),
    revision INTEGER NOT NULL DEFAULT 0,
    updated_by TEXT REFERENCES access_users(id),
    updated_at TEXT NOT NULL
  )`);
  const findUser=uid=>db.prepare('SELECT id,role,disabled FROM access_users WHERE id=?').get(uid);
  const activeUser=uid=>typeof uid==='string'&&uid.length>0&&uid.length<=128?findUser(uid):null;
  function actor(value){
    const row=activeUser(value?.id);
    if(!row||row.disabled||!['owner','support'].includes(row.role))fail('请先登录有效的客服账号。',401);
    if(!isMember(row.id))fail('当前账号尚未加入店铺，无法访问人员头像。',403);
    return row;
  }
  function target(uid){
    const row=activeUser(uid);
    if(!row||row.disabled||!isMember(row.id))fail('该人员不存在、尚未加入店铺或已被停用。',404);
    return row;
  }
  const imageInfo=assetId=>typeof assetId==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(assetId)?db.prepare('SELECT id,name,mime_type,kind,length(image) AS bytes FROM chat_images WHERE id=?').get(assetId):null;
  const validImage=row=>row&&row.kind==='image'&&imageTypes.includes(row.mime_type)&&Number.isSafeInteger(row.bytes)&&row.bytes>0&&row.bytes<=MAX_CHAT_IMAGE_BYTES;
  function readImage(assetId){
    const info=imageInfo(assetId);
    if(!validImage(info))fail('人员头像须为5MB以内的JPG、PNG、GIF或WebP图片，请重新上传。');
    // The same authenticated asset store used by the uploader owns the bytes.
    // Check metadata before loading so corrupt/oversized rows cannot allocate an
    // unbounded response, and verify the signature again before serving it.
    const value=chatMedia.read(assetId),image=Buffer.from(value.data,'base64');
    if(value.kind!=='image'||value.mimeType!==info.mime_type||image.length!==info.bytes||imageMime(image)!==info.mime_type)fail('头像文件内容与图片格式不符，请重新上传。');
    return {...value,bytes:info.bytes,source:'workspace'};
  }
  function describe(uid){
    const user=activeUser(uid);
    if(!user||user.disabled||!isMember(user.id))return null;
    const row=db.prepare('SELECT avatar_asset_id,revision FROM agent_profiles WHERE user_id=?').get(uid);
    const info=imageInfo(row?.avatar_asset_id);
    return validImage(info)?{source:'workspace',assetId:info.id,revision:String(row.revision)}:null;
  }
  function save(uid,assetId,value){
    const by=actor(value);
    if(by.role!=='owner'&&by.id!==uid)fail('只能修改自己的人员头像。',403);
    const user=target(uid);
    if(assetId!==null&&(typeof assetId!=='string'||!/^[A-Za-z0-9_-]{1,128}$/.test(assetId)))fail('请选择已上传的人员头像，移除头像请传入null。');
    if(assetId)readImage(assetId);
    const time=new Date(clock()).toISOString();
    const own=!db.isTransaction;if(own)db.exec('BEGIN IMMEDIATE');
    try{
      db.prepare(`INSERT INTO agent_profiles(user_id,avatar_asset_id,revision,updated_by,updated_at) VALUES (?,?,1,?,?)
        ON CONFLICT(user_id) DO UPDATE SET avatar_asset_id=excluded.avatar_asset_id,revision=agent_profiles.revision+1,updated_by=excluded.updated_by,updated_at=excluded.updated_at`).run(user.id,assetId,by.id,time);
      db.prepare('INSERT INTO access_audit VALUES (?,?,?,?,?)').run(randomUUID(),by.id,assetId?'agent-avatar-set':'agent-avatar-removed',user.id,time);
      if(own)db.exec('COMMIT');
    }catch(error){if(own)db.exec('ROLLBACK');throw error;}
    return {id:user.id,avatar:describe(user.id)};
  }
  function avatar(uid,value){
    actor(value);target(uid);
    const profile=db.prepare('SELECT avatar_asset_id FROM agent_profiles WHERE user_id=?').get(uid);
    if(!profile?.avatar_asset_id)fail('这位人员尚未设置头像。',404);
    return readImage(profile.avatar_asset_id);
  }
  const decorateAgents=rows=>rows.map(row=>({...row,avatar:describe(row.id)}));
  const decorateConversations=rows=>rows.map(row=>({...row,assigned_avatar:describe(row.assigned_user_id)}));
  return {save,avatar,describe,decorateAgents,decorateConversations};
}
