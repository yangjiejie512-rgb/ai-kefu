import {chatTimestamp} from './chat-timestamp.mjs';
export const CHAT_RETENTION_POLL_MS=45000;
const MAX_RECEIPT_AGE_MS=36*60*60*1000;
const object=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const timestamp=value=>typeof value==='string'&&chatTimestamp(value).dateTime?value:null;
const count=value=>Number.isSafeInteger(value)&&value>=0?value:null;
const percent=value=>typeof value==='number'&&Number.isFinite(value)&&value>=0&&value<=100?value:null;
const states=new Set(['enabled','disabled','blocked','running','unknown']);
const reasons=Object.freeze({
  NOT_CONFIGURED:'服务器尚未完成自动清理配置。',
  CONFIG_NOT_CONFIGURED:'服务器尚未完成自动清理配置。',
  CONFIG_DISABLED:'服务器清理计划尚未启用。',
  OPERATION_BUSY:'其他维护任务正在运行，本次清理已跳过。',
  SERVICES_ACTIVE:'接待服务尚未安全停止，本次没有清理。',
  POLICY_MISMATCH:'保留范围尚未通过核验，本次没有清理。',
  STALE_RECEIPT:'清理状态已过期，请刷新或联系维护人员核对。',
  RETENTION_FAILED:'上次清理未完成，需要维护人员核对。',
  MAINTENANCE_FAILED:'上次维护未完成，需要维护人员核对。',
});
const labels=Object.freeze({enabled:'自动清理已启用',disabled:'自动清理尚未启用',blocked:'清理暂未执行',running:'正在清理过期聊天',unknown:'自动清理状态未确认'});

export function formatRetentionBytes(value){
  if(count(value)===null)return '未取得';
  for(const [size,unit]of [[1024**3,'GB'],[1024**2,'MB'],[1024,'KB']])if(value>=size)return (value/size).toLocaleString('zh-CN',{maximumFractionDigits:2})+' '+unit;
  return value+' B';
}

// This projection never exposes raw receipts, server paths, message IDs or
// diagnostics. Only a current, matching server policy can look enabled.
export function chatRetentionHealthView(value,{now=Date.now()}={}){
  if(!object(value)||value.format!==1||!timestamp(value.checkedAt))throw new Error('尚未取得可核实的自动清理状态。');
  const checkedAt=timestamp(value.checkedAt),checkedTime=Date.parse(checkedAt);
  const stale=checkedTime>now+5*60000||now-checkedTime>MAX_RECEIPT_AGE_MS;
  const policy=value.policy,policyVerified=object(policy)&&policy.calendarMonths===2&&policy.timezone==='Asia/Shanghai'&&policy.scope==='ended-conversations'&&policy.permanent===true&&policy.triggerDiskUsedPercent===80;
  const observedCapacity=object(value.capacity)?value.capacity:{},usedPercent=percent(observedCapacity.usedPercent),capacityAt=timestamp(observedCapacity.checkedAt);
  const capacityVerified=policyVerified&&observedCapacity.triggerPercent===80&&usedPercent!==null&&capacityAt&&Date.parse(capacityAt)<=now+5*60000&&now-Date.parse(capacityAt)<=MAX_RECEIPT_AGE_MS;
  const capacity={verified:!!capacityVerified,usedPercent:capacityVerified?usedPercent:null,triggerPercent:80,checkedAt:capacityVerified?capacityAt:null,
    thresholdReached:capacityVerified?usedPercent>=80:null,label:capacityVerified?usedPercent>=80?'已达到80%清理线，仍只处理保留范围内的旧内容。':'未达到80%清理线，保留现有聊天内容。':'硬盘使用率尚未核实，不能确认是否达到清理线。'};
  const schedule=object(value.schedule)?value.schedule:{},scheduleState=!stale&&policyVerified&&['enabled','disabled','unknown'].includes(schedule.state)?schedule.state:'unknown';
  const next=timestamp(schedule.nextRunAt),nextRunAt=!stale&&policyVerified&&next&&Date.parse(next)>now?next:null;
  let state=states.has(value.state)?value.state:'unknown';
  if(stale||!policyVerified||['enabled','running'].includes(state)&&!capacityVerified||state==='enabled'&&(scheduleState!=='enabled'||!nextRunAt))state='unknown';
  const last=object(value.lastRun)?value.lastRun:{},completed=timestamp(last.completedAt);
  const completedAt=completed&&Date.parse(completed)<=checkedTime+5*60000&&Date.parse(completed)<=now+5*60000?completed:null;
  const deletedMessages=count(last.deletedMessages),deletedAttachments=count(last.deletedAttachments),protectedConversations=count(last.protectedConversations);
  let lastRunState=['complete','skipped','failed','none'].includes(last.state)?last.state:'unknown';
  if(lastRunState==='complete'&&(!completedAt||[deletedMessages,deletedAttachments,protectedConversations].some(value=>value===null)))lastRunState='unknown';
  const belowThresholdReason=last.reason==='BELOW_THRESHOLD'||last.reasonCode==='BELOW_THRESHOLD';
  const belowThresholdSkipped=lastRunState==='skipped'&&belowThresholdReason&&capacityVerified&&usedPercent<80&&deletedMessages===0&&deletedAttachments===0;
  const thresholdConflict=belowThresholdReason&&!belowThresholdSkipped;
  if(thresholdConflict){state='unknown';lastRunState='unknown';}
  const lastRunLabel=belowThresholdSkipped?'硬盘未达到80%，本次未清理':({complete:'上次清理已完成',skipped:'上次清理已跳过',failed:'上次清理未完成',none:'尚无清理记录',unknown:'上次清理结果待核实'})[lastRunState];
  const cutoff=timestamp(value.cutoffAt),cutoffAt=cutoff&&Date.parse(cutoff)<now?cutoff:null;
  const reason=stale?reasons.STALE_RECEIPT:!policyVerified?'保留范围尚未通过核验，不能确认清理已启用。':thresholdConflict?'清理结果与80%触发条件不一致，需要维护人员核对。':!capacityVerified&&state==='unknown'?capacity.label:reasons[value.reasonCode]||(state==='blocked'?'本次清理尚未执行，需要维护人员核对。':state==='unknown'?'尚未确认服务器上的清理计划，请刷新或联系维护人员核对。':'');
  return {state,label:labels[state],checkedAt,stale,policyVerified,capacity,scheduleState,nextRunAt,cutoffAt,reason,
    lastRun:{state:lastRunState,label:lastRunLabel,reason:belowThresholdSkipped?'BELOW_THRESHOLD':null,completedAt,deletedMessages,deletedAttachments,protectedConversations,diskReclaimedBytes:count(last.diskReclaimedBytes)}};
}

export function createChatRetentionResource(api,{setIntervalImpl=setInterval,clearIntervalImpl=clearInterval,intervalMs=CHAT_RETENTION_POLL_MS}={}){
  let snapshot={data:null,loading:false,error:''},pending=null,controller=null,timer=null,generation=0;
  const listeners=new Set(),publish=next=>{snapshot=next;for(const listener of [...listeners])listener(snapshot);};
  function refresh(){
    if(pending)return pending;
    if(!listeners.size)return Promise.resolve();
    const stamp=++generation,abort=new AbortController();controller=abort;
    pending=Promise.resolve().then(async()=>{
      try{
        if(generation!==stamp||abort.signal.aborted||!listeners.size)return;
        const data=await api('/system/chat-retention-health','GET',undefined,{signal:abort.signal});
        chatRetentionHealthView(data);
        if(generation===stamp&&!abort.signal.aborted&&listeners.size)publish({data,loading:false,error:''});
      }catch{
        if(generation===stamp&&!abort.signal.aborted&&listeners.size)publish({data:null,loading:false,error:'暂时无法读取自动清理状态，目前不能确认服务器已开启清理。'});
      }finally{if(generation===stamp){pending=null;controller=null;}}
    });
    publish({...snapshot,loading:true,error:''});return pending;
  }
  return {getSnapshot:()=>snapshot,refresh,subscribe(listener){
    listeners.add(listener);listener(snapshot);
    if(listeners.size===1){timer=setIntervalImpl(refresh,intervalMs);refresh();}
    return()=>{listeners.delete(listener);if(!listeners.size){generation++;controller?.abort();controller=null;pending=null;if(timer!==null)clearIntervalImpl(timer);timer=null;snapshot={data:null,loading:false,error:''};}};
  }};
}

const resources=new WeakMap();
export function chatRetentionResource(api){
  if(!resources.has(api))resources.set(api,createChatRetentionResource(api));
  return resources.get(api);
}
