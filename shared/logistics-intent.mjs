import {afterSalesMoneyOrWrongGoods} from './after-sales-intent.mjs';
import {prospectiveDispatchContext,isPurchasedOrderStockQuestion,isDispatchTimingSupplement} from './product-stock-context.mjs';
import {shoppingTask,maskHistoricalWearDamage} from './shopping-task.mjs';
import {pendingBuyerOrderSelection} from './buyer-order-selection.mjs';

const normalize=value=>String(value||'').normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]/gu,'');
const metadata=message=>{try{return typeof message?.meta==='string'?JSON.parse(message.meta):message?.meta||{};}catch{return {};}};
const shipping=/物流|快递|快遞|包裹|订单|訂單|下单|下單|发货|發貨|到货|到貨|签收|簽收|派送|运单|運單|运输|運輸|配送|揽收|攬收|单号|單號|tracking|shipment|delivery|courier|parcel|package|order|dispatch/;
const readQuery=/查|查询|查詢|到哪|在哪|哪里|哪裡|哪儿|哪兒|进度|進度|情况|情況|状态|狀態|轨迹|軌跡|什么时候|什麼時候|何时|何時|多久|好久|几天|幾天|几号|幾號|早[点點些上]|早一[点點]|尽早|盡早|提前|上午|下午|为什么|為什麼|怎么|怎麼|是否|了吗|了嗎|了没|了沒|有没|有沒|收到没|收到沒|发没发|發沒發|发了吗|發了嗎|where|when|track|status|hasit|haveyou/;
const notReceived=/(?:还没|還沒|没有|沒有|没|沒|未|一直不|怎么还不|怎麼還不).{0,6}(?:收到|收货|收貨|到货|到貨|送到|拿到)|not(?:yet)?(?:arrived|received|delivered)|haventreceived|hasntarrived/;
const notDispatched=/(?:还没|還沒|没有|沒有|没|沒|未|一直不|怎么还不|怎麼還不).{0,6}(?:发货|發貨|揽收|攬收)|(?:发货|發貨).{0,5}(?:没|沒|未)|not(?:yet)?(?:shipped|dispatched)|hasntshipped/;
const delayed=/不动|不動|没动|沒動|停滞|停滯|延误|延誤|延迟|延遲|异常|異常|一直不更新|迟迟|遲遲|这么慢|這麼慢|太慢|好几天|好幾天|没到|沒到|没有到|沒有到|未到|未送达|未送達|delayed|delay|stuck|late|exception/;
const lost=/丢了|丟了|丢失|丟失|遗失|遺失|找不到|lost|missingpackage|missingparcel/;
const otherBusiness=/尺码|尺碼|选码|選碼|穿多大|胸围|胸圍|腰围|腰圍|面料|材质|材質|怎么洗|怎麼洗|搭配|穿搭|颜色|顏色|价格|價格|多少钱|多少錢|库存|庫存|有货|有貨/;
const distinctProductBusiness=/尺码|尺碼|选码|選碼|穿多大|胸围|胸圍|腰围|腰圍|面料|材质|材質|怎么洗|怎麼洗|搭配|穿搭|颜色|顏色|价格|價格|多少钱|多少錢/;
const ownedOrderQuery=value=>/^(?:(?:请|請|请问|請問|麻烦|麻煩|帮我|幫我|替我|你好|您好))*(?:查(?:一下|下|查|询|詢)?|看(?:一下|下|看)?|核实(?:一下|下)?|核實(?:一下|下)?)(?:我(?:的|买的|買的|下的))?(?:订单|訂單|这(?:笔|一)?单|這(?:筆|一)?單|那(?:笔|一)?单)(?:信息|资讯|資訊|情况|情況|状态|狀態|呢|啊|吗|嗎|吧)*$/u.test(value)
  ||/^(?:我的(?:订单|訂單)|我(?:买|買|下|拍)(?:的|了|过的|過的)?(?:那|这|這)(?:一)?(?:单|單))(?:呢|啊|怎么样|怎麼樣|什么情况|什麼情況)?$/u.test(value);

function humanRequest(text){
  const value=text.replace(/(?:不需要|无需|不用|不要|别)(?:再|给我|帮我)?(?:转接?|找|叫|联系)?(?:人工客服|真人客服|人工|真人)/g,'');
  return /^(?:人工客服|真人客服|人工|真人)$|转(?:接)?(?:个|一位)?人工|找(?:一下|个|一位|你们的)?(?:人工|真人)|(?:叫|换|联系|要|来|让|请|给我)(?:个|一位|一下)?(?:人工|真人)|(?:人工客服|真人客服).{0,3}(?:过来|出来|接待|回复)|找你们老板|(?:human|live|real)(?:agent|support|person|customer)|talkto(?:a)?person|speakto(?:a)?human/.test(value);
}
function hardIntent(text,history=[],options={}){
  const task=shoppingTask(text,history,options);
  if(task.ignoreWearDamage)text=maskHistoricalWearDamage(text);
  if(/发票|發票|开票|開票|票据|票據|抬头|抬頭|税号|稅號|增值税|增值稅|电子票|電子票|专票|專票|普票|报销|報銷|invoice|factura|facture|rechnung|fattura|fatura|請求書|領収書|영수증|세금계산서|сч[её]тфактур|فاتورة|(?:开|開).{0,8}(?:张|張|电子|電子|普通|增值税|增值稅)?票/.test(text))return {handoffCategory:'invoice',reason:'invoice'};
  const moneyOrGoods=afterSalesMoneyOrWrongGoods(text);
  if(moneyOrGoods.related)return {handoffCategory:'after-sales',reason:moneyOrGoods.requiresHumanOperation?'after-sales-operation':'after-sales'};
  if(/(?:我要|我想要|我想)(?:(?:先|现在|現在|直接|立刻|马上|馬上|申请|申請|办理|辦理)){0,3}(?:退款|退货|退貨|退钱|退錢|换货|換貨|补发|補發)(?!政策|规则|規則|流程|条件|條件|要求|运费|運費)|(?:帮我|幫我|替我|给我|給我|麻烦|麻煩|请你|請你).{0,8}(?:退款|退货|退貨|退钱|退錢|换货|換貨|补发|補發)|(?:同意|批准|执行|執行).{0,6}(?:退款|退货|退貨|换货|換貨)|(?:我要|我想|帮我|幫我).{0,8}换(?:一件|个|件|款|码)|cancel(?:my|the|this|that)?(?:order|shipment)|(?:please|canyou|couldyou).{0,16}cancel|moneyback|replacemy|resend/.test(text))return {handoffCategory:'after-sales',reason:'after-sales-operation'};
  if(/退款|退货|退貨|退钱|退錢|退换|退換|换货|換貨|换码|換碼|补发|補發|补寄|補寄|赔偿|賠償|赔付|賠付|补偿|補償|理赔|理賠|维修|維修|保修|少发|少發|漏发|漏發|错发|錯發|发错|發錯|缺件|少件|破损|破損|假货|假貨|过敏|過敏|质量问题|品質問題|售后|售後|refund|exchange|aftersales|damaged|wrongitem|missingitem|reembolso|rembourse|返品|返金|交換|환불|반품|교환/.test(text)
    ||/(?:want|need|please|can|could|would|howto).{0,16}return|return(?:an?item|myorder|this|these|it)/.test(text)
    ||/(?:还|還)?(?:能|可以|能不能|可不可以|能否|可否)(?:退|换|換)(?:吗|嗎|么|呢|不|一下|货|貨)|(?:七天|7天|七日|7日)无理由/.test(text)
    ||/(?:收到|买的|買的|洗了|穿了|衣服|裤子|褲子|裙子).{0,14}(?:破了|坏了|壞了|起球了|缩水了|縮水了|掉色了|开线了|開線了|有污渍|有污漬)|(?:买了|買了|收到).{0,10}(?:太大|太小|不合适|不合適)|(?:拉链|拉鏈|扣子).{0,6}(?:坏|壞|掉了)|(?:袖口|领口|領口|下摆|下擺|衣服|裤子|褲子|裙子|针脚|針腳|车线|車線).{0,10}(?:爆线|爆線|裂开|裂開|开裂|開裂|脱线|脫線|有洞)/.test(text))return {handoffCategory:'after-sales',reason:'after-sales'};
  if(/备注|備註|改.{0,8}(?:地址|收件人|收货人|手机号)|修改.{0,8}(?:订单|訂單)|取消.{0,6}(?:订单|訂單)|(?:订单|訂單).{0,6}取消|拦截|攔截|改派|转寄|轉寄|催发货|催發貨|(?:改|换|換).{0,8}(?:码数|碼數|尺码|尺碼|码|碼|款式|款号|款號|颜色|顏色)|change.{0,12}(?:address|size|style|order)|order.{0,8}notes|住所.{0,6}変更|サイズ.{0,6}変更/.test(text)
    ||/(?:xs|s|m|l|\d?xl|均码|均碼).{0,3}(?:改|换|換).{0,3}(?:成|为|為)?(?:xs|s|m|l|\d?xl|均码|均碼)|(?:把|将|將).{0,12}(?:改|换|換)(?:成|为|為)|(?:帮我|幫我|给我|給我|麻烦|麻煩).{0,4}(?:改|换|換)(?:成|为|為).{0,16}(?:色|码|碼)/.test(text))return {handoffCategory:'after-sales',reason:'order-operation'};
  if(task.actualStoreProblem)return {handoffCategory:'after-sales',reason:'after-sales'};
  if(humanRequest(text))return {handoffCategory:'manual',reason:'manual'};
  if(shipping.test(text)&&(/(?:通知|联系|聯繫|联络|聯絡|催促|催一下|催一催|催单|催單|催快递|催快遞|加急|投诉|投訴|索赔|索賠)|催.{0,5}(?:物流|快递|快遞|发货|發貨|配送|派送)|(?:帮我|幫我|麻烦|麻煩).{0,4}催|(?:快递|快遞|包裹).{0,12}(?:放楼下|放樓下|放门口|放門口)|(?:帮我|幫我|麻烦|麻煩|替我).{0,8}(?:处理|處理|办理|辦理)/.test(text)
    ||/(?:contact|notify|call|expedite|complain).{0,15}(?:courier|carrier|delivery|shipping)|(?:please|canyou|couldyou).{0,10}(?:chase|hurry)/.test(text)))return {handoffCategory:'after-sales',reason:'logistics-operation'};
  return null;
}
function querySignal(text){
  return ownedOrderQuery(text)||notReceived.test(text)||notDispatched.test(text)||purchasedAgeInquiry(text)||shipping.test(text)&&(readQuery.test(text)||delayed.test(text)||lost.test(text)||/^(?:物流|快递|快遞|订单物流|訂單物流|物流信息|物流資訊|发货情况|發貨情況|查件|tracking)$/.test(text));
}
function purchasedAgeInquiry(text){
  return isPurchasedOrderStockQuestion(text)&&/(?:[0-9一二三四五六七八九十]+月|[0-9]{1,2}[./][0-9]{1,2}[号日]?|上个月|上個月|上周|上週).{0,10}(?:下.{0,3}[单單]|[买買]|付款)|(?:下.{0,3}[单單]|付款|支付).{0,8}(?:天|日|周|週|星期|个月|個月)/u.test(text);
}
function activeBuyers(history){
  let active=[];
  for(const message of history.slice(-64)){
    if(message?.role==='buyer'){active.push(message);continue;}
    if(message?.role==='human'||message?.role==='system'){active=[];continue;}
    if(message?.role!=='assistant')continue;
    const meta=metadata(message);
    if(meta.endsPreviousTopic||meta.ordinaryConversation?.endsPreviousTopic||meta.ordinaryConversation?.resetsOrderContext){active=[];continue;}
    if(meta.action==='clarify')continue;
    const text=normalize(active.slice(-12).map(item=>item.body||'').join('\n'));
    // An old erroneous logistics wait is not the completion of its inquiry.
    if(meta.action==='handoff'&&meta.handoffCategory!=='invoice'&&querySignal(text)&&!hardIntent(text))continue;
    active=[];
  }
  return active.slice(-12);
}
function pendingTimingQuestion(current,history){
  if(!isDispatchTimingSupplement(current))return null;
  const last=history.findLast(message=>['assistant','human','system'].includes(message?.role)),meta=metadata(last);
  if(last?.role!=='assistant'||meta.mode!=='ai-logistics')return null;
  if(meta.action==='clarify'&&meta.clarification?.kind==='logistics'&&typeof meta.clarification.question==='string')return meta.clarification.question;
  if(typeof meta.logistics?.accountId==='string'&&typeof meta.logistics?.orderId==='string'&&/^\d{10,32}$/u.test(meta.logistics.orderId))return '这笔订单什么时候发货？';
  return null;
}
export const isOrderStockChallenge=value=>/(?:直播|主播).{0,18}(?:说|講|讲|說).{0,12}(?:现货|現貨|有货|有貨)|(?:不是|明明).{0,15}(?:现货|現貨|有货|有貨)|(?:咋|怎么|怎麼).{0,10}(?:预售|預售|没货|沒貨)/u.test(String(value||''));
export function parseOrderProductOrdinal(value){
  const match=/^第([0-9]{1,3}|[零〇一二三四五六七八九十百两]{1,8})(?:件|款)(?:商品)?(?:呢|啊|吧)?$/u.exec(String(value||'').normalize('NFKC').replace(/[\s\p{P}\p{S}]/gu,''));
  if(!match)return null;if(/^\d+$/.test(match[1]))return Number(match[1]);
  const digits={零:0,〇:0,一:1,二:2,两:2,三:3,四:4,五:5,六:6,七:7,八:8,九:9},number=match[1];
  if(number.length===1&&Object.hasOwn(digits,number))return digits[number];
  if(!/^(?:十[一二三四五六七八九]?|[一二三四五六七八九两]十[一二三四五六七八九]?|[一二三四五六七八九两]百(?:零[一二三四五六七八九]|[一二三四五六七八九两]十[一二三四五六七八九]?)?)$/u.test(number))return null;
  let result=0,current=0;for(const char of number){if(Object.hasOwn(digits,char))current=digits[char];else{result+=(current||1)*(char==='百'?100:10);current=0;}}return result+current;
}
export function orderLogisticsProductSelection(question,history=[],{accountId,currentMessages=[]}={}){
  const ordinal=parseOrderProductOrdinal(question);if(ordinal===null)return null;
  if(currentMessages.some(message=>metadata(message).productCard||metadata(message).orderCard||metadata(message).msgType&&metadata(message).msgType!=='text'))return null;
  const currentIds=new Set(currentMessages.map(message=>message?.id).filter(Boolean)),prior=history.filter(message=>!currentIds.has(message?.id));
  const lastIndex=prior.findLastIndex(message=>['assistant','human','system'].includes(message?.role)),last=prior[lastIndex],meta=metadata(last),clarification=meta.clarification,scope=meta.orderDispatch,logistics=meta.logistics;
  if(last?.role!=='assistant'||meta.mode!=='ai-logistics'||meta.action!=='clarify'||meta.handoffBlocking||clarification?.kind!=='logistics'||clarification.stage!=='product'
    ||scope?.verified!==true||typeof scope.accountId!=='string'||!scope.accountId||accountId&&scope.accountId!==accountId||scope.accountId!==logistics?.accountId
    ||typeof scope.orderId!=='string'||!/^\d{10,32}$/.test(scope.orderId)||scope.orderId!==logistics.orderId||scope.orderId!==clarification.orderId||typeof clarification.question!=='string')return null;
  if(prior.slice(lastIndex+1).some(message=>message?.role==='buyer'&&(metadata(message).productCard||metadata(message).orderCard||String(message.body||'').trim()!==String(question).trim())))return null;
  return {index:ordinal-1,ordinal,accountId:scope.accountId,orderId:scope.orderId,question:clarification.question};
}
function pendingDispatchChallenge(current,history){
  if(!isOrderStockChallenge(current))return null;
  let pending=null;
  for(const message of history.slice(-24)){
    const meta=metadata(message),body=String(message?.body||''),plain=normalize(body);
    if(['human','system'].includes(message?.role)||meta.endsPreviousTopic||meta.ordinaryConversation?.endsPreviousTopic||meta.ordinaryConversation?.resetsOrderContext){pending=null;continue;}
    if(message?.role==='assistant'){
      if(meta.handoffCategory==='invoice'||meta.trainingRuleId){pending=null;continue;}
      const original=meta.clarification?.question;
      if(meta.clarification?.kind==='logistics'&&typeof original==='string'&&notDispatched.test(normalize(original)))pending=original;
      continue;
    }
    if(message?.role!=='buyer')continue;
    if(hardIntent(plain)||meta.msgType==='product_share'||meta.productCard&&!meta.orderCard){pending=null;continue;}
    if(notDispatched.test(plain)){pending=body;continue;}
    if(meta.msgType==='order_share'||meta.orderCard||/^\d{10,32}$/.test(plain))continue;
    if(pending&&/现货|現貨|预售|預售|直播|主播|库存|庫存|^(?:这单|就是这单|发了|发你了|不是发你了吗|上面|刚才发了)$/u.test(plain))continue;
    pending=null;
  }
  if(pending)return pending;
  // A staff handoff can retain an order as a candidate for a fresh ownership
  // lookup. Staff stock comments never become warehouse or fulfilment facts.
  for(let index=history.length-1;index>=Math.max(0,history.length-24);index--){
    const message=history[index],meta=metadata(message),body=String(message?.body||'');
    if(message?.role==='system'){if(/交回\s*AI/iu.test(body))continue;break;}
    if(message?.role==='human'){if(hardIntent(normalize(body)))break;continue;}
    if(meta.endsPreviousTopic||meta.ordinaryConversation?.endsPreviousTopic||meta.ordinaryConversation?.resetsOrderContext||meta.trainingRuleId)break;
    if(message?.role==='buyer'){
      if(meta.msgType==='order_share'&&meta.remote===true&&typeof meta.orderCard?.id==='string'&&/^\d{10,32}$/.test(meta.orderCard.id))return '这笔订单为什么尚未发货？';
      if(meta.msgType==='product_share'||meta.productCard&&!meta.orderCard||hardIntent(normalize(body)))break;
      if(!/物流|快递|发货|發貨|现货|現貨|库存|庫存|直播|主播|订单|訂單|下单|付款|买了|買了|这单|這單|发了|发你了|上面|刚才/u.test(body))break;
    }
  }
  return null;
}

/** Read-only intent hints. Order IDs still require server-side buyer ownership checks. */
export function classifyLogisticsIntent(text,history=[],{currentMessages=[]}={}){
  const current=String(text||''),currentText=normalize(current);
  const orderSelection=pendingBuyerOrderSelection(current,history,{currentMessages,mode:'ai-logistics'});
  const currentHard=hardIntent(currentText,history,{currentMessages});
  if(!currentHard&&!shipping.test(currentText)&&shoppingTask(current,history,{currentMessages}).kind==='new-shopping')return {kind:'none',queryType:null,requiresHuman:false,handoffCategory:null,reason:'new-shopping-task',question:current,orderCardIds:[]};
  if(!currentHard&&!orderSelection&&!(Array.isArray(currentMessages)?currentMessages:[]).some(message=>message?.role==='buyer'&&metadata(message).msgType==='order_share')){
    const prospective=prospectiveDispatchContext(current,history,{currentMessages});
    if(prospective)return {kind:'none',queryType:null,requiresHuman:false,handoffCategory:null,reason:'prospective-dispatch',question:prospective.question,orderCardIds:[]};
  }
  const active=otherBusiness.test(currentText)&&!shipping.test(currentText)?[]:activeBuyers(Array.isArray(history)?history:[]);
  const challenge=pendingDispatchChallenge(current,Array.isArray(history)?history:[]),productSelection=orderLogisticsProductSelection(current,Array.isArray(history)?history:[],{currentMessages}),timing=pendingTimingQuestion(current,Array.isArray(history)?history:[]);
  const question=[...active.map(message=>message.body||''),...(challenge?[challenge]:[]),...(productSelection?[productSelection.question]:[]),...(timing?[timing]:[]),...(orderSelection?[orderSelection.question]:[]),current].filter(Boolean).join('\n').slice(-12000),value=normalize(question);
  const cards=[...(Array.isArray(history)?history:[]),...(Array.isArray(currentMessages)?currentMessages:[])].filter(message=>message?.role==='buyer'&&metadata(message).msgType==='order_share');
  const orderCardIds=[...new Set(cards.slice(-16).reverse().map(message=>metadata(message).orderCard?.id).filter(id=>typeof id==='string'&&/^\d{1,40}$/.test(id)))].slice(0,4);
  const hard=hardIntent(orderCardIds.length?value+'订单':value,history,{currentMessages});
  if(hard)return {kind:'human',queryType:null,requiresHuman:true,...hard,question,orderCardIds};
  const dispatchStockCheck=(notDispatched.test(currentText)||challenge&&notDispatched.test(value))&&!distinctProductBusiness.test(currentText);
  if(otherBusiness.test(currentText)&&!dispatchStockCheck)return {kind:'none',queryType:null,requiresHuman:false,handoffCategory:null,reason:shipping.test(currentText)?'mixed-business':'other-business',question,orderCardIds};
  const actual=isPurchasedOrderStockQuestion(value)||/我的(?:订单|訂單|快递|快遞|包裹)|我这(?:单|筆|笔)|这(?:一)?(?:单|笔订单)|這(?:一)?(?:單|筆訂單)|我(?:刚|剛|已经|已經|已).{0,4}(?:下单|下單|付款|买|買)|已(?:经|經)?(?:下单|下單|付款|支付)|付了款|下单.{0,12}了|下單.{0,12}了|my(?:order|package|parcel)|already(?:paid|ordered)/.test(value);
  const actualProblem=notReceived.test(currentText)||notDispatched.test(currentText)||shipping.test(currentText)&&(delayed.test(currentText)||lost.test(currentText));
  const generic=/一般|通常|正常情况下|正常情況下|默认|默認|还没买|還沒買|还未下单|還未下單|下单前|下單前|(?:现在|現在|今天|明天|如果|假如|要是|准备|準備|打算|想).{0,5}(?:下单|下單)|下单的话|下單的話/.test(currentText);
  const ambiguous=/^(?:(?:请问|請問|亲|親|你好|你们|你們|这款|這款|这件|這件|现在|現在|目前))*(?:什么时候|什麼時候|何时|何時|多久|几天|幾天).{0,5}(?:发货|發貨|到|送到)|^(?:快递|快遞|物流)(?:时效|時效)$/.test(currentText);
  if(generic&&!actual&&!actualProblem||ambiguous&&!actual&&!actualProblem&&!orderCardIds.length)return {kind:'none',queryType:null,requiresHuman:false,handoffCategory:null,reason:'shop-policy',question,orderCardIds};
  if(!querySignal(orderCardIds.length?value+'订单':value))return {kind:'none',queryType:null,requiresHuman:false,handoffCategory:null,question,orderCardIds};
  const signed=/签收|簽收|signed|delivered/.test(value)&&notReceived.test(value);
  const queryType=signed?'signed-not-received':notDispatched.test(value)||purchasedAgeInquiry(value)||/(?:发货|發貨|发出|發出|寄出)/u.test(value)&&readQuery.test(value)?'dispatch':lost.test(value)?'missing':delayed.test(value)?'delay':'tracking';
  return {kind:'query',queryType,requiresHuman:false,handoffCategory:null,question,orderCardIds};
}
export const logisticsInquiry=(text,history=[],options={})=>classifyLogisticsIntent(text,history,options).kind==='query';
export const isLogisticsInquiry=logisticsInquiry;
