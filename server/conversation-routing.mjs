import {replyLanguage} from '../shared/reply-language.mjs';
import {afterSalesMoneyOrWrongGoods} from '../shared/after-sales-intent.mjs';
import {isProductDispatchQuestion}from'../shared/product-stock-context.mjs';
import {productWarmthQuestion}from'../shared/product-warmth-question.mjs';
import {isProductFitQuestion}from'../shared/product-fit-question.mjs';
import {isProductCompositionQuestion}from'../shared/product-composition-question.mjs';
import {isProductSizingQuestion,isGarmentLengthConcern}from'../shared/product-sizing-question.mjs';

const textOf=value=>String(value||'').normalize('NFKC');
const metaOf=message=>{try{return typeof message.meta==='string'?JSON.parse(message.meta):message.meta||{};}catch{return {};}};
const productInquiry=/尺码|尺寸|选码|码数|正码|偏码|偏大|偏小|几个?码|几个加|穿.{0,8}(?:多大|什么码|哪[个种]?码|几[个加码x])|买.{0,4}(?:多大|什么码)|身高|体重|胸围|腰围|臀围|肩宽|衣长|袖长|裤长|裤腰|腰头|面料|材质|成分|厚度|厚薄|薄厚|厚实|加厚|加绒|带绒|有绒|无绒|薄款|厚款|厚不厚|薄不薄|厚一?点|薄一?点|厚的|薄的|多厚|多薄|是厚|绒里|内里|里衬|里料|弹性|松紧|颜色|色差|口袋|拉链|版型|裤型|宽松|合身|修身|领子|领口|款号|货号|(?:春夏|秋冬|春秋|四季|[春夏秋冬](?:天|季)).{0,8}穿|穿.{0,8}(?:春夏|秋冬|春秋|四季|[春夏秋冬](?:天|季))|\d\s*多?\s*(?:斤|公斤|kg|厘米|cm)|\b(?:size|sizing|fabric|material|fit|waist|height|weight|thickness|fleece|lined|lining|stretch)\b/i;
const productPriceInquiry=/价格|价钱|售价|原价|现价|到手价|券后价|优惠价|直播价|多少钱|多少元|什么价|啥价|几(?:多)?钱|(?:直播(?:间)?|主播).{0,12}(?:多少|几块|便宜|优惠|折扣)|\b(?:price|cost)\b/i;
const shopInquiry=/商品|衣服|裤子|裙子|牛仔裤|弯刀裤|阔腿裤|直筒裤|休闲裤|长裤|短裤|裤装|裙装|连衣裙|半身裙|衬衫|T恤|开衫|毛衣|针织|棉服|外套|卫衣|上衣|羽绒|链接|视频|直播|主播|图片|文件|表情|引用|实物|款式|哪款|这款|那款|这件|那件|购物|购买|下单|买了|价格|多少钱|优惠|库存|有货|发货|到货|物流|快递|运费|洗护|洗涤|清洗|收纳|折叠|机洗|手洗|缩水|掉色|起球|质量|退货|退款|售后|换货|发票|订单|地址|备注|赔偿|补发|营业|几点关门|几点开门|上班|付款|支付|花呗|分期|货到付款|产地|哪里产|生产|保暖|透气|透不透|会不会透|扎皮肤|扎不扎|手感|\b(?:product|item|order|shipping|delivery|price|stock|return|refund|invoice|clothes|garment|payment|installment|warm|breathable|video|photo|picture)\b/i;
const referenceCorrection=/(?:不是|不都|不就|已经|刚才|前面|上面).{0,6}(?:发|给|贴|传).{0,6}(?:过|了)|(?:看看|看下|看一下).{0,6}(?:上面|前面|之前|刚才)|(?:上面|前面|之前|刚才).{0,6}(?:有|那款|那个)/;
const accessoryNoun=/配件|配饰|配飾|附件|围巾|圍巾|腰带|腰帶|帽子|胸针|胸針|内搭|內搭|背心|吊带|吊帶|领带|領帶|领结|領結|腰封|丝巾|絲巾|发带|髮帶|手套|肩带|肩帶|挂件|掛件|别针|別針|袖套|备用扣|備用扣|备用纽扣|備用鈕扣|赠品|贈品|包装清单|包裝清單|配件清单|附件清单|\b(?:accessor(?:y|ies)|scarf|scarves|belt|brooch|spare buttons?|packing list)\b/i;

// The question is about what the product includes, not when a shipment will
// arrive. These requests still need the garment's identity even when they use
// words such as "发货" or a colloquial question ending such as "带围巾不".
export function isProductAccessoryQuestion(question){
  const text=textOf(question);
  if(/漏发|漏發|少发|少發|缺件|少件|补发|補發|补寄|補寄|退款|退货|退貨|换货|換貨|售后|售後|赔偿|賠償|\b(?:missing|damaged|refund|replace|replacement)\b/i.test(text))return false;
  if(/(?:已经|已經|我|实际|實際)?(?:收到|收货|收貨|到手|拆开|拆開|打开|打開|送到).{0,30}(?:没(?:有|带|帶)?|沒有|不带|不帶|少了|缺了|坏了|壞了|掉了|发错|發錯)/.test(text)&&accessoryNoun.test(text))return false;
  if(/(?:没(?:有)?收到|沒(?:有)?收到|收不到|没给我|沒給我|未收到)/.test(text)&&accessoryNoun.test(text))return false;
  if(/有货|有貨|现货|現貨|库存|庫存|缺货|缺貨|无货|無貨|补货|補貨|\b(?:in stock|out of stock|restock)\b/i.test(text))return false;
  // A store-wide promotion is a policy question; identifying an arbitrary
  // garment cannot establish whether every order receives a gift.
  if(/全店|所有(?:订单|訂單|商品)|每(?:单|單|笔|筆)|满\s*\d|滿\s*\d|满额|滿額|活动(?:送|赠)|活動(?:送|贈)/.test(text)
    &&!/这款|這款|这件|這件|本款|本商品|这套|這套/.test(text))return false;
  if(/包装清单|包裝清單|配件清单|附件清单|包含(?:哪|什么|什麼)|包括(?:哪|什么|什麼)|套装.{0,12}(?:几件|幾件|包含|包括)/.test(text))return true;
  if(!accessoryNoun.test(text))return /(?:这(?:款|件|套)|這(?:款|件|套)|买(?:这|這)|下单|下單|发货|發貨|到手|收到).{0,22}(?:图片里|圖片裡|图里|圖裡|整套|一整套|一套|全套).{0,12}(?:都|全部|一起|包含|包括|带|帶|发|發|送)/.test(text);
  const relationText=text.replace(new RegExp(accessoryNoun.source,'gi'),'配饰项');
  return /带|帶|含|包括|连同|連同|配套|配备|配備|赠送|贈送|附送|附赠|附贈|随衣|隨衣|随单|隨單|随附|隨附|一起|一套|整套|标配|標配|另(?:外)?(?:购|購|买|買)|单独(?:购|購|买|買)|單獨(?:購|買)|有|拆卸|可拆|\b(?:include[ds]?|come with|comes with|sold separately|removable)\b/i.test(relationText)
    ||/^(?:那|这|這|这个|這個|那个|那個)?(?:配件|配饰|配飾|附件|围巾|圍巾|腰带|腰帶|帽子|胸针|胸針)(?:呢|吗|嗎|有吗|有嗎)[?？!！。\s]*$/.test(text);
}

// Shared by input recovery and reply routing. A product question is not proof
// that a historical item is the right one; identity still comes from the card.
export function isProductQuestion(question){
  const text=textOf(question);
  const otherTopic=/(?:怎么|如何|怎样|能不能|可以|才能).{0,12}(?:减肥|减重|吃饭|入睡|睡觉|治疗|诊断)|怎么吃|怎么睡|如何吃|如何睡/.test(text)&&!/穿|尺码|尺寸|选码|衣服|裤子|裙子/.test(text);
  return !otherTopic&&(productInquiry.test(text)||productPriceInquiry.test(text)||isProductAccessoryQuestion(text)||isProductDispatchQuestion(text)||productWarmthQuestion(text)||isProductFitQuestion(text)||isProductCompositionQuestion(text)||isProductSizingQuestion(text)||/^\s*\d+(?:\.\d+)?\s*$/.test(text));
}

export function isLivePriceQuestion(question){
  const text=textOf(question);
  return /(?:直播(?:间)?|主播).{0,16}(?:价格|价钱|售价|什么价|啥价|多少|几块|几多?钱|便宜|优惠|折扣)|(?:价格|价钱|售价|什么价|啥价|多少|几块|几多?钱|便宜|优惠|折扣).{0,16}(?:直播(?:间)?|主播)|直播价/.test(text);
}

function businessContextText(text){
  // A compound's meaning matters: sleep quality is not garment quality, and
  // the buyer talking about their work is not asking our opening hours.
  let result=text.replace(/(?:睡眠|睡觉|生活|空气|水|饮食|休息|学习|教学|画面|音频|视频播放)\s*质量/g,'生活话题');
  if(!/(?:你们|你家|店铺|门店|客服|人工|几点|什么时候|营业).{0,12}上班|上班.{0,8}(?:时间|几点)/.test(text))result=result.replace(/上班/g,'日常工作');
  return result;
}

// These hints choose what may be clarified without inventing store facts. The
// model still reads the conversation to distinguish a new topic from a follow-up.
export function conversationHints(question,{productId=null,productMatch=null,buyerMediaEvidence=[],buyerLinkEvidence=[]}={}){
  const text=textOf(question),businessText=businessContextText(text),productQuestion=isProductQuestion(text);
  const hasEvidence=buyerMediaEvidence.length>0||buyerLinkEvidence.length>0;
  const business=afterSalesMoneyOrWrongGoods(text).related||shopInquiry.test(businessText)||referenceCorrection.test(businessText)||/收到(?:后|的)?|到手|扎得|刺鼻|异味|有洞|脱线|爆线|破了|坏了|不合适/.test(businessText);
  const canHandleOffTopic=!productQuestion&&!business&&!hasEvidence&&!productMatch&&!/(?:https?:\/\/|www\.)/i.test(text);
  const clearOffTopic=canHandleOffTopic&&/睡眠|睡觉|睡不着|饮食|消化|肠胃|血糖|夜宵|吃饭|减肥|减重|生活质量|空气质量|晚霞|日出|电影|音乐|天气|加班|上班|逗你玩|开个玩笑|\b(?:sleep|dinner|movie|weather|sunset)\b/i.test(text);
  return {
    productQuestion,
    needsProduct:!productId&&productQuestion,
    canHandleOffTopic,clearOffTopic,
    unresolvedProduct:!!productMatch&&productMatch.status!=='matched',
  };
}

export function productClarification({question,history=[],productId=null,productMatch=null,buyerLinkEvidence=[]}={}){
  const hints=conversationHints(question,{productId,productMatch,buyerLinkEvidence});
  if(!hints.needsProduct&&!hints.unresolvedProduct)return null;
  if(/运费|发货|到货|快递|营业|几点关门|支付|付款|花呗|分期/.test(question)&&!productInquiry.test(textOf(question).replace(/款号|货号/g,''))&&!isProductAccessoryQuestion(question)&&!isProductDispatchQuestion(question))return null;
  // A verified native card already identifies the item. Repeating "which item"
  // cannot fix a missing approved knowledge association for that card.
  if(hints.unresolvedProduct&&buyerLinkEvidence.some(item=>item.source==='official-product-card'&&item.productId))return null;
  const boundary=history.findLastIndex(m=>['human','system'].includes(m.role)||m.role==='assistant'&&metaOf(m).action!=='clarify');
  const previous=history.slice(boundary+1).findLast(m=>m.role==='assistant'&&metaOf(m).clarification?.kind==='product');
  if(previous&&hints.unresolvedProduct)return null;
  const language=replyLanguage(question,history);
  const reply=language==='zh'
    ?productMatch?.status==='ambiguous'?'您想咨询其中哪一款呢？发一下对应的商品卡片或款号，我再按这款的资料帮您看。'
      :productMatch?.status==='unreadable-link'?'这个链接暂时没能对应到具体款式，您发一下店铺商品卡片或款号，我再帮您看。'
        :isGarmentLengthConcern(question)?'您问的是哪一款呢？发一下商品卡片或款号，我再对照这款的长度帮您看。'
        :hints.productQuestion&&/尺码|尺寸|选码|穿|身高|体重|胸围|腰围|臀围|斤|公斤|size|fit|weight|height/i.test(question)
          ?'您想问哪一款呢？发一下商品卡片、链接或款号，我再结合您说的情况，对照这款的尺码表帮您看。'
          :'您想了解哪一款呢？发一下商品卡片、链接或款号，我再帮您查看对应资料。'
    :'Which item are you asking about? Please send its product card, link or item number so I can check the right product information.';
  return {mode:'rule',action:'clarify',answerScope:'general',knowledgeCoverage:'needs-buyer-info',reply,language,
    clarification:{kind:'product',question:String(question).slice(0,6000)},reason:'先确认买家咨询的款式，保留当前问题，收到商品后继续查对应资料。',sources:[],usage:null,model:null};
}

export function offTopicFallback(language='zh'){
  return {action:'clarify',answerScope:'general',knowledgeCoverage:'not-needed',conversationIntent:'off-topic',
    reply:language==='zh'?'这段内容我看到了。您这边有想了解的店铺商品或购物问题吗？':'I see your message. Is there a product or shopping question I can help with?',
    reason:'与店铺业务无关的闲聊不占用人工接待，简短回应并引回购物需求。',sources:[]};
}

export function containsUnsupportedGeneralFact(reply){
  const value=textOf(reply);
  return /(?:建议|推荐|选|穿|买|适合).{0,12}(?:\b(?:[2-6]?x{1,4}l|xxl|xl|xs|s|m|l)\b|[一二两三四五六1-6]个加|[一二两三四五六1-6]加)|(?:这款|本款|该款|本店|咱家|我们店|您的订单|你的订单).{0,25}(?:纯棉|材质|有货|现货|包邮|已发|签收|保证|支持.{0,4}退货|运费险)|(?:建议|应该|可以|需要).{0,10}(?:服用|用药|吃药|停药|治疗)|(?:血糖|睡眠|失眠).{0,12}(?:一定|保证|治疗|治好)/i.test(value);
}

export function safeOffTopicReply(reply){
  if(typeof reply!=='string'||reply.length>240||containsUnsupportedGeneralFact(reply))return false;
  if(/支持|包邮|折扣|优惠|运费险|支付|付款|花呗|分期|营业|关门|开门|产地|生产|保暖|透气|纯棉|有货|现货|已发货|签收/.test(reply))return false;
  // A free-form off-topic label is not permission to assert unreviewed facts.
  // Permit acknowledgements and questions that bring the buyer back to the
  // shop; an unsupported assertion in any clause rejects the whole response.
  const clauses=reply.split(/[，,。！？!?\n；;]/u).map(s=>s.trim()).filter(Boolean);
  return clauses.length>0&&clauses.every(clause=>[
    /^(?:您好|你好|我在的|收到(?:了)?|看到了|了解(?:了)?|谢谢您的分享|谢谢分享|不客气)$/u,
    /^(?:您(?:发来|分享)的|这段)(?:内容|文字|信息|文章|话|分享)?.{0,24}(?:我(?:已经)?看到了|收到了|我收到了|我看到了)$/u,
    /^(?:您|你|请问您|请问|如果您|如果你).{0,60}(?:想了解|想咨询|想问|需要我帮|需要帮|有什么|有想|看中了|看中的是).{0,50}(?:吗|呢|什么|哪款|哪一款|问题|帮您看|告诉我|发给我)$/u,
    /^(?:有|如果有).{0,30}(?:店铺|商品|购物|款式).{0,30}(?:问题|需求).{0,30}(?:告诉我|发给我|帮您看)$/u,
    /^(?:I (?:see|received|read) your (?:message|text)|Thanks? for sharing|Hello|Hi)$/i,
    /^(?:Is there|Do you have|Would you like|Which|What).{0,90}(?:product|item|shopping|help).{0,50}$/i,
  ].some(pattern=>pattern.test(clause)));
}
