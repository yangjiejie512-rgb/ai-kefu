import {isProductDispatchQuestion,isStockOptionsQuestion,isStockRestockQuestion,isPurchasedOrderStockQuestion} from './product-stock-context.mjs';
import {classifyOrdinaryConversation} from './ordinary-conversation.mjs';

const object=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const metaOf=value=>{try{return typeof value?.meta==='string'?JSON.parse(value.meta):value?.meta||{};}catch{return {};}};
const clean=(value,max=160)=>typeof value==='string'?value.normalize('NFKC').replace(/[\x00-\x1f\x7f]/gu,' ').replace(/\s+/gu,' ').trim().slice(0,max):'';
const oid=value=>typeof value==='string'&&/^\d{10,32}$/u.test(value)?value:null;
const compact=value=>clean(value,6000).toLowerCase().replace(/[\s\p{P}\p{S}]/gu,'');
const escaped=value=>value.replace(/[.*+?^${}()|[\]\\]/gu,'\\$&');
const tokenIn=(question,value)=>value&&new RegExp('(?:^|[^a-z0-9])'+escaped(value)+'(?:$|[^a-z0-9])','iu').test(question);
const blocked=/退款|退货|退貨|换货|換貨|退差价|补差|補差|发票|發票|人工|真人|改地址|修改|取消订单|取消訂單|推荐|推薦|搭配|穿搭|穿多大|穿什么|穿什麼|穿多少|体重|體重|身高|多少度|保暖|厚薄|洗护|洗護|面料|材质|材質|成分|纯棉|純棉|衣长|衣長|胸围|胸圍|想买|想買|还没下单|還沒下單|refund|invoice|human|recommend|fabric|change\s+address/iu;
const oldRange=/上个?月|上個?月|前个?月|前個?月|(?:一|两|兩|二|三|[123])个?月(?:前|以前)|(?:[3-9]\d|[1-9]\d{2})\s*(?:天|日)(?:前|了)|90\s*天|近三个月|近三個月|last\s+month|[123]\s+months?\s+ago/iu;

export function buyerOrderLookbackDays(question,now=Date.now()){
  if(oldRange.test(String(question||'')))return 90;
  const match=/(?:^|[^\d])(\d{1,2})月(\d{1,2})(?:号|日)?/u.exec(String(question||''));
  if(match&&Number.isFinite(now)){
    const current=new Date(now+8*3600000),month=Number(match[1]),day=Number(match[2]);
    if(month>=1&&month<=12&&day>=1&&day<=31){
      let date=Date.UTC(current.getUTCFullYear(),month-1,day)-8*3600000;
      if(date>now+86400000)date=Date.UTC(current.getUTCFullYear()-1,month-1,day)-8*3600000;
      if(now-date>=28*86400000)return 90;
    }
  }
  return 28;
}

/** Only sanitized summaries returned by the server's owner-checked discovery
 * service belong here. A list ID, local card or buyer text is never proof. */
export function buyerOrderOptions(discovery){
  if(!object(discovery)||!Array.isArray(discovery.orders))return [];
  const seen=new Set();
  return discovery.orders.slice(0,20).filter(order=>object(order)&&oid(order.id)&&!seen.has(order.id)&&seen.add(order.id)).map(order=>({
    id:order.id,createdAt:clean(order.createdAt,50),status:Number.isSafeInteger(order.status)?order.status:null,statusLabel:clean(order.statusLabel,45),
    products:(Array.isArray(order.products)?order.products:[]).slice(0,12).filter(object).map(product=>({
      productId:typeof product.productId==='string'&&/^\d{1,32}$/u.test(product.productId)?product.productId:null,
      skuId:typeof product.skuId==='string'&&/^\d{1,32}$/u.test(product.skuId)?product.skuId:null,
      title:clean(product.title,160),sku:clean(product.sku,160),
      attrs:(Array.isArray(product.attrs)?product.attrs:[]).slice(0,12).filter(object).map(attr=>({name:clean(attr.name,40),value:clean(attr.value,100)})).filter(attr=>attr.name&&attr.value)
    }))
  }));
}

export function buyerOrderOrdinal(question){
  const q=compact(question).replace(/^(?:就是|我选|我選|选|選|查|看|要|是)/u,'').replace(/(?:的|那个|那個|这个|這個|呢|吧|啊)$/u,'');
  const match=/^(?:第)?([1-9]|1\d|20|一|二|两|兩|三|四|五|六|七|八|九|十)(?:单|單|笔|筆|个订单|個訂單|号订单|號訂單|个|個)?$/u.exec(q);
  if(!match)return null;
  const number=Number(match[1]);return Number.isInteger(number)?number:'一二三四五六七八九十'.indexOf(match[1])+1||(['两','兩'].includes(match[1])?2:null);
}

function dimensions(product){
  const attrs=[...product.attrs];
  for(const part of product.sku.split(/[;；]/u)){const at=part.search(/[:：]/u);if(at>0)attrs.push({name:part.slice(0,at),value:part.slice(at+1)});}
  const colors=attrs.filter(attr=>/颜色|顏色|color/iu.test(attr.name)).map(attr=>compact(clean(attr.value).replace(/[（(【].*$/u,'')).replace(/色$/u,''));
  const sizes=attrs.filter(attr=>/尺码|尺碼|大小|size/iu.test(attr.name)).map(attr=>compact(clean(attr.value).replace(/[（(].*$/u,'')).replace(/码|碼/gu,''));
  return {colors,sizes};
}

/** Exact known item or SKU constraints narrow the verified set. A query with
 * several matching orders remains ambiguous; array order never breaks a tie. */
export function matchBuyerOrderOptions(orders,question,currentMessages=[]){
  const q=clean(String(question||''),6000).toLowerCase(),plain=compact(q);
  if(/(?:不是|不要|不选|不選|别查|別查|不用查|排除|除外).{0,30}(?:单|單|款|色|码|碼|订单|訂單)/u.test(q))return {hasConstraint:true,orders:[]};
  const products=orders.flatMap(order=>order.products),cards=new Set(currentMessages.filter(message=>message?.role==='buyer').map(message=>metaOf(message).productCard?.id).filter(value=>typeof value==='string'&&/^\d{1,32}$/u.test(value)));
  const knownCodes=[...new Set(products.map(product=>/^\d{4,8}(?!\d)/u.exec(product.title)?.[0]).filter(Boolean))];
  const codes=knownCodes.filter(code=>tokenIn(q,code));
  const explicitCode=/(?:款号|款號|货号|貨號)\s*[:：]?\s*([a-z0-9_-]{3,40})/iu.exec(q)?.[1]||/^\s*(\d{4,8})(?:\s*(?:那款|那单|那單|这款|這款|的|呢))?\s*$/u.exec(q)?.[1];
  if(explicitCode&&!codes.includes(explicitCode))codes.push(explicitCode);
  const allColors=[...new Set(products.flatMap(product=>dimensions(product).colors))],allSizes=[...new Set(products.flatMap(product=>dimensions(product).sizes))];
  const explicitColors=[...q.matchAll(/((?:深|浅|淺|米|奶|藏|酒|军|軍|墨|宝|寶|天|湖|玫|姜|焦)?(?:黑|白|灰|蓝|藍|红|紅|绿|綠|黄|黃|紫|粉|棕|咖|卡其|杏|橙|橘|驼|駝|银|銀|金|青|咖啡|奶油|燕麦|燕麥))色/gu)].map(match=>match[1]);
  explicitColors.push(...[...q.matchAll(/(?:颜色(?:分类)?|顏色(?:分類)?)\s*[:：是为為]?\s*([\p{Script=Han}]{1,10}?)色/gu)].map(match=>match[1]));
  if(!explicitColors.length)explicitColors.push(...[...q.matchAll(/(?:^|[,，、\s])([\p{Script=Han}]{1,8}?)色(?=$|[a-z0-9]|码|碼|那|这|這|的)/giu)].map(match=>match[1]));
  const colors=explicitColors.length?[...new Set(explicitColors)]:allColors.filter(color=>color&&plain.includes(color));
  const sizeTokens=[...q.matchAll(/(?:^|[^a-z0-9])((?:[2-9]x{1,4}l)|(?:x{1,5}l)|(?:x{1,5}s)|s|m|l|均码|均碼)(?:码|碼)?(?=$|[^a-z0-9])/giu)].map(match=>match[1].toLowerCase().replace(/均碼/u,'均码'));
  sizeTokens.push(...[...q.matchAll(/(?:^|[^0-9])(\d{2,3})(?:码|碼)/gu)].map(match=>match[1]));
  const sizes=[...new Set([...allSizes.filter(size=>size&&tokenIn(q,size)),...sizeTokens])];
  const exactTitles=products.filter(product=>product.title.length>=6&&q.includes(product.title.toLowerCase())).map(product=>product.title);
  const hasConstraint=cards.size>0||codes.length>0||colors.length>0||sizes.length>0||exactTitles.length>0;
  if(!hasConstraint)return {hasConstraint:false,orders};
  return {hasConstraint:true,orders:orders.filter(order=>order.products.some(product=>{
    const values=dimensions(product),code=/^\d{4,8}(?!\d)/u.exec(product.title)?.[0];
    return (!cards.size||cards.has(product.productId))&&(!codes.length||codes.includes(code))
      &&(!colors.length||colors.some(color=>values.colors.includes(color)))&&(!sizes.length||sizes.some(size=>values.sizes.includes(size)))
      &&(!exactTitles.length||exactTitles.includes(product.title));
  }))};
}

/** A selection is valid only immediately after this mode's scoped order list.
 * The chosen ID still requires a new server-side order ownership read. */
export function pendingBuyerOrderSelection(question,history=[],{currentMessages=[],accountId,mode,now=null}={}){
  const q=clean(String(question||''),160);
  const newReference=message=>{const meta=metaOf(message);return !!(meta.productCard||meta.orderCard||meta.msgType&&meta.msgType!=='text');};
  // A native product card supplies the subject of a product inquiry. Its ID
  // is not an order choice, even if an old order list contains that product.
  const newBusiness=value=>blocked.test(value)||isProductDispatchQuestion(value)||isStockOptionsQuestion(value)||isStockRestockQuestion(value)
    ||!isPurchasedOrderStockQuestion(value)&&/现货|現貨|有货|有貨|库存|庫存|预售|預售|缺货|缺貨|断货|斷貨|补货|補貨/iu.test(value)
    ||classifyOrdinaryConversation(value).resetsOrderContext;
  if(!q||q.length>120||newBusiness(q)||currentMessages.some(newReference))return null;
  const currentIds=new Set(currentMessages.map(message=>message?.id).filter(Boolean)),prior=history.filter(message=>!currentIds.has(message?.id));
  const boundary=prior.findLastIndex(message=>['assistant','human','system'].includes(message?.role)),last=prior[boundary],meta=metaOf(last),state=meta.buyerOrderSelection;
  if(last?.role!=='assistant'||!['ai-logistics','ai-order-price'].includes(meta.mode)||mode&&meta.mode!==mode||meta.action!=='clarify'||meta.handoffBlocking||meta.trainingRuleId
    ||meta.endsPreviousTopic||meta.ordinaryConversation?.endsPreviousTopic||meta.ordinaryConversation?.resetsOrderContext||meta.clarification?.stage!=='order'||!object(state)||state.accountId!==accountId&&accountId
    ||typeof state.accountId!=='string'||!state.accountId||typeof meta.clarification.question!=='string')return null;
  const checked=Date.parse(state.checkedAt||'');if(!Number.isFinite(checked)||Number.isFinite(now)&&(now-checked>30*60000||checked-now>60000))return null;
  const orders=buyerOrderOptions(state),ordinal=buyerOrderOrdinal(q),match=matchBuyerOrderOptions(orders,q),widen=oldRange.test(q);
  const isChoice=value=>buyerOrderOrdinal(value)!==null||matchBuyerOrderOptions(orders,value).hasConstraint||oldRange.test(String(value));
  if(prior.slice(boundary+1).some(message=>message?.role==='buyer'&&(newReference(message)||newBusiness(message.body||'')||!isChoice(message.body||''))))return null;
  if(ordinal===null&&!match.hasConstraint&&!widen)return null;
  const complete=state.searchComplete===true&&state.truncated===false;
  const selected=ordinal!==null?orders[ordinal-1]?.id||null:complete&&match.orders.length===1?match.orders[0].id:null;
  return {accountId:state.accountId,question:meta.clarification.question,selected,orders,ordinal,invalidOrdinal:ordinal!==null&&!selected,
    lookbackDays:widen?90:state.lookbackDays||28,searchComplete:complete,truncated:!complete,checkedAt:state.checkedAt,mode:meta.mode};
}

export function buyerOrderChoiceReply({mode,question,accountId,discovery,language='zh',reason='自动查询发现多笔订单，需要买家确认本次要查询哪一笔。'}={}){
  const orders=buyerOrderOptions(discovery).slice(0,8),english=language==='en',complete=discovery?.searchComplete===true&&discovery?.truncated===false;
  const options=orders.map((order,index)=>{
    const date=Number.isFinite(Date.parse(order.createdAt))?new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',month:'2-digit',day:'2-digit'}).format(new Date(order.createdAt)):'';
    const items=order.products.slice(0,2).map(product=>[clean(product.title,48),clean(product.sku,60)].filter(Boolean).join(' · ')).join(' / ');
    return `${index+1}. ${[date,items||('订单尾号'+order.id.slice(-6)),order.statusLabel].filter(Boolean).join(' · ')}`;
  });
  const reply=orders.length?(english?'Which of these recent orders would you like me to check? Reply with its number or item and option.':'我查到以下近期订单，您想查哪一笔？回复“第2单”这样的序号，或告诉我款式、颜色和码数就行。')+'\n'+options.join('\n')
    +(!complete?(english?'\nThe search is not complete; there may be other orders.':'\n目前订单还没查完整，可能还有其他订单。'):'')
    :complete?(english?'I could not find a matching order within this search period. About when did you order and which item was it? You can also send an order card or number.':'这次查询范围内暂未找到对应订单。您大概哪天下单、买的哪款？也可以发订单卡片或完整订单号，我再核实。')
      :(english?'I could not complete the order search just now. About when did you order and which item was it? You can also send the order card or number.':'刚才订单暂时没有查完整。您大概哪天下单、买的哪款？也可以发订单卡片或完整订单号，我再核实。');
  return {mode,action:'clarify',answerScope:orders.length?'knowledge':'general',knowledgeCoverage:'needs-buyer-info',reply,reason,
    clarification:{kind:mode==='ai-order-price'?'order-price':'logistics',stage:'order',question:clean(String(question||''),5000)},
    buyerOrderSelection:{accountId,checkedAt:discovery.checkedAt,lookbackDays:discovery.lookbackDays||28,searchComplete:complete,truncated:!complete,orders},
    sources:orders.length?[{id:'buyer-orders:'+accountId+':'+discovery.checkedAt,source:'wechat-buyer-orders',title:'当前买家近期订单',accountId,checkedAt:discovery.checkedAt,body:reply}]:[],attachments:[],model:null,usage:null};
}
