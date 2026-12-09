import {constants} from 'node:fs';
import {open,lstat} from 'node:fs/promises';
import {isAbsolute} from 'node:path';

const MAX_BYTES=32768,MAX_AGE=36*3600000;
const object=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const count=value=>Number.isSafeInteger(value)&&value>=0?value:null;
const stamp=value=>typeof value==='string'&&Number.isFinite(Date.parse(value))?value:null;
const reasons=new Set(['CONFIG_NOT_CONFIGURED','CONFIG_DISABLED','CONFIG_INVALID','OPERATION_BUSY','RUNTIME_CHANGED','SERVICE_STATE_UNSAFE','SERVICE_STOP_FAILED','SERVICE_RESTORE_FAILED','RETENTION_FAILED','PLAN_CHANGED','INSUFFICIENT_SPACE','ENGINE_FAILED','INTERRUPTED','CAPACITY_UNAVAILABLE']);
const policy=()=>({calendarMonths:2,timezone:'Asia/Shanghai',scope:'ended-conversations',permanent:true,triggerDiskUsedPercent:80});
const unknown=now=>({format:1,checkedAt:new Date(now).toISOString(),state:'unknown',policy:policy(),schedule:{state:'unknown',nextRunAt:null},lastRun:{state:'none',completedAt:null,deletedMessages:0,deletedAttachments:0,protectedConversations:0},reasonCode:'NOT_VERIFIED'});

// This is a projection of a protected maintenance receipt, not an authority
// to delete data. Neither a config file nor a historical successful run proves
// that the server's timer is currently scheduled.
export function projectChatRetentionHealth(receipt,{now=Date.now()}={}){
  const result=unknown(now);
  if(!object(receipt)||receipt.format!==1||receipt.tool!=='ai-kefu-chat-retention-v1')return result;
  const generated=Date.parse(receipt.generatedAt||''),checked=Date.parse(receipt.schedule?.checkedAt||'');
  if(!Number.isFinite(generated)||generated>now+60000||now-generated>MAX_AGE||!Number.isFinite(checked)||checked>now+60000||now-checked>MAX_AGE)return result;
  if(receipt.keepMonths!==2||receipt.permanentDeletionAcknowledged!==true||receipt.triggerDiskUsedPercent!==80)return result;
  const capacity=receipt.capacity,capacityAt=Date.parse(capacity?.checkedAt||'');
  const capacityVerified=object(capacity)&&capacity.triggerPercent===80&&typeof capacity.usedPercent==='number'&&Number.isFinite(capacity.usedPercent)&&capacity.usedPercent>=0&&capacity.usedPercent<=100
    &&Number.isFinite(capacityAt)&&capacityAt<=now+60000&&now-capacityAt<=MAX_AGE;
  if(capacityVerified)result.capacity={usedPercent:capacity.usedPercent,triggerPercent:80,checkedAt:capacity.checkedAt};
  const next=stamp(receipt.schedule?.nextRunAt),scheduled=receipt.schedule?.state==='enabled'&&next&&Date.parse(next)>now;
  result.schedule={state:scheduled?'enabled':receipt.schedule?.state==='disabled'?'disabled':'unknown',nextRunAt:scheduled?next:null};
  result.cutoffAt=stamp(receipt.cutoffAt);
  const complete=receipt.state==='complete'&&['deletedMessages','deletedAttachments','protectedConversations'].every(key=>count(receipt[key])!==null);
  result.lastRun={state:complete?'complete':receipt.state==='failed'?'failed':['preview','skipped'].includes(receipt.state)?'skipped':'none',completedAt:complete?stamp(receipt.completedAt)||stamp(receipt.generatedAt):null,
    deletedMessages:complete?receipt.deletedMessages:0,deletedAttachments:complete?receipt.deletedAttachments:0,protectedConversations:count(receipt.protectedConversations)||0};
  if(receipt.state==='skipped'&&(receipt.reasonCode==='BELOW_THRESHOLD'||receipt.reason==='BELOW_THRESHOLD')&&capacityVerified&&capacity.usedPercent<80)result.lastRun.reason='BELOW_THRESHOLD';
  const before=count(receipt.compaction?.databaseBytesBefore),after=count(receipt.compaction?.databaseBytesAfter);
  if(complete&&receipt.compaction?.state==='complete'&&before!==null&&after!==null&&after<=before)result.lastRun.diskReclaimedBytes=before-after;
  if(receipt.enabled===false){result.state='disabled';result.reasonCode='CONFIG_DISABLED';}
  else if(receipt.state==='failed'||receipt.errorCode){result.state='blocked';result.reasonCode=reasons.has(receipt.errorCode)?receipt.errorCode:'RETENTION_FAILED';}
  else if(receipt.enabled===true&&scheduled&&capacityVerified){result.state=receipt.state==='running'?'running':'enabled';delete result.reasonCode;}
  if(object(receipt.candidates)&&['messages','attachments','conversations'].every(key=>count(receipt.candidates[key])!==null))result.candidates=Object.fromEntries(['messages','attachments','conversations'].map(key=>[key,receipt.candidates[key]]));
  return result;
}

export function createChatRetentionHealth({receiptPath=null,clock=()=>Date.now(),expectedReceiptUid=process.platform==='win32'?null:0,fsImpl={open,lstat},cacheMs=15000}={}){
  if(receiptPath!==null&&(typeof receiptPath!=='string'||!isAbsolute(receiptPath))||typeof clock!=='function'||expectedReceiptUid!==null&&(!Number.isSafeInteger(expectedReceiptUid)||expectedReceiptUid<0)||!Number.isSafeInteger(cacheMs)||cacheMs<0||cacheMs>60000)throw new TypeError('Invalid chat retention health options');
  let pending=null,cached=null,cachedAt=0;
  async function readReceipt(){
    if(!receiptPath)return null;let file;
    const valid=entry=>entry.isFile()&&!entry.isSymbolicLink()&&entry.nlink===1&&entry.size>0&&entry.size<=MAX_BYTES&&(expectedReceiptUid===null||entry.uid===expectedReceiptUid&&(entry.mode&0o022)===0);
    try{
      const initial=await fsImpl.lstat(receiptPath);if(!valid(initial))return null;
      file=await fsImpl.open(receiptPath,constants.O_RDONLY|(constants.O_NOFOLLOW||0));
      const before=await file.stat();if(!valid(before)||before.ino!==initial.ino||before.dev!==initial.dev||before.size!==initial.size||before.mtimeMs!==initial.mtimeMs)return null;
      const buffer=Buffer.alloc(MAX_BYTES+1);let length=0;
      while(length<buffer.length){const chunk=await file.read(buffer,length,buffer.length-length,length);if(!chunk.bytesRead)break;length+=chunk.bytesRead;}
      const after=await file.stat();if(length!==before.size||after.size!==before.size||after.mtimeMs!==before.mtimeMs)return null;
      return JSON.parse(buffer.subarray(0,length).toString('utf8'));
    }catch{return null;}finally{try{await file?.close();}catch{}}
  }
  return {async read(){
    const now=clock();if(cached&&now>=cachedAt&&now-cachedAt<cacheMs)return structuredClone(cached);
    if(!pending)pending=readReceipt().then(receipt=>{cached=projectChatRetentionHealth(receipt,{now:clock()});cachedAt=clock();return cached;}).finally(()=>{pending=null;});
    return structuredClone(await pending);
  }};
}
