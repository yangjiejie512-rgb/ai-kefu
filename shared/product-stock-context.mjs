// A stock prompt can be answered with only a color or size. Recognizing this
// shape restores conversational context; it never authorizes an order change.
import {shoppingTaskRisk} from './shopping-task.mjs';
const metadata=message=>{try{return typeof message?.meta==='string'?JSON.parse(message.meta):message?.meta||{};}catch{return {};}};
const normalized=value=>typeof value==='string'?value.normalize('NFKC'):'';
const negatedPurchase=/(?:我|本人|我们|我們)?(?:还|還|尚|并|並|暂时|暫時|其实|其實|现在|現在|根本|从来|從來)*(?:没有|沒有|没|沒|未|不曾|尚未)(?:有)?(?:下(?:过|過|了|的)?[单單]|拍(?:下|过|過)?|[买買](?:过|過|了)?|付款|支付|付(?:过|過|了)?[钱錢款])/gu;
function purchaseAssertions(value){return normalized(value).replace(negatedPurchase,'未购意向').replace(/(?:如果|假如|要是|若|准备|準備|打算|计划|計劃|想要?)[^，。！？?！;\n]{0,8}?(?:下(?:了|的)?[单單]|拍下|付款|支付|[买買])(?:了|后|後|以后|以後|的话|的話)?/gu,'计划选款');}
export function isPurchasedOrderStockQuestion(value){
  if(typeof value!=='string')return false;
  // “想买的这款” describes purchase intent. Remove only that phrase; an
  // independent 已下单/订单 marker in the same question must still win.
  const text=purchaseAssertions(value).replace(/下(?:的|过的|過的)[单單]/gu,'下单了').replace(/(?:想(?:要)?|准备(?:要)?|準備(?:要)?|打算|计划|計劃)[买買]的/g,'计划购买款式');
  return /订单|訂單|已(?:经|經)?(?:下[了]?[单單]|付款|付(?:了)?[款钱錢]|支付|拍下|[买買])|下了[单單]|付了[款钱錢]|(?:下[单單]|拍下|付款|付[钱錢]|支付|[买買])(?:了|的|完)|(?:我|昨天|前天|上周|上个月|之前|刚才|刚刚|剛才|剛剛|[0-9一二三四五六七八九十]+月(?:份)?|[0-9]{1,2}[./][0-9]{1,2}[号日]?).{0,8}下(?:的|过的|過的|了的)[单單]|(?:下[单單]|付款|支付).{0,6}(?:[0-9一二三四五六七八九十两兩]+|一个多|一個多)(?:天|日|周|週|星期|月).{0,4}(?:了|啦|喽|囉)|(?:昨天|前天|上周|之前|刚才|刚刚|剛才|剛剛).{0,8}(?:下[单單]|拍|[买買]|付款|支付|付[钱錢])|我的.{0,6}(?:[单單]|快递|快遞)|催[发發]|还没[发發]|還沒[發发]|(?:咋|怎么|怎麼|为什么|為什麼)(?:还|還|一直)?(?:没有|沒有|没|沒|不)[发發](?:货|貨)|\b(?:my order|order number|already (?:ordered|bought|paid)|have (?:ordered|bought|paid)|placed (?:an? |the )?order|ordered (?:yesterday|today)|bought (?:yesterday|today))\b/iu.test(text);
}
export function isDispatchTimingSupplement(value){
  const text=normalized(value).replace(/[\s，,。！？!?]/gu,'');
  if(!text||text.length>180||stockBusinessBoundary(text))return false;
  return /^(?:好久|这么久|這麼久|那么久|那麼久|太久|很久|这么慢|這麼慢)(?:了|啦|哦|啊|呀|呢|噢)?$/u.test(text)
    ||/^(?:都|已经|已經|快|才|都快)?(?:[0-9一二三四五六七八九十百两兩]+|一个多|一個多)(?:天|日|周|週|星期|个月|個月)(?:多|左右)?(?:了|啦|了啊|啦啊|哦|啊|呀|呢)?$/u.test(text)
    ||/^(?:(?:页面|頁面|链接|連結|截图|截圖|上面|这里|這裡|这边|這邊|现在|現在)?(?:显示|顯示|写着|寫著|标注|標註|说是|說是))?(?:预计|預計)?(?:\d{4}年)?\d{1,2}月\d{1,2}[号日](?:左右|之前|以后|以後|才)?(?:发货|發貨|发出|發出|寄出)(?:呢|啊|哦|噢)?$/u.test(text);
}

export function isNotPurchasedOrderCorrection(value){
  const text=normalized(value);negatedPurchase.lastIndex=0;
  const negated=negatedPurchase.test(text);negatedPurchase.lastIndex=0;
  return negated&&!isPurchasedOrderStockQuestion(text);
}

function typedReferences(value){
  const text=normalized(value).replace(/https?:\/\/\S+/giu,' '),found=new Set();
  if(/^\s*\d{5,15}\s*$/u.test(text))found.add(text.trim());
  for(const match of text.matchAll(/(?:款[号號]|货[号號]|貨號)\s*(?:是\s*)?[:：=#]?\s*([a-z0-9][a-z0-9_-]{0,59})(?![\w-])/giu))found.add(match[1].toUpperCase());
  for(const match of text.matchAll(/(?:我)?(?:说的(?:是)?|說的(?:是)?|说过的|說過的|告诉你的|告訴你的)\s*[:：]?\s*(\d{5,15})(?!\d)/gu))found.add(match[1]);
  for(const match of text.matchAll(/(?<![\w-])([a-z0-9][a-z0-9_-]{0,59})\s*(?:这(?:一|个)?款|這(?:一|個)?款|那(?:一|个)?款|这件|這件|款(?![号號]))/giu))if(!/^\d{16,}$/u.test(match[1]))found.add(match[1].toUpperCase());
  return [...found];
}
const stockBusinessBoundary=value=>/退款|退货|退貨|退钱|退錢|换货|換貨|补发|補發|赔偿|賠償|发票|發票|开票|開票|人工|真人|修改.{0,8}(?:地址|订单)|改.{0,6}(?:地址|收件人|收货人|尺码|颜色)|取消.{0,5}(?:订单|訂單)|签收|簽收|快递到哪|物流轨迹|物流軌跡|\b(?:refund|return|exchange|invoice|human|cancel)\b/iu.test(value);
export const isStockContextBoundary=value=>stockBusinessBoundary(normalized(value))||isPurchasedOrderStockQuestion(value);
/** Questions about this item's published options, not requests for other goods. */
export function isStockOptionsQuestion(value){
  const text=normalized(value).replace(/\s+/gu,'');
  if(!text||text.length>180||stockBusinessBoundary(text)||isPurchasedOrderStockQuestion(text))return false;
  const ask='(?:什么|什麼|啥|哪些|哪几种|哪幾種|几种|幾種)',field='(?:颜色|顏色|色号|色號|尺码|尺碼|码数|碼數)';
  const question=new RegExp('(?:有)?'+ask+field+'|'+field+'(?:有|是)?'+ask,'gu');
  if(!question.test(text))return false;
  // Only a request for published options belongs here. Height/weight and
  // “穿什么尺码”, another garment, styling, prices and recommendation verbs
  // leave substantive text behind and must continue through their own routes.
  const rest=text.replace(question,'')
    .replace(/(?:尺码|尺碼)?(?:[2-9]?XL|X{1,4}L|XS|S|M|L|均码|均碼|[1-9][0-9]{0,2}(?:码|碼|号|號))(?:码|碼|号|號)?/giu,'')
    .replace(/(?:这个商品|這個商品|这款|這款|这件|這件|这条|這條|这个|這個|那款|那件|本款|该款|該款|它|还有|還有|现在|現在|请问|請問|您好|你好|麻烦|麻煩|帮我|幫我|给我|給我|看看|看一下|看下|选项|選項|可以选|能选|可选|可選|选择|選擇|我想要|我要|想要|我|的|还|還|有|都|和|及|与|與|选|選|呢|吗|嗎|啊|呀|哦|吧)/gu,'')
    .replace(/[\p{P}\p{S}]/gu,'');
  return !rest||isStockSpecificationReply(rest);
}
/** Includes colloquial timing fragments; short fragments require stock context. */
export function isStockRestockQuestion(value){
  const text=normalized(value).replace(/[\s，,。！？!?]/gu,'');
  if(!text||text.length>180||stockBusinessBoundary(text)||isPurchasedOrderStockQuestion(text))return false;
  return /(?:什么时候|什麼時候|啥时候|啥時候|撒时候|何时|何時|几时|幾時|多久|哪天|几天|幾天).{0,12}(?:补货|補貨|到货|到貨|来货|來貨|有货|有貨|有现货|有現貨)/u.test(text)
    ||/^(?:(?:那|这款|這款|这个|這個|这件|這件|它|大概|预计|預計|要|还要|還要|得))*(?:什么时候|什麼時候|啥时候|啥時候|撒时候|何时|何時|几时|幾時|多久|哪天|几天|幾天)(?:才|能|会|會)?(?:有|到|来|來|补|補)(?:呢|啊|呀|吗|嗎|哦)?$/u.test(text)
    ||/(?:补货|補貨|到货|到貨|来货|來貨)(?:时间|時間|日期)|(?:补货|補貨|到货|到貨).{0,8}(?:什么时候|什麼時候|啥时候|撒时候|多久|哪天|几天|幾天)/u.test(text);
}

/** A current SKU conversation can answer short followups without borrowing an
 * order, an old product, or an assistant's unverified recommendation. Keep the
 * current text intact so a later specification replaces an earlier one. */
export function stockFollowupContext(question,history=[],{currentMessages=[],accountId,nativeProductId}={}){
  const text=normalized(question);
  if(!text.trim()||text.length>6000||isStockContextBoundary(text))return null;
  if(currentMessages.some(message=>{const m=metadata(message);return message?.role==='buyer'&&(m.msgType&&m.msgType!=='text'||m.productCard||m.orderCard||m.productMatch);} ))return null;
  const options=isStockOptionsQuestion(text),restock=isStockRestockQuestion(text),selector=isStockSpecificationReply(text);
  if(!options&&!restock&&!selector)return null;
  const ids=new Set(currentMessages.map(message=>message?.id).filter(Boolean));
  const prior=(Array.isArray(history)?history:[]).filter(message=>!ids.has(message?.id)).slice(-48);
  const index=prior.findLastIndex(message=>message?.role!=='buyer'),last=prior[index],meta=metadata(last);
  if(last?.role!=='assistant'||meta.handoffBlocking||meta.action==='handoff'||meta.trainingRuleId||meta.endsPreviousTopic||meta.ordinaryConversation?.endsPreviousTopic||meta.ordinaryConversation?.resetsOrderContext
    ||!(meta.clarification?.kind==='product-stock'||meta.mode==='product-stock'&&meta.productStock?.selectionContext))return null;
  const scope=meta.productStock?.selectionContext||meta.clarification;
  if(accountId&&scope?.accountId!==accountId||nativeProductId&&scope?.nativeProductId!==nativeProductId)return null;
  if(meta.clarification?.accountId&&scope?.accountId&&meta.clarification.accountId!==scope.accountId||meta.clarification?.nativeProductId&&scope?.nativeProductId&&meta.clarification.nativeProductId!==scope.nativeProductId)return null;
  if(!prior.slice(index+1).every(message=>{const m=metadata(message),body=normalized(message?.body||'');return message?.role==='buyer'&&(!m.msgType||m.msgType==='text')&&!m.productCard&&!m.orderCard&&!m.productMatch&&!isStockContextBoundary(body)&&!/(?:https?:\/\/|www\.)/iu.test(body)&&(isStockSpecificationReply(body)||isStockOptionsQuestion(body)||isStockRestockQuestion(body));}))return null;
  return {question:text,inquiry:options?'options':restock?'dispatch':meta.productStock?.inquiry||meta.clarification?.inquiry||'stock',restock};
}
function dispatchSupplement(value){
  const text=normalized(value).trim(),compact=text.replace(/[\s\p{P}\p{S}]/gu,'');
  if(!text||text.length>160||stockBusinessBoundary(text))return false;
  if(isStockSpecificationReply(text))return true;
  if(isDispatchTimingSupplement(text))return true;
  if(/^(?:那|那么|那麼|这款|這款|这个|這個|它|大概|一般|通常|预计|預計|还要|還要|需要|要|得|等)*(?:多久|几天|幾天|多少天|多长时间|多長時間)(?:呢|啊|呀|吗|嗎|哦)?$/u.test(compact))return true;
  const references=typedReferences(text);
  if(references.length){
    let rest=text;for(const reference of references)rest=rest.replaceAll(reference,'');
    rest=rest.replace(/[\s\p{P}\p{S}]/gu,'');
    return !rest||/^(?:(?:不是|不都|我不是|我都|我已经|已经|刚才|前面|上面|之前|我刚才|我前面|我上面|我说的是|我说的|我說的是|我說的|和你|跟你|给你|跟您|给您|说过|说了|说了吗|说|告诉你|告诉您|款号|货号|就是|是|这款|这件|的|呢|啊|呀|吗|了))*$/u.test(rest);
  }
  return /^(?:(?:不是|我不是|我都|我已经|已经|刚才|前面|上面|之前)?(?:和你|跟你|给你|跟您|给您)?(?:说过|说了|说了吗|说|发过|发了|告诉你|告诉您)(?:了|过|了吗|吗|啊|呀|呢)?|这款|这件|就是这款|就是这件|你回答我|回答我|你说啊|那你说啊|告诉我|你告诉我|继续|嗯|好|好的)+$/u.test(compact);
}

function legacyDispatchAnswer(message,meta,pending){
  const body=normalized(message?.body||'');
  if(!pending||message?.role!=='assistant'||!body.trim()||body.length>2000||meta.action&&meta.action!=='answer')return false;
  if(meta.mode&&!['fixed','fixed-ai','fixed-answer','model','knowledge'].includes(meta.mode))return false;
  if(meta.productCard||meta.productCards||meta.orderCard||meta.productMatch||meta.imageProductReference||meta.handoffCategory)return false;
  if(stockBusinessBoundary(body)||isPurchasedOrderStockQuestion(body)||/(?:https?:\/\/|www\.)|推荐|推薦|推介|另一款|其他款|别的款|換一款|换一款/u.test(body))return false;
  // Preserve only the real buyer's unanswered timing intent. This answer's
  // stock claims, SKU choices and promised days are never copied as evidence.
  return /现货|現貨|预售|預售|库存|庫存|备货|備貨|发货|發貨|发出|發出/u.test(body);
}

/** Current-topic recovery only. The latest denial of an order replaces an old
 * purchase assertion; it never erases a new independent order or human task. */
export function prospectiveDispatchContext(question,history=[],{currentMessages=[]}={}){
  const current=normalized(question);
  if(!current.trim()||current.length>6000||stockBusinessBoundary(current)||isPurchasedOrderStockQuestion(current))return null;
  const direct=isProductDispatchQuestion(current),currentIds=new Set(currentMessages.map(message=>message?.id).filter(Boolean));
  let pending=null,references=[],corrected=false,purchasedContext=false,recentBuyerText=[];
  const prior=(Array.isArray(history)?history:[]).filter(message=>!currentIds.has(message?.id)).slice(-48);
  for(const message of prior){
    const meta=metadata(message),body=normalized(message?.body||'');
    const dispatchWait=message?.role==='assistant'&&meta.action==='handoff'&&!meta.trainingRuleId&&meta.handoffCategory!=='invoice'&&(pending||purchasedContext)
      &&!shoppingTaskRisk(recentBuyerText.join('\n')).protectedTask;
    if(dispatchWait)continue;
    if(['human','system'].includes(message?.role)||meta.handoffBlocking||meta.trainingRuleId||meta.endsPreviousTopic||meta.ordinaryConversation?.endsPreviousTopic||meta.ordinaryConversation?.resetsOrderContext){pending=null;references=[];corrected=false;purchasedContext=false;recentBuyerText=[];continue;}
    if(message?.role==='assistant'){
      const original=meta.clarification?.question;
      if(stockBusinessBoundary(original||'')||meta.handoffCategory&&meta.handoffCategory!=='manual'){pending=null;references=[];corrected=false;continue;}
      if(typeof original==='string'&&isProductDispatchQuestion(original)&&['product','product-stock'].includes(meta.clarification?.kind)){
        pending=original;corrected=corrected||isNotPurchasedOrderCorrection(original);if(corrected)purchasedContext=false;const next=typedReferences(original);if(next.length)references=next;continue;
      }
      if(meta.mode==='ai-logistics'&&meta.action==='clarify'||meta.action==='clarify'&&meta.clarification?.kind==='product')continue;
      if(meta.mode==='ai-logistics'&&typeof meta.logistics?.orderId==='string'&&/^\d{10,32}$/u.test(meta.logistics.orderId)){purchasedContext=true;pending=null;continue;}
      if(meta.mode==='product-stock'&&meta.productStock?.inquiry==='dispatch')continue;
      if(legacyDispatchAnswer(message,meta,pending))continue;
      pending=null;references=[];corrected=false;continue;
    }
    if(message?.role!=='buyer')continue;
    recentBuyerText=[...recentBuyerText,body].slice(-10);
    if(meta.msgType==='image'&&pending&&/^\[(?:买家|買家).{0,12}(?:图片|圖片)\]$/u.test(body.trim()))continue;
    if(meta.msgType&&meta.msgType!=='text'||meta.productCard||meta.orderCard||stockBusinessBoundary(body)){pending=null;references=[];corrected=false;purchasedContext=meta.msgType==='order_share'||!!meta.orderCard;continue;}
    const next=typedReferences(body);
    if(next.length)references=next;
    if(isProductDispatchQuestion(body)){pending=body;corrected=isNotPurchasedOrderCorrection(body);if(corrected)purchasedContext=false;continue;}
    if(isPurchasedOrderStockQuestion(body)){pending=null;corrected=false;purchasedContext=true;continue;}
    if(!dispatchSupplement(body)){pending=null;references=[];corrected=false;}
  }
  if(direct){
    const explicitlyProspective=isNotPurchasedOrderCorrection(current)||/(?:如果|假如|要是|下单前|下單前|(?:准备|準備|打算|计划|計劃|想).{0,8}(?:下[单單]|拍下|[买買])|(?:现在|現在|今天|明天).{0,5}(?:下[单單]|拍下|[买買]))/u.test(current);
    if(purchasedContext&&!corrected&&!explicitlyProspective)return null;
    pending=current;corrected=isNotPurchasedOrderCorrection(current)||corrected;
  }
  else if(!pending||!dispatchSupplement(current))return null;
  const next=typedReferences(current);if(next.length)references=next;
  const referenceText=references.map(value=>'款号：'+value).join('\n');
  const restored=[pending,referenceText,pending===current?'':current].filter(Boolean).join('\n');
  return restored.length<=6000?{question:restored,referenceText,references,inquiry:'dispatch',correctedNotPurchased:corrected}:null;
}

/** Prospective fulfilment question, never a query about an existing order. */
export function isProductDispatchQuestion(value){
  if(typeof value!=='string'||!value.trim()||value.length>6000||isPurchasedOrderStockQuestion(value)||/发票|發票|开票|開票|invoice/iu.test(value))return false;
  const text=value.normalize('NFKC');
  const presaleText=text.replace(/[\s\p{P}\p{S}]/gu,'');
  const presaleTiming=presaleText.length<=240&&!stockBusinessBoundary(presaleText)
    &&!/(?:开始|開始|开售|開售|上架|起售|结束|結束|截止|定金|尾款|付款|支付|价格|價格|面料|材质|材質|什么意思|什麼意思|啥意思|怎么理解|怎麼理解|收到|收货|收貨|送达|送達|到手|到货|到貨)/u.test(presaleText)
    &&/(?:预售|預售)(?:款|的)?(?:(?:时间|時間|时效|時效|周期|週期|日期|交期)(?:呢|吗|嗎|啊)?$|.{0,16}(?:什么时候|什麼時候|什么时间|什麼時間|何时|何時|哪天|多久|几天|幾天|多少天|多长时间|多長時間))/u.test(presaleText);
  if(presaleTiming)return true;
  return /[发發](?:货|貨|出)?|寄(?:出|走)?|出[库庫货貨]|\b(?:ship|dispatch)\b/iu.test(text)
    &&/什么(?:时候|时间)|什麼(?:時候|時間)|何时|何時|哪天|啥时候|啥時候|多久|好久|几天|幾天|最快|最早|(?:早[点點些]|早一[点點]|尽早|盡早|提前|早上|上午|下午|晚上|快一[点點]|快[点點]).{0,6}(?:[发發]|寄|出[库庫])|[发發](?:货|貨|出)?(?:时间|時間|时效|時效)|[发發](?:货|貨|出)?.{0,6}(?:快(?!递|遞)|早)|(?:今天|明天|当天|當天|当日|當日).{0,12}(?:[发發]|寄|出[库庫])|\b(?:when|how (?:soon|long)|earliest|fastest)\b/iu.test(text);
}

export function isStockSpecificationReply(value){
  if(typeof value!=='string'||!value.trim()||value.length>60)return false;
  if(/什么|什麼|甚麼|哪(?:种|種|个|個|一|些)|何种|何種|\b(?:what|which)\b/iu.test(value))return false;
  const plain=value.normalize('NFKC').toUpperCase().replace(/[\s\p{P}\p{S}]/gu,'');
  const color='(?:(?:浅|深|淡|亮|暗|荧光|奶|米|军|藏|宝|天|酒|砖|玫|藕|姜|墨|雾霾|豆沙|炭|孔雀|湖|牛油果|薄荷|草|南瓜|铁锈|樱花|裸|奶油)?(?:黑|白|灰|红|蓝|青|绿|黄|紫|粉|棕|咖|杏|驼|橙)|卡其|咖啡|燕麦|香槟|焦糖|巧克力|橄榄|米白|本白|花|杂|银|金)色?';
  const size='(?:[2-9]?XL|X{1,4}L|XS|S|M|L|均码|均碼|[1-9][0-9]{0,2}(?:码|碼|号|號))';
  return new RegExp('^(?:(?:我(?:想)?要|想要|就要|那就|好的那就|要|选|选择|就是|那|这个|这款|这件|我换成|换成))*(?:'+color+'(?:的)?(?:'+size+'(?:码|碼|号|號)?)?|'+size+'(?:码|碼|号|號)?)(?:呢|啊|呀|吗|嗎|有吗|有嗎|吧|的)*$').test(plain)
    ||/^(?:我想要|我要|想要|就要|那就|要|选|选择|颜色是|颜色)?[\p{Script=Han}]{1,12}色(?:的)?(?:[2-9]?XL|X{1,4}L|XS|S|M|L|均码|均碼)?(?:码|碼|号|號)?(?:吧|呢|啊|的)?$/u.test(plain);
}
