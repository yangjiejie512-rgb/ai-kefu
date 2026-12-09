import {wechatMessageError} from './message-errors.mjs';

// A pure read-time enrichment for historical failures recorded before precise
// WeChat error mapping existed. It never retries or changes delivery state.
export function enrichLegacyDeliveryMeta(meta,context={}){
  if(!meta||typeof meta!=='object'||Array.isArray(meta)||meta.delivery!=='failed')return meta;
  if(meta.wechatStage==='local-preflight'&&['reply-window','reply-quota','buyer-time-unavailable','reply-quota-unavailable'].includes(meta.deliveryBlock))return {...meta,reason:'发送失败：当时被旧版本的本地回复限制拦截，消息未向微信发送。该本地限制现已移除，可人工重试，以微信实际回执为准。'};
  if(meta.wechatErrorCode&&meta.deliveryBlock)return meta;
  const text=typeof meta.reason==='string'?meta.reason:'';
  const match=text.match(/微信(?:消息|媒体|发送|上传)?接口失败[（(](-?\d{1,9})[）)]/);
  const code=Number(meta.wechatErrorCode??meta.wechatCode??match?.[1]);
  if(!Number.isFinite(code))return historicalReplyLimit(meta,context);
  const stage=meta.wechatSendStage||meta.wechatStage||(/媒体上传|上传接口/.test(text)?'upload':'send');
  const error=wechatMessageError(code,{stage});
  return {...meta,reason:'发送失败：'+error.message,wechatErrorCode:code,wechatSendStage:stage,deliveryBlock:error.deliveryBlock};
}

function historicalReplyLimit(meta,{message,history,historyComplete=false}={}){
  if(meta.deliveryBlock||!/超过微信48小时回复窗口或5条消息限制/u.test(meta.reason||''))return meta;
  // Reconstruct only from the complete history before this failed message.
  // Today's buyer counter/time says nothing about an older failed send.
  if(!historyComplete||!message?.id||!message.conversation_id||!Array.isArray(history))return meta;
  const rows=history.filter(row=>row.conversation_id===message.conversation_id),boundary=rows.findIndex(row=>row.id===message.id),failedAt=Date.parse(message.created_at);
  if(boundary<0||!Number.isFinite(failedAt))return meta;
  const buyers=rows.slice(0,boundary).filter(row=>row.role==='buyer');
  let latest=null,source=null,provable=buyers.length>0;
  for(const row of buyers){
    let info=row.meta;try{if(typeof info==='string')info=JSON.parse(info);}catch{provable=false;break;}
    const received=Date.parse(row.created_at),platform=info?.wechatBuyerTime;
    if(!info?.remote||!Number.isFinite(received)||received>failedAt){provable=false;break;}
    // Legacy rows did not store CreateTime. Ingest rejects events >5 minutes
    // ahead of receipt, so receipt+5m is a conservative upper bound, not an
    // asserted platform event time. Recent/partial history cannot prove expiry.
    const exact=Number.isSafeInteger(platform)&&platform>0&&platform*1000<=received+300000;
    const upper=exact?platform*1000:received+300000;
    if(latest===null||upper>latest){latest=upper;source=exact?'history-platform-event':'history-received-time-upper-bound';}
  }
  if(provable&&failedAt-latest>=48*3600*1000)return {...meta,reason:'发送失败：当时被旧版本的本地48小时规则拦截，消息未向微信发送。该本地限制现已移除，可人工重试，以微信实际回执为准。',wechatStage:'historical-inference',deliveryBlock:'reply-window',lastBuyerTime:new Date(latest).toISOString(),lastBuyerTimeSource:source,remainingSlots:null,checkedAt:message.created_at};
  return {...meta,reason:'发送失败：当时被旧版本的本地回复限制拦截，消息未向微信发送。该本地限制现已移除，可人工重试，以微信实际回执为准。',wechatStage:'historical-inference',deliveryBlock:'legacy-reply-limit-unknown',lastBuyerTime:null,remainingSlots:null,checkedAt:message.created_at};
}
