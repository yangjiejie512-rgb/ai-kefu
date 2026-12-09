// Availability is already bound to the current shop/native product by the
// caller. This guard checks wording, not matching, inventory counts or policy.
const offSaleReason='当前商品已核实为在售，但回复将同款说成未上架、下架或停售。';
const onSaleReason='当前商品已核实为非在售，但回复声称同款在售、现货或可购买。';
const otherProduct=/(?:视频|图片|图里|模特).{0,12}(?:搭配|配的|搭的).{0,8}(?:裤|裙|鞋|包|帽|内搭|外套|上衣)|(?:搭配|配的|搭的|配套|推荐的).{0,6}(?:裤子|裙子|鞋子|包包|腰带|配饰|上衣|外套)|另一(?:款|件|个商品)|另外一(?:款|件)|其他(?:款|商品)|别的(?:款|商品)/;
const strongMain=/(?:您|你)(?:发|分享|提供|咨询)的(?:这|那)?(?:款|件|个|商品)|当前(?:卡片|商品|这款)|主(?:卡|商品)|本款|本商品|这张商品卡/;
const mainReference=/这款|这件|这个商品|本款|本商品|当前商品|您发的|你发的/;
const assetSubject=/(?:上身(?:视频|照|图)|试穿(?:视频|照|图)|视频|照片|图片|搭配建议|搭配推荐|上架时间|上市时间|上架日期|上市日期)(?:目前|现在|暂时|尚|还|也|都|的|并)*(?:没|没有|未|不)/;
const assetAfterClaim=/^(?:的)?(?:上身|试穿|视频|照片|图片|时间|日期|计划|通知|记录|信息)/;
const hypothetical=/如果|假如|一旦|万一|若是?|等到|以后|将来|之后|if\b|when\b/i;
const past=/之前|以前|此前|原先|原来|当时|曾经|上周|上个月|昨天|前几天|previously\b|used to\b/i;

function trustedAvailability(value){
  return value?.verified===true&&typeof value.accountId==='string'&&!!value.accountId.trim()
    &&typeof value.nativeProductId==='string'&&/^\d{1,32}$/.test(value.nativeProductId)
    &&Number.isInteger(value.status)&&value.status>=0&&value.onSale===(value.status===5);
}

function stripQuotes(value){
  // Quotation marks alone do not make a saved customer-service reply someone
  // else's assertion. Exclude only a quote with an explicit reported speaker
  // or attribution; leave the rest of that clause available for checking.
  return value.replace(/(?:(?:买家|客户|顾客|您|你)(?:刚才|刚刚|之前|此前|曾经)?(?:所说|说过|说|提到过|提到|问过|问|表示)(?:的(?:话|原话|内容)?)?|引用(?:买家|客户|顾客|您|你)?(?:的)?(?:原话|内容|描述|话)?|(?:you|the buyer|the customer)\s+(?:said|asked|mentioned))\s*[:：,，]?\s*(?:“[^”]*”|「[^」]*」|『[^』]*』|"[^"]*"|'[^']*')/gi,'');
}
function focusOf(clause,previous,questionOther){
  if(strongMain.test(clause))return 'main';
  if(otherProduct.test(clause))return 'other';
  if(mainReference.test(clause)&&!questionOther)return 'main';
  return previous;
}
function claimContext(clause,index,matched){
  const before=clause.slice(0,index),after=clause.slice(index+matched.length);
  if(hypothetical.test(before)||past.test(before))return false;
  if(/(?:下架|停售)过/.test(matched+after))return false;
  if(/^(?:吗|么|嘛|不|[?？])/.test(after)||/(?:是不是|是否|难道|怎么会|您说|你说|您问|你问)/.test(before))return false;
  return true;
}

function claimsOffSale(clause){
  const value=clause
    .replace(/(?:没有|并未|尚未|未|没|不是|并非)(?:下架|停售)/g,'')
    .replace(/(?:不是|并非|并不是)(?:没有|没|未)(?:上架|上线|上市|开售)/g,'')
    .replace(/不(?:单独|单|拆)(?:卖|销售|售卖)/g,'')
    .replace(/不(?:卖|销售|售卖)(?:假货|次品|二手货|瑕疵品)/g,'');
  const patterns=[
    /(?:尚未|暂未|还未|未|没有|没)(?:有)?(?:上架|上线|上市|开售|发售)/g,
    /下架(?:了|啦|中)?|停售|停止(?:销售|售卖|出售)|暂停(?:销售|售卖|出售)|非在售|不(?:再)?(?:卖|售卖|销售|出售|在售)/g,
    /(?:还|暂时|目前|现在)?(?:没|没有|尚未|暂未)(?:有)?上(?:的|呢|哦|呀|啦|哈|哟|喔|噢|啊)*(?=$|[，,\s]|[的呢哦呀啦哈哟喔噢啊])/g,
    /\b(?:not (?:yet |currently )?(?:on sale|listed|available for purchase)|off sale|no longer (?:sold|selling|for sale)|not selling|discontinued)\b/gi,
  ];
  for(const pattern of patterns)for(const match of value.matchAll(pattern)){
    const after=value.slice(match.index+match[0].length);
    if(assetAfterClaim.test(after)||assetSubject.test(value))continue;
    if(claimContext(value,match.index,match[0]))return true;
  }
  return false;
}

function claimsOnSale(clause){
  const value=clause
    .replace(/(?:不在售|不是在售|非在售|未上架|没有上架|不能购买|不可购买|无法购买|不支持购买|不能下单|不可以下单|无法下单|不可下单|不能拍下|没有现货|无现货|没有库存|库存不足|缺货|暂时无货|目前无货|没货|没有货)/g,'')
    .replace(/(?:补货|重新上架|上架|恢复在售)(?:后|以后|之后).{0,8}(?:可|能)(?:以)?(?:下单|购买|拍下)/g,'')
    .replace(/\b(?:not (?:currently )?(?:in stock|on sale|available)|out of stock|unavailable|cannot (?:buy|order))\b/gi,'');
  const pattern=/在售|已上架|现货|有货|库存充足|(?:可以|可直接).{0,4}(?:下单|购买|拍下)|放心.{0,4}(?:购买|下单)|正常(?:销售|售卖)|\b(?:in stock|available now|on sale|can (?:buy|order)|ready to ship)\b/gi;
  for(const match of value.matchAll(pattern))if(claimContext(value,match.index,match[0]))return true;
  return false;
}

/** A reason string for a same-product contradiction, or null. */
export function saleClaimConflict({reply,question='',availability}={}){
  if(!trustedAvailability(availability)||typeof reply!=='string'||!reply.trim())return null;
  const clean=stripQuotes(reply.normalize('NFKC').slice(0,16000));
  const questionOther=typeof question==='string'&&otherProduct.test(question)&&!strongMain.test(question);
  let focus=questionOther?'other':'main';
  for(const sentence of clean.split(/[。.!！?？;；\r\n]+/)){
    for(const clause of sentence.split(/[，,]+/)){
      focus=focusOf(clause,focus,questionOther);
      if(focus!=='main')continue;
      if(availability.onSale?claimsOffSale(clause):claimsOnSale(clause))return availability.onSale?offSaleReason:onSaleReason;
    }
  }
  return null;
}
