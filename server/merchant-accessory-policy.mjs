import {requiredHandoffCategory}from'../shared/reception-policy.mjs';
import {productAccessoryQuestion,accessoryItemsInText,accessoryLabel,officialProductAccessoryReply}from'./product-accessories.mjs';

const normalized=value=>typeof value==='string'?value.normalize('NFKC').replace(/\s+/g,' ').trim():'';
const nowValue=clock=>typeof clock==='function'?clock():Date.now();
const fresh=(value,at)=>typeof value==='string'&&Number.isFinite(Date.parse(value))&&at-Date.parse(value)>=-5000&&at-Date.parse(value)<300000;
const canonical=value=>{
  const text=normalized(value),items=accessoryItemsInText(text);
  return items.length===1&&items[0]===text?text:null;
};
const metadata=message=>{try{return typeof message?.meta==='string'?JSON.parse(message.meta):message?.meta||{};}catch{return {};}};
const relationInReply=value=>{
  const text=normalized(value).replace(/[。！？!?，,\s]/g,'');
  if(!text||text.length>80||/吗|么|是否|是不是|会不会|可能|好像|似乎|没|没有|不|未/u.test(text))return null;
  if(/(?:单独|独立)(?:摆放|平铺|放置|放在|展示|的)|^(?:是|就是|我说的|那个|这个)*(?:单独|独立)(?:摆|放|摆着|放着)(?:的|呢|啊)*$/u.test(text))return 'separate-from-garment';
  if(/(?:挂|系|绑|扣|连|固定)(?:着|在|到|于)?(?:这件|这条|这款)?(?:衣服|衣裤|裤子|外套|衣领|领口|裤腰|腰间)(?:上|处|的|着|呢|啊)*/u.test(text))return 'attached-to-garment';
  return null;
};

/** Scope recovery only: a buyer's description is not a verified observation. */
export function merchantAccessoryFollowup({question,history=[],accountId,clock=()=>Date.now()}={}){
  const text=normalized(typeof question==='string'?question.split(/\r?\n/u).filter(line=>line.trim()).at(-1):''),at=nowValue(clock);
  if(!text||text.length>100||requiredHandoffCategory(question,history))return null;
  const relation=relationInReply(text),named=accessoryItemsInText(text);
  if(!relation&&(!named.length||!new RegExp('^(?:就是|是|我说的|我说的是|那个|这个|的|啊|呀|呢|\\s|[。！？!?，,]|'+named.join('|')+')+$','u').test(text)))return null;
  for(const message of (Array.isArray(history)?history:[]).slice(-24).reverse()){
    const meta=metadata(message);
    if(['human','system'].includes(message?.role)||meta.handoffBlocking||meta.endsPreviousTopic||meta.ordinaryConversation?.endsPreviousTopic||meta.ordinaryConversation?.resetsOrderContext||meta.productCard||meta.orderCard||meta.msgType&&meta.msgType!=='text')return null;
    if(message?.role==='buyer'){
      if(requiredHandoffCategory(message.body||''))return null;
      continue;
    }
    if(message?.role!=='assistant')continue;
    const pending=meta.clarification,stamp=Date.parse(message.created_at||pending?.checkedAt||'');
    if(meta.action!=='clarify'||pending?.kind!=='product-accessory'||pending.accountId!==accountId||!/^\d{1,32}$/.test(pending.nativeProductId||'')
      ||!Number.isFinite(stamp)||at-stamp< -5000||at-stamp>1800000||typeof pending.question!=='string'||!productAccessoryQuestion(pending.question))return null;
    const items=named.length?named:Array.isArray(pending.items)?pending.items.filter(item=>canonical(item)):[];
    return {accountId,nativeProductId:pending.nativeProductId,question:pending.question,items,relation,buyerReported:true};
  }
  return null;
}

/** The owner authorizes this rule only for the listed shops, never globally. */
export function isApprovedMerchantAccessoryPolicy({policy,accountId,clock=()=>Date.now()}={}){
  const at=nowValue(clock);
  return Number.isFinite(at)&&typeof accountId==='string'&&!!accountId&&policy?.version===1&&policy.enabled===true&&policy.approvedBy==='owner'
    &&typeof policy.approvedAt==='string'&&Number.isFinite(Date.parse(policy.approvedAt))&&Date.parse(policy.approvedAt)<=at
    &&Array.isArray(policy.accountIds)&&policy.accountIds.length>0&&policy.accountIds.length<=128&&policy.accountIds.every(id=>typeof id==='string'&&!!id)&&policy.accountIds.includes(accountId)
    &&policy.attachedIncluded===true&&policy.separateIncluded===false&&Array.isArray(policy.excludedItems)&&policy.excludedItems.length===1&&policy.excludedItems[0]==='项链';
}

function scoped(source,accountId,pid,at){
  return source&&typeof source.id==='string'&&!!source.id&&source.accountId===accountId&&source.nativeProductId===pid&&source.status===5&&source.dataType===1&&fresh(source.fetchedAt,at);
}
function conflict(inquiry,reason){return {conflict:true,inquiry,reason};}
function observationAllowed(source,policy,accountId,pid,at){
  const stamp=source?.observationPolicy;
  return source?.source==='official-product-accessory-image'&&scoped(source,accountId,pid,at)
    &&stamp?.version===1&&stamp.accountId===accountId&&stamp.approvedBy==='owner'&&stamp.approvedAt===policy.approvedAt;
}
function validObservation(value,source){
  if(!value||!canonical(value.item)||value.confidence!=='high'||!['attached-to-garment','separate-from-garment'].includes(value.relation)
    ||!Number.isInteger(value.imageIndex)||value.imageIndex<1||value.imageIndex>60||typeof value.description!=='string'||!value.description.trim()||value.description.length>400)return false;
  if(Number.isInteger(source.scan?.scannedCount)&&value.imageIndex>source.scan.scannedCount)return false;
  // An uncertain relation or a model merely wearing an accessory is not a
  // connection to the garment. The scanner applies the same restriction.
  const text=normalized(value.description);
  if(/不清楚|看不清|无法(?:看清|确认|判断)|不能(?:确认|判断)|不确定|可能|似乎|好像|看起来|貌似|估计|未看到|没看到|没有看到|未见|未发现|没发现|赠送|附送|随货|赠品|only\s+worn|unclear|uncertain|maybe|possibly|\bmay\b|\bseems?\b|\bappears?\b/i.test(text))return false;
  if(!accessoryItemsInText(text).includes(value.item))return false;
  if(value.relation==='attached-to-garment')return !/(?:不|没有|没|未|无|并非|不是)(?:能|有|见|被)?[^，。；;]{0,8}(?:挂|系|绑|扣|连|缝|固定|附着|穿过|别在)|\bnot\s+(?:attached|fastened|tied|connected)/i.test(text)&&/(?:挂|系|绑|扣|连|缝|固定|附着|穿过|别在|attached|fastened|tied|connected)/i.test(text)&&/(?:衣|裤|领|袖|腰|外套|裙|garment|coat|shirt|pants|trousers|dress|collar)/i.test(text);
  return !/(?:不|没有|没|未|并非|不是).{0,6}(?:单独|独立|平放|摆放|平铺|放置)|not.{0,8}separate/i.test(text)&&/单独(?:摆放|平铺|放置|放在|展示)|独立(?:摆放|平铺|放置|展示)|(?:平放|摆放|平铺|放置).{0,8}(?:旁边|一旁|旁侧)|(?:separate|separately).{0,20}(?:laid|placed|displayed)|(?:laid|placed|displayed).{0,20}separately/i.test(text);
}

/**
 * Merchant rule + observed garment connection, not an OCR packing-list claim.
 * A separate display has no authorized gift entitlement; absence is unknown.
 */
export function merchantAccessoryPolicyReply({question,history=[],accountId,officialProduct,officialProductEvidence=[],productMatch=null,policy,clock=()=>Date.now(),language='zh'}={}){
  const followup=merchantAccessoryFollowup({question,history,accountId,clock}),originalQuestion=followup?.question||question;
  const inquiry=followup?{item:followup.items[0]||null,items:followup.items,general:!followup.items.length}:productAccessoryQuestion(question),at=nowValue(clock),pid=officialProduct?.nativeProductId;
  if(!inquiry||requiredHandoffCategory(question,history)||!isApprovedMerchantAccessoryPolicy({policy,accountId,clock:()=>at})
    ||officialProduct?.accountId!==accountId||officialProduct.status!==5||!/^\d{1,32}$/.test(pid||'')
    ||followup&&followup.nativeProductId!==pid
    ||productMatch&&!['matched','unmatched'].includes(productMatch.status)
    ||productMatch?.nativeProductId&&productMatch.nativeProductId!==pid||productMatch?.accountId&&productMatch.accountId!==accountId)return null;
  const identity=officialProductEvidence.find(source=>source?.source==='wechat-official-online-product'&&scoped(source,accountId,pid,at));
  if(!identity)return null;
  const observations=new Map();
  for(const source of officialProductEvidence){
    if(!observationAllowed(source,policy,accountId,pid,at))continue;
    for(const observation of (Array.isArray(source.observations)?source.observations:[]).slice(0,32)){
      if(!validObservation(observation,source))continue;
      const previous=observations.get(observation.item)||[];previous.push({...observation,source});observations.set(observation.item,previous);
    }
  }
  const requested=inquiry.general?[...observations.keys()]:inquiry.items;
  const items=[],unknown=[];
  for(const item of requested){
    const entries=observations.get(item)||[],relations=new Set(entries.map(entry=>entry.relation));
    if(relations.size>1)return conflict(inquiry,'同店同商品图片对该配件是否连接衣裤的观察相互矛盾，需重新核实。');
    const excluded=policy.excludedItems.includes(item),relation=excluded?'excluded-by-policy':entries[0]?.relation||followup?.relation;
    if(!relation){unknown.push(item);continue;}
    const included=!excluded&&relation==='attached-to-garment';
    for(const source of officialProductEvidence){
      const proof=officialProductAccessoryReply({question:`这款随货包含${item}吗`,accountId,officialProduct,officialProductEvidence:[source],clock:()=>at,language});
      if(proof?.accessoryReference.items.some(entry=>entry.item===item&&entry.included!==included))return conflict(inquiry,'当前官方配件文字与店主授权的配件规则不一致，需重新核实。');
    }
    items.push({item,included,relation,buyerReported:!excluded&&!entries.length&&!!followup?.relation,sourceIds:[...new Set(entries.map(entry=>entry.source.id+':policy-observation'))],imageIndices:[...new Set(entries.map(entry=>entry.imageIndex))]});
  }
  const conditional=!items.length||unknown.length>0;
  const buyerReported=items.some(item=>item.buyerReported);
  const included=items.filter(item=>item.included).map(item=>item.item),excluded=items.filter(item=>!item.included).map(item=>item.item);
  let reply;
  if(language==='en'){
    reply=[included.length?`${buyerReported?'The accessories you describe as attached to this garment, ':'The '}${included.map(item=>accessoryLabel(item,'en')).join(', ')} ${included.length===1?'is':'are'} included.`:'',excluded.length?`${buyerReported?'Under the separately displayed arrangement you described, ':''}${excluded.map(item=>accessoryLabel(item,'en')).join(', ')} ${excluded.length===1?'is':'are'} not included.`:''].filter(Boolean).join(' ');
    if(conditional)reply+=(reply?' ':'')+'Accessories attached to the clothes or trousers are included; necklaces are excluded. '+(unknown.length?`Is the ${unknown.map(item=>accessoryLabel(item,'en')).join(', ')} attached to the garment, or displayed separately?`:'Which accessory do you mean?');
    else if(inquiry.general)reply+=' These are the accessories confirmed in the checked images, not a complete package list.';
  }else{
    reply=[included.length?`${items.some(item=>item.included&&item.buyerReported)?'您说的':'这款'}挂在衣裤上的${included.join('、')}会随货附送。`:'',excluded.length?`${items.some(item=>!item.included&&item.buyerReported)?'按您说的单独摆放情况，':''}${excluded.join('、')}不附送。`:''].filter(Boolean).join('');
    if(conditional)reply+='挂在衣服或裤子上的配件会随货附送，项链除外。'+(unknown.length?`您问的${unknown.join('、')}是挂在衣服上的，还是单独摆放的呢？`:'您想确认哪一种配件呢？');
    else if(inquiry.general)reply+='以上是已确认的配件范围，并非完整包装清单。';
  }
  const used=new Set(items.flatMap(item=>item.sourceIds));
  const observationSources=officialProductEvidence.filter(source=>used.has(source.id+':policy-observation')).map(source=>{
    const selected=(source.observations||[]).filter(observation=>items.some(item=>item.item===observation.item&&item.imageIndices.includes(observation.imageIndex))&&validObservation(observation,source));
    return {id:source.id+':policy-observation',source:'official-product-accessory-observation',accountId,nativeProductId:pid,status:5,dataType:1,fetchedAt:source.fetchedAt,title:'官方商品图中的衣裤连接位置观察',body:selected.map(observation=>`图片${observation.imageIndex}：${observation.description}`).join('\n'),observations:selected.map(({item,relation,confidence,imageIndex,description})=>({item,relation,confidence,imageIndex,description})),imageIndices:[...new Set(selected.map(observation=>observation.imageIndex))]};
  });
  const policySource={id:`merchant-accessory-policy:${accountId}:v1`,source:'merchant-approved-accessory-policy',accountId,nativeProductId:pid,title:'店主已确认的随衣配件规则',body:'当前店挂在衣服或裤子上的配件随货附送；项链不附送；独立摆放的配件不附送。',approvedAt:policy.approvedAt,checkedAt:identity.fetchedAt};
  return {mode:'merchant-accessory-policy',action:conditional?'clarify':'answer',answerScope:'knowledge',knowledgeCoverage:conditional||inquiry.general?'partial':'complete',conversationIntent:'shopping',reply,
    reason:conditional?'只说明店主已授权的条件规则；当前商品未确认的配件关系保持未知。':buyerReported?'按买家对配件位置的说明适用店主规则，未声称已从商品图独立核实该位置。':'根据当前店铺的店主规则、当前商品身份和明确的配件连接关系回答；未把图片出现或未见说明当作随货证据。',
    sources:[identity,...observationSources,policySource],sourceIds:[identity.id,...used,policySource.id],model:null,usage:null,
    accessoryPolicy:{verified:!conditional&&!items.some(item=>item.buyerReported),conditional,accountId,nativeProductId:pid,items,checkedAt:new Date(at).toISOString(),approvedAt:policy.approvedAt},
    clarification:{kind:'product-accessory',question:originalQuestion,items:conditional?unknown:inquiry.items,accountId,nativeProductId:pid,checkedAt:new Date(at).toISOString()},
    ...(!conditional&&!items.some(item=>item.buyerReported)?{accessoryReference:{accountId,nativeProductId:pid,items:items.map(({item,included})=>({item,included})),checkedAt:new Date(at).toISOString()}}:{})};
}
