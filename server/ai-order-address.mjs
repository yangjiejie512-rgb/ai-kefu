import {createHash} from 'node:crypto';
import {requestsHuman} from '../shared/reception-policy.mjs';
import {buyerOrderLookbackDays,buyerOrderOptions,buyerOrderOrdinal,matchBuyerOrderOptions,buyerOrderChoiceReply} from '../shared/buyer-order-selection.mjs';
import {hasHiddenAddressOrPhone} from '../shared/address-message-visibility.mjs';

const MODE='ai-order-address';
const metaOf=value=>{try{return typeof value?.meta==='string'?JSON.parse(value.meta):value?.meta||{};}catch{return {};}};
const oid=value=>typeof value==='string'&&/^\d{10,32}$/u.test(value)?value:null;
const clean=(value,max=120)=>String(value||'').replace(/[\x00-\x1f\x7f]/gu,' ').replace(/\s+/gu,' ').trim().slice(0,max);
const fresh=(value,now)=>Number.isFinite(Date.parse(value||''))&&now-Date.parse(value)>=0&&now-Date.parse(value)<=300000;
const addressIntent=/(?:改|修改|更改|更换|更換|变更|變更).{0,12}(?:地址|收件人|收货人|收貨人|手机号|手機號|电话号码|電話號碼|收货信息|收貨信息)|(?:地址|收件人|收货人|收貨人|手机号|手機號|电话号码|電話號碼).{0,16}(?:改|修改|更改|更换|更換|变更|變更|填错|填錯|写错|寫錯|发不出|發不出|显示|顯示|星号|星號|隐藏|隱藏|屏蔽|看不见|看不見|看不到)|change.{0,20}(?:address|recipient|phone)|(?:address|phone).{0,20}(?:wrong|hidden|masked)/iu;
const otherOperation=/退款|退货|退貨|退钱|退錢|退换|退換|换货|換貨|换码|換碼|换尺码|換尺碼|退差|补差|補差|补发|補發|补寄|補寄|赔|賠|发票|發票|开票|開票|票据|票據|取消|撤销|撤銷|拦截|攔截|拒收|投诉|投訴|备注|備註|换.{0,8}(?:颜色|顏色|款式|款号|款號|尺码|尺碼|码数|碼數)|改.{0,8}(?:颜色|顏色|款式|款号|款號|尺码|尺碼|码数|碼數)|refund|return|exchange|cancel|invoice|order\s*notes/iu;
const sizeOperation=/(?:改|换|換).{0,8}(?:xs|s|m|l|[2-9]?x{1,5}l|均码|均碼)(?:码|碼)?(?=$|[^a-z])|(?:xs|s|m|l|[2-9]?x{1,5}l|均码|均碼).{0,4}(?:改|换|換).{0,4}(?:xs|s|m|l|[2-9]?x{1,5}l|均码|均碼)|催.{0,5}(?:发货|發貨|仓库|倉庫)|(?:帮|幫|给|給|替|请|請|麻烦|麻煩).{0,8}(?:联系|聯繫|通知|催).{0,8}(?:快递|快遞|仓库|倉庫)/iu;
const newOrder=/另一|另一个|另一個|其他订单|其他訂單|其它订单|新订单|新訂單|刚下|剛下|刚买|剛買|刚拍|剛拍|刚付|剛付|不是.{0,16}(?:那单|那單|这单|這單|上面|之前|刚才|剛才)|another\s+order|new\s+order/iu;
const notPurchased=/(?:还没|還沒|没有|沒有|尚未|未曾|还没有|還沒有).{0,8}(?:下单|下單|拍下|购买|購買|买过|買過)|(?:以后|以後|将来|將來|下单前|下單前).{0,20}(?:改地址|修改地址)|(?:have\s+not|haven.t|not\s+yet).{0,12}(?:ordered|placed|bought)/iu;
const cancelledAddress=/(?:不|别|別|无需|無需|不用|不需要|不要)(?:再)?(?:改|修改|更改|更换|更換).{0,12}(?:地址|收货信息|收貨信息|收件人|收货人|收貨人|手机|手機|电话|電話)|(?:地址|收货信息|收貨信息|电话|電話).{0,8}(?:不改|不用改|无需修改|無需修改)|^(?:算了|算啦|不用了|不要了|不改了)[啊吧啦了！!。\s]*$/u;
const replacementContact=text=>hasHiddenAddressOrPhone(text)||/(?<!\d)1[3-9]\d{9}(?!\d)/u.test(text)||/[\p{Script=Han}]{2,12}(?:省|自治区|自治區|市|县|縣|区|區).{2,50}(?:路|街|巷|号|號|栋|棟|楼|樓|室)/u.test(text);

function currentBatch(question,history,currentMessages){
  const boundary=history.findLastIndex(message=>['assistant','human','system'].includes(message?.role));
  const rows=[...history.slice(boundary+1),...currentMessages].filter(message=>message?.role==='buyer');
  return [...rows.map(message=>String(message.body||'')),String(question||'')].join('\n');
}
function latestStaff(history,currentMessages){
  const ids=new Set(currentMessages.map(message=>message?.id).filter(Boolean));
  return history.filter(message=>!ids.has(message?.id)).findLast(message=>['assistant','human','system'].includes(message?.role));
}

/** A narrow read-only exception. It never authorizes changing an order. */
export function isAddressGuidanceEligible(question,history=[],currentMessages=[]){
  const batch=currentBatch(question,history,currentMessages);
  if(requestsHuman(batch)||otherOperation.test(batch)||sizeOperation.test(batch)||cancelledAddress.test(batch)||cancelledAddress.test(String(question||'')))return false;
  const currentProduct=currentMessages.some(message=>message?.role==='buyer'&&(metaOf(message).productCard||metaOf(message).msgType==='product_share'));
  const currentOrder=currentMessages.some(message=>message?.role==='buyer'&&oid(metaOf(message).orderCard?.id));
  // A fresh item card supplies product identity, never authority to reuse an
  // older purchase when the buyer has not supplied the order being changed.
  if(currentProduct&&!currentOrder)return false;
  if(addressIntent.test(batch))return true;
  const last=latestStaff(history,currentMessages),meta=metaOf(last);
  if(last?.role!=='assistant'||meta.mode!==MODE||meta.handoffBlocking||meta.action==='handoff'||meta.endsPreviousTopic||meta.orderAddress?.state==='general')return false;
  // A fresh order choice/card or a short address follow-up may continue this
  // flow. An unrelated product question must reach its original handler.
  if(currentMessages.some(message=>message?.role==='buyer'&&(metaOf(message).productCard||metaOf(message).msgType==='product_share')))return false;
  const text=String(question||'').trim();
  return !!(oid(text)||buyerOrderOrdinal(text)!==null||replacementContact(text)||currentMessages.some(message=>message?.role==='buyer'&&oid(metaOf(message).orderCard?.id))
    ||/^(?:这|這|那|第).{0,10}(?:单|單|笔|筆|订单|訂單)|地址|收件|收货|收貨|手机号|手機號|电话号码|電話號碼|星号|星號|看不到|看不见|看不見|怎么改|怎麼改|如何改|没有入口|沒有入口|找不到入口|已申请|已申請|[*＊﹡•●×]{2,}/u.test(text));
}
export const isOrderAddressRequest=isAddressGuidanceEligible;

function explicitOrders(question,currentMessages,accountId){
  const ids=new Set();
  for(const row of currentMessages){const meta=metaOf(row);if(row?.role==='buyer'&&(!meta.accountId||meta.accountId===accountId)&&oid(meta.orderCard?.id))ids.add(meta.orderCard.id);}
  const text=String(question||'');
  for(const match of text.matchAll(/(?:订单号|訂單號|订单编号|订单|訂單|order\s*(?:id|number|no\.?)?)\s*[:：#]?\s*(\d{10,32})(?!\d)/giu))ids.add(match[1]);
  // In an address flow a bare mainland mobile number is contact data, not an
  // order selection. Only an explicit order-number label can disambiguate it.
  if(oid(text.trim())&&!/^1[3-9]\d{9}$/u.test(text.trim()))ids.add(text.trim());
  return [...ids];
}
const scopeKey=buyer=>createHash('sha256').update(buyer.account_id+'\0'+buyer.open_id).digest('hex');
function priorOrder(history,currentMessages,accountId,buyerScopeHash,conversationId){
  const ids=new Set(currentMessages.map(message=>message?.id).filter(Boolean));
  let supplied=null;
  for(let i=history.length-1;i>=Math.max(0,history.length-24);i--){
    const row=history[i];if(ids.has(row?.id))continue;const meta=metaOf(row);
    if(row?.role==='human'||row?.role==='system'||meta.endsPreviousTopic||meta.ordinaryConversation?.resetsOrderContext||meta.ordinaryConversation?.endsPreviousTopic)break;
    if(row?.role==='assistant'){
      if(supplied)return supplied;
      const prior=meta.orderAddress||meta.logistics;
      if([MODE,'ai-logistics'].includes(meta.mode)&&prior?.accountId===accountId&&oid(prior.orderId)){
        if(meta.mode===MODE&&(prior.buyerScopeHash!==buyerScopeHash||prior.conversationId!==conversationId))break;
        return prior.orderId;
      }
      if(meta.action==='clarify'&&['order-address','logistics','order-question'].includes(meta.clarification?.kind)&&!meta.trainingRuleId)continue;
      break;
    }
    if(row?.role!=='buyer')continue;
    if(meta.productCard||meta.msgType==='product_share')break;
    if((!meta.accountId||meta.accountId===accountId)&&oid(meta.orderCard?.id)){
      if(supplied&&supplied!==meta.orderCard.id)return false;
      supplied=meta.orderCard.id;continue;
    }
    if(newOrder.test(String(row.body||'')))break;
    const text=String(row.body||'');
    if(text&&!addressIntent.test(text)&&!replacementContact(text)&&!oid(text.trim())&&!/订单|訂單|这单|這單|那单|那單|已申请|已申請/u.test(text))break;
  }
  return supplied;
}

function guidance(result){
  const order=result.order,packages=result.packages;
  if([100,200,250].includes(order.status)||order.shippingState==='virtual'||[1,3].includes(order.deliveryMethod))return {state:'unknown',action:'handoff',reply:'这笔订单当前的状态不能直接按未发货订单改址，需要人工核实订单及包裹情况，再确认处理方式。'};
  if(![10,20,21,30].includes(order.status))return {state:'unknown',action:'handoff',reply:'目前还不能确认这笔订单是否具备改址条件，需要人工核实订单和包裹状态，不能直接承诺修改成功。'};
  if(order.status===21||order.shippingState==='partial')return {state:'partial',action:'handoff',reply:'这笔订单已有部分商品进入发货流程，需要先核实您要修改的是哪个包裹，再确认能否改址。'};
  if(order.status===20&&order.shippingState==='unshipped'&&!packages.length&&!order.shipDoneAt&&![1,3].includes(order.deliveryMethod))return {state:'unshipped',action:'answer',reply:'这笔订单目前显示还未发货。请打开这笔订单，查看是否有“修改地址／修改收货信息”入口并提交正式申请；如果没有入口，或仓库已经处理，需要人工核实后才能确认能否修改。聊天里显示星号的地址和电话不能直接用于改址。'};
  if(order.status===20&&(packages.length||order.shipDoneAt))return {state:'fulfilment-unconfirmed',action:'handoff',reply:'这笔订单已有包裹或发货记录，不能只按“未发货”判断还能改址。需要先核实仓库处理进度和快递是否揽收，再确认修改方式。'};
  if(packages.length===1){
    const parcel=packages[0],trace=parcel.trace;
    if(trace?.available===true&&Array.isArray(trace.events)&&trace.events.length&&[1,2,3,4,6,7,8,9].includes(trace.status)){
      const name=clean(parcel.deliveryName,60),number=/^[a-z0-9_-]{1,128}$/iu.test(parcel.waybillId||'')?parcel.waybillId:'';
      return {state:'collected',action:'answer',reply:`快递记录显示这件包裹已被快递接收。${name||number?'当前快递信息：'+[name,number].filter(Boolean).join('，')+'。':''}您可以联系快递咨询能否改址；是否可改、是否收费，以快递核实为准，暂不能保证修改成功。`};
    }
    if(trace?.available===true&&trace.status===5&&Array.isArray(trace.events)&&trace.events.length)return {state:'delivered',action:'handoff',reply:'快递记录显示这件包裹已签收，不能再按未发货订单修改地址，需要人工核实您的具体情况。'};
  }
  if(packages.length||order.shipDoneAt||order.status===30)return {state:'fulfilment-unconfirmed',action:'handoff',reply:'这笔订单已进入发货流程，但目前还不能确认每个包裹的处理情况。需要先核实仓库和快递进度，再确认能否改址；有运单号不等于快递已经揽收。'};
  if(order.status===10)return {state:'unpaid',action:'answer',reply:'这笔订单目前待付款。请在订单页查看是否能修改收货信息；若没有修改入口，需要人工核实，暂不能确认已经改好。'};
  return {state:'unknown',action:'handoff',reply:'目前还不能确认这笔订单是否具备改址条件，需要人工核实订单和包裹状态，不能直接承诺修改成功。'};
}

/** Official buyer-scoped reads only. No address fields or write adapters enter
 * this service; masked chat text is never an address-change payload. */
export function createAIOrderAddress({logistics,getBuyer,clock=()=>Date.now()}={}){
  if(typeof logistics?.lookupForBuyer!=='function'||typeof getBuyer!=='function')throw new Error('Address guidance requires a buyer-scoped order service');
  const base=()=>({mode:MODE,orderAddress:{writeEnabled:false},attachments:[],model:null,usage:null});
  const ask=reason=>({...base(),action:'clarify',answerScope:'general',knowledgeCoverage:'needs-buyer-info',reply:'您要修改哪笔订单的收货信息呢？可以发一下订单卡片或完整订单号，我先核实订单状态。',reason,clarification:{kind:'order-address',stage:'order',question:'修改这笔订单的收货信息'},sources:[]});
  return {async prepare(input={}){
    const {question,history=[],currentMessages=[],conversationId,accountId,eligible}=input;
    if(eligible===false||!isAddressGuidanceEligible(question,history,currentMessages))return null;
    const batch=currentBatch(question,history,currentMessages);
    if(notPurchased.test(batch))return {...base(),action:'answer',answerScope:'general',reply:'还没下单的话，可以先在下单时核对好收货信息。下单后如需改址，请在该订单页查看是否有“修改地址／修改收货信息”入口并提交正式申请；能否修改还需根据当时的订单和发货进度核实。',reason:'买家明确尚未下单，仅提供通用指引，未查询历史订单。',endsPreviousTopic:true,orderAddress:{state:'general',writeEnabled:false},sources:[]};
    const current=getBuyer(conversationId),buyer=current?{account_id:current.account_id,open_id:current.open_id}:null;
    if(!conversationId||!accountId||buyer?.account_id!==accountId||typeof buyer.open_id!=='string'||!buyer.open_id)return ask('当前会话没有可核实的店铺买家关联。');
    const guard=()=>{const next=getBuyer(conversationId);if(next?.account_id!==buyer.account_id||next?.open_id!==buyer.open_id)throw Object.assign(new Error('Buyer scope changed'),{status:409});};
    let selected=null;
    try{
      const explicit=explicitOrders(question,currentMessages,accountId);
      if(explicit.length>1)return ask('本轮包含多笔订单，需要先确认修改哪笔订单。');
      selected=explicit[0]||null;
      if(!selected&&newOrder.test(batch))return ask('买家明确指向另一笔订单，请提供那笔订单的订单卡片或完整订单号，不能沿用旧订单。');
      const last=latestStaff(history,currentMessages),meta=metaOf(last),selection=meta.orderAddressSelection;
      const validSelection=last?.role==='assistant'&&meta.mode===MODE&&meta.action==='clarify'&&selection?.accountId===accountId&&selection.conversationId===conversationId&&selection.buyerScopeHash===scopeKey(buyer)&&fresh(selection.checkedAt,clock());
      if(!selected&&selection&&buyerOrderOrdinal(question)!==null&&!validSelection)return ask('之前显示的订单选项已过期或买家关联已变化，请重新提供对应订单卡片或完整订单号。');
      if(!selected&&validSelection){
        const ordinal=buyerOrderOrdinal(question),options=buyerOrderOptions(selection);
        if(ordinal!==null){selected=options[ordinal-1]?.id||null;if(!selected)return ask('选择的订单序号无效，请发对应订单卡片或完整订单号。');}
        else if(selection.searchComplete===true&&selection.truncated===false){const matches=matchBuyerOrderOptions(options,question,currentMessages);if(matches.hasConstraint&&matches.orders.length===1)selected=matches.orders[0].id;}
      }
      if(!selected&&!selection){
        const prior=priorOrder(history,currentMessages,accountId,scopeKey(buyer),conversationId);
        if(prior===false)return ask('当前话题有多笔订单卡片，请确认要修改哪一笔订单。');
        selected=prior;
      }
      if(!selected){
        if(typeof logistics.discoverForBuyer!=='function')return ask('尚未确定要修改的订单。');
        const found=await logistics.discoverForBuyer(conversationId,{lookbackDays:buyerOrderLookbackDays(question,clock()),maxCandidates:8});guard();
        if(found?.accountId!==accountId||!fresh(found.checkedAt,clock()))throw Object.assign(new Error('Unverified discovery scope'),{status:409});
        const options=buyerOrderOptions(found),matches=matchBuyerOrderOptions(options,question,currentMessages);
        if(matches.orders.length===1&&found.searchComplete===true&&found.truncated===false)selected=matches.orders[0].id;
        else{
          const output=buyerOrderChoiceReply({mode:MODE,question:'修改这笔订单的收货信息',accountId,discovery:found});
          delete output.buyerOrderSelection;
          return {...output,orderAddress:{writeEnabled:false},clarification:{kind:'order-address',stage:'order',question:'修改这笔订单的收货信息'},orderAddressSelection:{accountId,orders:options,checkedAt:found.checkedAt,lookbackDays:found.lookbackDays,searchComplete:found.searchComplete===true,truncated:found.truncated!==false,conversationId,buyerScopeHash:scopeKey(buyer)}};
        }
      }
      const result=await logistics.lookupForBuyer(conversationId,{orderId:selected});guard();
      if(result?.accountId!==accountId||result.order?.id!==selected||!fresh(result.checkedAt,clock())||!Array.isArray(result.packages))throw Object.assign(new Error('Unverified order result'),{status:409});
      const decision=guidance(result);
      return {...base(),...decision,answerScope:'knowledge',...(decision.action==='handoff'?{handoffCategory:'after-sales'}:{}),reason:'已核实当前买家订单及可用物流记录，仅提供改址指引，未修改收货信息。',orderAddress:{accountId,orderId:selected,conversationId,buyerScopeHash:scopeKey(buyer),checkedAt:result.checkedAt,state:decision.state,writeEnabled:false},sources:[{id:'order-address:'+accountId+':'+selected,source:'wechat-order-logistics',title:'订单改址条件核实',body:decision.reply,accountId,orderId:selected,checkedAt:result.checkedAt}]};
    }catch(error){
      if([400,401,403,404,409].includes(error?.status))return ask('订单归属或最新状态暂未核实，请提供对应订单卡片。');
      return {...base(),action:'handoff',handoffCategory:'after-sales',answerScope:'general',reply:'刚才暂时没能查实这笔订单的最新状态，需要人工核实后再确认能否改址，目前没有修改收货信息。',reason:'订单查询暂不可用，未猜测地址或物流状态。',orderAddress:{accountId,orderId:selected,unavailable:true,writeEnabled:false},sources:[]};
    }
  }};
}
