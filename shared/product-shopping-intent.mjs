import {sentRecommendationCards,sentRecommendationShoppingContext}from'./product-recommendation-context.mjs';

const normalize=value=>String(value||'').normalize('NFKC').toLowerCase().replace(/\s+/g,'');
const categories=[
  {key:'down-jacket',category:'羽绒服',pattern:/羽绒服?|鸭绒服?|鹅绒服?|down\s*jacket/gi},
  {key:'padded-jacket',category:'棉服',pattern:/棉服|棉衣|棉袄/gi},
  {key:'coat',category:'大衣',pattern:/大衣|毛呢外套/gi},
  {key:'jeans',category:'牛仔裤',pattern:/牛仔裤|牛仔阔腿裤|弯刀牛仔裤/gi},
  {key:'dress',category:'连衣裙',pattern:/连衣(?:长|長)?裙|連衣(?:长|長)?裙|连身裙|連身裙/gi},
  {key:'skirt-separate',category:'半身裙',pattern:/半身(?:中长|中長|长|長|短)?裙|半裙/gi},
  {key:'long-skirt',category:'长裙',pattern:/长裙|長裙/gi},
  {key:'skirt',category:'裙子',pattern:/裙子|裙装|裙裝|短裙/gi},
  {key:'sweater',category:'毛衣',pattern:/毛衣|针织衫/gi},
  {key:'shirt',category:'衬衫',pattern:/衬衫|衬衣/gi},
  {key:'hoodie',category:'卫衣',pattern:/卫衣/gi},
  {key:'pants',category:'裤子',pattern:/裤子|褲子|长裤|長褲|短裤|短褲|阔腿裤|闊腿褲|直筒裤|直筒褲|休闲裤|休閒褲|运动裤|運動褲/gi},
  {key:'outerwear',category:'外套',pattern:/外套|夹克|夾克|风衣|風衣/gi},
  {key:'top',category:'上衣',pattern:/上衣|t恤|短袖|长袖|長袖|打底衫/gi},
];
const metaOf=message=>{try{return typeof message.meta==='string'?JSON.parse(message.meta):message.meta||{};}catch{return {};}};
const serviceRequest=text=>/转人工|找人工|人工客服|退款|退货|换货|发票|开票|改地址|改收货|修改订单|改尺码|换尺码/.test(text);
const negativePrefix=prefix=>/(?:不(?:要|想买|想要|想看|买|选|考虑|需要|喜欢)|别(?:给我|帮我|再)?(?:推荐|选|挑|找)|不要(?:给我|帮我)?(?:推荐)?|不是让你推荐|不是(?:要买|要|买)?|并非)[^但而我推给,，。.!！?？;；\n]{0,8}$/.test(prefix);
function categoryMatches(text){
  const matches=[];
  for(const item of categories){
    for(const match of text.matchAll(item.pattern)){
      const prefix=text.slice(Math.max(0,match.index-24),match.index);
      const negative=negativePrefix(prefix);
      matches.push({item,start:match.index,end:match.index+match[0].length,negative});
    }
  }
  // "半身长裙" and "连衣长裙" are single garment choices. Do not
  // mistake the nested 长裙 token for a competing category.
  const scoped=matches.filter(match=>match.item.key!=='long-skirt'||!matches.some(other=>['dress','skirt-separate'].includes(other.item.key)&&other.start<=match.start&&other.end>=match.end));
  const all=scoped.map(match=>match.item);
  let positive=[...new Map(scoped.filter(match=>!match.negative).map(match=>[match.item.key,match.item])).values()];
  if(positive.some(item=>['dress','skirt-separate','long-skirt'].includes(item.key)))positive=positive.filter(item=>item.key!=='skirt');
  if(positive.some(item=>['dress','skirt-separate'].includes(item.key)))positive=positive.filter(item=>item.key!=='long-skirt');
  if(positive.some(item=>item.key==='jeans'))positive=positive.filter(item=>item.key!=='pants');
  if(positive.some(item=>['down-jacket','padded-jacket','coat'].includes(item.key)))positive=positive.filter(item=>item.key!=='outerwear');
  if(positive.some(item=>['sweater','shirt','hoodie','outerwear','down-jacket','padded-jacket','coat'].includes(item.key)))positive=positive.filter(item=>item.key!=='top');
  return {all,positive};
}

const shoppingMeta=meta=>meta.mode==='product-shopping'||meta.mode==='product-recommendation'||meta.clarification?.kind==='shopping';
const hardShoppingBoundary=message=>{
  const meta=metaOf(message);
  return ['human','system'].includes(message.role)||meta.handoffBlocking===true
    ||meta.action==='handoff'&&(meta.trainingRuleId||['invoice','after-sales'].includes(meta.handoffCategory))
    ||message.role==='assistant'&&(meta.endsPreviousTopic===true||meta.ordinaryConversation?.endsPreviousTopic===true||meta.ordinaryConversation?.resetsOrderContext===true)
    ||message.role==='buyer'&&(meta.msgType&&meta.msgType!=='text'||serviceRequest(normalize(message.body)));
};
function buyerContext(history){
  const messages=[];
  for(const message of history.slice(-24).toReversed()){
    const meta=metaOf(message);
    if(hardShoppingBoundary(message))break;
    if(message.role!=='buyer')continue;
    if(meta.msgType&&meta.msgType!=='text'||serviceRequest(normalize(message.body)))break;
    messages.unshift(normalize(message.body));
  }
  return messages;
}

function scopedShoppingHistory(history,accountId){
  const recent=(Array.isArray(history)?history:[]).slice(-48);
  let start=0;
  for(let index=0;index<recent.length;index++){
    const message=recent[index],meta=metaOf(message);
    const scopes=[meta.accountId,meta.recommendation?.accountId,meta.productCard?.accountId,...(Array.isArray(meta.productCards)?meta.productCards.map(card=>card?.accountId):[])].filter(value=>typeof value==='string'&&value);
    const orderTopic=message.role==='buyer'&&/订单|物流|快递|发货|下单了|已经买|已付款/.test(normalize(message.body));
    if(hardShoppingBoundary(message)||orderTopic||accountId&&scopes.some(value=>value!==accountId))start=index+1;
  }
  return recent.slice(start);
}

const particularWarmth=value=>/(?:特别|非常|超级|超|更|最|很|嘎嘎)?(?:保暖|暖和|防寒)|嘎嘎冷|特别冷|非常冷|严寒|极寒|寒冷/.test(value);
const warmthSearch=value=>!/(?:这|那|本)(?:一)?(?:款|件|个|商品|衣服)|它/.test(value)
  &&/(?:有没有|有无|有没|还有|有更|想要|想找|给我|推荐|找|要).{0,16}(?:保暖|暖和|防寒)|(?:保暖|暖和|防寒).{0,10}(?:的款|款式|款啊|款吗|的有吗|的有没有)|^(?:更|特别|非常|最|很)(?:保暖|暖和|防寒)(?:一点|些)?的(?:款|款式)?[啊呀呢吧。！!?？]*$/.test(value);
const alternativeSearch=value=>/(?:换|换成|来|看看|推荐|找|选|挑).{0,8}(?:其他|其它|别的|另一|另外)|(?:有没有|还有|有).{0,6}(?:其他|其它|别的|另外|另一).{0,8}(?:款|件|推荐|吗|呢|啊)|(?:其他|其它|别的|另外|另一).{0,8}(?:款|件).{0,8}(?:推荐|看看|有吗)|^还有吗[?？。！!]*$/.test(value);
const shortMoreQuestion=value=>/^(?:(?:(?:就|只有|只|仅|才|就只有)(?:这|那|这一|那一|一|1)(?:款|件)|(?:一|1)(?:款|件))(?:吗|嘛|么)|还有(?:吗|嘛|么|呢|啊|呀|没有)|(?:还有|有没有)(?:其他|其它|别的)(?:款|件|的)?(?:吗|嘛|么|呢|啊|呀)|再(?:来|推荐|发)(?:一|几|两|2)?(?:款|件))+$/u.test(value.replace(/[\s，,。！？!?]/gu,''));
const rejectCurrent=value=>/(?:不想要|不想买|不要|不喜欢|不考虑|不选|不买|不想看).{0,6}(?:这|那|本)(?:一)?(?:款|件|个|商品|衣服)|(?:这|那|本)(?:一)?(?:款|件|个|商品|衣服).{0,6}(?:不喜欢|不要|不想要|不考虑|不买|不想买)/.test(value);

function rejectedProductIds(history,accountId,excludeDelivered){
  const delivered=new Set(),excluded=new Set();
  for(const message of history){
    for(const card of sentRecommendationCards(message,accountId))delivered.add(card.id);
    if(message.role==='buyer'){
      const text=normalize(message.body);
      if(rejectCurrent(text)||alternativeSearch(text)||warmthSearch(text))for(const id of delivered)excluded.add(id);
    }
  }
  if(excludeDelivered)for(const id of delivered)excluded.add(id);
  return [...excluded];
}

function coldPreferences(parts,initial={}){
  const preferences={...initial};
  for(const text of parts){
    if(/(?:春天|春季|夏天|夏季|秋天|秋季)/.test(text)&&!/冬天|冬季|秋冬|冬款/.test(text)){delete preferences.season;delete preferences.warmth;delete preferences.climate;}
    if(/冬天|冬季|秋冬|冬款|过冬/.test(text)&&!/(?:不(?:是|在|要)?|非)冬天|不要冬款/.test(text))preferences.season='winter';
    if(/不在东北|不是东北|不去东北/.test(text)){delete preferences.region;delete preferences.climate;}
    else if(/东北/.test(text))preferences.region='东北';
    const noWarmth=/(?:不要|不用|不需要|不想要|(?<!特)别).{0,5}(?:保暖|暖和|防寒|很厚|加厚)|(?:不冷|不太冷)/.test(text);
    if(noWarmth){delete preferences.warmth;delete preferences.climate;continue;}
    if(particularWarmth(text))preferences.warmth='high';
    if(/嘎嘎冷|特别冷|非常冷|严寒|极寒|(?:东北.{0,12}冷)|(?:零下|负)\d+度/.test(text)){preferences.climate='very-cold';preferences.warmth='high';preferences.season='winter';}
  }
  return preferences;
}

function shoppingPreference(value){
  if(!value||value.length>180||serviceRequest(value)||/https?:\/\/|www\.|[?？]|怎么|什么|为何|为什么|材质|面料|填充|含绒|发货|快递|物流|订单|洗涤|清洗/.test(value))return false;
  return /短款|中长款|长款|短的|长的|连帽|立领|宽松|合身|修身|预算|价位|你看着|看着推荐|你来选|你来挑|你挑|随意|\d+(?:\.\d+)?(?:元|块|以内|以下|左右|上下|到|-|~)|^\d{1,5}(?:\.\d{1,2})?[。！!]*$|^(?:就要|想要|要)?(?:黑色|白色|米色|灰色|咖色|棕色|蓝色|红色|粉色|都可以|都行|随便|没要求|可以|能接受|不接受|只要羽绒服)(?:的|呀|啊|吧)?[。！!]*$/.test(value)
    ||categoryMatches(value).all.length>0;
}

function pendingShoppingCategory(question,history){
  if(!shoppingPreference(question))return null;
  const recent=history.slice(-24);
  let previous,index=-1;
  for(let cursor=recent.length-1;cursor>=0;cursor--){
    const message=recent[cursor],meta=metaOf(message);
    if(hardShoppingBoundary(message))return null;
    if(message.role!=='buyer'){
      const softWait=message.role==='assistant'&&meta.action==='handoff'&&meta.handoffBlocking===false&&!meta.trainingRuleId&&!['invoice','after-sales'].includes(meta.handoffCategory);
      if(softWait)continue;
      previous=message;index=cursor;break;
    }
    if(!shoppingPreference(normalize(message.body)))return null;
  }
  if(index<0)return null;
  const meta=metaOf(previous),clarification=meta.clarification;
  if(previous.role!=='assistant'||meta.action!=='clarify'||!shoppingMeta(meta)||meta.handoffCategory)return null;
  if(clarification?.stage==='unverified-catalog'&&/^(?:可以|能接受|都可以|都行|好)(?:的|呀|啊|吧)?[。！!]*$/.test(question))return {key:null,category:null};
  // A previous generic prompt may itself have lost the buyer's category.
  // The buyer's latest named choice is more authoritative than that prompt.
  for(const body of buyerContext(recent).toReversed()){
    const named=categoryMatches(body);
    if(named.all.length)return named.positive.length===1?named.positive[0]:{key:null,category:null};
  }
  return categories.find(item=>item.category===clarification?.category)||{key:null,category:null};
}

function lengthPreferences(text){
  let length=null;const excluded=new Set();
  for(const match of text.matchAll(/中长裙|中長裙|长裙|長裙|长款|長款|长裤|長褲|过膝|過膝|短裙|短款|短裤|短褲|短的|长的|長的|长一点|長一點|短一点/g)){
    const value=/^短/.test(match[0])?'short':'long';
    if(negativePrefix(text.slice(Math.max(0,match.index-24),match.index))){excluded.add(value);if(length===value)length=null;}
    else{length=value;excluded.delete(value);}
  }
  return {length,excluded:[...excluded]};
}

function preferencesFor(category,question,history,initial={}){
  const parts=[question],isSkirt=item=>['dress','skirt','long-skirt','skirt-separate'].includes(item?.key),isOuterwear=item=>['outerwear','down-jacket','padded-jacket','coat'].includes(item?.key);
  for(const body of buyerContext(history).toReversed()){
    const named=categoryMatches(body).positive;
    if(named.length&&(!named.some(item=>item.key===category.key)&&!(isSkirt(category)&&named.every(isSkirt))&&!(isOuterwear(category)&&named.every(isOuterwear))))break;
    parts.unshift(body);
  }
  const text=parts.join('\n'),preferences=coldPreferences(parts,initial);
  const {length,excluded}=lengthPreferences(text);
  if(length)preferences.length=length;
  else if(category.key==='long-skirt'&&!excluded.includes('long'))preferences.length='long';
  if(excluded.length)preferences.excludedLengths=excluded;
  const delegatedText=text.replace(/(?:不要|不用|不想|别).{0,4}(?:随便|随意|你看着|看着推荐)/g,'');
  if(/你看着|看着推荐|你来选|你来挑|你挑|随便|随意|都行|都可以|没要求|无所谓/.test(delegatedText))preferences.delegated=true;
  return Object.keys(preferences).length?preferences:null;
}

const categoryFamily=key=>['dress','skirt','long-skirt','skirt-separate'].includes(key)?'skirt':['outerwear','down-jacket','padded-jacket','coat'].includes(key)?'outerwear':['pants','jeans'].includes(key)?'pants':key;
function historyForCategory(history,category){
  let boundary=-1;
  for(let index=0;index<history.length;index++){
    const message=history[index],meta=metaOf(message);let named=[];
    if(message.role==='buyer')named=categoryMatches(normalize(message.body)).positive;
    else if(message.role==='assistant'){
      const remembered=meta.recommendation||meta.clarification;
      const found=categories.find(item=>item.key===remembered?.key||item.category===remembered?.category);
      if(found)named=[found];
    }
    if(named.length&&named.every(item=>categoryFamily(item.key)!==categoryFamily(category.key)))boundary=index;
  }
  return history.slice(boundary+1);
}

/** Buying/recommendation intent only; a material question is not a request to shop. */
export function productShoppingIntent(question,history=[],{accountId}={}){
  const current=normalize(question);
  if(!current||serviceRequest(current))return null;
  history=scopedShoppingHistory(history,accountId);
  const delivered=history.flatMap(message=>sentRecommendationCards(message,accountId));
  const previousShopping=history.map(message=>sentRecommendationShoppingContext(message,accountId)).filter(Boolean).at(-1);
  const shortMore=shortMoreQuestion(current),continuationRequest=shortMore&&delivered.length>0;
  if(shortMore&&!continuationRequest)return null;
  const previousBuyer=buyerContext(history).at(-1)||'';
  const refinement=warmthSearch(current)||/^(?:是|就是|我说的是)?(?:款|款啊|款呀|款式|保暖的款)(?:啊|呀|呢|吗|[?？。！!])*$/u.test(current)&&warmthSearch(previousBuyer);
  const rejectedCurrent=rejectCurrent(current),alternativeRequest=alternativeSearch(current)||rejectedCurrent||continuationRequest;
  // "你推荐的这款是羽绒吗" refers to an earlier recommendation. It does
  // not request a new recommendation or authorize sending another product.
  const intentText=current
    .replace(/(?:(?:你|您|主播|刚才|之前|上面)推荐的|推荐的)(?:这|那)?(?:一)?(?:款|件|个|商品)?/g,'这款')
    .replace(/(?:你|您|主播|刚才|之前|上面)推荐(?:这|那)(?:一)?(?:款|件|个)/g,'这款')
    .replace(/(?:不要|别|不用|不需要)(?:(?:再|先|你|您|帮我|给我|帮忙|麻烦){0,3}(?:发|给|弹|推|甩|丢|上)[^,，。.!！?？;；\n]{0,12})?链接/g,'')
    .replace(/不是(?:要|想|打算|准备)?(?:买|购买|推荐)/g,'')
    .replace(/(?:不(?:想|要|用|需要|打算)|别|不用|无需)(?:再|先|你|您|帮我|给我|帮忙|麻烦){0,3}(?:买|购买|推荐|介绍|发|给|弹|找|挑|选)/g,'');
  const recommendations=[...intentText.matchAll(/推荐|帮.{0,6}(?:挑|选|找)|挑选|选(?:一|几)(?:款|件)|找.{0,6}(?:一款|一件|几款)/g)];
  const link=intentText.match(/(?:发|给|弹|推|上|来|(?<!不)要|求|找|推荐|甩|丢|下|一下)[^,，。.!！?？;；\n]{0,18}(?:商品)?链接|链接(?:发|给|来|呢|在哪里|在哪|怎么找)|(?:商品)?链接(?:啊|呀|呢|吧)?$/);
  const requestLink=!!link;
  const purchase=intentText.match(/(?:想|要|打算|准备|需要).{0,3}(?:买|购买)|买(?:一|几|个|件|款)|购买/);
  let selected=categoryMatches(current);
  const targetStart=recommendations.at(-1)?.index??link?.index??purchase?.index;
  const target=targetStart===undefined?'':intentText.slice(targetStart);
  const selectionTarget=target.split(/搭配|穿搭|怎么搭|怎么配|如何搭|如何配/)[0],targetCategories=categoryMatches(selectionTarget);
  if(targetCategories.all.length)selected=targetCategories;
  const pointsAtCurrent=/(?:这|那|本)(?:一)?(?:款|件|个|商品|衣服)|它/.test(current);
  const namesNewTarget=targetCategories.positive.length>0&&!/(?:这|那|本)(?:一)?(?:款|件|个|商品|衣服)|它/.test(selectionTarget);
  const styling=/搭配|穿搭|怎么搭|怎么配|如何搭|如何配|\b(?:styling|outfit|pair|match)\b/.test(intentText);
  // "有推荐吗" in an outfit question asks for styling advice, not a new
  // catalog search. An explicit purchase/link request or a named category
  // after the recommendation verb can still request another garment.
  if(styling&&!purchase&&!requestLink&&!(recommendations.length&&namesNewTarget))return null;
  if(pointsAtCurrent&&!recommendations.length&&!namesNewTarget&&!alternativeRequest)return null;
  const availability=selected.positive.some(item=>{
    const match=[...current.matchAll(item.pattern)][0];
    return match&&(/(?:有没有|是否有|有卖|有|卖不卖|卖)$/.test(current.slice(0,match.index))||/^(?:有吗|有卖吗|还有吗|卖吗|吗)/.test(current.slice(match.index+match[0].length))&&/有|卖/.test(current));
  });
  const pending=pendingShoppingCategory(current,Array.isArray(history)?history:[]);
  const preferenceStatement=selected.positive.length>0&&/(?:喜欢|喜歡|想看|想要|要的是|说的是|說的是|我都说|我都說|只要|就要|偏爱|偏愛)/.test(current);
  if(!recommendations.length&&!requestLink&&!purchase&&!availability&&!pending&&!preferenceStatement&&!refinement&&!alternativeRequest)return null;
  let choices=selected.positive;
  // A clear new category wins. Only missing categories may come from the
  // buyer's own recent messages; never borrow one from an AI correction.
  if(!selected.all.length&&pending)choices=pending.key==='long-skirt'&&(lengthPreferences(current).length==='short'||lengthPreferences(current).excluded.includes('long'))?[categories.find(item=>item.key==='skirt')]:[pending];
  else if(!selected.all.length){
    for(const text of buyerContext(Array.isArray(history)?history:[]).toReversed()){
      const previous=categoryMatches(text);if(previous.all.length){choices=previous.positive;break;}
    }
  }
  if(!choices.length&&continuationRequest&&previousShopping){const known=categories.find(item=>item.key===previousShopping.key&&item.category===previousShopping.category)||categories.find(item=>item.category===previousShopping.category);if(known)choices=[known];}
  const category=choices.length===1?choices[0]:null;
  const remembered=continuationRequest&&previousShopping&&category?.category===previousShopping.category?previousShopping.preferences:{};
  const targetHistory=category?historyForCategory(history,category):history;
  // Climate belongs to the buyer. Length, cut and rejected garment identities
  // belong to the current clothing task and cannot leak from coats into pants.
  const ambient=category?coldPreferences([...buyerContext(history),current],remembered):remembered;
  const preferences=category?preferencesFor(category,current,targetHistory,ambient):null;
  const excludeProductIds=rejectedProductIds(targetHistory,accountId,refinement||alternativeRequest);
  return {category:category?.category||null,key:category?.key||null,requestLink,recommendation:true,...(preferences?{preferences}:{}),
    ...(refinement?{refinement:true}:{}),...(alternativeRequest?{alternativeRequest:true}:{}),...(continuationRequest?{continuationRequest:true}:{}),...(rejectedCurrent?{rejectedCurrent:true}:{}),...(excludeProductIds.length?{excludeProductIds}:{})};
}
