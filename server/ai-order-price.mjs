import {orderPriceInquiry,orderPriceClarification} from '../shared/order-price-intent.mjs';
import {replyLanguage} from '../shared/reply-language.mjs';
import {buyerOrderLookbackDays,buyerOrderOptions,matchBuyerOrderOptions,pendingBuyerOrderSelection,buyerOrderChoiceReply} from '../shared/buyer-order-selection.mjs';
import {classifyOrdinaryConversation} from '../shared/ordinary-conversation.mjs';
import {isReceptionAction} from './reception-action.mjs';
import {isNotPurchasedOrderCorrection,prospectiveDispatchContext} from '../shared/product-stock-context.mjs';

const metaOf=value=>{try{return typeof value?.meta==='string'?JSON.parse(value.meta):value?.meta||{};}catch{return {};}};
const object=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const identifier=value=>typeof value==='number'&&!Number.isSafeInteger(value)?null:typeof value==='string'||typeof value==='number'?/^\d{1,32}$/u.test(String(value))?String(value):null:null;
const orderId=value=>typeof value==='string'&&/^\d{10,32}$/u.test(value)?value:null;
const cents=value=>Number.isSafeInteger(value)&&value>=0?value:null;
const clean=(value,max=220)=>typeof value==='string'?value.replace(/[\x00-\x1f\x7f]/gu,' ').replace(/\s+/gu,' ').trim().slice(0,max):'';
const money=value=>Math.floor(value/100)+'.'+String(value%100).padStart(2,'0');
const changed=()=>Object.assign(new Error('Order price context changed'),{status:409});
const newOrder=/另(?:一|外)?(?:笔|个|张|单)|其他订单|其它订单|换(?:个|一笔|一单)|新订单|新下(?:的|单)|刚下(?:的|单)|another\s+order|different\s+order|new\s+order/iu;
const explicitRecall=/这(?:一)?(?:单|笔)|这笔订单|再查|重新(?:查|核实)|更新|便宜多少|贵多少|差多少|价格|價格|差价|差價|this\s+order|again|difference|how\s+much|price/iu;
const genericAcknowledgement=value=>/^(?:(?:你好|您好|我在(?:的)?|好(?:的|哒)?|收到(?:了)?|明白(?:了)?|谢谢|不客气|订单卡片收到(?:了)?|卡片收到(?:了)?)[，,。.!！\s]*(?:(?:您|你)?(?:想|要)?(?:了解|咨询|问)(?:什么|啥)(?:呢|呀|吗)?[？?。\s]*)?|(?:got\s+it|okay|ok|thanks|thank\s+you|hello|hi)[.!\s]*(?:how\s+can\s+i\s+help\s+you\??)?)$/iu.test(String(value||'').trim());
function currentOrders(question,current){
  const found=new Set();
  for(const message of current){const meta=metaOf(message),id=orderId(meta.orderCard?.id);if(message?.role==='buyer'&&id)found.add(id);}
  for(const match of String(question).matchAll(/(?:订单号|订单编号|订单|order\s*(?:id|number|no\.?)?)\s*[:：#]?\s*(\d{10,32})(?!\d)/giu))found.add(match[1]);
  const bare=orderId(String(question).trim());if(bare)found.add(bare);
  return [...found];
}
function activeHistory(history,current){
  const currentIds=new Set(current.map(message=>message?.id).filter(Boolean)),prior=history.filter(message=>!currentIds.has(message?.id));
  let boundary=-1;
  for(let i=prior.length-1;i>=0;i--){
    const message=prior[i],meta=metaOf(message);
    if(['human','system'].includes(message?.role)||message?.role==='assistant'&&meta.mode!=='ai-order-price'&&!genericAcknowledgement(message.body)||message?.role==='buyer'&&(meta.msgType==='product_share'||newOrder.test(message.body||'')||/(?:换个话题|另外问|推荐|搭配|穿多大|衣长|胸围|面料|材质)/u.test(message.body||'')&&!/订单/u.test(message.body||''))){boundary=i;break;}
  }
  return prior.slice(Math.max(boundary+1,prior.length-24));
}
function priorOrder(question,history,current,accountId,now){
  if(newOrder.test(question))return null;
  const active=activeHistory(history,current),last=active.findLast(message=>message?.role==='assistant'&&metaOf(message).mode==='ai-order-price'&&metaOf(message).orderPrice?.verified===true),meta=metaOf(last);
  const known=meta.orderPrice;
  const knownStamp=Date.parse(known?.checkedAt||''),knownFresh=Number.isFinite(knownStamp)&&now-knownStamp>=0&&now-knownStamp<=30*60000;
  if((explicitRecall.test(question)||meta.clarification?.kind==='order-price'&&meta.clarification.stage==='product')&&knownFresh&&last?.role==='assistant'&&meta.mode==='ai-order-price'&&known?.accountId===accountId&&known.verified===true&&orderId(known.orderId))return known.orderId;
  const ids=new Set();
  for(const message of active){
    const meta=metaOf(message),id=orderId(meta.orderCard?.id);
    if(message?.role!=='buyer'||meta.remote!==true||meta.msgType!=='order_share'||!id)continue;
    const stamp=Number.isSafeInteger(meta.wechatBuyerTime)?meta.wechatBuyerTime*1000:Date.parse(message.created_at||message.createdAt||'');
    if(!Number.isFinite(stamp)||now-stamp>30*60000||now-stamp< -5*60000)continue;
    ids.add(id);
  }
  return ids.size===1?[...ids][0]:null;
}
function selectedProducts(products,question,current,history,accountId,selected){
  const last=history.findLast(message=>['assistant','human','system'].includes(message?.role)),meta=metaOf(last);
  const previous=last?.role==='assistant'&&meta.mode==='ai-order-price'&&meta.orderPrice?.verified===true&&meta.orderPrice.accountId===accountId&&meta.orderPrice.orderId===selected?meta.orderPrice:null;
  const pending=previous&&meta.clarification?.kind==='order-price'&&meta.clarification.stage==='product'&&meta.clarification.orderId===selected;
  if(pending){
    const ordinal=/(?:第\s*([一二三四五六七八九十]|\d{1,2})\s*(?:款|件|个|项)|^\s*([1-9])\s*(?:号|款|件)\s*$)/u.exec(question),token=ordinal?.[1]||ordinal?.[2];
    const position=token?Number(token)||'一二三四五六七八九十'.indexOf(token)+1:0;
    const option=position&&previous.products?.[position-1];
    if(option){const matches=products.filter(product=>product.productId===option.productId&&product.skuId===option.skuId);if(matches.length===1)return matches;}
  }
  const currentIds=new Set(current.filter(message=>message?.role==='buyer').map(message=>identifier(metaOf(message).productCard?.id)).filter(Boolean));
  if(currentIds.size===1){const matches=products.filter(product=>currentIds.has(product.productId));if(matches.length)return matches;}
  const q=String(question).normalize('NFKC').toLowerCase(),matches=products.filter(product=>{
    const title=clean(product.title,300),code=/^\d{4,8}(?!\d)/u.exec(title)?.[0];
    if(code&&new RegExp('(?:^|[^0-9])'+code+'(?![0-9])','u').test(q))return true;
    if(title.length>=6&&q.includes(title.toLowerCase()))return true;
    if(!pending)return false;
    const values=String(product.sku||'').split(/[；;]/u).map(value=>value.slice(value.indexOf('：')+1).trim().toLowerCase()).filter(Boolean);
    return values.length>0&&values.every(value=>/^[a-z0-9]+$/u.test(value)?new RegExp('(?:^|[^a-z0-9])'+value+'(?:$|[^a-z0-9])','u').test(q):q.includes(value));
  });
  if(matches.length)return matches;
  if(previous&&explicitRecall.test(question)&&previous.products?.length>0&&previous.products.length<=3){
    const keys=new Set(previous.products.map(product=>product.productId+':'+product.skuId)),same=products.filter(product=>keys.has(product.productId+':'+product.skuId));
    if(same.length===keys.size)return same;
  }
  return products;
}

// Only verified order/get real_price (SKU line total) and product/get
// skus[].sale_price (current per-unit listing price) are quoted. Listing price
// does not establish a buyer's checkout offer, a price-change cause or a refund.
// https://developers.weixin.qq.com/doc/store/shop/API/channels-shop-order/api_getorder.html
// https://developers.weixin.qq.com/doc/store/shop/API/channels-shop-product/shop/api_getproduct.html
export function createAIOrderPrice({logistics,getBuyer,platformCall,clock=()=>Date.now()}={}){
  if(typeof logistics?.lookupPriceForBuyer!=='function'||typeof getBuyer!=='function'||typeof platformCall!=='function'||typeof clock!=='function')throw new Error('AI order price requires scoped official reads');
  function ask(question,reason,english=false){
    return {...orderPriceClarification(String(question).slice(0,5000),reason),...(english?{reply:'Please send the order card or full order number you want me to check.'}:{}),attachments:[],model:null,usage:null};
  }
  return {async prepare({question,history=[],currentMessages=[],conversationId,accountId,semanticAction=null}={}){
    const semanticQuery=isReceptionAction(semanticAction,{accountId,conversationId,tasks:['order-price']});
    if(classifyOrdinaryConversation(question,{history}).kind==='closing')return null;
    // Semantic wording cannot supply a past purchase the buyer just denied.
    if(isNotPurchasedOrderCorrection(question))return null;
    const newProduct=currentMessages.some(message=>message?.role==='buyer'&&(metaOf(message).msgType==='product_share'||metaOf(message).productCard));
    if(newProduct&&!currentOrders(question,currentMessages).length&&!orderPriceInquiry(question,[],{currentMessages}))return null;
    const orderSelection=pendingBuyerOrderSelection(question,history,{currentMessages,accountId,mode:'ai-order-price',now:clock()});
    if(!orderSelection&&prospectiveDispatchContext(question,history,{currentMessages}))return null;
    let inquiry;try{inquiry=orderSelection?{question:[orderSelection.question,String(question)].join('\n')}:semanticQuery?{question}:orderPriceInquiry(question,history,{currentMessages});}catch{return null;}
    if(!inquiry)return null;
    const original=clean(inquiry.question||question,5000),english=replyLanguage(original,history)==='en';
    let selected=null,buyer;
    try{
      if(!conversationId||!accountId)return ask(original,'尚未关联可验证的微信买家会话。',english);
      buyer=getBuyer(conversationId);
      if(!buyer||buyer.account_id!==accountId||typeof buyer.open_id!=='string'||!buyer.open_id)return ask(original,'当前店铺和会话买家关联暂时无法确认。',english);
      const explicit=currentOrders(question,currentMessages);
      if(explicit.length>1)return ask(original,'本轮有多笔订单，需要先确认查询哪一笔。',english);
      selected=explicit[0]||orderSelection?.selected||priorOrder(question,history,currentMessages,accountId,clock());
      const assertCurrent=()=>{const current=getBuyer(conversationId);if(!current||current.account_id!==buyer.account_id||current.open_id!==buyer.open_id)throw changed();};
      if(!selected&&typeof logistics.discoverForBuyer==='function'){
        let found=await logistics.discoverForBuyer(conversationId,{lookbackDays:orderSelection?.lookbackDays||buyerOrderLookbackDays(original,clock()),maxCandidates:8});assertCurrent();
        if(found?.accountId!==accountId)throw changed();
        if(found.lookbackDays===28&&found.searchComplete===true&&found.truncated===false&&!buyerOrderOptions(found).length){found=await logistics.discoverForBuyer(conversationId,{lookbackDays:90,maxCandidates:8});assertCurrent();if(found?.accountId!==accountId)throw changed();}
        const matches=matchBuyerOrderOptions(buyerOrderOptions(found),original,currentMessages);
        if(matches.orders.length===1&&found.searchComplete===true&&found.truncated===false)selected=matches.orders[0].id;
        else return buyerOrderChoiceReply({mode:'ai-order-price',question:orderSelection?.question||original,accountId,discovery:found,language:english?'en':'zh'});
      }
      if(!selected)return ask(original,'尚未唯一确认本次咨询的订单，需要具体订单卡片或完整编号。',english);
      assertCurrent();const result=await logistics.lookupPriceForBuyer(conversationId,{orderId:selected});assertCurrent();
      if(result?.accountId!==accountId||result?.order?.id!==selected||!Array.isArray(result.order.products))throw changed();
      const order=result.order,products=selectedProducts(order.products,question,currentMessages,history,accountId,selected);
      const checkedAt=new Date(clock()).toISOString(),baseMetadata={verified:true,accountId,orderId:selected,checkedAt,orderCheckedAt:result.checkedAt,orderPaidCents:cents(order.paidCents),products:[]};
      if(products.length>3){
        const options=products.slice(0,6).map((product,index)=>(index+1)+'. '+[clean(product.title,65),clean(product.sku,90)].filter(Boolean).join(' · ')).filter(Boolean);
        const clarification=ask(original,'订单有多件商品或规格，需要先确认具体比较哪一项。',english);
        return {...clarification,reply:english?'This order contains several items or options. Which one would you like me to compare?':`这笔订单有多件商品或规格，您想核对哪一件？${options.length?'\n'+options.join('\n'):''}`,clarification:{...clarification.clarification,stage:'product',orderId:selected},orderPrice:{...baseMetadata,products:products.slice(0,6).map(({productId,skuId,title,sku,count})=>({productId,skuId,title,sku,count}))}};
      }
      const ids=[...new Set(products.map(product=>identifier(product.productId)).filter(Boolean))],currentProducts=new Map();
      await Promise.all(ids.map(async productId=>{
        assertCurrent();let value=null;
        try{const response=await platformCall(accountId,'product/get',{product_id:productId,data_type:1});if(response?.errcode===0&&object(response.product)&&identifier(response.product.product_id)===productId&&response.product.status===5&&Array.isArray(response.product.skus)&&response.product.skus.length<=200)value=response.product;}catch{/* An unavailable listing never invalidates a verified old payment. */}
        assertCurrent();currentProducts.set(productId,value);
      }));
      assertCurrent();
      const verified=products.map(product=>{
        const productId=identifier(product.productId),skuId=identifier(product.skuId),current=currentProducts.get(productId),matches=current?.skus?.filter(row=>identifier(row?.sku_id)===skuId)||[];
        const match=skuId&&matches.length===1&&object(matches[0])&&(matches[0].status===undefined||matches[0].status===5)?matches[0]:null;
        const currentSalePriceCents=match?cents(match.sale_price):null;
        return {productId,skuId,title:clean(product.title,130),sku:clean(product.sku,180),count:Number.isSafeInteger(product.count)&&product.count>0?product.count:null,paidCents:cents(product.paidCents),currentSalePriceCents,currentPriceVerified:currentSalePriceCents!==null};
      });
      const lines=[];
      if(products.length!==1){
        if(cents(order.paidCents)!==null)lines.push(english?`This order's total payment was CNY ${money(order.paidCents)}.`:`这笔订单实付共${money(order.paidCents)}元。`);
        else lines.push(english?'The order payment amount is not confirmed.':'这笔订单的实付金额暂时没有确认。');
      }
      for(const product of verified){
        const label=[product.title,product.sku].filter(Boolean).join(' · ')||(english?'This option':'该规格');
        const paid=product.paidCents===null?(english?'the payment for this option is not confirmed':'该规格实付金额暂未确认'):(english?`${product.count===null?'':product.count+' unit(s), '}paid CNY ${money(product.paidCents)} in total`:`${product.count===null?'':product.count+'件，'}该规格实付共${money(product.paidCents)}元`);
        const current=product.currentPriceVerified?(english?`the same option is currently listed at CNY ${money(product.currentSalePriceCents)} per unit`:`同款同规格目前标价${money(product.currentSalePriceCents)}元/件`):(english?'the current price of the same option could not be verified':'同款同规格的当前标价暂未核实');
        lines.push(label+'：'+paid+'；'+current+'。');
      }
      if(!products.length)lines.push(english?'The platform did not provide verified item and option details.':'平台暂未返回可核实的商品和规格明细。');
      lines.push(english?'The listing price may differ from your checkout price. The reason for any difference is not confirmed.':'当前标价不一定是最终结算价，具体差异原因还没确认。');
      const reply=lines.join('\n').slice(0,2400),orderPrice={...baseMetadata,checkedAt:new Date(clock()).toISOString(),products:verified};
      return {mode:'ai-order-price',action:'answer',answerScope:'knowledge',knowledgeCoverage:'complete',reply,reason:'已核实当前买家订单，区分订单SKU实付总价与同规格当前标价，不推断优惠或差价原因。',sources:[{id:'order-price:'+accountId+':'+selected,source:'wechat-order-price',title:'微信订单与同规格当前标价',accountId,orderId:selected,checkedAt:orderPrice.checkedAt,body:reply,sourcePaths:['order.order_detail.price_info.order_price','order.order_detail.product_infos[].real_price','order.order_detail.product_infos[].sku_cnt','product.skus[].sale_price']}],orderPrice,clarification:{kind:'order-price',question:original,orderId:selected},attachments:[],model:null,usage:null};
    }catch(error){
      if([400,401,403,404,409].includes(error?.status))return ask(original,'订单归属或会话上下文暂时无法核实，请重新指定对应订单。',english);
      return {...ask(original,'官方订单价格查询暂不可用，需要核对订单卡片或完整编号，未编造价格、差价原因或退款承诺。',english),reply:english?'I could not retrieve verified information for this order just now. Please send its order card or check the full order number so I can verify it again.':'刚才暂时没能查到这笔订单的有效信息。请发一下订单卡片，或核对完整订单号，我再帮您核实。',orderPrice:{accountId,orderId:selected,unavailable:true}};
    }
  }};
}
