import {requiredHandoffCategory}from'../shared/reception-policy.mjs';

const normalize=value=>typeof value==='string'?value.normalize('NFKC').replace(/\s+/g,' ').trim():'';
const escape=value=>value.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
const definitions=[
  ['围巾','scarf',/围巾|圍巾|围脖|圍脖|\bscar(?:f|ves)\b/gi],
  ['腰带','belt',/腰带|腰帶|皮带|皮帶|\bbelts?\b/gi],
  ['帽子','hat',/帽子|\bhats?\b/gi],
  ['胸针','brooch',/胸针|胸針|别针|別針|\bbrooch(?:es)?\b/gi],
  ['内搭','inner layer',/内搭|內搭|打底衫|\binner (?:layer|top)\b/gi],
  ['吊带','camisole',/吊带|吊帶|\bcamisoles?\b/gi],
  ['肩带','shoulder strap',/肩带|肩帶|\bshoulder straps?\b/gi],
  ['背带','strap',/背带|背帶|\bstraps?\b/gi],
  ['手套','gloves',/手套|\bgloves?\b/gi],
  ['袜子','socks',/袜子|襪子|\bsocks?\b/gi],
  ['项链','necklace',/项链|項鏈|\bnecklaces?\b/gi],
  ['耳环','earrings',/耳环|耳環|\bearrings?\b/gi],
  ['胸垫','chest pad',/胸垫|胸墊|\bchest pads?\b/gi],
  ['防尘袋','dust bag',/防尘袋|防塵袋|\bdust bags?\b/gi],
  ['衣架','hanger',/衣架|\bhangers?\b/gi],
  ['包装袋','packaging bag',/包装袋|包裝袋|\bpackaging bags?\b/gi],
  ['礼盒','gift box',/礼盒|禮盒|\bgift box(?:es)?\b/gi],
  ['备用扣','spare button',/备用(?:纽扣|钮扣|扣子|扣)|備用(?:紐扣|鈕扣|扣子|扣)|\bspare buttons?\b/gi],
  ['纽扣','button',/纽扣|紐扣|钮扣|鈕扣|扣子|\bbuttons?\b/gi],
  ['领带','tie',/领带|領帶|\bties?\b/gi],
  ['衣领','collar',/可拆卸衣领|可拆卸衣領|独立衣领|獨立衣領|\bdetachable collars?\b/gi],
];
const canonical=value=>{
  const text=normalize(value);
  if(text==='配件'||text==='附件')return '配件';
  return definitions.find(([, ,pattern])=>new RegExp(pattern.source,'i').test(text))?.[0]||null;
};
function canonicalText(value){
  let text=normalize(value);
  for(const [name,,pattern]of definitions)text=text.replace(pattern,name);
  return text.replace(/隨/g,'随').replace(/贈/g,'赠').replace(/發/g,'发').replace(/貨/g,'货').replace(/購/g,'购').replace(/單/g,'单').replace(/無/g,'无').replace(/內/g,'内').replace(/帶/g,'带').replace(/會/g,'会')
    .replace(/\b(?:is|are)?\s*not included\b/gi,'不包含').replace(/\bdoes not include\b/gi,'不包含').replace(/\bwithout\b/gi,'不含')
    .replace(/\bincludes?\b/gi,'包含').replace(/\bcomes? with\b/gi,'附带').replace(/\bmust be purchased separately\b/gi,'需单独购买').replace(/\bsold separately\b/gi,'需另购');
}
const listedItems=value=>{
  const text=normalize(value),result=[];
  for(const [name,,pattern]of definitions)if(new RegExp(pattern.source,'i').test(text)&&!(name==='纽扣'&&/备用|備用|spare/i.test(text)))result.push(name);
  return result;
};
export const accessoryItemsInText=value=>listedItems(value);
export const accessoryLabel=(item,language='zh')=>language==='en'?(definitions.find(([name])=>name===item)?.[1]||'accessories'):item;
const packageQuestion=/包装清单|包裝清單|随货清单|隨貨清單|发货清单|發貨清單|配件清单|附件清单|随货.{0,6}(?:哪些|什么)|隨貨.{0,6}(?:哪些|什麼)|(?:带|附|送).{0,5}(?:哪些|什么|什麼).{0,5}配件|(?:都|具体)?(?:包含|包括|内含).{0,5}(?:什么|哪些)|\b(?:package contents|what is included|included accessories)\b/i;
const missingOrder=/漏发|漏發|少发|少發|缺件|少件|补发|補發|补寄|補寄|(?:收到|收到了|收货|收貨|到货|到貨|拆开|拆開).{0,15}(?:没有|沒|没|不带|不帶|少|缺)|(?:围巾|圍巾|腰带|腰帶|配件|附件).{0,8}(?:没收到|沒有收到|没发|沒發|丢了|丟了|坏了|壞了|破了)|\b(?:missing|not received|was not included|damaged)\b/i;
const facets=/颜色|顏色|材质|材質|面料|成分|尺寸|多长|多長|长度|長度|宽度|寬度|厚薄|怎么洗|怎麼洗|掉色|起球|价格|價格|多少钱|多少錢|好看|怎么搭|怎麼搭|搭配|拆卸|拆下|\b(?:colou?r|material|fabric|length|wash|price|style|detachable)\b/i;
const inclusionQuestion=/包含|包括|内含|附带|附帶|附赠|附贈|赠送|贈送|(?:送|赠|贈).{0,10}(?:吗|嗎|不|呢|么|麼)|赠品|贈品|配件|附件|随货|隨貨|随衣|隨衣|发货|發貨|一起|配套|另买|另買|另购|另購|带不带|帶不帶|带.{0,12}(?:吗|不|呢|么)|帶.{0,12}(?:嗎|不|呢|麼)|\b(?:include|included|come with|comes with|shipped with|accessor(?:y|ies))\b/i;

/** Identifies package inclusion, not a report of a missing delivered item. */
export function productAccessoryQuestion(question){
  const text=normalize(question);
  if(!text||text.length>6000||missingOrder.test(text)||requiredHandoffCategory(text))return null;
  const items=listedItems(text),general=packageQuestion.test(text)||/(?:有|带|含|附).{0,10}(?:配件|附件|赠品)(?:吗|么|不|呢)|(?:配件|附件|赠品)(?:有|是|都)?(?:哪些|什么)/.test(text)||/^(?:请问|你好|您好|这款|这个|衣服|的|有|什么|哪些|带|附带|包含|包括|赠送|吗|呢|不|？|\?|\s)*(?:配件|附件|赠品)(?:有|是|都|什么|哪些|吗|呢|不|？|\?|\s)*$/.test(text);
  if(!items.length&&!general)return null;
  const anchoredExistence=/这款|这件|这条|这个|衣服|商品|外套|裤子|裙子|本款|\b(?:this item|this product|this coat|this dress)\b/i.test(text)&&/有|带|附|送|include|with/i.test(text);
  if(!general&&!inclusionQuestion.test(text)&&!anchoredExistence)return null;
  if(/什么颜色|哪种颜色|几种颜色|颜色是|材质|材質|面料|成分|尺寸|多长|多長|长度|長度|宽度|寬度|厚薄|怎么洗|怎麼洗|掉色|起球|价格|價格|多少钱|多少錢|拆卸|拆下|\b(?:material|fabric|length|wash|price|detachable)\b/i.test(text))return null;
  if(facets.test(text)&&!/(?:包含|包括|附带|附帶|附赠|附贈|赠送|贈送|送吗|送嗎|一起|随货|隨貨|带不带|帶不帶|带.{0,12}(?:吗|不)|帶.{0,12}(?:嗎|不)|include|come with)/i.test(text))return null;
  return {item:items[0]||null,items,general};
}

/** Only explicit declarative inclusion/exclusion text can prove a claim. */
export function accessoryClaimFromQuote(item,quote){
  const name=canonical(item),text=canonicalText(quote);
  if(!name||!text||text.length>1400)return null;
  // Conditions and questions cannot become an unconditional packing promise.
  if(/如果|若|假如|随机|隨機|买.{0,10}送|满.{0,10}送|满赠|售完|送完|赠完|以实物|以收到|具体以|可能|不一定|视情况|不确定|待核实|未确认|不能确认|无法确认|未写|没写|未标注|没有标注|未注明|没注明|没有注明|未说明|没有说明|未提到|没提到|未说|没说|没有说|仅限|限于|部分(?:款|规格)|某些|请勿|禁止|不要|不允许|不应|不是不|并非不|不会不|(?:不是|并非).{0,3}(?:包含|赠送|附带|随货)|\b(?:if|may|might|random|while stocks last|depending)\b/i.test(text))return null;
  const token=escape(name)+'(?!领|扣|图案|印花|刺绣|元素|设计|配色|的?款式|款)';
  if(new RegExp(escape(name)+'(?:以外|之外|除外)').test(text))return null;
  const explicitField=new RegExp('(?:是否(?:包含|包括|含|附带|附赠|赠送|送|随货|带|有)|随货是否(?:包含|附带))[^,，。;；\\n]{0,8}'+token+'\\s*[:：=]\\s*(是|有|含|包含|包括|附带|否|无|不含|没有|不包含)(?=$|[\\s,，。;；])','i').exec(text);
  if(explicitField)return /^(?:否|无|不含|没有|不包含)$/.test(explicitField[1])?false:true;
  if(/[?？]|(?:吗|嘛|么|麼|呢)\s*[。！!]*$|是否|有无|有没有|会不会|带不带|送不送|含不含/.test(text))return null;
  const sentences=text.split(/[。;；\n]+/).map(value=>value.trim()).filter(Boolean);
  let yes=false,no=false;
  for(const sentence of sentences){
    if(/(?:本商品|本款|衣服|商品|包装|随货)?(?:不含|不包含|无|没有|不附带|不赠送)(?:任何|其他|其它|所有)?(?:配件|附件)(?!说明|问题)/.test(sentence))no=true;
    if(!sentence.includes(name))continue;
    const negativePatterns=[
      new RegExp('(?:不(?:会|再|予|另)?|未|无|没有|没)(?:额外|另外|单独|再)?(?:包含|包括|内含|附带|附赠|赠送|随附|配送|配发|送|赠|带|含)[^,，。;；\\n]{0,16}'+token,'i'),
      new RegExp(token+'[^。;；\\n]{0,24}(?:不(?:包含|包括|含|带|附带|附赠|赠送|随衣|随货|随商品|随主商品|配送|配发|发货|一起发|送|赠)|未(?:包含|附带|赠送)|需(?:要)?(?:另|单独)|另(?:行|外|购|买|拍)|单独(?:购买|下单|拍))','i'),
      new RegExp('(?:不含|不包含|不附带)(?:配件|附件|赠品)?\\s*[:：]?[^,，。;；\\n]{0,12}'+token,'i'),
    ];
    if(negativePatterns.some(pattern=>pattern.test(sentence)))no=true;
    const positive=new RegExp('(?:包含|包括|内含|附带|附赠|赠送|随附|配送|配发|赠|送|含)[^,，。;；\\n]{0,18}'+token,'gi');
    for(const match of sentence.matchAll(positive)){
      const before=sentence.slice(Math.max(0,match.index-10),match.index),between=match[0].slice(0,-name.length);
      if(!/(?:不(?:会|再|予|另)?|未|无|没有|没|非|拒绝)(?:额外|另外|单独|再)?$/.test(before)&&!/(?:不包含|不包括|不含|不送|不赠|不带|不附|未含|没有|需另|另购)/.test(between))yes=true;
    }
    const after=new RegExp(token+'[^,，。;；\\n]{0,12}(?:随(?:衣服|衣|货|商品|主商品)(?:一同|一起)?(?:赠送|附送|发出|发货|送|发)|包含在(?:套装|包装|清单)|(?:是|为)(?:随货)?赠品)','i');
    if(after.test(sentence)&&!new RegExp(token+'[^,，。;；\\n]{0,12}(?:不|未|没有)').test(sentence))yes=true;
    if(new RegExp('(?:随衣|随货|随商品|随单)[^,，。;；\\n]{0,8}'+token+'[^,，。;；\\n]{0,6}(?:一起|一同)?(?:发|送)','i').test(sentence))yes=true;
    const shipment=new RegExp('(?:发货|发出|随衣|随货)[^,，。;；\\n]{0,6}(?:带|配)[^,，。;；\\n]{0,6}'+token+'|(?:带|配)[^,，。;；\\n]{0,6}'+token+'(?:一起|一同)发(?:货|出)?','gi');
    for(const match of sentence.matchAll(shipment))if(!/(?:不(?:会|再|予|另)?|未|无|没有|没|非|拒绝)$/.test(sentence.slice(Math.max(0,match.index-6),match.index))&&!/(?:不带|不配)/.test(match[0]))yes=true;
    const list=new RegExp('(?:配件|附件|赠品|包装清单|发货清单|随货清单|配件清单|附件清单)\\s*[:：=]\\s*([^。;；\\n]{1,500})','i').exec(sentence);
    if(list&&new RegExp(token).test(list[1])&&!/(?:不含|不包含|不附带|不赠送|未含|没有|需另|另购|单独购买|仅展示|仅搭配|拍照|模特|佩戴|穿着|搭配|造型|展示|推荐|建议)/.test(list[1]))yes=true;
  }
  return yes===no?null:yes;
}

const generatedUnknown=/(?:未|尚未|没|没有|尚没有|并没有|尚无)(?:明确|明文)?(?:注明|标注|说明|写明|写|说|提到|记载|确认)|(?:不能|无法|尚不能|尚无法|还不能)(?:据此|由此|直接)?(?:确认|确定|判断|认定)|(?:还|尚)?不(?:清楚|确定|明确)|待(?:核实|确认)|\b(?:unconfirmed|unclear|unknown|not (?:stated|specified|mentioned)|cannot (?:confirm|determine))\b/iu;
const generatedConditional=/如果|假如|(?:^|[\s，,])若|随机|买.{0,10}送|满.{0,10}送|满赠|售完|送完|赠完|以实物|以收到|具体以|可能|不一定|视情况|仅限|限于|部分(?:款|规格)|某些|\b(?:if|may|might|random|while stocks last|depending)\b/iu;
const generatedProhibition=/请勿|禁止|不要|不允许|不应|不能.{0,8}(?:说|承诺|断言|认定|推断)|(?:不是|并非|不会)不(?:含|送|赠送|附带)|\b(?:do not|must not|should not|cannot).{0,15}(?:claim|promise|assume|say)\b/iu;
const generatedDesignSuffix='(?!领|扣|图案|印花|刺绣|元素|设计|配色|的?款式|款)';

/** Extract assertions in a generated answer, not facts from a source quote.
 * Uncertainty in one clause cannot hide an unsupported claim in a later one.
 * A display/title explanation needs its own explicit evidence; exclusion alone
 * does not prove why a photograph or product title contains an accessory. */
export function extractGeneratedAccessoryClaims(item,reply){
  const name=canonical(item),answer=normalize(reply);
  if(!name||!answer)return [];
  const claims=[],seen=new Set(),token=new RegExp(escape(name)+generatedDesignSuffix,'iu');
  let refersToItem=true;
  const add=(kind,included,quote)=>{
    const key=kind+'\0'+included+'\0'+quote;if(seen.has(key))return;
    seen.add(key);claims.push({item:name,kind,included,quote});
  };
  // Model replies are format-limited to 3000 characters by the caller. Keep
  // sentence and clause boundaries so a trailing question does not neutralize
  // a preceding declarative sentence or a comma-separated packing assertion.
  for(const sentence of answer.split(/(?<=[。；;！？?!\n])|(?<=\.)\s+/u)){
    let conditional=false;
    for(const raw of sentence.split(/[，,]|(?=(?:但是|但|不过|然而|而是|所以|因此))/u)){
      const quote=raw.trim().replace(/[。.;；\n]+$/u,'').trim();if(!quote)continue;
      const text=canonicalText(quote),named=listedItems(text).filter(value=>new RegExp(escape(value)+generatedDesignSuffix,'iu').test(text));
      if(named.length)refersToItem=named.includes(name);
      const generalExclusion=/(?:本商品|本款|衣服|商品|包装|随货)?(?:不含|不包含|无|没有|不附带|不赠送)(?:任何|其他|其它|所有)?(?:配件|附件)(?!说明|问题)/u.test(text);
      if(!refersToItem&&!generalExclusion)continue;
      if(generatedConditional.test(text))conditional=true;
      if(conditional||generatedUnknown.test(text)||generatedProhibition.test(text))continue;
      const explicit=accessoryClaimFromQuote(name,text);
      const explicitField=/(?:是否|随货是否).{0,30}[:：=]\s*(?:是|有|含|包含|包括|附带|否|无|不含|没有|不包含)(?:$|[\s。；;])/u.test(text);
      if(!explicitField&&(/[?？]/u.test(text)||/是否|有无|有没有|会不会|带不带|送不送|含不含|赠不赠|\b(?:whether|does it|is it|do you)\b/iu.test(text)))continue;
      const display=/(?:仅|只)(?:是|为|作(?:为)?|用于|供)?(?:模特)?(?:搭配|穿搭|拍摄|拍照|造型|展示)|(?:只是|仅为|而是).{0,15}(?:搭配|穿搭|拍摄|拍照|造型|展示)|(?:模特|图片|照片|图中|拍摄|拍照).{0,20}(?:搭配道具|展示道具|造型道具)|\b(?:only (?:for )?(?:styling|display|photos?|models?)|(?:styling|display|photos?) only|(?:a |the )?(?:styling|display) prop)\b/iu.test(text);
      const titleStyle=/(?:(?:标题|名稱|名称|商品名|款名).{0,35}(?:只是|仅|只|是|为|属于|代表|指的是).{0,18}(?:风格|搭配|造型|描述|装饰|设计元素)|(?:只是|仅|只)(?:是|为)?(?:风格|搭配|造型)(?:描述|用语|说法)|\b(?:title|product name).{0,35}(?:just|only|merely|is|means|refers to|describes).{0,20}(?:style|styling|description))|\b(?:style|styling) description only\b/iu.test(text);
      if(display)add('display-only',false,quote);
      if(titleStyle)add('title-style-only',false,quote);
      if(explicit!==null){add(explicit?'inclusion':'exclusion',explicit,quote);continue;}
      // An explicitly mentioned accessory can be excluded with “not a gift”,
      // even though the stricter proof parser deliberately rejects that form.
      const namedExclusion=token.test(text)&&(new RegExp('(?:不是|并非)(?:随货)?(?:赠送|赠品|附赠)[^。；;]{0,20}'+escape(name),'iu').test(text)
        ||new RegExp(escape(name)+generatedDesignSuffix+'[^。；;]{0,20}(?:不是|并非)(?:随货)?(?:赠品|赠送|附赠)','iu').test(text)
        ||new RegExp(escape(name)+generatedDesignSuffix+'[^。；;]{0,8}(?:没有|无)(?:附带|赠送|随货|随衣|送|赠)?(?:的|哦|哈|呢|呀|哟|喔)*[。！!]?$', 'iu').test(text));
      const packingExclusion=/(?:不|未|不会)(?:包含|包括|列入|算在|放入|放在|计入|属于|在)(?:在)?[^。；;]{0,18}(?:发货清单|随货清单|包装清单|清单(?:内|里|中)?|随货范围|发货范围|包装内|包裹里|包裹内)|\b(?:not part of|excluded from).{0,20}(?:package|shipment|packing list)\b/iu.test(text)
        ||new RegExp('(?:包装|随货|发货|包裹|清单)[^。；;]{0,16}(?:没有|无|未列|未含)[^。；;]{0,12}'+escape(name)+generatedDesignSuffix,'iu').test(text);
      const implicit=text.replace(/^(?:(?:亲(?:亲)?|这边|但是|但|不过|其实|实际(?:上)?|所以|因此|也就是说|换句话说|意味着|说明|也|并|那么|那|答[:：]?|答案(?:是)?[:：]?|它|这个配件|该配件|这个|这条|本款|这款|本商品|it\s*(?:is)?\s*)[\s:：]*)+/iu,'');
      const implicitExclusion=/^(?:不(?:会|再|予|另)?(?:赠送|附赠|附带|配送|配发|随货|随衣|送|赠)|未(?:赠送|附赠|附带)|需(?:要)?(?:另|单独)|另(?:行|外)?(?:购|买|拍)|单独(?:购买|下单|拍))/u.test(implicit)
        ||/^(?:不含|不包含|不包括|没有|不带)(?:的|哦|哈|呢|呀|哟|喔)*[。！!]?$/u.test(implicit);
      const implicitInclusion=/^(?:会|有)?(?:随货|随衣|附送|附赠|赠送|一同发|一起发)|^(?:是|为)(?:随货)?赠品|^(?:会送|有送|包含|附带)(?:的|哦|哈|呢|呀|哟|喔)*[。！!]?$/u.test(implicit);
      const deliveryNegative=token.test(text)&&new RegExp(escape(name)+generatedDesignSuffix+'[^。；;]{0,16}(?:不(?:会)?|未|没有)(?:随(?:衣服|衣|货|商品|主商品)(?:一起|一同)?(?:发货|发出|寄出|配送|发|寄)|(?:一起|一同)(?:发货|发出|寄出|寄给|配送|发|寄))','iu').test(text);
      const deliveryPositive=!deliveryNegative&&token.test(text)&&new RegExp(escape(name)+generatedDesignSuffix+'[^。；;]{0,12}(?:一起|一同|随衣服|随衣|随商品|随主商品)(?:发货|发出|寄出|寄给|配送|发|寄)','iu').test(text)&&!/(?:不|未|没)(?:会)?(?:一起|一同|随衣服|随衣|随商品|随主商品)/u.test(text);
      if(generalExclusion||namedExclusion||packingExclusion||implicitExclusion||deliveryNegative)add('exclusion',false,quote);
      if((implicitInclusion||deliveryPositive)&&!display&&!titleStyle)add('inclusion',true,quote);
    }
  }
  return claims;
}

const trustworthy=(source,accountId,pid,at)=>source&&['wechat-official-online-product','official-product-accessory-image'].includes(source.source)
  &&typeof source.id==='string'&&source.id.length>0&&source.accountId===accountId&&source.nativeProductId===pid&&source.status===5&&source.dataType===1
  &&typeof source.fetchedAt==='string'&&Number.isFinite(Date.parse(source.fetchedAt))&&at-Date.parse(source.fetchedAt)>=-5000&&at-Date.parse(source.fetchedAt)<300000;

/** Returns null when the complete requested answer is not explicitly proven. */
export function officialProductAccessoryReply({question,history=[],accountId,officialProduct,officialProductEvidence=[],clock=()=>Date.now(),language='zh'}={}){
  const inquiry=productAccessoryQuestion(question);
  if(!inquiry||requiredHandoffCategory(question,history)||!accountId||officialProduct?.accountId!==accountId||officialProduct.status!==5||!/^\d{1,32}$/.test(officialProduct.nativeProductId||''))return null;
  const pid=officialProduct.nativeProductId,at=clock(),sources=officialProductEvidence.filter(source=>trustworthy(source,accountId,pid,at));
  const records=[];
  const add=(source,item,quote,claimed)=>{
    const normalized=canonical(item);if(!normalized)return;
    const included=accessoryClaimFromQuote(normalized,quote);
    if(included===null||typeof claimed==='boolean'&&claimed!==included)return;
    records.push({source,item:normalized,included,quote:normalize(quote)});
  };
  for(const source of sources){
    if(source.source==='wechat-official-online-product'){
      const texts=[];
      for(const attr of Array.isArray(source.attrs)?source.attrs:[]){
        if(typeof attr?.name!=='string'||typeof attr.value!=='string'||!/(?:配件|附件|赠品|贈品|包装|包裝|清单|清單|是否(?:包含|包括|含|附带|附帶|赠送|贈送|送|带|帶|有))/.test(attr.name))continue;
        texts.push(attr.name+'：'+attr.value);
      }
      if(typeof source.description==='string'&&source.description.length<=12000)texts.push(...source.description.split(/[。;；\n]+/).filter(value=>value.trim().length<=1400));
      for(const quote of texts){
        const items=inquiry.general?[...new Set([...listedItems(quote),'配件'])]:inquiry.items;
        for(const item of items)add(source,item,quote);
      }
    }else{
      for(const claim of (Array.isArray(source.claims)?source.claims:[]).slice(0,20)){
        if(!claim||typeof claim.item!=='string'||typeof claim.included!=='boolean'||typeof claim.quote!=='string'||!Number.isInteger(claim.imageIndex)||claim.imageIndex<1||claim.imageIndex>60)continue;
        const item=canonical(claim.item);if(!item||!inquiry.general&&!inquiry.items.includes(item))continue;
        add(source,item,claim.quote,claim.included);
      }
    }
  }
  const results=new Map();
  for(const record of records){
    const prior=results.get(record.item);
    if(prior&&prior.included!==record.included)return null;
    if(!prior)results.set(record.item,{included:record.included,sourceIds:new Set(),quotes:new Set()});
    results.get(record.item).sourceIds.add(record.source.id);results.get(record.item).quotes.add(record.quote);
  }
  if(!inquiry.general&&inquiry.items.some(item=>!results.has(item)))return null;
  if(!results.size)return null;
  const included=[...results].filter(([,value])=>value.included).map(([item])=>item),excluded=[...results].filter(([,value])=>!value.included).map(([item])=>item);
  if(results.has('配件')&&results.get('配件').included===false&&included.length)return null;
  const english=item=>definitions.find(([name])=>name===item)?.[1]||'accessories';
  let reply=language==='en'?'I checked this item’s accessory description. ':'我查了这款的配件说明，';
  if(language==='en')reply+=[included.length?'it explicitly includes '+included.map(english).join(', '):'',excluded.length?'it explicitly excludes '+excluded.map(english).join(', '):''].filter(Boolean).join('; ')+'.';
  else reply+=[included.length?'明确标注随货包含'+included.join('、'):'',excluded.length?'明确标注不含'+excluded.join('、'):''].filter(Boolean).join('；')+'。';
  if(inquiry.general)reply+=language==='en'?' These are the accessories explicitly listed in the available information.':'这是当前资料中明确写明的配件范围。';
  const used=new Set([...results.values()].flatMap(value=>[...value.sourceIds]));
  return {mode:'official-product-accessory',action:'answer',answerScope:'knowledge',knowledgeCoverage:'complete',conversationIntent:'shopping',reply,
    reason:'根据当前店铺、当前商品的明确随货配件文字回答；未用照片中出现配饰、商品标题或未提供字段推测是否赠送。',
    sources:sources.filter(source=>used.has(source.id)),model:null,usage:null,
    accessoryReference:{accountId,nativeProductId:pid,items:[...results].map(([item,value])=>({item,included:value.included})),checkedAt:new Date(at).toISOString()}};
}
