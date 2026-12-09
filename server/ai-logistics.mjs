import {classifyLogisticsIntent,isOrderStockChallenge,orderLogisticsProductSelection,parseOrderProductOrdinal} from '../shared/logistics-intent.mjs';
import {replyLanguage} from '../shared/reply-language.mjs';
import {prospectiveDispatchContext,isPurchasedOrderStockQuestion,isDispatchTimingSupplement,isNotPurchasedOrderCorrection} from '../shared/product-stock-context.mjs';
import {attachKuaimaiStockResult} from './erp/kuaimai-stock-reply.mjs';
import {verifiedPurchasedDispatchEstimate} from './product-dispatch-policy.mjs';
import {buyerOrderLookbackDays,buyerOrderOptions,matchBuyerOrderOptions,pendingBuyerOrderSelection,buyerOrderChoiceReply} from '../shared/buyer-order-selection.mjs';
import {classifyOrdinaryConversation} from '../shared/ordinary-conversation.mjs';
import {isReceptionAction} from './reception-action.mjs';

const metaOf=value=>{try{return typeof value?.meta==='string'?JSON.parse(value.meta):value?.meta||{};}catch{return {};}};
const orderId=value=>typeof value==='string'&&/^\d{10,32}$/.test(value)?value:null;
const stamp=value=>Number.isFinite(Date.parse(value))?new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}).format(new Date(value)):'';
const clean=(value,max=220)=>String(value||'').replace(/[\x00-\x1f\x7f]/g,' ').replace(/\s+/g,' ').trim().slice(0,max);

function explicitOrders(question,current){
  const ids=new Set();
  for(const message of current){const meta=metaOf(message),id=orderId(meta.orderCard?.id);if(message.role==='buyer'&&id)ids.add(id);}
  for(const match of String(question).matchAll(/(?:订单号|订单编号|订单|order\s*(?:id|number|no\.?)?)\s*[:：#]?\s*(\d{10,32})(?!\d)/gi))ids.add(match[1]);
  const bare=orderId(String(question).trim());if(bare)ids.add(bare);
  return [...ids];
}
function supplementedQuestion(question,history,current,accountId){
  const selection=orderLogisticsProductSelection(question,history,{accountId,currentMessages:current});
  if(selection)return [selection.question,String(question)].join('\n').slice(0,6000);
  const currentIds=new Set(current.map(message=>message.id).filter(Boolean)),prior=history.filter(message=>!currentIds.has(message.id));
  const last=prior.findLast(message=>['assistant','human','system'].includes(message.role)),meta=metaOf(last);
  if(last?.role!=='assistant'||meta.action!=='clarify'||meta.clarification?.kind!=='logistics'||typeof meta.clarification.question!=='string')return question;
  const plain=String(question).replace(/\[买家发送了订单卡片\]/g,'').replace(/\d{10,32}/g,'').replace(/[\s\p{P}\p{S}]/gu,'');
  if(!isDispatchTimingSupplement(question)&&!isPurchasedOrderStockQuestion(question)&&!/^(?:(?:就是|是|看下|看看|这|那|个|一|笔|单|订单|订单号|订单编号|卡片|发了|发你了|发过去了|给你发了|了|好的|好|嗯))*$/.test(plain))return question;
  return [meta.clarification.question,String(question)].join('\n').slice(0,6000);
}
function referencedOrder(question,history,accountId,selection){
  if(selection?.accountId===accountId)return selection.orderId;
  if(/另|其他|其它|换一|新下|刚下|刚买|刚付|刚拍|新订单|(?:今天|今早|今晚).{0,5}(?:下单|下的|买的|付的|拍的)|another|different|new\s+order|just\s+(?:ordered|bought|paid)/i.test(question)||!/这|那|再查|重新|更新|现在|今天|明天|详细|完整|全部|current|again|now|today|detail/i.test(question))return null;
  const last=history.findLast(message=>['assistant','human','system'].includes(message.role)),meta=metaOf(last);
  return last?.role==='assistant'&&meta.mode==='ai-logistics'&&meta.logistics?.accountId===accountId?orderId(meta.logistics.orderId):null;
}
function currentTopicOrders(question,history,accountId){
  if(/另|其他|其它|换一|新下|刚下|刚买|刚付|刚拍|新订单|(?:今天|今早|今晚).{0,5}(?:下单|下的|买的|付的|拍的)|another|different|new\s+order|just\s+(?:ordered|bought|paid)/i.test(question))return [];
  const ids=new Set();
  const staffContinuation=isOrderStockChallenge(question)||classifyLogisticsIntent(question).queryType==='dispatch';
  for(let index=history.length-1;index>=Math.max(0,history.length-32);index--){
    const message=history[index],meta=metaOf(message),body=String(message?.body||'');
    if(message?.role==='system'){if(staffContinuation&&/交回\s*AI/iu.test(body))continue;break;}
    if(message?.role==='human'){if(staffContinuation&&classifyLogisticsIntent(body).kind!=='human')continue;break;}
    if(meta.endsPreviousTopic||meta.ordinaryConversation?.endsPreviousTopic||meta.ordinaryConversation?.resetsOrderContext||meta.trainingRuleId)break;
    if(message?.role==='assistant'){
      if(meta.mode==='ai-logistics'&&meta.logistics?.accountId===accountId&&orderId(meta.logistics.orderId)){ids.add(meta.logistics.orderId);break;}
      if(meta.action==='handoff'&&meta.handoffCategory==='invoice')break;
      if(meta.action==='clarify'&&meta.clarification?.kind&&!['logistics','order-question'].includes(meta.clarification.kind))break;
      if(meta.ordinaryConversation)break;
      continue;
    }
    if(message?.role!=='buyer')continue;
    if(meta.msgType==='product_share'||meta.productCard&&!meta.orderCard)break;
    if(meta.msgType==='order_share'&&meta.remote===true&&orderId(meta.orderCard?.id)){
      if(meta.accountId&&meta.accountId!==accountId)break;
      ids.add(meta.orderCard.id);continue;
    }
    if(classifyLogisticsIntent(body).kind==='human')break;
    if(!isDispatchTimingSupplement(body)&&!isPurchasedOrderStockQuestion(body)&&!/(?:物流|快递|发货|發貨|现货|現貨|库存|庫存|直播|主播|订单|訂單|下单|付款|买了|買了|这单|這單|发了|发你了|上面|刚才)/u.test(body)&&!/^\s*\d{10,32}\s*$/u.test(body))break;
  }
  return [...ids];
}

const fresh=(value,now,max=300000)=>Number.isFinite(Date.parse(value||''))&&now-Date.parse(value)>=0&&now-Date.parse(value)<=max;
const beijingDay=value=>Number.isFinite(Date.parse(value||''))?new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(value)):null;

/** Read-only inspection after the official order service has verified ownership.
 * Purchased product/SKU IDs select stock; chat colors or suggested sizes do not. */
export function createOrderDispatchInspector({readProduct,readInventory,getPolicy=()=>null,clock=()=>Date.now()}={}){
  if(typeof readProduct!=='function')throw new Error('Purchased dispatch inspection requires official product reads');
  return async function inspectDispatch({accountId,order,checkedAt,language='zh',question='',productIndex}={}){
    if(typeof accountId!=='string'||!accountId||order?.status!==20||order.shippingState!=='unshipped'||!orderId(order.id)||!fresh(checkedAt,clock()))return null;
    const scope={accountId,orderId:order.id,checkedAt,verified:true,products:[]},sources=[];
    const allProducts=Array.isArray(order.products)?order.products:[];
    const ask=reason=>({action:'clarify',reply:language==='en'?`This order has not been dispatched. Which numbered item would you like me to check${allProducts.length?' (1–'+allProducts.length+')':''}?`:`我查到这笔订单还未发货，您想查订单里的第几件？${allProducts.length?'请回复“第2件”这样的序号（1—'+allProducts.length+'）。':''}`,sources,orderDispatch:{...scope,reason},clarification:{kind:'logistics',question:'这笔订单为什么尚未发货？',orderId:order.id,stage:'product'}});
    const hasSelection=Number.isInteger(productIndex)&&parseOrderProductOrdinal(question)===productIndex+1;
    if(hasSelection&&(productIndex<0||productIndex>=allProducts.length))return ask('invalid-product-ordinal');
    const products=hasSelection?[allProducts[productIndex]]:allProducts;
    if(!products.length||products.length>3)return ask(products.length?'multiple-products':'missing-product');
    if(hasSelection)scope.selectedProductIndex=productIndex;
    const seen=new Set();
    if(products.some(row=>!/^\d{1,32}$/.test(row?.productId||'')||!/^\d{1,32}$/.test(row?.skuId||'')||seen.has(row.productId+':'+row.skuId)||!seen.add(row.productId+':'+row.skuId)))return ask('unverified-product-sku');
    const lines=[language==='en'?'I checked: this order has not been dispatched.':'我查到这笔订单目前还未发货。'];
    for(const product of products){
      const purchasedAttrs=Array.isArray(product.attrs)?product.attrs.map(attr=>clean(attr?.value,80)).filter(Boolean):[];
      const shortSku=clean(purchasedAttrs.length?purchasedAttrs.join(''):String(product.sku||'').replace(/(?:颜色分类|颜色|尺码|大小|color|size)\s*[:：]/gi,'').replace(/[；;／/]/g,''),120).replace(/[（(][^()（）]{0,60}(?:斤|公斤|kg|厘米|cm)[^()（）]{0,20}[）)]/giu,'').replace(/(\d?XL|X{1,4}L|XS|S|M|L)$/iu,'$1码');
      const label=clean(products.length>1?[product.title,shortSku].filter(Boolean).join(' · '):shortSku?'您买的'+shortSku:product.title,180)||'您买的这个规格';
      const entry={nativeProductId:product.productId,nativeSkuId:product.skuId,label,stockStatus:'unavailable',dispatchDateVerified:false};
      let card;
      try{card=await readProduct(accountId,product.productId);}catch{}
      const evidence=Array.isArray(card?.officialProductEvidence)?card.officialProductEvidence:card?.officialProductEvidence?[card.officialProductEvidence]:[];
      const official=card?.officialProduct,source=evidence.find(row=>row?.source==='wechat-official-online-product'&&row.accountId===accountId&&row.nativeProductId===product.productId&&row.status===5&&row.dataType===1&&fresh(row.fetchedAt,clock()));
      const matches=Array.isArray(source?.inventory?.skus)?source.inventory.skus.filter(row=>row.id===product.skuId):[],sku=matches.length===1?matches[0]:null;
      if(!official||official.accountId!==accountId||official.nativeProductId!==product.productId||official.status!==5||card?.accountId&&card.accountId!==accountId||card?.id&&card.id!==product.productId||source?.inventory?.scope!=='wechat-online-stock'||!sku){
        lines.push(language==='en'?`${label}: the current product and purchased option could not be verified.`:`${label}：暂未核实到这笔订单对应规格的当前商品资料。`);scope.products.push(entry);continue;
      }
      const onlineKnown=source.inventory.stockRead===true&&source.inventory.countsSource==='batchgetstock'&&source.inventory.quantityScope==='normal'&&Number.isSafeInteger(sku.stock)&&sku.stock>=0;
      const onlineBody=`订单商品规格：${label}；线上通用可售库存：${onlineKnown?sku.stock:'未返回'}；库存类型：${sku.stockType===1?'预售':sku.stockType===0?'现货':'未返回'}`;
      const onlineSource={id:`order-product-stock:${accountId}:${product.productId}:${product.skuId}`,source:'wechat-product-stock',accountId,nativeProductId:product.productId,orderId:order.id,matchingSkuIds:[product.skuId],checkedAt:source.fetchedAt,fetchedAt:source.fetchedAt,body:onlineBody,title:'已购订单对应规格的微信库存设置',sourcePaths:[sku.sourcePath,sku.stockSourcePath,sku.deliverySourcePath].filter(Boolean)};
      let inventory={status:'not-configured'};
      if(typeof readInventory==='function')try{inventory=await readInventory({accountId,officialProduct:official,officialProductEvidence:evidence,matchingSkuIds:[product.skuId]});}catch{inventory={status:'unavailable'};}
      if(typeof card.isCurrent==='function'&&card.isCurrent()!==true)throw new Error('Product changed during purchased stock inspection');
      const result=attachKuaimaiStockResult({result:{mode:'product-stock',action:'answer',reply:onlineBody,sources:[onlineSource],productStock:{inquiry:'dispatch',needsSpecification:false,stockVerified:onlineKnown,matchingSkuIds:[product.skuId],missingDimensions:[]}},inventory,warehouse:inventory?.warehouse,accountId,nativeProductId:product.productId,clock});
      const warehouse=result.kuaimaiInventory,rows=warehouse?.status==='verified'&&warehouse.items?.filter(row=>row.nativeSkuId===product.skuId),available=rows?.length===1?rows[0].availableStock:null;
      entry.stockStatus=warehouse?.status||'not-configured';entry.onlineStock=onlineKnown?sku.stock:null;entry.warehouseAvailable=Number.isSafeInteger(available)?available:null;
      const stock=Number.isSafeInteger(available)?available>0?(language==='en'?'this option has available inventory, but your order has not yet been dispatched.':sku.stockType===0?'目前有现货，但您这笔订单还没发出。':'目前有库存，您这笔订单还没发出。'):(language==='en'?'this purchased option is currently out of stock.':'目前暂时没有现货。'):(language==='en'?'ready-stock availability for this purchased option could not be verified.':'目前还没查实是否有现货。');
      let timing='';
      const estimate=verifiedPurchasedDispatchEstimate({officialProduct:official,officialProductEvidence:evidence,accountId,matchingSkuIds:[product.skuId],policy:getPolicy(),warehouse,clock});
      if(estimate){
        entry.merchantDispatchPolicy=estimate;
        if(estimate.kind==='presale'){
          const [from,to]=estimate.estimateDays,window=from===to?`${to}天左右`:`${from}—${to}天左右`,paidAt=Date.parse(order.paidAt||'');
          timing=language==='en'?` Its current preorder estimate is ${from===to?to:from+'–'+to} days after payment.`:`这款是预售，预计付款后${window}发出。`;
          if(Number.isFinite(paidAt)&&clock()>paidAt+to*86400000)timing+=language==='en'?' This order is already beyond that estimate; its actual dispatch date is not confirmed.':'您这笔订单已超过这个参考时效，目前还没核实到实际发出日期。';
        }else if(Date.parse(order.paidAt)<=clock()&&beijingDay(order.paidAt)&&beijingDay(order.paidAt)===beijingDay(new Date(clock()).toISOString()))timing=language==='en'?' You paid today; dispatch is expected by tomorrow.':'您这单今天付款，预计明天内发出。';
        else timing=language==='en'?' The current product page states dispatch within 48 hours, but this existing order’s actual dispatch date is not confirmed.':'当前详情标注48小时内发货，您这笔订单实际哪天发出还没确认。';
        sources.push({id:`purchased-dispatch-policy:${accountId}:${product.productId}:${product.skuId}`,source:'merchant-approved-dispatch-policy',accountId,nativeProductId:product.productId,orderId:order.id,matchingSkuIds:[product.skuId],checkedAt:estimate.checkedAt,approvedAt:estimate.approvedAt,title:'已购订单对应规格的店主发货口径',body:timing,sourcePaths:estimate.sourcePaths});
      }else timing=language==='en'?' Its dispatch date and reason for delay are not confirmed.':'具体发货时间和未发出的原因暂时还没核实。';
      lines.push(language==='en'?`${label}: ${stock}${timing}`:`${label}${stock}${timing}`);sources.push(...result.sources);scope.products.push(entry);
    }
    return {action:'answer',reply:lines.join('\n'),sources,orderDispatch:scope};
  };
}

export function formatLogisticsReply(result,{queryType='tracking',language='zh'}={}){
  const {order,packages=[],checkedAt}=result,lines=[];
  if(language==='en'){
    lines.push(`I checked this order. Its current status is: ${order.statusLabel}.`);
    if(order.createdAt)lines.push(`Order created: ${stamp(order.createdAt)} (Beijing time).`);
  }else{
    lines.push(`我刚查到，这笔订单目前为「${clean(order.statusLabel,60)}」。`);
    if(order.createdAt)lines.push(`下单时间：${stamp(order.createdAt)}（北京时间）。`);
    if(order.shippingState==='unshipped')lines.push('微信当前显示尚未发货。平台没有提供可核实的延迟原因，不能据此承诺具体发货或送达时间。');
    else if(order.shippingState==='partial')lines.push(`这笔订单为部分发货，需分别看每个包裹的进度。`);
    else if(order.shippingState==='shipped')lines.push('商家已发货，快递是否揽收及当前所在位置，以物流节点为准。');
    else if(order.shippingState==='completed')lines.push('订单完成状态本身不能证明您本人已经收到包裹，以下以快递记录为准。');
    else if(order.shippingState==='cancelled')lines.push('订单当前为取消状态；这不等于已经完成退款，如有包裹仍需看其轨迹。');
    else if(order.shippingState==='unpaid')lines.push('订单当前待付款，尚未发货。');
    else if(order.shippingState==='virtual')lines.push('该订单不是普通快递配送，平台未提供普通包裹物流。');
  }
  if(packages.length>1)lines.push(language==='en'?`Packages: ${packages.length}.`:`共${packages.length}个包裹：`);
  for(const [index,p] of packages.slice(0,3).entries()){
    const name=clean(p.deliveryName,70),number=clean(p.waybillId,128),events=p.trace?.events||[];
    lines.push(`${packages.length>1?`${language==='en'?'Package':'包裹'}${index+1} · `:''}${name}${number?' · '+number:''}`);
    if(p.shippedAt)lines.push(`${language==='en'?'Dispatch':'发货记录'}：${stamp(p.shippedAt)}`);
    if(events.length){
      lines.push(`${language==='en'?'Latest tracking status':'最新物流状态'}：${clean(p.trace.statusLabel,70)}`);
      for(const node of events.slice(0,2))lines.push([stamp(node.time),clean(node.description||node.statusLabel,220)].filter(Boolean).join(' · '));
      if(p.trace.source==='callback')lines.push(language==='en'?'These are the tracking updates received from WeChat and may not be the complete history.':'以上是微信已推送的物流记录，可能不是完整历史；当前查询未取得完整轨迹。');
    }else lines.push(language==='en'?'No verified courier tracking events are currently available. Dispatch does not by itself confirm collection or delivery.':'目前暂未取得可核实的快递轨迹，不能仅凭运单号或发货记录判断已揽收、在途或已签收。');
  }
  if(packages.length>3)lines.push(language==='en'?`Showing the first 3 of ${packages.length} packages.`:`本条先展示前3个包裹，共${packages.length}个包裹。`);
  if(!packages.length&&!['unshipped','unpaid','virtual'].includes(order.shippingState))lines.push(language==='en'?'WeChat has not returned parcel tracking details, so I cannot confirm its current location or delivery time.':'微信暂未返回可核实的包裹明细，我目前还不能确认快递的当前位置或到达时间。');
  if(queryType==='signed-not-received'&&packages.some(p=>[4,5,9].includes(p.trace?.status)))lines.push(language==='en'?'The platform record does not confirm that you personally received the parcel.':'您反馈尚未收到，平台的入柜或签收记录不能据此证明您本人已经拿到包裹。');
  lines.push(`${language==='en'?'Checked':'查询时间'}：${stamp(checkedAt)}${language==='en'?' (Beijing time)':'（北京时间）'}`);
  return lines.join('\n').slice(0,2600);
}

export function createAILogistics({logistics,getBuyer,inspectDispatch,clock=()=>Date.now()}){
  if(!logistics||typeof getBuyer!=='function')throw new Error('AI logistics requires a scoped order service');
  function ask(question,reason,language){return {mode:'ai-logistics',action:'clarify',answerScope:'general',knowledgeCoverage:'needs-buyer-info',clarification:{kind:'logistics',question:String(question).slice(0,5000)},reply:language==='en'?'Please send the order card or full order number for the parcel you want to check. I will verify the order and its tracking records.':'请发一下这笔订单的订单卡片或完整订单号，我来核实是否发货和最新物流记录。',reason,sources:[],attachments:[],model:null,usage:null};}
  return {async prepare({question,history=[],currentMessages=[],conversationId,accountId,semanticAction=null}){
    const semanticQuery=isReceptionAction(semanticAction,{accountId,conversationId,tasks:['order-logistics']});
    if(classifyOrdinaryConversation(question,{history}).kind==='closing')return null;
    // A planning capability broadens wording, never turns an explicit
    // not-yet-purchased correction into authority to search older orders.
    if(isNotPurchasedOrderCorrection(question))return null;
    const newProduct=currentMessages.some(message=>message?.role==='buyer'&&(metaOf(message).msgType==='product_share'||metaOf(message).productCard));
    // A new item card can complete a product question, but cannot supply the
    // missing order in an older lookup. Keep genuine current order queries.
    if(newProduct&&!explicitOrders(question,currentMessages).length&&classifyLogisticsIntent(question,[],{currentMessages}).kind!=='query')return null;
    const orderSelection=pendingBuyerOrderSelection(question,history,{accountId,currentMessages,mode:'ai-logistics',now:clock()});
    if(!orderSelection&&prospectiveDispatchContext(question,history,{currentMessages}))return null;
    const selection=orderLogisticsProductSelection(question,history,{accountId,currentMessages});
    if(parseOrderProductOrdinal(question)!==null&&!selection&&!orderSelection)return null;
    const combined=orderSelection?[orderSelection.question,String(question)].join('\n').slice(0,6000):supplementedQuestion(question,history,currentMessages,accountId),classified=classifyLogisticsIntent(combined,history,{currentMessages}),intent=semanticQuery&&classified.kind==='none'?{kind:'query',queryType:'status'}:classified;
    if(intent.kind!=='query')return null;
    const language=replyLanguage(combined,history);
    if(!conversationId||!accountId)return ask(combined,'尚未关联可核验的买家会话，需要买家订单信息。',language);
    const buyer=getBuyer(conversationId);
    if(!buyer||buyer.account_id!==accountId)return ask(combined,'当前会话没有有效的微信店铺买家关联。',language);
    const explicit=explicitOrders(question,currentMessages);
    const priorOrders=explicit.length?[]:currentTopicOrders(question,history,accountId);
    let selected=explicit.length===1?explicit[0]:orderSelection?.selected||referencedOrder(question,history,accountId,selection)||priorOrders.length===1&&priorOrders[0]||null;
    if(explicit.length>1)return ask(combined,'本轮有多笔订单，需要先确认查询哪一笔。',language);
    if(!selected&&priorOrders.length>1)return ask(combined,'当前话题有多笔订单，需要先确认查询哪一笔。',language);
    try{
      if(!selected){
        if(typeof logistics.discoverForBuyer==='function'){
          let found=await logistics.discoverForBuyer(conversationId,{lookbackDays:orderSelection?.lookbackDays||buyerOrderLookbackDays(combined,clock()),maxCandidates:8});
          const afterDiscovery=()=>{const current=getBuyer(conversationId);if(!current||current.account_id!==buyer.account_id||current.open_id!==buyer.open_id)throw Object.assign(new Error('Buyer changed during discovery'),{status:409});};
          afterDiscovery();
          if(found?.accountId!==accountId)throw Object.assign(new Error('Discovery account does not match'),{status:409});
          if(found.lookbackDays===28&&found.searchComplete===true&&found.truncated===false&&!buyerOrderOptions(found).length){found=await logistics.discoverForBuyer(conversationId,{lookbackDays:90,maxCandidates:8});afterDiscovery();if(found?.accountId!==accountId)throw Object.assign(new Error('Discovery account does not match'),{status:409});}
          const matches=matchBuyerOrderOptions(buyerOrderOptions(found),combined,currentMessages);
          if(matches.orders.length===1&&found.searchComplete===true&&found.truncated===false)selected=matches.orders[0].id;
          else return buyerOrderChoiceReply({mode:'ai-logistics',question:orderSelection?.question||combined,accountId,discovery:found,language});
        }else{
        // A single old local card does not establish which of the buyer's
        // actual orders they mean. Discover only this buyer's recent orders.
        const found=await logistics.findOrdersForBuyer(conversationId,{lookbackDays:28,maxCandidates:5}),candidates=found.recentCandidates||found.candidates||[];
        if(candidates.length===1&&found.searchComplete&&!found.truncated)selected=candidates[0].id;
        else return ask(combined,!found.searchComplete||found.truncated?'近期订单自动查询暂未完成，需要买家提供具体订单卡片，不能据此认定没有订单。':candidates.length?'自动查询发现多笔订单，需要确认本次要查的订单。':'近28天没有找到可唯一确认的订单，需要买家提供订单卡片。',language);
        }
      }
      const result=await logistics.lookupForBuyer(conversationId,{orderId:selected});
      const latest=getBuyer(conversationId);
      if(!latest||latest.account_id!==buyer.account_id||latest.open_id!==buyer.open_id)throw Object.assign(new Error('Buyer changed during lookup'),{status:409});
      let dispatch=null;
      if(result.order?.status===20&&result.order.shippingState==='unshipped'&&typeof inspectDispatch==='function'){
        try{dispatch=await inspectDispatch({accountId,conversationId,order:result.order,checkedAt:result.checkedAt,question,language,...(selection?{productIndex:selection.index}:{})});}catch{}
        const after=getBuyer(conversationId);if(!after||after.account_id!==buyer.account_id||after.open_id!==buyer.open_id)throw Object.assign(new Error('Buyer changed during dispatch lookup'),{status:409});
      }
      const verified=dispatch?.orderDispatch?.accountId===accountId&&dispatch.orderDispatch.orderId===selected;
      const reply=verified&&typeof dispatch.reply==='string'&&dispatch.reply.trim()?dispatch.reply:formatLogisticsReply(result,{queryType:intent.queryType,language});
      return {mode:'ai-logistics',action:verified&&dispatch.action==='clarify'?'clarify':'answer',answerScope:'knowledge',reply,reason:'已通过微信官方接口核实当前会话买家的订单及可用物流记录。',sources:[{id:'logistics:'+accountId+':'+selected,source:'wechat-order-logistics',title:'微信订单与物流查询',body:reply,accountId,orderId:selected,checkedAt:result.checkedAt},...(verified&&Array.isArray(dispatch.sources)?dispatch.sources:[])],logistics:{orderId:selected,accountId,checkedAt:result.checkedAt,queryType:intent.queryType,warnings:result.warnings},...(verified?{orderDispatch:dispatch.orderDispatch,...(dispatch.clarification?{clarification:dispatch.clarification}:{})}:{}),attachments:[],model:null,usage:null};
    }catch(error){
      if([400,401,403,404,409].includes(error?.status))return ask(combined,'订单归属或买家会话暂时无法核实，请重新提供对应订单卡片。',language);
      return {mode:'ai-logistics',action:'answer',answerScope:'general',reply:language==='en'?'I could not retrieve verified tracking information from WeChat just now, so I cannot confirm the parcel location or arrival time. Please try checking again shortly.':'刚才暂未能从微信取得可核实的物流信息，我现在还不能确认快递的位置或到达时间。您稍后再发“查物流”，我会重新查询。',reason:'官方订单或物流查询暂不可用，未编造发货、揽收或送达信息。',logistics:{orderId:selected,accountId,unavailable:true},sources:[],attachments:[],model:null,usage:null};
    }
  }};
}
