import {createHash,randomUUID} from 'node:crypto';
import {AppError} from './assistant.mjs';

export const MAX_AFTERSALE_EVIDENCE_BYTES=30*1024*1024;
export const MAX_AFTERSALE_EVIDENCE_COUNT=30;
const MAX_BASE64_LENGTH=4*Math.ceil(MAX_AFTERSALE_EVIDENCE_BYTES/3);
const DEFAULT_MAX_STORED_BYTES=2*1024*1024*1024;
const record=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const scopeKeys=['accountId','openId','mode','version','staffId','staffRole'];
const metadataColumns='id,kind,name,mime_type,byte_size,description,uploaded_by_id,uploaded_by_name,created_at';

function fail(message,status=400){
  const error=new AppError(message,status);
  error.code=status===401?'AUTH_REQUIRED':status===403?'ACCESS_FORBIDDEN':'AFTERSALE_EVIDENCE_UNAVAILABLE';
  if([401,403].includes(status))error.isAccessError=true;
  throw error;
}
function identifier(value,label){
  if(typeof value!=='string'||!/^\d{1,32}$/u.test(value))fail('请使用完整的'+label+'编号。');
  return value;
}
function caseIds(value){
  if(!record(value))fail('请先选择要补充凭证的售后单。');
  return {aftersaleId:identifier(value.aftersaleId,'售后单'),orderId:identifier(value.orderId,'订单')};
}
function checkedText(value,max,label,{required=false}={}){
  if(value===undefined&&!required)return '';
  if(typeof value!=='string'||value.trim().length>max||/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/u.test(value))fail(label+'无效，最多'+max+'字。');
  const result=value.trim();
  if(required&&!result)fail('请提供'+label+'。');
  return result;
}
function mediaMime(bytes){
  if(bytes.length>=24&&bytes.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex')))return 'image/png';
  if(bytes.length>=4&&bytes.subarray(0,3).equals(Buffer.from('ffd8ff','hex')))return 'image/jpeg';
  if(bytes.length>=13&&['GIF87a','GIF89a'].includes(bytes.subarray(0,6).toString('ascii')))return 'image/gif';
  if(bytes.length>=16&&bytes.subarray(0,4).toString('ascii')==='RIFF'&&bytes.subarray(8,12).toString('ascii')==='WEBP'&&bytes.readUInt32LE(4)===bytes.length-8)return 'image/webp';
  if(bytes.length>=16&&bytes.subarray(4,8).toString('ascii')==='ftyp'){
    const size=bytes.readUInt32BE(0);
    if(size>=16&&size<=bytes.length&&size%4===0){
      const brands=[bytes.subarray(8,12).toString('ascii')];
      for(let offset=16;offset+4<=size;offset+=4)brands.push(bytes.subarray(offset,offset+4).toString('ascii'));
      if(brands.some(brand=>/^(?:isom|iso[2-9]|mp4[12]|avc1|hvc1|hev1|dash|MSNV|M4V |M4VH|M4VP)$/u.test(brand)))return 'video/mp4';
    }
  }
  return null;
}
function uploadFile(input){
  if(!record(input))fail('上传凭证参数无效。');
  const name=checkedText(input.name,100,'文件名',{required:true});
  if(/[\\/\r\n\t]/u.test(name))fail('请使用不含路径的文件名。');
  const description=checkedText(input.description,500,'凭证说明');
  const encoded=input.data;
  if(typeof encoded!=='string'||!encoded)fail('请选择要上传的拆包视频或图片。');
  if(encoded.length>MAX_BASE64_LENGTH)fail('每个拆包凭证最大30MB。',413);
  if(encoded.length%4!==0||!/^[A-Za-z0-9+/]*={0,2}$/u.test(encoded))fail('凭证数据格式无效，请重新选择文件。',422);
  const bytes=Buffer.from(encoded,'base64');
  if(!bytes.length||bytes.length>MAX_AFTERSALE_EVIDENCE_BYTES)fail('每个拆包凭证最大30MB，文件不能为空。',413);
  if(bytes.toString('base64')!==encoded)fail('凭证数据格式无效，请重新选择文件。',422);
  const mimeType=mediaMime(bytes);
  if(!mimeType)fail('拆包凭证仅支持JPEG、PNG、WebP、GIF图片和MP4视频。',415);
  if(input.mimeType!==mimeType)fail('凭证内容与所选文件格式不一致，请重新选择文件。',422);
  return {name,description,bytes,mimeType,kind:mimeType==='video/mp4'?'video':'image'};
}

/** Staff evidence is private local data; this service has no platform writer. */
export function createAftersaleEvidence({db,getBuyer,isMember,validateCase,assertAssignee,clock=()=>Date.now(),maxStoredBytes=DEFAULT_MAX_STORED_BYTES}={}){
  if(!db||[getBuyer,isMember,validateCase,assertAssignee,clock].some(value=>typeof value!=='function'))throw new Error('Invalid aftersale evidence configuration');
  if(!Number.isSafeInteger(maxStoredBytes)||maxStoredBytes<1)throw new Error('Invalid aftersale evidence storage limit');
  db.exec(`CREATE TABLE IF NOT EXISTS aftersales_evidence(
    id TEXT PRIMARY KEY,conversation_id TEXT NOT NULL REFERENCES conversations(id),
    account_id TEXT NOT NULL REFERENCES channel_accounts(id),buyer_open_id TEXT NOT NULL,
    aftersale_id TEXT NOT NULL,order_id TEXT NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('image','video')),mime_type TEXT NOT NULL,name TEXT NOT NULL,
    byte_size INTEGER NOT NULL CHECK(byte_size>0 AND byte_size<=31457280),
    media BLOB NOT NULL,sha256 TEXT NOT NULL,description TEXT NOT NULL DEFAULT '',
    uploaded_by_id TEXT NOT NULL,uploaded_by_name TEXT NOT NULL DEFAULT '',created_at TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS aftersales_evidence_case ON aftersales_evidence(account_id,aftersale_id,order_id,conversation_id);`);

  function check(cid,value,previous,{write=false}={}){
    const staff=typeof value?.id==='string'?db.prepare('SELECT id,role,disabled,display_name,username FROM access_users WHERE id=?').get(value.id):null;
    if(!staff||staff.disabled||!['owner','support'].includes(staff.role)||isMember(staff.id)!==true)fail('请先登录有店铺权限的客服账号。',401);
    if(typeof cid!=='string'||!cid||cid.length>100||/[\x00-\x1f\x7f]/u.test(cid))fail('会话编号无效。');
    const conversation=db.prepare(`SELECT c.id,c.mode,c.version,ca.account_id,a.platform FROM conversations c
      LEFT JOIN conversation_accounts ca ON ca.conversation_id=c.id
      LEFT JOIN channel_accounts a ON a.id=ca.account_id WHERE c.id=?`).get(cid);
    if(!conversation)fail('会话不存在。',404);
    if(conversation.platform!=='wechat')fail('此会话没有可核实的微信店铺关联。',409);
    const stored=db.prepare('SELECT account_id,open_id FROM wechat_buyers WHERE conversation_id=?').get(cid);
    let buyer;
    try{buyer=getBuyer(cid);}catch{fail('会话买家关联暂时无法核实，请重新打开会话。',409);}
    if(!stored||!record(buyer)||typeof stored.account_id!=='string'||!stored.account_id||typeof stored.open_id!=='string'||!stored.open_id||stored.account_id!==conversation.account_id||buyer.account_id!==stored.account_id||buyer.open_id!==stored.open_id||!['ai','human'].includes(conversation.mode)||!Number.isSafeInteger(conversation.version))fail('会话买家或店铺关联已变化，请重新打开会话。',409);
    const current={accountId:stored.account_id,openId:stored.open_id,mode:conversation.mode,version:conversation.version,staffId:staff.id,staffRole:staff.role};
    if(previous&&scopeKeys.some(key=>current[key]!==previous[key]))fail('会话或客服权限已变化，本次凭证操作已停止，请重新打开。',409);
    if(write){
      if(conversation.mode!=='human')fail('请先人工接管并认领会话，再上传拆包凭证。',409);
      assertAssignee(cid,{id:staff.id,role:staff.role});
    }
    return {...current,staffName:String(staff.display_name||staff.username||'客服').replace(/[\x00-\x1f\x7f]/gu,'').trim().slice(0,100)};
  }
  function verifiedScope(verified,ids,scope){
    if(!record(verified)||verified.accountId!==scope.accountId||verified.openId!==scope.openId||verified.orderId!==ids.orderId||verified.aftersaleId!==ids.aftersaleId)fail('售后单与当前会话、店铺或订单不一致，已停止读取凭证。',409);
  }
  async function validate(cid,ids,value,scope,{write=false}={}){
    let verified;
    try{verified=await validateCase(cid,ids,value);}
    finally{check(cid,value,scope,{write});}
    verifiedScope(verified,ids,scope);
    return verified;
  }
  function metadata(row){
    return {id:row.id,kind:row.kind,label:row.kind==='video'?'拆包视频':'拆包图片',source:'merchant',purpose:'unpacking',
      description:row.description,uploadedBy:{id:row.uploaded_by_id,name:row.uploaded_by_name},createdAt:row.created_at,bytes:row.byte_size,local:true};
  }
  function rows(cid,ids,scope){
    return db.prepare(`SELECT ${metadataColumns} FROM aftersales_evidence
      WHERE conversation_id=? AND account_id=? AND buyer_open_id=? AND aftersale_id=? AND order_id=?
      ORDER BY created_at DESC,rowid DESC LIMIT ?`).all(cid,scope.accountId,scope.openId,ids.aftersaleId,ids.orderId,MAX_AFTERSALE_EVIDENCE_COUNT).map(metadata);
  }
  async function list(cid,aftersaleId,orderId,value){
    const scope=check(cid,value),ids=caseIds({aftersaleId,orderId});
    await validate(cid,ids,value,scope);
    const result=rows(cid,ids,scope);check(cid,value,scope);return result;
  }
  // Internal details-reader optimization only. HTTP clients must use list(),
  // which validates the current official case before returning local metadata.
  function listVerified(cid,verified,value){
    const scope=check(cid,value),ids=caseIds(verified);verifiedScope(verified,ids,scope);
    const result=rows(cid,ids,scope);check(cid,value,scope);return result;
  }
  async function upload(cid,input,value,{assertCurrent=()=>{}}={}){
    if(typeof assertCurrent!=='function')throw new Error('Invalid aftersale evidence request guard');
    const guardRequest=()=>{
      const result=assertCurrent();
      if(result&&typeof result.then==='function')throw new Error('Aftersale evidence request guard must be synchronous');
    };
    guardRequest();
    const scope=check(cid,value,null,{write:true}),ids=caseIds(input),file=uploadFile(input);
    await validate(cid,ids,value,scope,{write:true});
    guardRequest();
    const own=!db.isTransaction;
    if(own)db.exec('BEGIN IMMEDIATE');
    try{
      const current=check(cid,value,scope,{write:true});
      const count=db.prepare('SELECT COUNT(*) AS n FROM aftersales_evidence WHERE account_id=? AND aftersale_id=?').get(scope.accountId,ids.aftersaleId).n;
      if(count>=MAX_AFTERSALE_EVIDENCE_COUNT)fail('每个售后单最多保存30个拆包凭证，请先核对已有凭证。',409);
      const storedBytes=db.prepare('SELECT COALESCE(SUM(length(media)),0) AS n FROM aftersales_evidence').get().n;
      if(!Number.isSafeInteger(storedBytes)||storedBytes<0||storedBytes>maxStoredBytes-file.bytes.length){
        const limit=maxStoredBytes>=1024*1024*1024?Number((maxStoredBytes/(1024*1024*1024)).toFixed(2))+'GB':maxStoredBytes+'字节';
        fail('本地拆包凭证存储空间不足，当前容量上限为'+limit+'。请联系店主处理后再上传，已有凭证不会自动删除。',409);
      }
      const evidenceId=randomUUID(),createdAt=new Date(clock()).toISOString();
      guardRequest();
      db.prepare(`INSERT INTO aftersales_evidence(id,conversation_id,account_id,buyer_open_id,aftersale_id,order_id,
        kind,mime_type,name,byte_size,media,sha256,description,uploaded_by_id,uploaded_by_name,created_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(evidenceId,cid,scope.accountId,scope.openId,ids.aftersaleId,ids.orderId,
        file.kind,file.mimeType,file.name,file.bytes.length,file.bytes,digest(file.bytes),file.description,current.staffId,current.staffName,createdAt);
      const result=metadata(db.prepare(`SELECT ${metadataColumns} FROM aftersales_evidence WHERE id=?`).get(evidenceId));
      check(cid,value,scope,{write:true});
      guardRequest();
      if(own)db.exec('COMMIT');
      return result;
    }catch(error){if(own)db.exec('ROLLBACK');throw error;}
  }
  async function read(cid,evidenceId,value){
    const scope=check(cid,value);
    if(typeof evidenceId!=='string'||!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/iu.test(evidenceId))fail('拆包凭证不存在或不属于当前会话。',404);
    const where='id=? AND conversation_id=? AND account_id=? AND buyer_open_id=?';
    const parameters=[evidenceId,cid,scope.accountId,scope.openId];
    const original=db.prepare('SELECT aftersale_id,order_id FROM aftersales_evidence WHERE '+where).get(...parameters);
    if(!original)fail('拆包凭证不存在或不属于当前会话。',404);
    const ids=caseIds({aftersaleId:original.aftersale_id,orderId:original.order_id});
    await validate(cid,ids,value,scope);
    const row=db.prepare('SELECT * FROM aftersales_evidence WHERE '+where+' AND aftersale_id=? AND order_id=?').get(...parameters,ids.aftersaleId,ids.orderId);
    if(!row)fail('拆包凭证或所属售后单已变化，请重新打开。',409);
    const bytes=Buffer.from(row.media);
    if(bytes.length!==row.byte_size||bytes.length>MAX_AFTERSALE_EVIDENCE_BYTES||mediaMime(bytes)!==row.mime_type||digest(bytes)!==row.sha256)fail('拆包凭证内容暂时无法核实，请重新上传原文件。',409);
    const result={kind:row.kind,mimeType:row.mime_type,name:row.name,bytes:bytes.length,data:bytes.toString('base64')};
    check(cid,value,scope);return result;
  }
  return {list,listVerified,upload,read};
}
