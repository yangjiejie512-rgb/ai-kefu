// A cached catalog locates candidates; only a new same-shop product/get result
// can authorize a recommendation. This service neither creates knowledge nor
// reuses an earlier product's knowledge/actions.
import {needsHighWarmth,productWarmthEvidence}from'./product-warmth.mjs';
import {sentRecommendationCards}from'../shared/product-recommendation-context.mjs';
import{semanticShoppingConstraints}from'./semantic-shopping-constraints.mjs';
const object=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const nativeId=value=>typeof value==='string'&&/^\d{1,32}$/.test(value)?value:null;
const normalize=value=>typeof value==='string'?value.normalize('NFKC').replace(/\s+/gu,' ').trim():'';
const down=/羽[绒絨](?!服|衣|棉|外套|[裤褲]|裙|制品)|[鸭鴨鹅鵝][绒絨]|\b(?:duck|goose)\s+down\b|\bdown\b/iu;
const imitation=/羽[绒絨]棉|仿(?:羽[绒絨]|[鸭鴨鹅鵝][绒絨])|人造羽[绒絨]|\b(?:synthetic|faux|imitation)\s+down\b|\bdown\s+alternative\b/iu;
const notDown=/(?:不含|没有|沒有|无|無|非)[^。；;\n]{0,6}(?:羽[绒絨]|[鸭鴨鹅鵝][绒絨])|\b(?:no|without)\s+(?:duck\s+|goose\s+)?down\b|\bdown[- ]free\b/iu;
const synthetic=/聚[酯脂]|涤[纶綸]|滌綸|化[纤纖]|人造[纤纖]|棉|\b(?:polyester|synthetic\s+fib(?:er|re)|cotton)\b/iu;
const fillingKey=/填充|充填|[绒絨][种種]|内胆材[质質]|保暖填料|\b(?:fill(?:ing)?(?: material)?|insulation)\b/iu;
const categoryTitle=/羽[绒絨](?:服|衣|外套|大衣|夹克|夾克)|\bdown\s+(?:jacket|coat|parka)\b/iu;
const outerwearTitle=/外套|夹克|夾克|大衣|\b(?:jacket|coat|parka)\b/iu;
const cottonTitle=/棉服|棉衣|棉袄|棉襖/u;
const MAX_CANDIDATES=8;
const MAX_COLD_CANDIDATES=32;
const exactStyle=value=>typeof value==='string'&&value.trim()===value&&value.length>0&&value.length<=200&&!/[\x00-\x1f\x7f]/u.test(value)?value:null;
const garmentCategories=Object.freeze({
  'down-jacket':'羽绒服','padded-jacket':'棉服',coat:'大衣',jeans:'牛仔裤',dress:'连衣裙',sweater:'毛衣',shirt:'衬衫',hoodie:'卫衣',skirt:'裙子','long-skirt':'长裙','skirt-separate':'半身裙',pants:'裤子',outerwear:'外套',top:'上衣',
});
const categoryOf=intent=>{
  if(!object(intent))return null;
  const category=normalize(intent.category).replace(/羽絨服/g,'羽绒服');
  const key=typeof intent.key==='string'?intent.key:Object.keys(garmentCategories).find(key=>garmentCategories[key]===category);
  return key&&garmentCategories[key]===category?{key,category}:null;
};
const safePreferences=value=>object(value)?{
  ...(['long','short'].includes(value.length)?{length:value.length}:{}),
  ...(Array.isArray(value.excludedLengths)?{excludedLengths:[...new Set(value.excludedLengths.filter(length=>['long','short'].includes(length)))]}:{}),
  ...(['separate','dress'].includes(value.type)?{type:value.type}:{}),
  ...(value.delegated===true?{delegated:true}:{}),
  ...(value.season==='winter'?{season:'winter'}:{}),
  ...(value.warmth==='high'?{warmth:'high'}:{}),
  ...(value.region==='东北'?{region:'东北'}:{}),
  ...(value.climate==='very-cold'?{climate:'very-cold'}:{}),
}:{};
const skirtTitle=/(?:半身裙|半截裙|半裙|连衣裙|連衣裙|长裙(?!摆)|長裙(?!擺)|短裙|中裙|裙子|\b(?:skirt|dress)\b)/iu;
const longSkirtTitle=/(?:长裙(?!摆)|長裙(?!擺)|(?:长款|長款|中长款|中長款|过膝|過膝|及踝|拖地|及膝)[^。；;\n]{0,16}(?:半身裙|半截裙|半裙|连衣裙|連衣裙|裙子)|(?:半身裙|半截裙|半裙|连衣裙|連衣裙|裙子)[^。；;\n]{0,24}(?:长款|長款|中长款|中長款|过膝|過膝|及踝|拖地)|\b(?:maxi|long|midi)\s+(?:skirt|dress)\b)/iu;
const shortSkirtTitle=/(?:短裙|迷你裙|超短裙|短款[^。；;\n]{0,16}(?:半身裙|半截裙|半裙|连衣裙|連衣裙|裙子)|(?:半身裙|半截裙|半裙|连衣裙|連衣裙|裙子)[^。；;\n]{0,24}短款|\bmini\s+(?:skirt|dress)\b)/iu;
const separateTitle=/(?:半身(?:中长|中長|长|長|短)?裙|半截裙|半裙|\bskirt\b)/iu;
const dressTitle=/(?:连衣(?:中长|长|短)?裙|連衣(?:中長|長|短)?裙|\bdress\b)/iu;
const nonSkirtTitle=/(?:裙裤|裙褲|裤裙|褲裙|长裙摆|長裙擺|裙摆(?:小衫|马甲|上衣)|裙擺(?:小衫|馬甲|上衣))/u;
function garmentTitleMatches(title,key){
  if(['skirt','long-skirt','skirt-separate','dress'].includes(key)){
    if(nonSkirtTitle.test(title)||!skirtTitle.test(title))return false;
    if(key==='dress')return dressTitle.test(title);
    if(key==='skirt-separate')return separateTitle.test(title)&&!dressTitle.test(title);
    return true;
  }
  if(key==='padded-jacket')return cottonTitle.test(title)&&!categoryTitle.test(title)&&!imitation.test(title);
  if(key==='coat')return /大衣|\b(?:overcoat|wool coat)\b/iu.test(title)&&!/连衣裙|連衣裙/u.test(title);
  if(key==='jeans')return /牛仔(?:裤|褲|阔腿裤|闊腿褲|弯刀裤|彎刀褲)|\bjeans\b/iu.test(title)&&!skirtTitle.test(title);
  if(key==='sweater')return /毛衣|针织衫|針織衫|\b(?:sweater|cardigan)\b/iu.test(title)&&!skirtTitle.test(title);
  if(key==='shirt')return /衬衫|襯衫|衬衣|襯衣|\b(?:shirt|blouse)\b/iu.test(title)&&!skirtTitle.test(title);
  if(key==='hoodie')return /卫衣|衛衣|\bhoodie\b/iu.test(title)&&!skirtTitle.test(title);
  if(key==='pants')return /裤|褲|\b(?:pants|trousers|jeans)\b/iu.test(title)&&!skirtTitle.test(title);
  if(key==='outerwear')return /外套|夹克|夾克|大衣|棉服|棉衣|棉袄|棉襖|羽绒服|羽絨服|\b(?:jacket|coat|parka)\b/iu.test(title)&&!skirtTitle.test(title);
  if(key==='top')return /上衣|小衫|T恤|短袖衫|长袖衫|長袖衫|衬衫|襯衫|衬衣|襯衣|卫衣|衛衣|毛衣|针织衫|針織衫|马甲|馬甲|背心|\b(?:top|shirt|blouse|sweater|hoodie|t-shirt|vest)\b/iu.test(title)&&!skirtTitle.test(title);
  return false;
}
const metaOf=message=>{try{return typeof message.meta==='string'?JSON.parse(message.meta):message.meta||{};}catch{return {};}};
const shoppingBoundary=message=>{
  const meta=metaOf(message);
  return ['human','system'].includes(message.role)||meta.handoffBlocking===true||meta.handoffCategory
    ||message.role==='buyer'&&meta.msgType&&meta.msgType!=='text';
};
function shoppingRequirements(question,history){
  const current=normalize(question),messages=Array.isArray(history)?history.slice(-24):[];
  const parts=[current];let stage=null,continuing=false,budgetRequested=false;
  // Only earlier buyer requirements in this shopping clarification chain can
  // fill a missing preference. Old assistant recommendations are not facts.
  for(const message of messages.toReversed()){
    if(shoppingBoundary(message))break;
    const meta=metaOf(message);
    if(message.role==='assistant'){
      if(meta.action!=='clarify'||meta.clarification?.kind!=='shopping'||!['羽绒服','羽絨服'].includes(meta.clarification.category))break;
      continuing=true;stage??=meta.clarification.stage||null;
      budgetRequested||=Array.isArray(meta.clarification.missing)&&meta.clarification.missing.includes('budget');continue;
    }
    if(message.role!=='buyer')continue;
    const text=normalize(message.body);
    if(!text||text===current)continue;
    if(!continuing)break;
    if(/https?:\/\/|www\.|退款|退货|换货|发票|开票|人工|订单|发货|物流|快递|材质|面料|填充|含绒/u.test(text))break;
    parts.unshift(text);
    if(/羽[绒絨]|[鸭鴨鹅鵝][绒絨]/u.test(text)&&/买|買|推荐|推薦|链接|鏈接|有没有|有卖/u.test(text))break;
  }
  const text=parts.join('\n');
  const unconstrained=/(?:都可以|都行|随便|隨便|没要求|沒有要求|不限|无所谓|無所謂)/u.test(text);
  const style=unconstrained||/短款|中长款|中長款|长款|長款|过膝|過膝|及膝|短一点|長一點|长一点|短的|长的|長的/u.test(text);
  const budget=unconstrained||/(?:预算|預算|价位|價位)\s*(?:是|在|为|為|大概|约|約)?\s*\d+(?:\.\d+)?|(?:不超过|不超過|不超|最多|至多|不高于|不高於)\s*\d+(?:\.\d+)?|\d+(?:\.\d+)?\s*(?:元|块钱?|塊錢?|以内|以內|以下|左右|上下)|\d+(?:\.\d+)?\s*(?:到|至|[-~～])\s*\d+(?:\.\d+)?/u.test(text);
  return {style,budget:budget||budgetRequested&&/^\d{1,6}(?:\.\d{1,2})?$/.test(current),stage};
}

function shoppingClarification({question,history,reason,details}){
  const preferences=shoppingRequirements(question,history),missing=[...(!preferences.style?['style']:[]),...(!preferences.budget?['budget']:[])];
  const repeated=preferences.stage==='unverified-catalog';
  const reply=repeated
    ?'我这边暂时还没查到能确认是羽绒服的链接。您如果有看中的商品卡片或款号，可以发来，我再帮您核对填充信息。'
    :missing.length===2?'您想看短款还是中长款的羽绒服，大概预算多少呢？'
    :missing[0]==='style'?'您想看短款还是中长款的羽绒服呢？'
    :missing[0]==='budget'?'大概预算多少呢？我再按您的要求核对商品。'
    :'这次暂时没查到填充资料已核实的羽绒服链接。您能接受其他保暖外套吗？';
  return {mode:'product-recommendation',action:repeated?'answer':'clarify',answerScope:'general',knowledgeCoverage:repeated?'complete':'needs-buyer-info',
    reply,reason,sources:[],attachments:[],model:null,usage:null,
    productMatch:{status:'unmatched',productId:null,reason:'当前商品查询尚未核实可发送的羽绒服，继续确认买家需求。'},
    recommendation:{category:'羽绒服',verified:false,...details},
    ...(repeated?{}:{clarification:{kind:'shopping',category:'羽绒服',stage:missing.length?'preferences':'unverified-catalog',missing}})};
}

function candidateGroups(rows){
  const seen=new Set(),distinct=[],duplicates=[];
  for(const row of rows){
    const key=row.sku||row.pid;
    if(seen.has(key))duplicates.push(row.pid);
    else{seen.add(key);distinct.push(row.pid);}
  }
  return {distinct,duplicates};
}
function rejectedProducts({intent,catalog,history,accountId}){
  const ids=new Set((Array.isArray(intent.excludeProductIds)?intent.excludeProductIds:[]).filter(nativeId));
  const styles=new Set((Array.isArray(intent.excludeStyleCodes)?intent.excludeStyleCodes:[]).map(exactStyle).filter(Boolean));
  for(const row of catalog.items){if(row.accountId&&row.accountId!==accountId)continue;if(ids.has(row.id)&&exactStyle(row.sku))styles.add(row.sku);}
  for(const message of Array.isArray(history)?history:[]){
    const meta=metaOf(message);
    for(const card of sentRecommendationCards(message,accountId)){
      if(!ids.has(card.id))continue;
      const style=exactStyle(card.sku)||(meta.recommendation?.accountId===accountId&&meta.recommendation.nativeProductId===card.id?exactStyle(meta.recommendation.styleCode):null);
      if(style)styles.add(style);
    }
  }
  for(const row of catalog.items)if((!row.accountId||row.accountId===accountId)&&styles.has(exactStyle(row.sku))&&nativeId(row.id))ids.add(row.id);
  return {excludeProductIds:[...ids],excludeStyleCodes:[...styles]};
}

function applyWarmth(verified,card,intent){
  if(!verified.facts)return verified;
  const preferences=safePreferences(intent.preferences);
  const sources=Array.isArray(card.officialProductEvidence)?card.officialProductEvidence:[card.officialProductEvidence];
  const conditions=intent.semanticTask?.source==='shopping-task-interpreter'?semanticShoppingConstraints(sources,intent.semanticTask.requestedPreferences,{key:intent.key}):{facts:[]};
  if(!conditions.facts)return {reason:conditions.reason};
  const proof=productWarmthEvidence(sources,preferences);
  if(!proof.facts)return {reason:proof.reason};
  return {...verified,facts:[...new Map([...verified.facts,...conditions.facts,...proof.facts].map(fact=>[fact.path+'\0'+fact.text,fact])).values()],
    ...(proof.warmthProof?{warmthProof:proof.warmthProof,rankScore:proof.rankScore}:{})};
}
const winterPriority=title=>(/冬|winter/iu.test(title)?4:0)+(/加厚|保暖|蓬松|面包|[鸭鴨鹅鵝][绒絨]|puffer/iu.test(title)?2:0)-(/薄款|轻薄|輕薄|春夏|夏季|summer/iu.test(title)?2:0);

function fresh(value,startedAt,at){
  const stamp=typeof value==='string'?Date.parse(value):NaN;
  return Number.isFinite(stamp)&&stamp>=startedAt-1000&&stamp<=at+1000&&at-stamp<60000;
}

export function verifiedDownRecommendation(card,accountId,pid,startedAt,at){
  if(!object(card)||card.accountId!==accountId||card.id!==pid||!Number.isInteger(card.status)||!normalize(card.title)
    ||!fresh(card.checkedAt,startedAt,at)||typeof card.isCurrent==='function'&&!card.isCurrent())return {reason:'商品未通过本店当前在售状态核验。',requiresHandoff:true};
  if(card.status!==5)return {reason:'候选商品当前不在售，不能发送购买推荐。'};
  const product=card.officialProduct;
  if(!object(product)||product.accountId!==accountId||product.nativeProductId!==pid||product.status!==5||product.dataType!==1
    ||!fresh(product.fetchedAt,startedAt,at))return {reason:'商品未返回可核实的本店当前线上详情。',requiresHandoff:true};
  const title=normalize(card.title);
  if((!categoryTitle.test(title)&&!outerwearTitle.test(title))||imitation.test(title)||notDown.test(title)||cottonTitle.test(title))return {reason:'商品最新名称与真实羽绒服类别不一致。'};
  const sources=Array.isArray(card.officialProductEvidence)?card.officialProductEvidence:[card.officialProductEvidence];
  if(!sources.length||sources.some(source=>!object(source)||source.source!=='wechat-official-online-product'
    ||typeof source.id!=='string'||!source.id||source.accountId!==accountId||source.nativeProductId!==pid||source.status!==5||source.dataType!==1
    ||!fresh(source.fetchedAt,startedAt,at)))return {reason:'商品详情来源、店铺或商品编号无法一致核实。',requiresHandoff:true};
  const facts=[];
  for(const source of sources){
    const description=normalize(source.description);
    if(imitation.test(description)||notDown.test(description))return {reason:'官方商品详情含仿羽绒或非羽绒说明，不能当作羽绒服推荐。'};
    for(const attr of Array.isArray(source.attrs)?source.attrs:[]){
      const name=normalize(attr?.name),value=normalize(attr?.value);
      if(!fillingKey.test(name))continue;
      if(imitation.test(value)||notDown.test(value)||synthetic.test(value))return {reason:'官方填充参数存在非羽绒或聚酯等填充冲突，不能按羽绒服推荐。'};
      if(down.test(value))facts.push({text:name+'：'+value,path:typeof attr.sourcePath==='string'?attr.sourcePath:'product.attrs',sourceId:source.id});
    }
    // Parse explicit filling statements only. A title, comparison, SKU label,
    // or polyester shell fabric does not establish what the filling contains.
    const raw=typeof source.description==='string'?source.description:'';
    for(const clause of raw.split(/[。；;\n]+/u)){
      const match=clause.match(/(?:填充物|填充材[质質]|填充成分|填充料|充填物|filling(?: material)?|insulation)\s*(?:是|为|為|采用|採用|[:：=])?\s*([^。；;\n]{1,300})/iu);
      if(!match)continue;
      const value=normalize(match[1].split(/[,，]\s*(?:面料|表布|里料|里布|shell|lining)\s*(?:成分|材[质質])?\s*[:：=]/iu)[0]);
      if(imitation.test(value)||notDown.test(value)||synthetic.test(value))return {reason:'官方详情的填充说明存在非羽绒或聚酯等填充冲突，不能按羽绒服推荐。'};
      if(down.test(value))facts.push({text:'填充说明：'+value,path:'product.desc_info.desc',sourceId:source.id});
    }
  }
  if(!facts.length)return {reason:'候选只有名称或填充资料不完整，尚不能确认是真实羽绒服。'};
  return {title,facts:[...new Map(facts.map(fact=>[fact.text,fact])).values()].slice(0,4)};
}

// This is also called immediately before delivery. A cached category, a buyer
// screenshot or the earlier recommendation must not authorize the new card.
export function verifiedProductRecommendation(card,accountId,pid,startedAt,at,intent){
  const category=categoryOf(intent);
  if(!category)return {reason:'推荐品类无法确认，需要重新核实。',requiresHandoff:true};
  if(Array.isArray(intent.excludeProductIds)&&intent.excludeProductIds.includes(pid)
    ||Array.isArray(intent.excludeStyleCodes)&&exactStyle(card?.sku)&&intent.excludeStyleCodes.includes(card.sku))return {reason:'这款或同款链接已被当前买家排除，不再重复推荐。'};
  if(category.key==='down-jacket'){
    const verified=verifiedDownRecommendation(card,accountId,pid,startedAt,at);
    return verified.facts?applyWarmth({...verified,...category},card,intent):verified;
  }
  if(!object(card)||card.accountId!==accountId||card.id!==pid||!Number.isInteger(card.status)||!normalize(card.title)
    ||!fresh(card.checkedAt,startedAt,at)||typeof card.isCurrent==='function'&&!card.isCurrent())return {reason:'商品未通过本店当前状态核验。',requiresHandoff:true};
  if(card.status!==5)return {reason:'候选商品当前不在售，不能发送购买推荐。'};
  const product=card.officialProduct;
  if(!object(product)||product.accountId!==accountId||product.nativeProductId!==pid||product.status!==5||product.dataType!==1
    ||!fresh(product.fetchedAt,startedAt,at))return {reason:'商品未返回可核实的本店当前线上详情。',requiresHandoff:true};
  const sources=Array.isArray(card.officialProductEvidence)?card.officialProductEvidence:[card.officialProductEvidence];
  if(!sources.length||sources.some(source=>!object(source)||source.source!=='wechat-official-online-product'
    ||typeof source.id!=='string'||!source.id||source.accountId!==accountId||source.nativeProductId!==pid||source.status!==5||source.dataType!==1
    ||!fresh(source.fetchedAt,startedAt,at)))return {reason:'商品详情来源、店铺或商品编号无法一致核实。',requiresHandoff:true};
  const title=normalize(card.title),preferences=safePreferences(intent.preferences);
  if(!garmentTitleMatches(title,category.key))return {reason:'商品最新名称与买家要找的'+category.category+'不一致。'};
  const facts=[{text:'商品名称标注：'+title,path:'product.title',sourceId:sources[0].id}];
  if(['skirt','long-skirt','skirt-separate','dress'].includes(category.key)){
    const attrs=sources.flatMap(source=>(Array.isArray(source.attrs)?source.attrs:[]).map(attr=>({source,attr})));
    const lengthAttrs=attrs.filter(({attr})=>/裙长|裙長|长度类型|長度類型|衣长类型|衣長類型/u.test(normalize(attr?.name)));
    const longAttrs=lengthAttrs.filter(({attr})=>/^(?:长裙|長裙|中长裙|中長裙|长款|長款|中长款|中長款|过膝|過膝|及踝|拖地|及膝|long|maxi|midi)(?:$|[\s（(])/iu.test(normalize(attr?.value)));
    const shortAttrs=lengthAttrs.filter(({attr})=>/^(?:短裙|短款|迷你裙|超短裙|short|mini)(?:$|[\s（(])/iu.test(normalize(attr?.value)));
    const needsLong=category.key==='long-skirt'||preferences.length==='long'||preferences.excludedLengths?.includes('short');
    const needsShort=preferences.length==='short'||preferences.excludedLengths?.includes('long');
    if(needsLong&&needsShort)return {reason:'裙装长度需求相互冲突，需要先确认本次想看的长度。'};
    if(needsLong&&(shortSkirtTitle.test(title)||lengthAttrs.some(({attr})=>/短裙|短款|迷你|mini/iu.test(normalize(attr?.value)))))return {reason:'商品当前名称或裙长参数与长裙需求冲突。'};
    if(needsLong&&!longSkirtTitle.test(title)&&!longAttrs.length)return {reason:'候选是裙装，但尚未核实属于长裙，不能代替长裙推荐。'};
    if(needsLong){
      const proof=longAttrs[0];
      if(proof)facts.push({text:normalize(proof.attr.name)+'：'+normalize(proof.attr.value),path:typeof proof.attr.sourcePath==='string'?proof.attr.sourcePath:'product.attrs',sourceId:proof.source.id});
      else facts.push({text:'商品名称明确标注长裙或长款裙装。',path:'product.title',sourceId:sources[0].id});
    }
    if(needsShort&&(longSkirtTitle.test(title)||longAttrs.length))return {reason:'商品当前名称或裙长参数与短裙需求冲突。'};
    if(needsShort&&!shortSkirtTitle.test(title)&&!shortAttrs.length)return {reason:'候选是裙装，但尚未核实属于短裙。'};
    if(needsShort){
      const proof=shortAttrs[0];
      facts.push(proof?{text:normalize(proof.attr.name)+'：'+normalize(proof.attr.value),path:typeof proof.attr.sourcePath==='string'?proof.attr.sourcePath:'product.attrs',sourceId:proof.source.id}:{text:'商品名称明确标注短裙或短款裙装。',path:'product.title',sourceId:sources[0].id});
    }
    if(preferences.type==='separate'&&!separateTitle.test(title)||preferences.type==='dress'&&!dressTitle.test(title))return {reason:'商品当前类别与买家指定的裙装款式不一致。'};
  }
  return applyWarmth({title,facts,...category},card,intent);
}

function genericShoppingResponse({category,question,history,intent,reason,details}){
  const previous=(Array.isArray(history)?history:[]).slice(-24).findLast(message=>message.role==='assistant');
  const meta=metaOf(previous||{}),repeated=meta.clarification?.kind==='shopping'&&meta.clarification?.category===category.category&&meta.clarification?.stage==='unverified-catalog';
  const delegated=safePreferences(intent.preferences).delegated||/你看着推荐|您看着推荐|看着推荐|随便|隨便|都行|都可以|没要求/u.test(question);
  const reply='您要找的是'+category.category+'，这个需求我记住了。这次查询还没找到能确认符合要求的商品链接。'+(delegated||repeated?'如果您有看中的款号或款式图，也可以发来，我帮您对照商品资料找。':'您有偏好的颜色或款式图吗？我按这个方向继续核对。');
  return {mode:'product-recommendation',action:delegated||repeated?'answer':'clarify',answerScope:'general',knowledgeCoverage:delegated||repeated?'complete':'needs-buyer-info',reply,reason,
    sources:[],attachments:[],model:null,usage:null,productMatch:{status:'unmatched',productId:null,reason:'已记住买家想找的'+category.category+'，尚未核实可发送商品。'},
    recommendation:{...category,preferences:safePreferences(intent.preferences),verified:false,...details},
    ...(!(delegated||repeated)?{clarification:{kind:'shopping',...category,stage:'unverified-catalog',missing:[]}}:{})};
}

function recommendationReply(category,question){
  const current=normalize(question),name=category.category;
  if(/发|發|弹|彈|给|給/u.test(current)&&/链接|鏈接/u.test(current))return '好，我给您发这款'+name+'的商品卡片，点开就能看。';
  if(/我都说|我都說|已经说|已經說|听不懂|聽不懂/u.test(current))return '明白，您想看'+name+'。我按这个方向找到了这款，商品卡片发您看看。';
  if(/喜欢|喜歡|想要|长裙|長裙/u.test(current))return '按您说的'+name+'，先看看这款，商品卡片发您。';
  return '先看看这款'+name+'，我把商品卡片发给您。';
}

function moreShoppingResponse({accountId,category,preferences,exclusions={},reason,details={},previousMatch=null,semanticTask=null}){
  const onlyPrevious=details.searchComplete===true&&previousMatch;
  const reply=onlyPrevious?'目前店铺暂时只找到刚才那款符合您说的要求，我先不重复给您发同一款。'
    :details.searchComplete===true?'这次暂时还没找到其他符合您要求的新款，我先不重复发之前的款。'
    :details.queryUnavailable===true?'这会儿商品资料暂时查不了，先不给您乱推荐了。'
    :'目前暂时还没找到其他符合您要求的款，先不给您重复发同款了。';
  return {mode:'product-recommendation',action:'answer',answerScope:onlyPrevious?'knowledge':'general',knowledgeCoverage:'complete',reply,reason,
    sources:previousMatch?.sources||[],attachments:[],model:null,usage:null,
    recommendation:{...category,accountId,preferences:{...(semanticTask?.requestedPreferences||{}),...preferences},...(semanticTask?{semanticTask}:{}),...exclusions,verified:false,continuation:true,priorMatchVerified:!!onlyPrevious,...details},
    clarification:{kind:'shopping',...category,stage:'more-results',preferences}};
}

export function createProductRecommendations({db,readCatalog,refreshCatalog,verifyProduct,handoff,clock=()=>Date.now()}){
  if(!db||typeof readCatalog!=='function'||typeof verifyProduct!=='function'||typeof handoff!=='function')throw new TypeError('Scoped product recommendation readers and handoff are required');
  const refreshing=new Set();
  const validAccount=accountId=>typeof accountId==='string'&&!!db.prepare("SELECT 1 FROM channel_accounts WHERE id=? AND platform='wechat'").get(accountId);
  const refresh=accountId=>{
    if(typeof refreshCatalog!=='function'||refreshing.has(accountId))return;
    refreshing.add(accountId);
    Promise.resolve().then(()=>refreshCatalog(accountId)).catch(()=>{}).finally(()=>refreshing.delete(accountId));
  };
  const wait=(reason,details={},category={key:'down-jacket',category:'羽绒服'})=>({...handoff('manual'),mode:'product-recommendation',reason,sources:[],attachments:[],
    productMatch:{status:'unmatched',productId:null,reason:'买家已切换到新的商品类别，尚未核实推荐商品。'},
    recommendation:{...category,verified:false,...details},model:null,usage:null});

  return {async prepare({intent,accountId,question='',history=[]}={}){
    const category=categoryOf(intent),isDown=category?.key==='down-jacket';
    if(!category||intent.requestLink!==true&&intent.recommendation!==true||!validAccount(accountId))return null;
    const preferences=safePreferences(intent.preferences),highWarmth=needsHighWarmth(preferences);
    const excludedInput=new Set((Array.isArray(intent.excludeProductIds)?intent.excludeProductIds:[]).filter(nativeId));
    const previousCards=[...new Map((Array.isArray(history)?history:[]).slice(-48).flatMap(message=>sentRecommendationCards(message,accountId)).filter(card=>excludedInput.has(card.id)).map(card=>[card.id,card])).values()];
    const continuation=intent.continuationRequest===true&&previousCards.length>0;
    const waitHere=(reason,details={})=>continuation?moreShoppingResponse({accountId,category,preferences,semanticTask:intent.semanticTask,reason,details:{...details,searchComplete:false,queryUnavailable:true}}):wait(reason,details,category);
    let catalog;
    try{catalog=await readCatalog(accountId);}catch{return waitHere('本店商品目录暂时无法读取，尚未核实可推荐的'+category.category+'，需要人工继续核对。');}
    if(!validAccount(accountId))return waitHere('商品查询期间店铺关联已变化，需要重新核实。');
    if(!object(catalog)||!Array.isArray(catalog.items))return waitHere('本店商品目录返回格式无法核实，需要人工继续查找。');
    const exclusions=rejectedProducts({intent,catalog,history,accountId});
    intent={...intent,preferences,...exclusions};
    const rejectedIds=new Set(exclusions.excludeProductIds),rejectedStyles=new Set(exclusions.excludeStyleCodes);
    const stale=catalog.sync?.complete!==true||catalog.sync?.stale===true||catalog.sync?.needsRefresh===true;
    if(stale)refresh(accountId);
    const seen=new Set(),primary=[],secondary=[];
    for(const item of catalog.items){
      const pid=nativeId(item?.id),title=normalize(item?.title);
      if(!pid||seen.has(pid)||item.accountId&&item.accountId!==accountId||item.status!==5||rejectedIds.has(pid)||rejectedStyles.has(exactStyle(item.sku)))continue;
      const matches=isDown?((categoryTitle.test(title)||outerwearTitle.test(title))&&!imitation.test(title)&&!notDown.test(title)&&!cottonTitle.test(title)):garmentTitleMatches(title,category.key);
      if(!matches)continue;
      seen.add(pid);
      const preferLong=category.key==='long-skirt'||preferences.length==='long'||preferences.excludedLengths?.includes('short');
      const preferShort=preferences.length==='short'||preferences.excludedLengths?.includes('long');
      const primaryMatch=isDown?categoryTitle.test(title):preferLong?longSkirtTitle.test(title):preferShort?shortSkirtTitle.test(title):true;
      (primaryMatch?primary:secondary).push({pid,sku:exactStyle(item.sku)||'',priority:isDown||highWarmth?winterPriority(title):0,order:seen.size});
    }
    if(highWarmth)primary.sort((a,b)=>b.priority-a.priority||a.order-b.order);
    secondary.sort((a,b)=>b.priority-a.priority||a.order-b.order);
    const named=candidateGroups(primary),neutral=candidateGroups(secondary);
    const candidates=[...named.distinct,...neutral.distinct,...named.duplicates,...neutral.duplicates];
    let checked=0,technicalReason=null,verifiedCatalogReads=0,lastReason='当前目录候选中尚未找到可核实的'+category.category+'，不能据此判断全店是否有这类商品。';
    const qualified=[],budget=highWarmth?MAX_COLD_CANDIDATES:MAX_CANDIDATES,selectedCandidates=candidates.slice(0,budget),batchSize=highWarmth?3:1;
    const makeResult=({pid,card,verified})=>{
      const checkedAt=card.checkedAt;
      const styleCode=exactStyle(card.sku)||[...primary,...secondary].find(row=>row.pid===pid)?.sku||null;
      const source={id:`wechat-recommendation:${accountId}:${pid}`,source:'wechat-product-recommendation',accountId,nativeProductId:pid,status:5,dataType:1,
        title:verified.title+' · 微信实时商品核验',checkedAt,fetchedAt:checkedAt,
        body:['商品名称：'+verified.title,'本店官方接口当前核验状态：在售。',...verified.facts.map(fact=>fact.text)].join('\n'),
        sourcePaths:['product.title','product.status',...new Set(verified.facts.map(fact=>fact.path))],verifiedSourceIds:[...new Set(verified.facts.map(fact=>fact.sourceId))]};
      return {mode:'product-recommendation',action:'answer',answerScope:'knowledge',knowledgeCoverage:'complete',officialRecommendation:true,
        reply:highWarmth?'我按冬季加厚、偏保暖的要求选了一款，保暖用料有明确标注，您先看看。':isDown?'我刚核实了本店这款羽绒服，官方填充资料有明确标注。我把商品卡片发给您，您可以先看看款式。':recommendationReply(category,question),
        reason:highWarmth?'按买家严寒冬季偏保暖要求核实本店当前商品的季节、厚度和填充或保暖层；不根据营销标题保证东北具体温度下足够保暖。':isDown?'已按买家新类别需求核验本店实时在售状态及明确羽绒填充资料，未沿用上一款商品知识。':'已按买家明确的'+category.category+'需求核验同店实时在售状态与商品类别，未重复询问已给出的品类。',sources:[source],attachments:[],
        productCard:{id:pid,title:verified.title,accountId,status:5,checkedAt,...(styleCode?{sku:styleCode}:{})},
        productMatch:{status:'unmatched',productId:null,nativeProductId:pid,officialVerified:true,title:verified.title},
        recommendation:{...category,preferences:{...(intent.semanticTask?.requestedPreferences||{}),...preferences},...(intent.semanticTask?{semanticTask:intent.semanticTask}:{}),...exclusions,...(styleCode?{styleCode}:{}),...(verified.warmthProof?{warmthProof:verified.warmthProof}:{}),verified:true,accountId,nativeProductId:pid,checkedAt},model:null,usage:null};
    };
    for(let offset=0;offset<selectedCandidates.length;offset+=batchSize){
      const batch=selectedCandidates.slice(offset,offset+batchSize);
      const reads=await Promise.all(batch.map(async pid=>{const startedAt=clock();checked++;try{return {pid,startedAt,card:await verifyProduct(accountId,pid)};}catch(error){return {pid,startedAt,error};}}));
      for(const {pid,startedAt,card,error}of reads){
        if(error){
          if(Number.isInteger(error.productStatus)&&error.productStatus!==5)lastReason='候选商品当前不在售，不能发送购买推荐。';
          else technicalReason='候选商品的实时在售状态或详情暂时读取失败，需要人工继续核对。';
          continue;
        }
        if(!validAccount(accountId))return waitHere('商品查询期间店铺关联已变化，需要重新核实。',{checked});
        let verified;
        try{verified=verifiedProductRecommendation(card,accountId,pid,startedAt,clock(),intent);}catch{verified={reason:'候选商品详情已变化或无法核实，需要人工重新核对。',requiresHandoff:true};}
        if(!verified.facts){if(verified.requiresHandoff===true)technicalReason=verified.reason;else verifiedCatalogReads++;lastReason=verified.reason;continue;}
        verifiedCatalogReads++;
        if(typeof card.isCurrent==='function'&&!card.isCurrent()){technicalReason='商品状态在推荐前已变化，需要重新核实。';continue;}
        if(!highWarmth)return makeResult({pid,card,verified});
        qualified.push({pid,card,verified,order:candidates.indexOf(pid)});
      }
      if(highWarmth&&qualified.length>=3)break;
    }
    if(qualified.length){qualified.sort((a,b)=>(b.verified.rankScore||0)-(a.verified.rankScore||0)||a.order-b.order);return makeResult(qualified[0]);}
    const details={checked,catalogStale:stale,candidatesTruncated:candidates.length>checked};
    const reason=(technicalReason||lastReason)+(candidates.length>checked?' 本次已达到候选核验预算，尚未查完全部候选。':'');
    if(continuation){
      let searchComplete=!stale&&!technicalReason&&!details.candidatesTruncated,queryUnavailable=!!technicalReason,previousMatch=null;
      // A prior receipt proves delivery, not that the garment still satisfies
      // today's criteria. Recheck it before saying it is the only found match.
      if(searchComplete&&previousCards.length===1){
        const pid=previousCards[0].id,startedAt=clock();
        try{
          const card=await verifyProduct(accountId,pid);
          if(!validAccount(accountId)){searchComplete=false;queryUnavailable=true;}
          else{const verified=verifiedProductRecommendation(card,accountId,pid,startedAt,clock(),{...intent,excludeProductIds:[],excludeStyleCodes:[]});if(verified.facts&&(!(typeof card.isCurrent==='function')||card.isCurrent()))previousMatch=makeResult({pid,card,verified});else if(verified.requiresHandoff){searchComplete=false;queryUnavailable=true;}}
        }catch(error){if(!Number.isInteger(error?.productStatus)||error.productStatus===5){searchComplete=false;queryUnavailable=true;}}
      }
      return moreShoppingResponse({accountId,category,preferences,semanticTask:intent.semanticTask,exclusions,reason,details:{...details,searchComplete,queryUnavailable},previousMatch});
    }
    if(highWarmth&&(!technicalReason||verifiedCatalogReads>0))return {mode:'product-recommendation',action:'clarify',answerScope:'general',knowledgeCoverage:'needs-buyer-info',
      reply:category.key==='pants'||category.key==='jeans'?'目前暂时还没找到能确认符合您保暖要求的裤子，先不给您乱推荐。':`这次还没核实到符合您冬季偏厚保暖要求的${category.category}，我先不给您发不合适的款。${preferences.length?'您有偏好的颜色或大概预算吗？':'您更想看长款还是短款？'}`,
      reason,sources:[],attachments:[],model:null,usage:null,productMatch:{status:'unmatched',productId:null},
      recommendation:{...category,preferences,...exclusions,verified:false,...details},clarification:{kind:'shopping',...category,stage:'unverified-catalog',preferences}};
    if(intent.semanticTask&&!technicalReason)return {mode:'product-recommendation',action:'answer',answerScope:'general',knowledgeCoverage:'complete',reply:'目前暂时还没找到能确认符合您这些要求的款，先不给您发不合适的。',reason,sources:[],attachments:[],model:null,usage:null,
      recommendation:{...category,accountId,preferences:{...intent.semanticTask.requestedPreferences,...preferences},semanticTask:intent.semanticTask,...exclusions,verified:false,...details},clarification:{kind:'shopping',...category,stage:'unverified-catalog',preferences}};
    return technicalReason?waitHere(reason,details):isDown?shoppingClarification({question,history,reason,details}):genericShoppingResponse({category,question,history,intent,reason,details});
  }};
}
