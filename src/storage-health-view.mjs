export const STORAGE_HEALTH_POLL_MS=45000;
const MAX_SAMPLE_AGE_MS=3*60000,MAX_BACKUP_AGE_MS=36*60*60000;
const object=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const text=value=>typeof value==='string'?value.trim():'';
const bytes=value=>Number.isSafeInteger(value)&&value>=0?value:null;
const percent=value=>typeof value==='number'&&Number.isFinite(value)&&value>=0&&value<=100?value:null;
const timestamp=value=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}T/.test(value)&&Number.isFinite(Date.parse(value))?value:null;
const elapsed=(value,now)=>value&&Date.parse(value)<=now+5*60000?Math.max(0,now-Date.parse(value)):null;
const level=value=>['ok','warning','critical','unknown'].includes(value)?value:'unknown';
const severity=value=>value===null?'unknown':value>=90?'critical':value>=80?'warning':'ok';
const worse=(a,b)=>a==='critical'||b==='critical'?'critical':a==='warning'||b==='warning'?'warning':a==='unknown'||b==='unknown'?'unknown':'ok';
export const formatStorageBytes=value=>bytes(value)===null?'未取得':(value/1024**3).toLocaleString('zh-CN',{maximumFractionDigits:2})+' GB';
export const formatStoragePercent=value=>percent(value)===null?'未取得':value.toLocaleString('zh-CN',{maximumFractionDigits:2})+'%';
export const storageLevelLabel=value=>({ok:'正常',warning:'空间预警',critical:'空间紧张',unknown:'状态未确认'})[level(value)];

function safeWarning(value){
  const message=text(value).slice(0,400);if(!message)return '';
  return /[A-Za-z]:[\\/]|(?:^|[\s"'“‘（(])\/[^\s]+|https?:\/\/|\b(?:secret|token|cookie|password|api[_ -]?key)\b/i.test(message)?'有诊断信息需要维护人员核对，详情不会在此显示。':message;
}

export function storageHealthView(value,{owner=false,now=Date.now()}={}){
  if(!object(value)||!['ok','warning','critical','unknown'].includes(value.state)||!timestamp(value.checkedAt))throw new Error('未取得可核实的存储状态，请刷新重试。');
  const checkedAt=timestamp(value.checkedAt),age=elapsed(checkedAt,now),disk=object(value.disk)?value.disk:null;
  const inode=disk&&object(disk.inodes)?disk.inodes:null;
  const diskView=disk?{state:level(disk.state),totalBytes:bytes(disk.totalBytes),freeBytes:bytes(disk.freeBytes),availableBytes:bytes(disk.availableBytes),usedBytes:bytes(disk.usedBytes),usedPercent:percent(disk.usedPercent),inodes:inode?{state:level(inode.state),total:bytes(inode.total),free:bytes(inode.free),usedPercent:percent(inode.usedPercent)}:null}:null;
  // The top-level state also includes backup problems. Only disk.state and
  // actual capacity/inode usage may produce an 80/90% capacity warning.
  let state=level(disk?.state);
  if(owner&&diskView)state=worse(state,worse(severity(diskView.usedPercent),diskView.inodes?worse(diskView.inodes.state,severity(diskView.inodes.usedPercent)):'ok'));
  const stale=age===null||age>MAX_SAMPLE_AGE_MS;
  if(stale||owner&&!diskView)state='unknown';
  const backup=object(value.backup)?value.backup:{},last=object(backup.lastBackup)?backup.lastBackup:{},restore=object(backup.restoreVerification)?backup.restoreVerification:{},remote=object(backup.remote)?backup.remote:{},schedule=object(backup.schedule)?backup.schedule:{};
  const completedAt=timestamp(last.completedAt),restoreAt=timestamp(restore.checkedAt),uploadedAt=timestamp(remote.uploadedAt);
  const backupAge=elapsed(completedAt,now),restoreAge=elapsed(restoreAt,now),remoteAge=elapsed(uploadedAt,now);
  const backupComplete=last.state==='complete'&&backupAge!==null,backupFresh=backupComplete&&backupAge<=MAX_BACKUP_AGE_MS;
  const restorePassed=restore.state==='passed'&&restoreAge!==null,restoreFresh=restorePassed&&restoreAge<=MAX_BACKUP_AGE_MS;
  const remoteConfirmed=remote.state==='confirmed'&&remote.offsiteConfirmed===true&&remoteAge!==null;
  const remoteCurrent=remoteConfirmed&&remoteAge<=MAX_BACKUP_AGE_MS&&(!completedAt||Date.parse(uploadedAt)>=Date.parse(completedAt));
  let backupLabel=last.state==='failed'?'最近备份失败':backupComplete?backupFresh?'最近备份已完成':'最近成功备份已超过36小时':'尚无已确认成功的备份';
  let restoreLabel=restore.state==='failed'?'最近恢复验证失败':restorePassed?restoreFresh?'最近一次恢复验证通过':'恢复验证记录已超过36小时':'尚无恢复验证通过记录';
  let remoteLabel=remote.state==='not-configured'?'尚未启用独立离机备份':remote.state==='failed'?'离机备份上传失败':remoteCurrent?'离机备份已确认':remoteConfirmed?'上次离机备份已确认，最新备份尚待核实':'独立离机备份尚未确认';
  const scheduleState=['enabled','disabled','unknown'].includes(schedule.state)?schedule.state:'unknown';
  const daily=typeof schedule.daily==='string'&&/^([01]\d|2[0-3]):[0-5]\d$/.test(schedule.daily)?schedule.daily:schedule.daily===true?'每日':null;
  const chainConfirmed=backup.state==='ok'&&backupFresh&&restoreFresh&&remoteCurrent&&scheduleState==='enabled';
  const backupIssues=owner?[...(backup.state==='failed'?['最近备份流程失败，请核对成功记录与失败原因。']:[]),...(!backupFresh?[backupLabel]:[]),...(!restoreFresh?[restoreLabel]:[]),...(!remoteCurrent?[remoteLabel]:[]),...(scheduleState!=='enabled'?['每日备份计划'+(scheduleState==='disabled'?'尚未启用':'状态未确认')]:[])]:backup.state!=='ok'?['备份状态需要店主核对。']:[];
  if(owner&&!chainConfirmed&&!backupIssues.length)backupIssues.push('备份、离机上传与恢复验证尚未确认属于同一次成功流程，请联系维护人员核对。');
  return {state,checkedAt,stale,disk:owner?diskView:null,warnings:owner?(Array.isArray(value.warnings)?value.warnings:[]).map(safeWarning).filter(Boolean):[],backupIssues,
    backup:owner?{state:text(backup.state),backupLabel,completedAt,restoreLabel,restoreAt,remoteLabel,uploadedAt,scheduleState,daily,nextRunAt:timestamp(schedule.nextRunAt),backupFresh,restoreFresh,remoteConfirmed,remoteCurrent,chainConfirmed}:null};
}

export function storageAlert(view,{owner=false}={}){
  if(!view)return {tone:'unknown',title:'容量与备份状态暂未确认',message:'暂未取得状态，请稍后刷新。'};
  const diskMessage=view.state==='critical'?'服务器存储已达到90%警戒或容量状态严重，请尽快处理。':view.state==='warning'?'服务器存储已达到80%预警，请安排容量维护。':view.state==='unknown'?view.stale?'容量数据已超过3分钟未更新或时间无法核实。':'暂未取得可核实的容量状态。':'';
  const backupMessage=view.backupIssues.length?(owner?'备份需核对：'+view.backupIssues.join('；'):'备份状态需要店主核对。'):'';
  if(!diskMessage&&!backupMessage)return null;
  return {tone:view.state==='critical'?'critical':view.state==='warning'||backupMessage?'warning':'unknown',title:view.state==='critical'?'服务器空间紧张':view.state==='warning'?'服务器空间预警':diskMessage?'容量状态未确认':'备份尚待确认',message:[diskMessage,backupMessage].filter(Boolean).join(' ')};
}

// A panel and its persistent banner share one GET and one 45s timer. State is
// dropped when the last observer leaves; an old login cannot seed a new view.
export function createStorageHealthResource(api,{setIntervalImpl=setInterval,clearIntervalImpl=clearInterval,intervalMs=STORAGE_HEALTH_POLL_MS}={}){
  let snapshot={data:null,loading:false,error:''},pending=null,controller=null,timer=null,generation=0;
  const listeners=new Set();
  const publish=next=>{snapshot=next;for(const listener of [...listeners])listener(snapshot);};
  function refresh(){
    if(pending)return pending;
    if(!listeners.size)return Promise.resolve();
    const stamp=++generation,abort=new AbortController();controller=abort;
    pending=Promise.resolve().then(async()=>{
      try{
        if(generation!==stamp||abort.signal.aborted||!listeners.size)return;
        const data=await api('/system/storage-health','GET',undefined,{signal:abort.signal});
        storageHealthView(data);
        if(generation===stamp&&!abort.signal.aborted&&listeners.size)publish({data,loading:false,error:''});
      }catch{
        if(generation===stamp&&!abort.signal.aborted&&listeners.size)publish({data:null,loading:false,error:'暂时无法读取容量与备份状态，请稍后刷新；目前不能确认状态正常。'});
      }finally{if(generation===stamp){pending=null;controller=null;}}
    });
    publish({...snapshot,loading:true,error:''});
    return pending;
  }
  return {getSnapshot:()=>snapshot,refresh,subscribe(listener){
    listeners.add(listener);listener(snapshot);
    if(listeners.size===1){timer=setIntervalImpl(refresh,intervalMs);refresh();}
    return()=>{listeners.delete(listener);if(!listeners.size){generation++;controller?.abort();controller=null;pending=null;if(timer!==null)clearIntervalImpl(timer);timer=null;snapshot={data:null,loading:false,error:''};}};
  }};
}

const resources=new WeakMap();
export function storageHealthResource(api,scope='staff'){
  if(!resources.has(api))resources.set(api,new Map());
  const scopes=resources.get(api);if(!scopes.has(scope))scopes.set(scope,createStorageHealthResource(api));return scopes.get(scope);
}
