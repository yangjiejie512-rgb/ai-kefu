import {constants} from 'node:fs';
import {lstat,open,statfs} from 'node:fs/promises';
import {isAbsolute} from 'node:path';

const MAX_RECEIPT_BYTES=32*1024;
const DEFAULT_RECEIPT_AGE=15*60*1000,DEFAULT_BACKUP_AGE=36*60*60*1000;
const level=percent=>percent>=90?'critical':percent>=80?'warning':'ok';
const percent=(used,total)=>Math.round(used/total*10000)/100;
const whole=value=>typeof value==='bigint'&&value>=0n?value:typeof value==='number'&&Number.isSafeInteger(value)&&value>=0?BigInt(value):null;
const safe=value=>value<=BigInt(Number.MAX_SAFE_INTEGER)?Number(value):null;
const object=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const backupId=value=>typeof value==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value)?value.toLowerCase():null;
const date=value=>{
  if(typeof value!=='string'||value.length>40||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value))return null;
  const parsed=Date.parse(value);return Number.isFinite(parsed)?new Date(parsed).toISOString():null;
};
const unknownDisk=()=>({state:'unknown',totalBytes:null,freeBytes:null,availableBytes:null,usedBytes:null,usedPercent:null,inodes:null});
const backupFailures=Object.freeze({
  INSUFFICIENT_SPACE:'备份临时空间不足，本次未完成；请先扩容或安全处理空间。',
  DEPENDENCY_MISSING:'备份所需的运行工具尚未就绪，请检查维护配置。',
  KEY_CHECK_FAILED:'备份恢复密钥核对未通过，本次未完成。',
  STAGING_REVIEW_REQUIRED:'上次备份的临时文件需要核对，当前备份未继续。',
  SERVICE_STOP_FAILED:'备份维护暂停未完成，请核对客服接待状态。',
  SERVICE_RESTORE_FAILED:'备份维护后的服务恢复未获确认，请立即核对客服接待状态。',
  RUNTIME_CHANGED:'备份期间运行配置发生变化，本次未完成。',
  REMOTE_UPLOAD_FAILED:'独立存储上传失败，本次未确认离机备份。',
  REMOTE_READBACK_FAILED:'独立备份未能取回校验，本次未通过恢复验证。',
  REMOTE_HASH_MISMATCH:'取回的备份校验不一致，本次未通过恢复验证。',
  RESTORE_FAILED:'备份恢复检查失败，请核对维护结果。',
  CREDENTIAL_CHECK_FAILED:'备份中的授权配置未通过解密验证。',
});
const unknownBackup=()=>({state:'unknown',schedule:{state:'unknown',daily:null,nextRunAt:null},lastBackup:{state:'unknown',completedAt:null},restoreVerification:{state:'unknown',checkedAt:null},remote:{state:'unknown',offsiteConfirmed:false,uploadedAt:null}});

function projectDisk(value,warnings){
  const size=whole(value?.bsize),blocks=whole(value?.blocks),free=whole(value?.bfree),available=whole(value?.bavail);
  if(size===null||size===0n||blocks===null||blocks===0n||free===null||available===null||free>blocks||available>free)throw Error('Invalid capacity counters');
  const totalBytes=safe(size*blocks),freeBytes=safe(size*free),availableBytes=safe(size*available);
  if([totalBytes,freeBytes,availableBytes].some(value=>value===null))throw Error('Capacity counters exceed safe precision');
  const usedBytes=totalBytes-freeBytes,usable=usedBytes+availableBytes;
  // Match df's user-available denominator. Reserved blocks are not available
  // to the service even though they are included in bfree.
  const usedPercent=usable?percent(usedBytes,usable):100;
  let state=level(usedPercent),inodes=null;
  if(state==='warning')warnings.push('数据所在磁盘使用率已达到80%，请安排扩容或安全归档。');
  if(state==='critical')warnings.push('数据所在磁盘使用率已达到90%，请尽快处理，空间不足会影响保存和收发消息。');
  const files=whole(value?.files),filesFree=whole(value?.ffree);
  if(files!==null&&files>0n){
    const total=safe(files),freeCount=filesFree===null?null:safe(filesFree);
    if(total===null||freeCount===null||filesFree>files){
      inodes={state:'unknown',total:null,free:null,usedPercent:null};
      if(state==='ok')state='unknown';warnings.push('磁盘文件数量容量暂时无法核实。');
    }else{
      const usedPercent=percent(total-freeCount,total),inodeState=level(usedPercent);
      inodes={state:inodeState,total,free:freeCount,usedPercent};
      if(inodeState==='critical')state='critical';else if(inodeState==='warning'&&state!=='critical')state='warning';
      if(inodeState==='warning')warnings.push('磁盘文件数量使用率已达到80%，请安排处理。');
      if(inodeState==='critical')warnings.push('磁盘文件数量使用率已达到90%，即使仍有字节空间，也可能无法创建新文件。');
    }
  }
  return {state,totalBytes,freeBytes,availableBytes,usedBytes,usedPercent,inodes};
}

function projectBackup(receipt,at,{maxReceiptAgeMs,maxBackupAgeMs},warnings){
  const result=unknownBackup();
  if(!object(receipt)||receipt.format!==1){warnings.push('备份维护记录尚未核实，不能据此确认每日备份或异地备份已启用。');return result;}
  const historical=value=>{const parsed=date(value);return parsed&&Date.parse(parsed)<=at+60000?parsed:null;};
  const schedule=object(receipt.schedule)?receipt.schedule:{},last=object(receipt.lastBackup)?receipt.lastBackup:{},restore=object(receipt.restoreVerification)?receipt.restoreVerification:{},remote=object(receipt.remote)?receipt.remote:{};
  const currentBackupId=backupId(last.backupId),restoreBackupId=backupId(restore.backupId),remoteBackupId=backupId(remote.backupId);
  // This is a root-maintained attestation of actual scheduler/provider probes,
  // not application settings, a local destination path or an upload attempt.
  if(['enabled','disabled'].includes(schedule.state))result.schedule.state=schedule.state;
  if(typeof schedule.daily==='boolean')result.schedule.daily=schedule.daily;
  result.schedule.nextRunAt=date(schedule.nextRunAt);
  if(['complete','failed'].includes(last.state))result.lastBackup.state=last.state;
  result.lastBackup.completedAt=historical(last.completedAt);
  if(result.lastBackup.state==='complete'&&(!result.lastBackup.completedAt||!currentBackupId))result.lastBackup.state='unknown';
  if(['passed','failed'].includes(restore.state))result.restoreVerification.state=restore.state;
  result.restoreVerification.checkedAt=historical(restore.checkedAt);
  if(result.restoreVerification.state==='passed'&&!result.restoreVerification.checkedAt)result.restoreVerification.state='unknown';
  if(['failed','not-configured'].includes(remote.state))result.remote.state=remote.state;
  result.remote.uploadedAt=historical(remote.uploadedAt);
  if(remote.state==='confirmed'&&remote.offsiteConfirmed===true&&result.remote.uploadedAt){result.remote.state='confirmed';result.remote.offsiteConfirmed=true;}
  if(result.restoreVerification.state==='passed'&&(!currentBackupId||restoreBackupId!==currentBackupId)){result.restoreVerification.state='unknown';warnings.push('恢复验证记录未关联最近一次备份，当前恢复能力尚未确认。');}
  if(result.remote.state==='confirmed'&&(!currentBackupId||remoteBackupId!==currentBackupId)){result.remote.state='unknown';result.remote.offsiteConfirmed=false;warnings.push('异地上传记录未关联最近一次备份，当前异地副本尚未确认。');}
  const completed=Date.parse(result.lastBackup.completedAt||'');
  if(result.restoreVerification.state==='passed'&&Number.isFinite(completed)&&Date.parse(result.restoreVerification.checkedAt)<completed){result.restoreVerification.state='unknown';warnings.push('最近一次备份尚未确认通过对应的恢复验证。');}
  if(result.remote.state==='confirmed'&&Number.isFinite(completed)&&Date.parse(result.remote.uploadedAt)<completed){result.remote.state='unknown';result.remote.offsiteConfirmed=false;warnings.push('最近一次备份尚未确认已上传到独立存储。');}
  const generatedAt=historical(receipt.generatedAt||receipt.lastCheckAt);
  if(!generatedAt||at-Date.parse(generatedAt)>maxReceiptAgeMs){
    result.schedule={state:'unknown',daily:null,nextRunAt:null};
    warnings.push('备份维护检查记录缺失或已过期，当前执行状态需重新核实。');return result;
  }
  const overdue=result.lastBackup.state==='complete'&&at-completed>maxBackupAgeMs;
  if(overdue)warnings.push('最近一次确认完成的备份已超过36小时，请检查每日备份是否按时完成。');
  if(Object.hasOwn(backupFailures,receipt.errorCode)){result.state='failed';warnings.push(backupFailures[receipt.errorCode]);return result;}
  if(receipt.errorCode!=null&&receipt.errorCode!==''&&!['CONFIG_NOT_CONFIGURED','CONFIG_DISABLED','OFFSITE_NOT_CONFIGURED'].includes(receipt.errorCode)){result.state='failed';warnings.push('本次备份维护尚未完成，请核对维护结果。');return result;}
  if([result.lastBackup.state,result.restoreVerification.state,result.remote.state].includes('failed')){result.state='failed';warnings.push('备份、恢复验证或异地上传存在已记录的失败，请检查维护结果。');return result;}
  if(result.schedule.state==='disabled'){result.state='not-configured';warnings.push('维护检查确认每日备份任务当前未启用。');return result;}
  if(result.remote.state==='not-configured')warnings.push('异地备份目的地尚未配置或确认；同一服务器上的副本不等于异地备份。');
  const next=Date.parse(result.schedule.nextRunAt||''),nextKnown=Number.isFinite(next)&&next>at;
  if(result.schedule.state==='enabled'&&result.schedule.daily===true&&!nextKnown)warnings.push('每日备份任务的下一次执行时间尚未确认。');
  if(overdue||result.remote.state==='not-configured'||result.schedule.state==='enabled'&&result.schedule.daily===false||result.schedule.state==='enabled'&&!nextKnown){result.state='warning';return result;}
  if(result.schedule.state==='enabled'&&result.schedule.daily===true&&result.lastBackup.state==='complete'&&result.restoreVerification.state==='passed'&&result.remote.state==='confirmed')result.state='ok';
  if(result.state==='unknown')warnings.push('每日备份、恢复验证和异地上传尚未全部获得确认。');
  return result;
}

export function createStorageHealth({dataRoot,receiptPath=null,fsImpl={statfs,lstat,open},clock=()=>Date.now(),cacheMs=15000,maxReceiptAgeMs=DEFAULT_RECEIPT_AGE,maxBackupAgeMs=DEFAULT_BACKUP_AGE,expectedReceiptUid=process.platform==='win32'?null:0}={}){
  if(dataRoot!==null&&(typeof dataRoot!=='string'||!isAbsolute(dataRoot))||receiptPath!==null&&(typeof receiptPath!=='string'||!isAbsolute(receiptPath))||typeof fsImpl?.statfs!=='function'||typeof fsImpl?.lstat!=='function'||typeof fsImpl?.open!=='function'||typeof clock!=='function'||!Number.isSafeInteger(cacheMs)||cacheMs<0||cacheMs>60000||!Number.isSafeInteger(maxReceiptAgeMs)||maxReceiptAgeMs<1||!Number.isSafeInteger(maxBackupAgeMs)||maxBackupAgeMs<1||expectedReceiptUid!==null&&(!Number.isSafeInteger(expectedReceiptUid)||expectedReceiptUid<0))throw new TypeError('Invalid storage health configuration');
  let cached=null,cachedAt=0,pending=null;
  async function readReceipt(){
    if(!receiptPath)return null;
    let file;
    try{
      const initial=await fsImpl.lstat(receiptPath);
      const valid=entry=>entry.isFile()&&!entry.isSymbolicLink()&&Number.isSafeInteger(entry.size)&&entry.size>=1&&entry.size<=MAX_RECEIPT_BYTES&&(expectedReceiptUid===null||entry.uid===expectedReceiptUid&&(entry.mode&0o022)===0);
      if(!valid(initial))return null;
      file=await fsImpl.open(receiptPath,constants.O_RDONLY|(constants.O_NOFOLLOW||0));
      const before=await file.stat();
      if(!valid(before)||before.dev!==initial.dev||before.ino!==initial.ino||before.size!==initial.size||before.mtimeMs!==initial.mtimeMs)return null;
      const buffer=Buffer.alloc(MAX_RECEIPT_BYTES+1);let length=0;
      while(length<buffer.length){const result=await file.read(buffer,length,buffer.length-length,length);if(!result.bytesRead)break;length+=result.bytesRead;}
      const after=await file.stat();
      if(length!==before.size||length>MAX_RECEIPT_BYTES||after.size!==before.size||after.mtimeMs!==before.mtimeMs)return null;
      return JSON.parse(buffer.subarray(0,length).toString('utf8'));
    }catch{return null;}finally{try{await file?.close();}catch{/* Read-only health must not expose filesystem errors. */}}
  }
  async function collect(){
    const warnings=[];let disk=unknownDisk(),backup=unknownBackup();
    if(dataRoot===null){warnings.push('当前实例没有可核实的数据磁盘位置，容量与备份状态未知。');}
    else{
      const [capacity,receipt]=await Promise.allSettled([fsImpl.statfs(dataRoot,{bigint:true}),readReceipt()]);
      try{if(capacity.status!=='fulfilled')throw Error('Capacity probe failed');disk=projectDisk(capacity.value,warnings);}catch{disk=unknownDisk();warnings.push('数据磁盘容量读取失败，不能据此判断空间充足。');}
      backup=projectBackup(receipt.status==='fulfilled'?receipt.value:null,clock(),{maxReceiptAgeMs,maxBackupAgeMs},warnings);
    }
    const state=disk.state==='critical'?'critical':disk.state==='warning'||['warning','failed','not-configured'].includes(backup.state)?'warning':disk.state==='unknown'||backup.state==='unknown'?'unknown':'ok';
    return {checkedAt:new Date(clock()).toISOString(),state,disk,backup,warnings:[...new Set(warnings)]};
  }
  return {async read(){
    const at=clock();if(cached&&at>=cachedAt&&at-cachedAt<cacheMs)return structuredClone(cached);
    if(!pending)pending=collect().then(value=>{cached=value;cachedAt=clock();return value;}).finally(()=>{pending=null;});
    return structuredClone(await pending);
  }};
}
