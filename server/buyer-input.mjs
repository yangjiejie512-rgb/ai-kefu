import {AppError} from './assistant.mjs';
import {matchProductReference} from './product-reference.mjs';
import {inspectBuyerLinks,matchVerifiedWechatProduct,rememberVerifiedWechatLink} from './buyer-links.mjs';
import {requiredHandoffCategory} from '../shared/reception-policy.mjs';
import {isEmotionOnlyBuyerMessage} from '../shared/buyer-emotion.mjs';
import {isProductQuestion,isProductAccessoryQuestion} from './conversation-routing.mjs';
import {sentRecommendationCard,sentRecommendationCards,selectedRecommendationCard} from '../shared/product-recommendation-context.mjs';
import {isStockSpecificationReply,isStockOptionsQuestion,stockFollowupContext,prospectiveDispatchContext} from '../shared/product-stock-context.mjs';
import {stylingHistory,stylingIntent,isStylingPreference,isStylingClarification,isStylingReminder,isStylingAnchorRequest}from'../shared/styling-intent.mjs';
import {merchantAccessoryFollowup}from'./merchant-accessory-policy.mjs';
import {isHeightFitQuestion,isGarmentLengthConcern,isProductSizingQuestion,withGarmentLengthField}from'../shared/product-sizing-question.mjs';

const metaOf=message=>{try{return typeof message.meta==='string'?JSON.parse(message.meta):message.meta||{};}catch{return {};}};
function combine(matches){
  const values=matches.filter(Boolean);
  if(!values.length)return null;
  const matched=values.filter(value=>value.status==='matched');
  if(!matched.length&&new Set(values.map(value=>value.status)).size===1)return values[0];
  if(matched.length!==values.length)return values.length===1?values[0]:{status:'ambiguous'};
  return new Set(matched.map(value=>value.productId)).size===1?matched[0]:{status:'ambiguous'};
}

const urlPattern=/(?:https?:\/\/|www\.)[a-z0-9._~:/?#\[\]@!$&'()*+,;=%-]+/gi;
const withoutCardIds=value=>value.replace(/\[商品卡片\][ \t]*\d{1,32}/g,'').trim();
const imageReferenceQuestion=value=>/图|截图|这|那|它|上面|刚才|看看|看一下/.test(value);
function imageReferenceReminder(value){
  const plain=String(value||'').normalize('NFKC').replace(/[\s\p{P}\p{S}]/gu,'');
  return plain.length<=80&&/^(?:啊|呀|哦|嗯|亲)*(?:(?:问题|图片|截图|照片|商品|链接)?(?:我)?(?:不?是)?(?:都|已经|刚才|前面|上面|刚刚)?(?:给你|给您)?(?:发|发过|发给你|发给您|发你|发您)(?:了|过|过了)?(?:你|您)?(?:了)?(?:吗|么|啊|呀|呢)?|(?:我)?(?:不是|不都)(?:已经|都)?(?:发给你|发给您|发你|发您)(?:了)?(?:吗|么|啊|呀|呢)?)$/.test(plain);
}
const imageProductSupplement=value=>productSupplement(value)||imageReferenceReminder(value)||/^(?:啊|呀|哦|嗯|亲)*(?:就是)?(?:这个|这款|这件|那个|那款|那件)(?:啊|呀|呢)?$/.test(String(value||'').replace(/[\s\p{P}\p{S}]/gu,''));
function plainImageContinuationQuestion(value){
  if(typeof value!=='string'||value.length>100)return false;
  const plain=value.normalize('NFKC').replace(/[\s\p{P}\p{S}]/gu,'');
  return /^(?:(?:请问|请|那|现在|接下来|我|我们|你|您|麻烦你|麻烦您|能不能|能否|可以|帮我|帮忙))*(?:(?:该|应该|要)?(?:怎么办|怎么处理|怎么解决|怎么弄|如何处理|如何解决)|(?:是)?怎么回事|什么情况|帮我看看|帮我看一下|帮我看下|看看|看一下|看下|还是不行|仍然不行|还是这样|还是一样|没有解决|没解决)(?:啊|呀|呢|吗|吧|了)*$/.test(plain);
}
function assistantImageBoundary(message){
  if(message.role!=='assistant')return false;
  const meta=metaOf(message);
  return recommendationAttempt(meta)||meta.handoffBlocking||meta.action==='handoff'&&!softSizingWait(message)
    ||meta.endsPreviousTopic===true||meta.ordinaryConversation?.endsPreviousTopic===true||meta.ordinaryConversation?.resetsOrderContext===true;
}
function imageContinuationHistory(history){
  const imageIndex=history.findLastIndex(message=>message.role==='buyer'&&metaOf(message).msgType==='image');
  if(imageIndex<0)return false;
  let replied=false;
  for(const message of history.slice(imageIndex+1)){
    const meta=metaOf(message);
    if(['human','system'].includes(message.role)||assistantImageBoundary(message))return false;
    if(message.role==='assistant'){replied=true;continue;}
    if(message.role!=='buyer')continue;
    if(meta.msgType&&meta.msgType!=='text'||switchesProduct(message.body||''))return false;
    // Initial text accompanying a picture supplies its question. Once that
    // round has been answered, a different substantive question ends this
    // picture's implicit scope, even if a later buyer says only "怎么办".
    if(replied&&!plainImageContinuationQuestion(message.body||'')&&!/图|截图|图片|照片/.test(message.body||''))return false;
  }
  return true;
}
function productSupplement(value){
  const plain=value.normalize('NFKC').replace(urlPattern,'').replace(/[\s\p{P}\p{S}]/gu,'');
  // Only a reference or acknowledgement can complete the request for a product.
  // A new question accompanying a card is the buyer's current intent instead.
  return /^(?:(?:就是|是|看下|看一下|看看|给你看)?(?:这|那)(?:个|款|件)?(?:商品|链接|卡片)?(?:呢)?|商品(?:链接|卡片)?|链接|卡片|补充(?:商品|链接|卡片)|发给你了|发你了|发过去了|给你发了|好的?|嗯|哦|亲)*$/.test(plain);
}
function naturalProductClarification(message){
  const body=message.body||'';
  return body.length<=1000&&/(?:哪|哪一)(?:款|件|个商品)|(?:商品|产品|这款|款号|货号).{0,8}(?:链接|卡片)|(?:发|提供|告诉|告知|确认).{0,12}(?:商品链接|产品链接|款号|货号)/.test(body);
}
function isBuyerQuestion(body){return isProductAccessoryQuestion(body)||/[?？]|怎么|什么|多少|哪(?:款|件|个)|几个加|几加|穿.{0,10}(?:码|加)|(?:尺码|面料|材质|价格|颜色|运费).{0,10}[吗呢么]|(?:能|可以|支持).{0,12}[吗呢么]/.test(body);}
function startsNewBusiness(body){return isBuyerQuestion(body)||/售后|退货|退款|退钱|换货|发票|人工|地址|备注|取消|物流|发货|面料|材质|价格|优惠|颜色|尺码|换(?:一|个|款|件)|另(?:一|个|款|件)|新款/.test(body);}

function pendingProductQuestion({db,history,current,referenceText,currentCards,currentImages,links,productMatch,accountId}){
  if(currentImages.length||currentCards.length+links.links.length!==1||!productSupplement(referenceText))return null;
  const currentIds=new Set(current.map(message=>message.id).filter(Boolean));
  const prior=history.filter(message=>!currentIds.has(message.id)).slice(-48);
  const index=prior.findLastIndex(message=>['assistant','human','system'].includes(message.role));
  if(index<0)return null;
  const clarification=prior[index],meta=metaOf(clarification);
  if(clarification.role!=='assistant'||meta.action!=='clarify'||meta.handoffBlocking||meta.handoffCategory||meta.trainingRuleId
    ||meta.endsPreviousTopic||meta.ordinaryConversation?.endsPreviousTopic||meta.ordinaryConversation?.resetsOrderContext
    ||meta.buyerOrderSelection||['logistics','order-price','order-question'].includes(meta.clarification?.kind)||/^ai-(?:logistics|order-price)$/u.test(meta.mode||''))return null;
  const followups=prior.slice(index+1).filter(message=>message.role==='buyer');
  for(const message of followups){
    const body=message.body||'';
    if(metaOf(message).msgType==='product_share'||metaOf(message).productMatch||matchProductReference(db,body)||inspectBuyerLinks({db,text:body,accountId}).hasLinks||startsNewBusiness(body))return null;
  }
  let original;
  if(['product','product-stock'].includes(meta.clarification?.kind))original=meta.clarification.question;
  else if(isStylingAnchorRequest(clarification)){
    const before=prior.slice(0,index),saved=meta.clarification?.question;
    // Older sent clarifications did not persist the pending question. Recover
    // only from the buyer text immediately before this prompt and its bounded history;
    // the assistant's request for a card cannot supply a category or style.
    const buyerIndex=before.findLastIndex(message=>message.role==='buyer'&&(!metaOf(message).msgType||metaOf(message).msgType==='text'));
    original=typeof saved==='string'&&saved.trim()?stylingIntent(saved,before)?.question
      :buyerIndex>=0&&buyerIndex===before.length-1?stylingIntent(before[buyerIndex].body||'',before.slice(0,buyerIndex))?.question:null;
  }
  else if(naturalProductClarification(clarification)){
    const completed=prior.slice(0,index).findLastIndex(message=>['human','system'].includes(message.role)||message.role==='assistant'&&metaOf(message).action!=='clarify');
    const buyers=prior.slice(completed+1,index).filter(message=>message.role==='buyer');
    const lastQuestion=buyers.findLastIndex(message=>isBuyerQuestion(message.body||''));
    if(lastQuestion>=0)original=buyers.slice(lastQuestion).filter(message=>metaOf(message).msgType!=='product_share').map(message=>message.body||'').join('\n');
  }
  if(typeof original!=='string'||!original.trim()||original.length>6000)return null;
  original=withoutCardIds(original);
  if(!original)return null;
  const originalMatch=combine([matchProductReference(db,original),inspectBuyerLinks({db,text:original,accountId}).productMatch]);
  // A card for another product starts a new topic. Never silently move a
  // product-specific pending question or an unresolved typed SKU onto that card.
  if(originalMatch&&(originalMatch.status!=='matched'||productMatch?.status!=='matched'||originalMatch.productId!==productMatch.productId))return null;
  const restored=[original,...followups.map(message=>message.body||''),referenceText.trim()].filter(Boolean).join('\n');
  return restored.length<=6000?restored:null;
}

function pendingProductImageQuestion({db,history,current,question,currentCards,currentImages,links,productMatch,currentVisual,accountId}){
  if(currentImages.length!==1||currentCards.length||links.hasLinks||currentVisual.some(item=>item.buyerRequest?.trim()))return null;
  const referenceText=currentImages.reduce((value,message)=>value.replace(message.body||'', ''),question).trim();
  if(!imageProductSupplement(referenceText)||requiredHandoffCategory(referenceText)||['ambiguous','unreadable-link'].includes(productMatch?.status))return null;
  const currentIds=new Set(current.map(message=>message.id).filter(Boolean)),prior=history.filter(message=>!currentIds.has(message.id)).slice(-48);
  const index=prior.findLastIndex(message=>['assistant','human','system'].includes(message.role));
  if(index<0)return null;
  const prompt=prior[index],meta=metaOf(prompt),original=meta.clarification?.question;
  if(prompt.role!=='assistant'||meta.action!=='clarify'||meta.handoffBlocking||meta.handoffCategory||meta.clarification?.kind!=='product'
    ||typeof original!=='string'||!original.trim()||original.length>6000||!isProductQuestion(original)||requiredHandoffCategory(original))return null;
  const followups=prior.slice(index+1).filter(message=>message.role==='buyer');
  if(followups.some(message=>metaOf(message).msgType&&metaOf(message).msgType!=='text'||!imageProductSupplement(message.body||'')))return null;
  const cleanOriginal=withoutCardIds(original),originalMatch=combine([matchProductReference(db,cleanOriginal),inspectBuyerLinks({db,text:cleanOriginal,accountId}).productMatch]);
  // An unbound question can retain its intent while the picture still lacks a
  // product ID. A question tied to an earlier SKU must positively match this
  // picture's identified item; an ambiguous/new item cannot inherit it.
  if(originalMatch&&(originalMatch.status!=='matched'||productMatch?.status!=='matched'||originalMatch.productId!==productMatch.productId))return null;
  const restored=[cleanOriginal,...followups.map(message=>message.body||''),referenceText].filter(Boolean).join('\n');
  return restored.length<=6000?restored:null;
}

function pendingImageReferenceQuestion({db,history,current,question,images,currentImages,currentCards,links,productMatch,accountId}){
  if(currentImages.length||images.length!==1||currentCards.length||links.hasLinks||!imageProductSupplement(question)||requiredHandoffCategory(question)||['ambiguous','unreadable-link'].includes(productMatch?.status))return null;
  const currentIds=new Set(current.map(message=>message.id).filter(Boolean)),prior=history.filter(message=>!currentIds.has(message.id)).slice(-48);
  const index=prior.findLastIndex(message=>['assistant','human','system'].includes(message.role));
  if(index<0)return null;
  const prompt=prior[index],meta=metaOf(prompt),original=meta.clarification?.question;
  if(prompt.role!=='assistant'||meta.action!=='clarify'||meta.handoffBlocking||meta.handoffCategory||meta.clarification?.kind!=='product'
    ||typeof original!=='string'||!original.trim()||original.length>5000||!isProductQuestion(original)||requiredHandoffCategory(original))return null;
  if(prior.slice(index+1).some(message=>message.role!=='buyer'||metaOf(message).msgType&&metaOf(message).msgType!=='text'||!imageProductSupplement(message.body||'')))return null;
  const cleanOriginal=withoutCardIds(original),originalMatch=combine([matchProductReference(db,cleanOriginal),inspectBuyerLinks({db,text:cleanOriginal,accountId}).productMatch]);
  if(originalMatch&&(originalMatch.status!=='matched'||productMatch?.status!=='matched'||originalMatch.productId!==productMatch.productId))return null;
  return [cleanOriginal,question].filter(Boolean).join('\n');
}

function pendingImageCandidateReply({history,current,question,accountId}){
  if(requiredHandoffCategory(question)||current.some(message=>metaOf(message).msgType&&metaOf(message).msgType!=='text'))return null;
  const normalized=String(question||'').normalize('NFKC').toLowerCase(),plain=normalized.replace(/[\s\p{P}\p{S}]/gu,'');
  const combined=/^(?:(?:对|對)[，,、\s]*)?(?:就是这款|就是這款|是这款|是這款|就是这个|就是這個|是这个|是這個|是的|对的|對的|没错|沒錯|确认|確認|yes)[，,。;；\s]+(.+)$/.exec(normalized.trim());
  const newQuestion=combined&&isProductQuestion(combined[1])&&!requiredHandoffCategory(combined[1])&&!switchesProduct(combined[1])?combined[1].trim():null;
  const explicitYes=/^(?:是|对|是的|对的|没错|没錯|正确|正確|确认|確認|就是这款|就是這款|就是这个|就是這個|是这款|是這款|对就是这款|對就是這款|yes|yeah|yep)(?:啊|呀|呢|的)?$/.test(plain);
  const uncertainYes=/[?？]|(?:吗|嗎|么|麼|嘛)[\s?？。！!]*$/.test(normalized);
  const accepted=!!newQuestion||explicitYes&&!uncertainYes;
  const uncertain=!newQuestion&&(explicitYes&&uncertainYes||/^(?:是|就是|是不是)(?:这款|這款|这个|這個)(?:吗|嗎|么|麼|嘛)$/.test(plain));
  const rejected=/^(?:不是|不对|不對|不是这款|不是這款|不是这个|不是這個|不正确|不正確|认错了|認錯了|no|nope)(?:啊|呀|呢|的)?$/.test(plain);
  if(!accepted&&!rejected&&!uncertain&&!imageProductSupplement(question))return null;
  const ids=new Set(current.map(message=>message.id).filter(Boolean)),prior=history.filter(message=>!ids.has(message.id)).slice(-48);
  const index=prior.findLastIndex(message=>['assistant','human','system'].includes(message.role));
  if(index<0)return null;
  const prompt=prior[index],meta=metaOf(prompt),candidate=meta.imageProductCandidate;
  if(prompt.role!=='assistant'||meta.action!=='clarify'||meta.clarification?.kind!=='image-product')return null;
  if(!deliveredImageReference(meta)||meta.handoffBlocking||meta.handoffCategory
    ||!candidate||candidate.accountId!==accountId||typeof candidate.nativeProductId!=='string'||!/^\d{1,32}$/.test(candidate.nativeProductId)
    ||meta.productCard?.accountId!==accountId||meta.productCard?.id!==candidate.nativeProductId
    ||typeof candidate.title!=='string'||!candidate.title.trim()||typeof candidate.question!=='string'||!candidate.question.trim()||candidate.question.length>6000
    ||requiredHandoffCategory(candidate.question))return {blocked:true};
  if(prior.slice(index+1).some(message=>message.role!=='buyer'||metaOf(message).msgType&&metaOf(message).msgType!=='text'||!imageProductSupplement(message.body||'')))return {blocked:true};
  return {candidate,accepted,rejected,repeat:!accepted&&!rejected,...(newQuestion?{newQuestion}:{} )};
}

function deliveredImageReference(meta){
  const sentAt=typeof meta.sentAt==='string'?Date.parse(meta.sentAt):NaN;
  return meta.remote===true&&meta.delivery==='sent'&&Number.isFinite(sentAt)&&sentAt<=Date.now()+300000&&Date.now()-sentAt<=48*60*60*1000;
}

function officialEvidence(card,accountId,nativeProductId){
  if(!card||card.id!==nativeProductId||card.type&&card.type!=='product'||card.accountId&&card.accountId!==accountId)throw new AppError('商品资料所属店铺或商品编号无法确认，请人工核实。',409);
  if(!Number.isInteger(card.status)||card.status<0)throw new AppError('商品当前状态无法确认，请人工核实。',409);
  const supplied=Array.isArray(card.officialProductEvidence)?card.officialProductEvidence:card.officialProductEvidence?[card.officialProductEvidence]:[];
  const validIdentity=value=>value&&value.accountId===accountId&&value.nativeProductId===nativeProductId;
  if(card.officialProduct&&!validIdentity(card.officialProduct)||supplied.some(value=>!validIdentity(value)))throw new AppError('商品资料所属店铺或商品编号无法确认，请人工核实。',409);
  if(!card.accountId&&!supplied.length)throw new AppError('商品资料缺少可确认的店铺范围，请人工核实。',409);
  const identity=card.status===5?{accountId,nativeProductId,title:card.title,sku:card.sku||'',status:card.status,...(card.officialProduct||{})}:null;
  const availability={accountId,nativeProductId,status:card.status,onSale:card.status===5,verified:true,statusText:card.status===5?'在售':'当前非在售'};
  return {identity,availability,evidence:identity?supplied.filter(value=>typeof value.body==='string'&&value.body.trim()):[]};
}

const availabilityEvidence=availability=>({productStatus:availability.status,onSale:availability.onSale,statusText:availability.statusText,availability});

function typedProductReferences(value){
  const text=String(value||'').normalize('NFKC').replace(urlPattern,' '),references=new Set();
  for(const match of text.matchAll(/^\s*(\d{5,15})\s*$/gmu))references.add(match[1]);
  if(productFollowup(text))for(const match of text.matchAll(/(?:^|[\s，。！？?])([0-9]{5,15})(?!\d)(?=[\p{Script=Han}A-Za-z])/gu))references.add(match[1]);
  for(const match of text.matchAll(/(?:款[号號]|货[号號]|貨號)\s*(?:是\s*)?[:：=#]?\s*([a-z0-9][a-z0-9_-]{0,59})(?![\w-])/giu))references.add(match[1].toUpperCase());
  for(const match of text.matchAll(/(?<![\w-])([a-z0-9][a-z0-9_-]{0,59})\s*(?:这(?:一|个)?款|這(?:一|個)?款|那(?:一|个)?款|这件|這件|款(?![号號]))/giu))if(!/^\d{16,}$/u.test(match[1]))references.add(match[1].toUpperCase());
  for(const match of text.matchAll(/(?:我)?(?:说的(?:是)?|說的(?:是)?|说过的|說過的|告诉你的|告訴你的)\s*[:：]?\s*(\d{5,15})(?!\d)/gu))references.add(match[1]);
  return [...references];
}
function typedReferenceSupplement(value,references=typedProductReferences(value)){
  let text=String(value||'').normalize('NFKC').toUpperCase();
  for(const reference of references)text=text.replaceAll(reference,'');
  text=text.replace(/[\s\p{P}\p{S}]/gu,'');
  return text.length<=100&&/^(?:(?:请问|就是|就|是|我说的是|我说的|我說的是|我說的|款号|款號|货号|貨號|上图|上圖|上面图|上面圖|图片里|圖片裡|图里|圖裡|图中|圖中|上面|前面|刚才|这|這|那|一|个|個|款|件|商品|卡片|链接|連結|的|了|呢|啊|呀))*$/u.test(text);
}
async function typedReferenceCards({db,accountId,references,readProduct}){
  if(references?.length>1)return {ambiguous:true};
  if(typeof readProduct!=='function'||!references?.length||typeof accountId!=='string'
    ||!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='wechat_products'").get()
    ||!db.prepare("SELECT 1 FROM channel_accounts WHERE id=? AND platform='wechat'").get(accountId))return null;
  const reference=references[0],numeric=/^\d{5,15}$/u.test(reference);
  // Catalog rows only locate native IDs. Neither status nor descriptive facts
  // are used until this exact shop's product/get has refreshed every candidate.
  const rows=db.prepare(`SELECT product_id FROM wechat_products WHERE account_id=? AND
    (sku=? COLLATE NOCASE OR (?=1 AND substr(title,1,length(?))=? AND substr(title,length(?)+1,1) NOT GLOB '[0-9]')) LIMIT 5`)
    .all(accountId,reference,+numeric,reference,reference,reference);
  const ids=[...new Set(rows.map(row=>row.product_id))];
  if(!ids.length)return null;
  if(ids.length>4)return {ambiguous:true};
  const results=await Promise.allSettled(ids.map(nativeId=>readProduct(accountId,nativeId)));
  if(results.some(result=>result.status==='rejected'))return {unavailable:true};
  const cards=[];
  for(let index=0;index<results.length;index++){
    const card=results[index].value;
    if(card?.accountId!==accountId||card.id!==ids[index]||typeof card.isCurrent==='function'&&!card.isCurrent())throw new AppError('商品款号对应的店铺或最新商品编号无法确认，请重新提供本店商品卡片。',409);
    const matchingSku=typeof card.sku==='string'&&card.sku.trim().toUpperCase()===reference;
    const matchingTitle=numeric&&!String(card.sku||'').trim()&&typeof card.title==='string'&&card.title.startsWith(reference)&&!/^\d/u.test(card.title.slice(reference.length));
    if(card.status===5&&(matchingSku||matchingTitle))cards.push(card);
  }
  return cards.length===1?{card:cards[0]}:cards.length>1?{ambiguous:true}:{unavailable:true};
}

const switchesProduct=text=>/新款|另(?:外)?一(?:个|件|款)|别的(?:款|件|商品)|其他(?:款|商品)|换(?:一款|个款|一件|个商品)|不(?:是|问|要).{0,6}这(?:款|件)/.test(text);
function productAvailabilityFollowup(question){
  // “有现货” does not contain “有货”. Treat stock and pre-sale questions as
  // product continuations so an already delivered card is freshly queried.
  // A shipping question refers to the product only when its wording supplies
  // that scope; order-specific logistics are resolved by the logistics route.
  return /现货|現貨|预售|預售|缺货|缺貨|断货|斷貨|售罄|补货|補貨|备货|備貨/.test(question)
    ||/(?:这(?:个|款|件|条)|這(?:個|款|件|條)|它|现在(?:拍|下单)|現在(?:拍|下單)|拍下|下单后|下單後).{0,20}(?:多久|什么时候|什麼時候|几天|幾天|今天|当天|當天|马上|馬上|能|可以).{0,12}(?:发货|發貨|发出|發出)/.test(question)
    ||/\b(?:in[ -]stock|out[ -]of[ -]stock|pre[ -]?order|ready[ -]to[ -]ship)\b/i.test(question);
}
function productFollowup(question){
  if(switchesProduct(question))return false;
  return isProductQuestion(question)||isStockOptionsQuestion(question)||productAvailabilityFollowup(question)||/尺码|尺寸|胸围|腰围|臀围|肩宽|衣长|袖长|袖口|领口|领子|下摆|裤长|裤腰|面料|材质|成分|厚薄|厚度|弹性|保暖|口袋|拉链|洗护|洗涤|清洗|机洗|手洗|缩水|掉色|起球|颜色|色差|价格|多少钱|库存|有货|穿.{0,8}(?:码|加|多大)|几个加|几加|\d+\s*(?:斤|公斤|kg|厘米|cm)/i.test(question)
    ||/(?:有|还有|有没有|有无|有没)\s*(?:[2-9]XL|XXXXL|XXXL|XXL|XL|XS|S|M|L|均码)(?![a-z0-9])(?:码)?/i.test(question)
    ||/^(?:(?:那|这|它|上面|刚才)(?:个|款|件)?(?:的)?(?:呢|吗|可以吗|有吗|怎么样|怎么说)?|可以吗|有吗)[\s?？。！!]*$/.test(question.trim());
}
function pendingStockSelector({db,question,prior,accountId}){
  const selector=value=>isStockSpecificationReply(value)&&!switchesProduct(value)&&!requiredHandoffCategory(value);
  if(!selector(question))return false;
  const index=prior.findLastIndex(message=>message.role!=='buyer');
  if(index<0)return false;
  const last=prior[index],meta=metaOf(last);
  if(last.role!=='assistant'||!['answer','clarify'].includes(meta.action)||meta.clarification?.kind!=='product-stock'||meta.handoffBlocking||meta.handoffCategory)return false;
  // Do not revive a stock prompt after a new product/topic or other media.
  return prior.slice(index+1).every(message=>message.role==='buyer'&&(!metaOf(message).msgType||metaOf(message).msgType==='text')
    &&!metaOf(message).productCard&&!metaOf(message).productMatch&&!matchProductReference(db,message.body||'')
    &&!inspectBuyerLinks({db,text:message.body||'',accountId}).hasLinks&&selector(message.body||''));
}
const recommendationAttempt=meta=>meta.mode==='product-recommendation'||meta.mode==='stock-shopping'||meta.officialRecommendation===true||Array.isArray(meta.productCards);
const compactProductName=value=>String(value||'').normalize('NFKC').toLocaleLowerCase().replace(/[\s\p{P}\p{S}]/gu,'');
function garmentNameFragment(value){
  const name=compactProductName(value);
  return name.length>=2&&name.length<=48&&!isProductQuestion(value)&&!/[?？]|怎么|什么|多少|哪款|哪件|是不是|能不能|有没有/.test(value)&&!switchesProduct(value)&&!requiredHandoffCategory(value)
    &&/(?:牛仔裤|裤子?|半身裙|连衣裙|裙子?|衬衫|衬衣|针织衫|毛衣|卫衣|棉衣|棉服|羽绒服|外套|大衣|风衣|夹克|上衣|t恤|短袖|长袖|马甲|背心|套装)(?:女|男|女士|男士)?$/.test(name);
}
function namesSameProduct(value,card){
  const name=compactProductName(value).replace(/^(?:就是|我说的|我问的|是)/,'').replace(/^(?:这|那)(?:款|件|个)/,'');
  const title=compactProductName(card?.title);
  // Buyers may omit a modifier in a known item's title ("牛仔阔腿裤" ->
  // "牛仔裤"). Keep every word the buyer did provide, including colors and
  // explicit silhouettes, so a different product description is not inherited.
  return !!name&&(title.includes(name)||title.replace(/牛仔(?:阔腿|宽松|休闲|直筒|灯笼|长|短)+裤/g,'牛仔裤').includes(name));
}
function productReferenceReminder(value){
  const text=compactProductName(value);
  return text.length<=60&&(/^(?:(?:不是|不都|我不是|我都|我已经|已经|刚才|前面|上面|之前|刚刚|我刚才|我刚刚|我前面|我上面)?(?:给你|给您|跟你|跟您)?(?:发|发过|发给你|发给您|发你|发您)(?:了|过了|过|了吗|吗|么|啊|呀|呢)?(?:链接|商品链接|商品卡片|卡片)?|(?:链接|商品链接|商品卡片|卡片)?(?:在|就在)?(?:上面|前面|刚才|上边)(?:啊|呀|呢)?|(?:你|您)?(?:看|看看|看下|看一下)(?:上面|前面|上文)|就是(?:这|那)(?:款|件|个))$/.test(text)
    ||/^(?:就|就是|是)?(?:上图|上圖|上面图|上面圖|图中|圖中|图片里|圖片裡|图里|圖裡)(?:的)?(?:这|這|那)?(?:一)?(?:款|件|个|個)(?:啊|呢|呀)?$/u.test(text));
}
function pendingReferenceQuestion({db,question,history,current,accountId}){
  const references=typedProductReferences(question),typed=references.length>0&&typedReferenceSupplement(question,references);
  if(!garmentNameFragment(question)&&!productReferenceReminder(question)&&!typed)return null;
  const currentIds=new Set(current.map(message=>message.id).filter(Boolean));
  const prior=history.filter(message=>!currentIds.has(message.id)).slice(-48);
  const index=prior.findLastIndex(message=>['assistant','human','system'].includes(message.role));
  if(index<0)return null;
  const last=prior[index],meta=metaOf(last);
  const pendingKind=typed&&['sizing','size','product-stock'].includes(meta.clarification?.kind);
  if(last.role!=='assistant'||meta.handoffBlocking||meta.trainingRuleId||!(((meta.action==='clarify'||pendingKind&&meta.action==='answer')&&!meta.handoffCategory&&(meta.clarification?.kind==='product'||pendingKind||naturalProductClarification(last)))||softSizingWait(last)))return null;
  let original=meta.clarification?.kind==='product'||pendingKind?meta.clarification.question:null;
  if(typeof original!=='string'){
    const boundary=prior.slice(0,index).findLastIndex(message=>message.role!=='buyer');
    original=prior.slice(boundary+1,index).filter(message=>message.role==='buyer'&&metaOf(message).msgType!=='product_share').map(message=>message.body||'').join('\n');
  }
  const followups=prior.slice(index+1).filter(message=>message.role==='buyer');
  if(followups.some(message=>metaOf(message).msgType&&metaOf(message).msgType!=='text'||switchesProduct(message.body||'')||requiredHandoffCategory(message.body||'')||inspectBuyerLinks({db,text:message.body||'',accountId}).hasLinks
    ||(typed?(!typedReferenceSupplement(message.body||'')||typedProductReferences(message.body||'').some(reference=>!references.includes(reference))):!!matchProductReference(db,message.body||''))))return null;
  if(typeof original!=='string'||!original.trim()||original.length>5000||!productFollowup(original)||switchesProduct(original)||requiredHandoffCategory(original)||inspectBuyerLinks({db,text:original,accountId}).hasLinks)return null;
  const originalReferences=typedProductReferences(original),sameTypedReference=typed&&originalReferences.length>0&&originalReferences.every(reference=>references.includes(reference));
  if(matchProductReference(db,original)&&!sameTypedReference)return null;
  const restored=[withoutCardIds(original),...followups.map(message=>message.body||''),question].filter(Boolean).join('\n');
  return restored.length<=6000?restored:null;
}
function stylingPreference(value){
  return isStylingPreference(value);
}
function pendingStylingQuestion({question,history,current}){
  const intent=stylingIntent(question,history);
  if(!intent)return null;
  const currentIds=new Set(current.map(message=>message.id).filter(Boolean));
  const prior=history.filter(message=>!currentIds.has(message.id)).slice(-48);
  let index=prior.length-1;
  for(;index>=0;index--){
    const message=prior[index],meta=metaOf(message);
    if(message.role==='buyer')continue;
    const softWait=message.role==='assistant'&&meta.action==='handoff'&&meta.handoffBlocking===false&&!meta.trainingRuleId&&!['invoice','after-sales'].includes(meta.handoffCategory);
    if(softWait)continue;
    break;
  }
  if(index<0)return null;
  const message=prior[index],original=intent.originalQuestion;
  if(!isStylingClarification(message)||typeof original!=='string'||!original.trim()||original.length>5000)return null;
  const followups=prior.slice(index+1).filter(item=>item.role==='buyer');
  if(followups.some(item=>!stylingPreference(item.body)&&!isStylingReminder(item.body)&&!stylingIntent(item.body)||metaOf(item).msgType&&metaOf(item).msgType!=='text'))return null;
  const originalQuestion=withoutCardIds(original),normalized=question.normalize('NFKC').toLowerCase().replace(/\s+/g,' ').trim();
  const restored=intent.question.endsWith(normalized)?intent.question.slice(0,-normalized.length)+question:[intent.question,question].join('\n');
  return originalQuestion&&restored.length<=6000?{message,question:restored}:null;
}
const sizingRequest=text=>/穿.{0,12}(?:码|加|多大)|买.{0,8}(?:码|多大)|选.{0,8}(?:码|尺码)|(?:几|哪).{0,3}(?:码|加)|尺码.{0,8}(?:推荐|合适|怎么选)|\d+(?:\.\d+)?\s*(?:斤|公斤|kg|厘米|cm)|身高|体重/i.test(text)||isHeightFitQuestion(text)||isGarmentLengthConcern(text);
const sizingSelection=text=>/穿.{0,12}(?:码|加|多大)|买.{0,8}(?:码|多大)|选.{0,8}(?:码|尺码)|(?:几|哪).{0,3}(?:码|加)|尺码.{0,8}(?:推荐|合适|怎么选)/i.test(text)||isHeightFitQuestion(text)||isGarmentLengthConcern(text);
function sizingContinuation(text){
  if(typeof text!=='string'||text.length>350||switchesProduct(text)||requiredHandoffCategory(text))return false;
  if(isGarmentLengthConcern(text)||isHeightFitQuestion(text))return true;
  if(/面料|材质|成分|价格|多少钱|优惠|颜色|洗护|洗涤|搭配|领子|口袋|胸围|腰围|臀围|肩宽|衣长|袖长|裤长/.test(text))return false;
  const plain=text.normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]/gu,'');
  return sizingRequest(text)||isEmotionOnlyBuyerMessage(text)||/^(?:嗯|哦|好|好的|对|对的|是|是的|可以|那|这个|这款|这件|那款|就是|继续|你说|你说啊|那你说啊|告诉我|你告诉我|那你告诉我|你倒是告诉我|然后呢|到底呢|还有呢|m|l|s|xs|\d?xl|大一[码号]|小一[码号])+$/.test(plain);
}
function softSizingWait(message){
  const meta=metaOf(message);
  return message.role==='assistant'&&meta.action==='handoff'&&meta.handoffCategory==='manual'&&meta.handoffBlocking!==true&&!meta.trainingRuleId;
}
function sizingClarification(message){
  const meta=metaOf(message);
  return message.role==='assistant'&&meta.action==='clarify'&&!meta.handoffBlocking&&!meta.handoffCategory
    &&(['sizing','size'].includes(meta.clarification?.kind)||meta.clarification?.kind==='product'&&isProductSizingQuestion(meta.clarification.question)||!meta.clarification?.kind&&!naturalProductClarification(message)&&/身高|体重|偏松|偏紧|宽松|合身/.test(message.body||''));
}
function emotionClarification(message){
  const meta=metaOf(message);
  return message.role==='assistant'&&meta.action==='clarify'&&meta.emotionOnly===true&&!meta.handoffBlocking&&!meta.handoffCategory;
}
function pendingSizingQuestion({db,question,history,current,accountId}){
  if(!sizingContinuation(question))return null;
  const currentIds=new Set(current.map(message=>message.id).filter(Boolean)),prior=history.filter(message=>!currentIds.has(message.id)).slice(-48);
  const index=prior.findLastIndex(message=>['assistant','human','system'].includes(message.role));
  if(index<0||!softSizingWait(prior[index])&&!sizingClarification(prior[index])&&!emotionClarification(prior[index]))return null;
  const allowed=new Set(),fragments=[],meta=metaOf(prior[index]);
  let original=['sizing','size'].includes(meta.clarification?.kind)||meta.clarification?.kind==='product'&&isProductSizingQuestion(meta.clarification.question)?meta.clarification?.question:null,found=false;
  const invalidBuyer=message=>{
    const text=message.body||'',type=metaOf(message).msgType;
    return type&&type!=='text'||switchesProduct(text)||requiredHandoffCategory(text)||inspectBuyerLinks({db,text,accountId}).hasLinks||matchProductReference(db,text);
  };
  const followups=prior.slice(index+1).filter(message=>message.role==='buyer');
  if(followups.some(message=>invalidBuyer(message)||!sizingContinuation(message.body||'')))return null;
  for(let cursor=index;cursor>=0;cursor--){
    const message=prior[cursor],itemMeta=metaOf(message),text=message.body||'';
    if(['human','system'].includes(message.role))return null;
    if(message.role==='assistant'){
      if(softSizingWait(message)||sizingClarification(message)||emotionClarification(message)){allowed.add(message);continue;}
      break;
    }
    if(message.role!=='buyer')continue;
    if(itemMeta.msgType==='product_share'){
      // A new card is a scope boundary, not permission to reuse the previous
      // card's unanswered measurements on this newer product.
      break;
    }
    if(invalidBuyer(message))return null;
    if(sizingSelection(text)){
      // Buyers often send the measurement before a separate "穿多大". Keep
      // those unanswered fragments explicit in the restored question as a
      // later soft wait may have ended the model's ordinary history window.
      const preceding=[];
      for(let before=cursor-1;before>=0;before--){
        const item=prior[before],itemText=item.body||'';
        if(['human','system'].includes(item.role))break;
        if(item.role==='assistant'){
          if(softSizingWait(item)||sizingClarification(item)||emotionClarification(item)){allowed.add(item);continue;}
          break;
        }
        if(item.role!=='buyer')continue;
        if(invalidBuyer(item)||!sizingContinuation(itemText))break;
        if(sizingRequest(itemText))preceding.unshift(itemText);
      }
      original=[...preceding,original||text].filter(Boolean).join('\n');found=true;break;
    }
    if(!sizingContinuation(text))break;
    fragments.unshift(text);
  }
  if(typeof original!=='string'||!original.trim()||original.length>5000||!sizingRequest(original)||requiredHandoffCategory(original)||switchesProduct(original)||matchProductReference(db,original)||inspectBuyerLinks({db,text:original,accountId}).hasLinks)return null;
  if(!found&&!['sizing','size'].includes(meta.clarification?.kind)&&!(meta.clarification?.kind==='product'&&isProductSizingQuestion(original)))return null;
  const restored=[withoutCardIds(original),...fragments,...followups.map(message=>message.body||''),question].filter(Boolean).join('\n');
  const referenceBoundary=prior.findLastIndex(message=>['human','system'].includes(message.role));
  const referenceFree=!prior.slice(referenceBoundary+1).some(message=>message.role==='buyer'&&(metaOf(message).msgType==='product_share'||metaOf(message).productCard
    ||matchProductReference(db,message.body||'')||inspectBuyerLinks({db,text:message.body||'',accountId}).hasLinks));
  return restored.length<=6000?{allowed,question:restored,referenceFree}:null;
}
function historicalProduct({db,question,history,current,accountId,stylingClarification=null,stylingContext=null,sizing=null}){
  const nameFragment=!stylingContext&&garmentNameFragment(question)?question:null;
  const nameFragments=nameFragment?[nameFragment]:[];
  const currentIds=new Set(current.map(message=>message.id).filter(Boolean));
  const prior=history.filter(message=>!currentIds.has(message.id)).slice(-48);
  const accessory=merchantAccessoryFollowup({question,history:prior,accountId});
  if(accessory)return {accessoryReference:{id:accessory.nativeProductId},nameFragments:[]};
  const stockSelection=pendingStockSelector({db,question,prior,accountId})||stockFollowupContext(question,prior,{currentMessages:current,accountId});
  if(stylingContext?.anchorAccountId===accountId&&/^\d{1,32}$/.test(stylingContext.anchorId||''))return {stylingAnchor:{id:stylingContext.anchorId},nameFragments};
  if(!stylingClarification&&!sizing&&!productFollowup(question)&&!nameFragment&&!productReferenceReminder(question)&&!stockSelection&&!/第[一二三\d]+(?:款|件|条|个)/.test(question))return null;
  for(let index=prior.length-1;index>=0;index--){
    const message=prior[index],meta=metaOf(message),body=message.body||'';
    if(['human','system'].includes(message.role))return null;
    if(message.role==='assistant'){
      // A delivered "no more matches" text does not replace the last delivered
      // garment. A subsequent stock/size question still freshly reads that
      // card; failed, foreign or unsent recommendation attempts remain barriers.
      if(meta.mode==='product-recommendation'&&meta.action==='answer'&&meta.remote===true&&meta.delivery==='sent'
        &&typeof meta.sentAt==='string'&&Number.isFinite(Date.parse(meta.sentAt))&&!meta.handoffBlocking&&!meta.handoffCategory
        &&meta.recommendation?.continuation===true&&meta.recommendation?.verified===false&&meta.recommendation?.accountId===accountId
        &&meta.clarification?.stage==='more-results'&&!meta.productCard&&!meta.productCards?.length)continue;
      if(meta.imageProductReference){
        const reference=meta.imageProductReference;
        return deliveredImageReference(meta)&&meta.action==='answer'&&!meta.handoffBlocking&&!meta.handoffCategory&&reference.accountId===accountId
          &&typeof reference.nativeProductId==='string'&&/^\d{1,32}$/.test(reference.nativeProductId)
          ?{imageReference:{id:reference.nativeProductId,accountId},nameFragments}:{recommendationBlocked:true,nameFragments};
      }
      if(recommendationAttempt(meta)){
        const recommended=selectedRecommendationCard(message,accountId,question),eligible=recommended&&!requiredHandoffCategory(question,prior.slice(0,index));
        // Even an unconfirmed recommendation ends the older product's scope;
        // do not answer about a previous buyer card after a failed new card.
        const choices=sentRecommendationCards(message,accountId);
        return eligible?{recommendation:recommended,nameFragments}:choices.length>1?{recommendationBlocked:true,multipleRecommendations:choices,nameFragments}:{recommendationBlocked:true,nameFragments};
      }
      if(sizing?.allowed.has(message))continue;
      // A training QA has answered its own question, but does not change the
      // item being discussed. The same rule ID field is also used by explicit
      // owner handoff rules, which must remain a product-context boundary.
      const trainedAnswer=meta.mode==='training-qa'&&meta.action==='answer'&&!meta.handoffCategory;
      if(meta.handoffBlocking||meta.trainingRuleId&&!trainedAnswer||meta.action==='handoff'&&!softSizingWait(message))return null;
      if(meta.action==='clarify'&&(meta.clarification?.kind==='product'||naturalProductClarification(message))){
        const pending=meta.clarification?.question||'';
        if(switchesProduct(pending)||switchesProduct(body)||matchProductReference(db,pending)||inspectBuyerLinks({db,text:pending,accountId}).hasLinks)return null;
        if(garmentNameFragment(pending)&&!(stylingContext&&isStylingPreference(pending)))nameFragments.push(pending);
      }
      continue;
    }
    if(message.role!=='buyer')continue;
    if(sizing&&requiredHandoffCategory(body))return null;
    if(meta.msgType==='product_share')return meta.productCard?.id?{card:message,nameFragments}:null;
    if(['image','order_share','file','video','voice'].includes(meta.msgType))return null;
    const links=inspectBuyerLinks({db,text:body,accountId});
    if(links.hasLinks){
      const native=links.links.filter(link=>link.platform==='wechat'&&link.productId);
      return !links.truncated&&native.length===1&&links.links.length===1?{links,nameFragments}:null;
    }
    if(garmentNameFragment(body)&&!(stylingContext&&isStylingPreference(body)))nameFragments.push(body);
    if(meta.productMatch||matchProductReference(db,body)||switchesProduct(body))return null;
  }
  return null;
}

// Message identifiers originate from the server's conversation query. Download
// and vision services independently recheck their buyer/store association.
export function createBuyerInput({db,vision,readCard,readProduct,identifyImage}){
  return {
    async prepare({question,history=[],currentMessages=[],conversationId,accountId}){
      const dispatchContext=prospectiveDispatchContext(question,history,{currentMessages});
      const stylingContext=stylingIntent(question,history);
      if(stylingContext)history=stylingHistory(history);
      const current=currentMessages.filter(message=>message.role==='buyer');
      // Native card placeholders contain an ID, not a buyer-typed SKU. Do not
      // join that ID with the next line's “这款” and reinterpret it as a SKU.
      const referenceText=current.filter(message=>metaOf(message).msgType==='product_share')
        .reduce((value,message)=>value.replace(message.body,''),dispatchContext?.question||question);
      const typedReferences=typedProductReferences(referenceText);
      const links=inspectBuyerLinks({db,text:referenceText,accountId});
      let explicit=combine([matchProductReference(db,referenceText),links.productMatch]);
      const currentImages=current.filter(message=>metaOf(message).msgType==='image');
      const currentCards=current.filter(message=>metaOf(message).msgType==='product_share');
      const candidateReply=!explicit&&!links.hasLinks&&!currentCards.length&&!currentImages.length?pendingImageCandidateReply({history,current,question,accountId}):null;
      if(currentImages.length>4||currentCards.length>4)throw new AppError('这次图片或商品卡片较多，需要人工逐一核实。',409);
      const styling=!explicit&&!links.hasLinks&&!currentCards.length&&!currentImages.length?pendingStylingQuestion({question,history,current}):null;
      const sizing=!explicit&&!links.hasLinks&&!currentCards.length&&!currentImages.length?pendingSizingQuestion({db,question,history,current,accountId}):null;
      let inherited=!candidateReply&&!explicit&&!links.hasLinks&&!currentCards.length&&!currentImages.length
        ?historicalProduct({db,question:dispatchContext?.question||question,history,current,accountId,stylingClarification:styling?.message,stylingContext,sizing}):null;
      let referenceQuestion=inherited||typedReferences.length||productReferenceReminder(question)?pendingReferenceQuestion({db,question,history,current,accountId}):null;
      const relevantLinks=inherited?.links||links;
      const topicBoundary=history.findLastIndex(message=>['human','system'].includes(message.role)||assistantImageBoundary(message)||message.role==='buyer'&&(
        metaOf(message).msgType==='product_share'||!!metaOf(message).productMatch||
        !!matchProductReference(db,message.body||'')||inspectBuyerLinks({db,text:message.body||'',accountId}).hasLinks));
      const older=history.slice(topicBoundary+1).slice(-18);
      const refersToImage=!candidateReply&&!inherited?.imageReference&&!explicit&&!currentCards.length&&!links.hasLinks&&!switchesProduct(question)
        &&(imageReferenceQuestion(question)||imageReferenceReminder(question)||plainImageContinuationQuestion(question)&&imageContinuationHistory(older));
      const oldImages=refersToImage?older.filter(message=>message.role==='buyer'&&metaOf(message).msgType==='image').slice(-2):[];
      const images=[...new Map([...oldImages,...currentImages].map(message=>[message.id,message])).values()].slice(-4);
      if(images.length&&!conversationId)throw new AppError('图片尚未关联有效的买家会话，请人工核实。',409);
      const buyerMediaEvidence=await Promise.all(images.map(message=>vision.describe(conversationId,message.id)));
      const cards=[],cardEvidence=[],official=[],verifiedCards=new Map();
      if(typedReferences.length&&!links.hasLinks){
        const resolved=await typedReferenceCards({db,accountId,references:typedReferences,readProduct});
        if(resolved?.ambiguous)cards.push({status:'ambiguous'});
        else if(resolved?.unavailable)cards.push({status:'unmatched'});
        else if(resolved?.card){
          const card=resolved.card,nativeId=card.id,currentOfficial=officialEvidence(card,accountId,nativeId),match=matchVerifiedWechatProduct(db,{accountId,nativeProductId:nativeId,verifiedCard:{...card,type:'product'}});
          const currentNativeIds=currentCards.map(message=>metaOf(message).productCard?.id).filter(Boolean);
          if(currentNativeIds.length&&!currentNativeIds.includes(nativeId))cards.push({status:'ambiguous'});
          const pending=metaOf(history.findLast(message=>message.role!=='buyer')||{}).clarification;
          if(referenceQuestion&&pending?.nativeProductId&&pending.nativeProductId!==nativeId)referenceQuestion=null;
          official.push(currentOfficial);verifiedCards.set(nativeId,card);cards.push(match);
          cardEvidence.push({source:'official-product-typed-reference',platform:'wechat',label:'买家明确款号核实的本店商品',productId:nativeId,title:card.title,sku:card.sku,status:match.status==='matched'?'matched':'unresolved',...availabilityEvidence(currentOfficial.availability),...(match.status==='matched'?{matchedProductId:match.productId}:{})});
        }
      }
      if(candidateReply?.accepted&&readProduct){
        const nativeId=candidateReply.candidate.nativeProductId,card=await readProduct(accountId,nativeId);
        if(card?.accountId!==accountId||card.id!==nativeId||typeof card.isCurrent==='function'&&!card.isCurrent())throw new AppError('图片候选商品所属店铺或最新状态无法确认，请重新提供本店商品卡片。',409);
        const currentOfficial=officialEvidence(card,accountId,nativeId),match=matchVerifiedWechatProduct(db,{accountId,nativeProductId:nativeId,verifiedCard:{...card,type:'product'}});
        official.push(currentOfficial);verifiedCards.set(nativeId,card);cards.push(match);
        cardEvidence.push({source:'official-product-image-confirmation',platform:'wechat',label:'买家已确认的截图商品',productId:nativeId,title:card.title,sku:card.sku,status:match.status==='matched'?'matched':'unresolved',...availabilityEvidence(currentOfficial.availability),...(match.status==='matched'?{matchedProductId:match.productId}:{})});
      }
      for(const message of [...currentCards,...(inherited?.card?[inherited.card]:[])]){
        const nativeId=metaOf(message).productCard?.id;
        if(!nativeId||!conversationId){cards.push({status:'unmatched'});continue;}
        const card=await readCard(conversationId,message.id);
        if(card.type!=='product'||card.accountId!==accountId||card.id!==nativeId)throw new AppError('商品卡片所属店铺或商品编号无法确认，请人工核实。',409);
        if(message===inherited?.card&&inherited.nameFragments.some(name=>!namesSameProduct(name,card))){inherited=null;cards.push({status:'unmatched'});continue;}
        const currentOfficial=officialEvidence(card,accountId,nativeId);official.push(currentOfficial);
        verifiedCards.set(nativeId,card);
        if(card.url)rememberVerifiedWechatLink(db,{accountId,nativeProductId:card.id,url:card.url});
        const match=matchVerifiedWechatProduct(db,{accountId,nativeProductId:card.id,verifiedCard:card});
        cards.push(match);
        cardEvidence.push({source:'official-product-card',platform:'wechat',label:'微信商品卡片',productId:card.id,title:card.title,sku:card.sku,status:match.status==='matched'?'matched':'unresolved',...availabilityEvidence(currentOfficial.availability),...(match.status==='matched'?{matchedProductId:match.productId}:{})});
      }
      if(inherited?.recommendationBlocked||(inherited?.recommendation||inherited?.imageReference||inherited?.stylingAnchor||inherited?.accessoryReference)&&!readProduct)cards.push({status:'unmatched'});
      else if(inherited?.recommendation||inherited?.imageReference||inherited?.stylingAnchor||inherited?.accessoryReference){
        const nativeId=(inherited.recommendation||inherited.imageReference||inherited.stylingAnchor||inherited.accessoryReference).id,card=await readProduct(accountId,nativeId);
        if(card?.accountId!==accountId||card.id!==nativeId||typeof card.isCurrent==='function'&&!card.isCurrent())throw new AppError('推荐商品所属店铺或当前状态无法确认，请重新核实。',409);
        const currentOfficial=officialEvidence(card,accountId,nativeId);
        if(inherited.nameFragments.some(name=>!namesSameProduct(name,card))){inherited=null;cards.push({status:'unmatched'});}
        else{
          official.push(currentOfficial);verifiedCards.set(nativeId,card);
          const match=matchVerifiedWechatProduct(db,{accountId,nativeProductId:nativeId,verifiedCard:{...card,type:'product'}});
          cards.push(match);
          cardEvidence.push({source:inherited.accessoryReference?'official-product-accessory-context':inherited.imageReference?'official-product-image-history':inherited.stylingAnchor?'official-product-styling-context':'official-product-recommendation',platform:'wechat',label:inherited.accessoryReference?'当前配件咨询的商品':inherited.imageReference?'此前已核实的截图商品':inherited.stylingAnchor?'当前搭配咨询已核实的主商品':'已发送的本店推荐商品',productId:nativeId,title:card.title,sku:card.sku,status:match.status==='matched'?'matched':'unresolved',...availabilityEvidence(currentOfficial.availability),...(match.status==='matched'?{matchedProductId:match.productId}:{})});
        }
      }
      if(readProduct){
        // productId on a WeChat link exists only after an authenticated product
        // API established this exact shop/link association. Local SKU mapping
        // is optional and must not prevent fresh online evidence retrieval.
        const nativeLinks=[...new Set(relevantLinks.links.filter(link=>link.platform==='wechat'&&link.productId).map(link=>link.productId))];
        const refreshed=new Map();
        for(const nativeId of nativeLinks){
          const existing=verifiedCards.get(nativeId),card=existing||await readProduct(accountId,nativeId);
          const currentOfficial=officialEvidence(card,accountId,nativeId);
          if(inherited?.links&&inherited.nameFragments.some(name=>!namesSameProduct(name,card))){inherited=null;cards.push({status:'unmatched'});continue;}
          if(!existing)official.push(currentOfficial);
          refreshed.set(nativeId,{match:matchVerifiedWechatProduct(db,{accountId,nativeProductId:nativeId,verifiedCard:{...card,type:'product',accountId}}),availability:currentOfficial.availability});
        }
        if(refreshed.size){
          relevantLinks.links=relevantLinks.links.map(link=>{
            const value=link.platform==='wechat'&&refreshed.get(link.productId);
            if(!value)return link;
            const match=value.match;
            const {matchedProductId,title,...rest}=link;
            return {...rest,status:match.status==='matched'?'matched':'unresolved',...availabilityEvidence(value.availability),...(match.status==='matched'?{matchedProductId:match.productId,title:match.title}:{})};
          });
          const matched=relevantLinks.links.filter(link=>link.status==='matched'),ids=new Set(matched.map(link=>link.matchedProductId));
          const allVerified=!relevantLinks.truncated&&relevantLinks.links.length&&relevantLinks.links.every(link=>link.platform==='wechat'&&refreshed.get(link.productId)?.availability.verified);
          const nativeIds=new Set(relevantLinks.links.map(link=>link.productId));
          relevantLinks.productMatch=relevantLinks.truncated||ids.size>1||ids.size&&matched.length!==relevantLinks.links.length||allVerified&&nativeIds.size>1
            ?{status:'ambiguous'}:ids.size===1?{status:'matched',productId:matched[0].matchedProductId,title:matched[0].title}:allVerified?{status:'unmatched'}:{status:'unreadable-link'};
          explicit=combine([matchProductReference(db,referenceText),links.productMatch]);
        }
      }
      const currentIds=new Set(currentImages.map(message=>message.id));
      const currentVisual=buyerMediaEvidence.filter(item=>currentIds.has(item.messageId));
      const nativeReference=reference=>typeof reference==='string'?/^商品\s*ID\s*[:： ]+\s*(\d{1,32})\s*$/i.exec(reference)?.[1]:null;
      const canReadNative=!!currentVisual.length&&typeof accountId==='string'&&!!accountId&&!!db.prepare("SELECT 1 FROM channel_accounts WHERE id=? AND platform='wechat'").get(accountId);
      const nativeIds=canReadNative?[...new Set(currentVisual.flatMap(item=>item.productRefs||[]).map(nativeReference).filter(Boolean))]:[];
      const nativeMatches=[];
      if(nativeIds.length>1)nativeMatches.push({status:'ambiguous'});
      else if(nativeIds.length===1){
        if(explicit||currentCards.length||links.hasLinks||!readProduct)nativeMatches.push({status:'unmatched'});
        else{
          const nativeId=nativeIds[0];let card;
          try{card=await readProduct(accountId,nativeId);}catch{nativeMatches.push({status:'unmatched'});}
          if(card){
            if(card.accountId!==accountId||card.id!==nativeId||typeof card.isCurrent==='function'&&!card.isCurrent())throw new AppError('图片中标注的商品所属店铺或编号无法核实，请重新提供本店商品卡片。',409);
            const currentOfficial=officialEvidence(card,accountId,nativeId),match=matchVerifiedWechatProduct(db,{accountId,nativeProductId:nativeId,verifiedCard:{...card,type:'product'}});
            official.push(currentOfficial);verifiedCards.set(nativeId,card);nativeMatches.push(match);
            cardEvidence.push({source:'official-product-image-reference',platform:'wechat',label:'图片中明确标注的本店商品编号',productId:nativeId,title:card.title,sku:card.sku,status:match.status==='matched'?'matched':'unresolved',...availabilityEvidence(currentOfficial.availability),...(match.status==='matched'?{matchedProductId:match.productId}:{})});
          }
        }
      }
      const visualRefs=(currentVisual.length?currentVisual:!explicit&&!currentCards.length?buyerMediaEvidence:[])
        .flatMap(item=>item.productRefs||[]).filter(reference=>!canReadNative||!nativeReference(reference)).map(reference=>matchProductReference(db,reference)).filter(Boolean);
      let productMatch=combine([explicit,...cards,...visualRefs,...nativeMatches,...(relevantLinks!==links?[relevantLinks.productMatch]:[])]);
      let imageProductCandidate=candidateReply?.repeat?{...candidateReply.candidate}:undefined,imageProductUnresolved=!!candidateReply?.blocked;
      const matchingImages=currentVisual.length?currentVisual:images.length===1&&imageProductSupplement(question)?buyerMediaEvidence:[];
      const pendingImageQuestion=pendingProductImageQuestion({db,history,current,question,currentCards,currentImages,links,productMatch,currentVisual,accountId})
        ||pendingImageReferenceQuestion({db,history,current,question,images,currentImages,currentCards,links,productMatch,accountId});
      const imageIntent=[pendingImageQuestion||question,...matchingImages.map(item=>item.buyerRequest).filter(Boolean)].join('\n');
      const garmentImage=matchingImages.some(item=>item.productTitle?.trim()||/衣服|外套|上衣|围巾|腰带|裙|裤|衬衫|棉服|羽绒服|毛衣|针织|卫衣|衣物|商品详情|商品页面/.test(item.summary||''));
      const orderImage=matchingImages.some(item=>/订单|退款|退货|换货|售后|发票|物流|快递|破损|损坏|瑕疵|缺陷/.test([item.summary,item.buyerRequest].filter(Boolean).join('\n')));
      if(typeof identifyImage==='function'&&!candidateReply&&matchingImages.length===1&&garmentImage&&!orderImage&&!explicit&&!currentCards.length&&!links.hasLinks&&!nativeIds.length&&!visualRefs.length&&!official.length&&!requiredHandoffCategory(imageIntent)
        &&typeof accountId==='string'&&!!accountId&&db.prepare("SELECT 1 FROM channel_accounts WHERE id=? AND platform='wechat'").get(accountId)){
        let identification;
        try{identification=await identifyImage({accountId,descriptions:matchingImages,conversationId});}catch{}
        imageProductUnresolved=true;
        if(identification?.card&&['title','visual-candidate'].includes(identification.matchKind)){
          const card=identification.card,nativeId=card.id;
          if(card.accountId!==accountId||typeof nativeId!=='string'||!/^\d{1,32}$/.test(nativeId)||typeof card.isCurrent==='function'&&!card.isCurrent())throw new AppError('截图识别的商品所属店铺或最新状态无法确认，请重新提供本店商品卡片。',409);
          const confirmedTitle=identification.matchKind==='title'&&identification.confirmationRequired!==true&&(!identification.candidateCount||identification.candidateCount===1);
          if(confirmedTitle){
            const currentOfficial=officialEvidence(card,accountId,nativeId),match=matchVerifiedWechatProduct(db,{accountId,nativeProductId:nativeId,verifiedCard:{...card,type:'product'}});
            official.push(currentOfficial);verifiedCards.set(nativeId,card);productMatch=match;
            cardEvidence.push({source:'official-product-image-title',platform:'wechat',label:'截图中清晰商品名称核实的本店商品',productId:nativeId,title:card.title,sku:card.sku,status:match.status==='matched'?'matched':'unresolved',...availabilityEvidence(currentOfficial.availability),...(match.status==='matched'?{matchedProductId:match.productId}:{})});
            imageProductUnresolved=false;
          }else if(typeof card.title==='string'&&card.title.trim()){
            imageProductCandidate={accountId,nativeProductId:nativeId,title:card.title,thumb:typeof card.thumb==='string'?card.thumb:'',checkedAt:typeof card.checkedAt==='string'?card.checkedAt:'',matchKind:identification.matchKind,candidateCount:Number.isInteger(identification.candidateCount)&&identification.candidateCount>0?identification.candidateCount:1,confirmationRequired:true};
            imageProductUnresolved=false;
          }
        }
      }
      if(!productMatch&&garmentNameFragment(referenceText)&&!currentCards.length&&!currentImages.length)productMatch={status:'unmatched'};
      // Local matching identifies historical knowledge; it is not a statement
      // that the native product is still on sale. Keep its latest API status
      // separate, including when no local product exists.
      const latestOfficial=new Map(official.map(item=>[item.availability.nativeProductId,item]));
      const currentOfficial=latestOfficial.size===1?[...latestOfficial.values()][0]:null;
      if(currentOfficial&&productMatch?.status!=='ambiguous'&&productMatch?.status!=='unreadable-link')productMatch={...(productMatch||{status:'unmatched'}),availability:currentOfficial.availability};
      const requests=currentVisual.map(item=>item.buyerRequest).filter(Boolean);
      const continuedQuestion=dispatchContext?.question||((typedReferences.length||productReferenceReminder(question))?referenceQuestion:null)||pendingProductQuestion({db,history,current,referenceText,currentCards,currentImages,links,productMatch,accountId})
        ||pendingProductImageQuestion({db,history,current,question,currentCards,currentImages,links,productMatch,currentVisual,accountId})
        ||pendingImageReferenceQuestion({db,history,current,question,images,currentImages,currentCards,links,productMatch,accountId})
        ||(inherited&&!['ambiguous','unreadable-link'].includes(productMatch?.status)?styling?.question||sizing?.question||referenceQuestion:null)
        ||(!inherited&&!productMatch&&sizing?.referenceFree?sizing.question:null);
      const policyQuestion=[candidateReply?.newQuestion||candidateReply?.candidate?.question||continuedQuestion||pendingImageQuestion||question,...requests.map(value=>'[图片中买家的询问] '+value)].join('\n');
      if(imageProductCandidate)imageProductCandidate.question=policyQuestion;
      const officialProduct=currentOfficial&&productMatch?.status!=='ambiguous'&&productMatch?.status!=='unreadable-link'?currentOfficial.identity:null;
      const officialProductEvidence=officialProduct?currentOfficial.evidence:[];
      const linkEvidence=[...relevantLinks.links,...cardEvidence].map(item=>{
        const latest=latestOfficial.get(item.productId);
        return latest?{...item,...availabilityEvidence(latest.availability)}:item;
      });
      return {
        question:officialProduct?withGarmentLengthField(policyQuestion,officialProduct.title):policyQuestion,productMatch,buyerMediaEvidence,
        ...(inherited?.multipleRecommendations?{multipleRecommendations:inherited.multipleRecommendations}:{}),
        buyerLinkEvidence:linkEvidence,
        officialProduct,officialProductEvidence,
        ...(imageProductCandidate?{imageProductCandidate}:{}),
        ...(candidateReply?.rejected?{imageProductCandidateRejected:true}:{}),
        ...(imageProductUnresolved?{imageProductUnresolved:true}:{}),
        ...(officialProduct&&cardEvidence.some(item=>/^official-product-image-(?:title|confirmation|history)$/.test(item.source))?{imageProductReference:{accountId,nativeProductId:officialProduct.nativeProductId,title:verifiedCards.get(officialProduct.nativeProductId)?.title||officialProduct.title}}:{}),
        buyerUnderstanding:{
          images:buyerMediaEvidence.map(({messageId,summary,warnings,model})=>({messageId,summary,warnings,model})),
          links:linkEvidence.map(({label,status,platform,availability})=>({label,status,platform,...(availability?availabilityEvidence(availability):{})})),
        },
      };
    },
  };
}
