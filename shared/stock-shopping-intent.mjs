import {requiredHandoffCategory} from './reception-policy.mjs';
import {recommendationLimit} from './recommendation-limits.mjs';

const normalize=value=>typeof value==='string'?value.normalize('NFKC').toLowerCase().replace(/\s+/g,' ').trim():'';
const compact=value=>normalize(value).replace(/[\s\p{P}\p{S}]/gu,'');
const metaOf=message=>{try{const value=typeof message?.meta==='string'?JSON.parse(message.meta):message?.meta;return value&&typeof value==='object'&&!Array.isArray(value)?value:{};}catch{return {};}};
const actualOrder=text=>/订单|訂單|我的单|我的單|这[一笔]单|這[一筆]單|已(?:经|經)?下[单單]|下[单單](?:的|了)|我(?:之前|昨天|前天|刚才|剛才)?(?:买|買)(?:了|的)|已经买|已經買|已经拍|已經拍|拍下(?:的|了)|已付[款钱]|已付錢|\b(?:my order|order number|ordered|already bought|placed (?:an? )?order)\b/i.test(text);
const inlineProductCode=/^(?:(?:请问|請問|你好|您好|亲|親)[，,\s]*)?\d{5,15}(?![\d.])(?!(?:元|块|塊|斤|公斤|cm|kg))(?=.{0,50}(?:这款|這款|现货|現貨|有货|有貨|颜色|顏色|码|碼|尺|发货|發貨|发出|發出|面料|材质|材質|穿))/iu;
const explicitReference=text=>inlineProductCode.test(text)||/https?:\/\/|www\.|\[商品卡片\]|(?:款号|款號|货号|貨號|商品\s*id)\s*[:：]?\s*[a-z0-9]|\b\d{10,32}\b|第\s*(?:[一二两兩三四五六七八九十百]+|[1-9]\d{0,2})\s*(?:款|件|条|條|个|個|号|號)|(?<!\d)[1-9]\d{0,2}\s*[号號]/i.test(text);
const stockWords=text=>/现货|現貨|有货|有貨|库存|庫存|不用等|不要预售|不要預售|\bin[ -]?stock\b/i.test(text);
function dispatchOf(text){
  const tomorrow=/(?:明天|明日).{0,12}(?:[能可会會就]?[以]?|就能)(?:[发發](?:货|貨|出)?|[寄送]出)|\b(?:ship|dispatch).{0,12}tomorrow\b|\btomorrow.{0,12}(?:ship|dispatch)\b/i.exec(text);
  if(tomorrow&&!/不能|不[发發寄送]|无法|無法/.test(tomorrow[0]))return 'tomorrow';
  if(/[发發](?:货|貨|出).{0,6}(?:快|尽快|盡快)|(?:快点|快點|快些|快速|早点|早點|尽快|盡快).{0,6}[发發](?:货|貨|出)|不用等|不要等|\b(?:fast|quick).{0,12}(?:ship|dispatch)\b/i.test(text))return 'fast';
  return null;
}
function temperatureOf(text){
  const values=[...text.matchAll(/(?<![\d.])(-?\d{1,2}(?:\.\d+)?)\s*(?:°\s*c?|℃|度)(?!\d)/gi)].map(match=>Number(match[1])).filter(value=>Number.isFinite(value)&&value>=-40&&value<=50);
  return new Set(values).size===1?values[0]:null;
}
const seasonOf=text=>/(?:冬季|冬天|冬款|冬装|冬裝|秋冬|\bwinter\b)/i.test(text)?'winter':null;
const categories=[
  {key:'down-jacket',category:'羽绒服',pattern:/羽[绒絨]服?|[鸭鴨鹅鵝][绒絨]服?|\bdown\s*jacket\b/i},
  {key:'padded-jacket',category:'棉服',pattern:/棉服|棉衣|棉[袄襖]/i},
  {key:'coat',category:'大衣',pattern:/大衣|毛呢外套/i},
  {key:'jeans',category:'牛仔裤',pattern:/牛仔(?:阔腿|闊腿|弯刀|彎刀)?[裤褲]|\bjeans\b/i},
  {key:'dress',category:'连衣裙',pattern:/[连連]衣(?:长|長|短)?裙|[连連]身裙|\bdress(?:es)?\b/i},
  {key:'skirt-separate',category:'半身裙',pattern:/半身(?:中长|中長|长|長|短)?裙|半裙|\bskirt\b/i},
  {key:'long-skirt',category:'长裙',pattern:/[长長]裙|\bmaxi skirt\b/i},
  {key:'skirt',category:'裙子',pattern:/裙子|裙[装裝]|短裙/i},
  {key:'sweater',category:'毛衣',pattern:/毛衣|[针針][织織]衫|\bsweater\b/i},
  {key:'shirt',category:'衬衫',pattern:/[衬襯][衫衣]|\b(?:shirt|blouse)\b/i},
  {key:'hoodie',category:'卫衣',pattern:/[卫衛]衣|\bhoodie\b/i},
  {key:'pants',category:'裤子',pattern:/[裤褲](?:子|装|裝)|[长長短][裤褲]|[阔闊]腿[裤褲]|直筒[裤褲]|休[闲閒][裤褲]|[运運][动動][裤褲]|\b(?:pants|trousers)\b/i},
  {key:'outerwear',category:'外套',pattern:/外套|[夹夾]克|[风風]衣|\b(?:jacket|coat)\b/i},
  {key:'top',category:'上衣',pattern:/上衣|打底衫|t[ -]?恤|短袖|[长長]袖|\btop\b/i},
];
const negated=prefix=>/(?:不要|不想|不用|不需要|别|別|不选|不選|不是|不考虑|不考慮)[^但而要选選,，。;；]{0,5}$/.test(prefix);
function categoryOf(text){
  let values=categories.filter(item=>{const index=text.search(item.pattern);return index>=0&&!negated(text.slice(Math.max(0,index-15),index));});
  if(values.some(item=>item.key==='jeans'))values=values.filter(item=>item.key!=='pants');
  if(values.some(item=>['dress','skirt-separate','long-skirt'].includes(item.key)))values=values.filter(item=>item.key!=='skirt');
  if(values.some(item=>['dress','skirt-separate'].includes(item.key)))values=values.filter(item=>item.key!=='long-skirt');
  if(values.some(item=>['down-jacket','padded-jacket','coat'].includes(item.key)))values=values.filter(item=>item.key!=='outerwear');
  if(values.some(item=>['down-jacket','padded-jacket','coat','sweater','shirt','hoodie','outerwear'].includes(item.key)))values=values.filter(item=>item.key!=='top');
  return values.length===1?{key:values[0].key,category:values[0].category}:null;
}
const chineseDigits={'一':1,'二':2,'两':2,'兩':2,'三':3,'四':4,'五':5,'六':6,'七':7,'八':8,'九':9,'十':10};
function requestedCount(value){
  if(/^\d+$/u.test(value))return Number(value);
  if(chineseDigits[value])return chineseDigits[value];
  const parts=/^([一二两兩三四五六七八九])?十([一二两兩三四五六七八九])?$/u.exec(value);
  return parts?(parts[1]?chineseDigits[parts[1]]:1)*10+(parts[2]?chineseDigits[parts[2]]:0):null;
}
const sizePattern=/(?<![a-z0-9])(?:[1-9]\d?\s*x\s*l|(?:x\s*){1,9}l|xs|s|m|l)(?![a-z0-9])|(?:[1-9]\d?|[一二两兩三四五六七八九十])\s*(?:个|個)?\s*加|(?:[1-9]\d?|[一二两兩三四五六七八九十])\s*[码碼号號]/gi;
function sizeOf(text){
  const matches=[...text.matchAll(sizePattern)].filter(match=>!negated(text.slice(Math.max(0,match.index-15),match.index)));
  const values=matches.map(match=>{
    const value=match[0].replace(/\s/g,'').toUpperCase();
    if(/加$/.test(value)){const number=/^\d+/.exec(value)?.[0]||chineseDigits[value[0]];return {value:number+'XL',ambiguous:false};}
    if(/^[X]+L$/.test(value))return {value:(value.length===2?'':value.length-1)+'XL',ambiguous:false};
    if(/[码碼号號]$/.test(value)){const number=/^\d+/.exec(value)?.[0]||chineseDigits[value[0]];return {value:number+( /[号號]$/.test(value)?'号':'码'),ambiguous:true};}
    return {value,ambiguous:false};
  });
  const unique=[...new Map(values.map(value=>[value.value,value])).values()];
  return unique.length===1?unique[0]:unique.length>1?{value:unique.map(value=>value.value).join('/'),ambiguous:true}:null;
}
const colorPattern=/(?:米白|乳白|奶白|浅灰|淺灰|深灰|浅蓝|淺藍|深蓝|深藍|藏蓝|藏藍|军绿|軍綠|墨绿|墨綠|酒红|酒紅|卡其|咖啡|燕麦|燕麥|焦糖|奶油|黑|白|灰|红|紅|蓝|藍|绿|綠|黄|黃|紫|粉|棕|咖|杏|驼|駝|橙)色?/g;
function colorOf(text){const found=[...text.matchAll(colorPattern)].filter(match=>!negated(text.slice(Math.max(0,match.index-15),match.index)));return found.length===1?found[0][0]:null;}
const moreRequest=text=>/^(?:(?:那|还|還|再|另外|再给我|再給我|帮我|幫我|麻烦|麻煩|请|請))*?(?:还有|還有|有别的|有別的|有其他|再来|再來|再推荐|再推薦|推荐|推薦|再选|再選|再找)(?:吗|嗎|么|麼|呢|几款|幾款|几个|幾個|一些|几件|幾件|[1-9一二两兩三四五六七八九十]款)?(?:吗|嗎|么|麼|呢|啊|呀|吧)?[?？。！!]*$/.test(text.replace(/\s/g,''));
function directShopping(text){
  if(!stockWords(text)&&!dispatchOf(text))return false;
  const plural=/有哪些|有哪[些几幾]|哪[些几幾](?:款|件|个|個|种|種|商品|衣服|衣物)?|有什么|有什麼|有啥|还有什么|還有什麼|\b(?:which items|what styles|recommend|show me)\b/i.test(text);
  const request=/推荐|推薦|帮.{0,8}(?:找|选|選|挑)|幫.{0,8}(?:找|选|選|挑)|找.{0,12}(?:款|件|现货|現貨)|选.{0,12}(?:款|件)|挑.{0,12}(?:款|件)/.test(text);
  const category=categoryOf(text),availability=!!category&&/有没有|有沒有|有.{0,35}(?:吗|嗎|么|呢)|有没有款|有沒有款/.test(text);
  const other=/其他(?:款|商品|现货|現貨)|别的(?:款|商品)|別的(?:款|商品)|哪[些几幾]款|有什[么麼]|有哪些(?:款|商品)|推荐|推薦|帮.{0,8}(?:找|选|選|挑)|幫.{0,8}(?:找|选|選|挑)/.test(text);
  if(/(?:这|這|那|本)(?:一)?(?:款|件|条|條|个|個|商品)|它/.test(text)&&!other)return false;
  return plural||request||availability||/(?:有没有|有沒有|还有|還有|有).{0,45}(?:现货|現貨|[发發]货快|[发發]貨快|明天).{0,30}(?:款|商品|衣服|衣物)|(?:冬季款|冬款|冬装|冬裝).{0,12}(?:有没有|有沒有|有现货|有現貨)/.test(text);
}
function conditionReply(text){
  if(!text||text.length>180||actualOrder(text)||explicitReference(text)||requiredHandoffCategory(text)||/材质|材質|面料|多少钱|多少錢|为什么|為什麼|怎么|怎麼|物流|快递|快遞|搭配/.test(text))return false;
  if(moreRequest(text))return true;
  return !!sizeOf(text)||temperatureOf(text)!==null||/^(?:要|是|就)?\s*[1-9]\d?\s*(?:穿的|穿)?$/.test(text)||!!categoryOf(text)||!!seasonOf(text)||!!dispatchOf(text)||stockWords(text)||!!colorOf(text);
}
function hardBoundary(message){
  const meta=metaOf(message),body=normalize(message?.body);
  return ['human','system'].includes(message?.role)||meta.handoffBlocking===true||meta.action==='handoff'
    ||message?.role==='assistant'&&(meta.endsPreviousTopic||meta.ordinaryConversation?.endsPreviousTopic||meta.ordinaryConversation?.resetsOrderContext)
    ||message?.role==='buyer'&&(meta.msgType&&meta.msgType!=='text'||actualOrder(body)||explicitReference(body)||requiredHandoffCategory(body));
}
function pendingQuestion(history){
  const later=[];
  for(const row of history.slice(-32).toReversed()){
    if(hardBoundary(row))return null;
    const meta=metaOf(row);
    if(row.role==='buyer'){
      if(!conditionReply(normalize(row.body)))return null;
      later.unshift(normalize(row.body));continue;
    }
    if(row.role!=='assistant')continue;
    const clarification=meta.action==='clarify'&&meta.clarification?.kind==='stock-shopping'&&!meta.handoffCategory;
    const dedicated=meta.mode==='stock-shopping'||meta.mode==='stock-shopping-recommendation'||meta.recommendation?.stockShopping===true;
    const delivered=meta.action==='answer'&&dedicated&&meta.remote===true&&meta.delivery==='sent'&&typeof meta.sentAt==='string'&&Number.isFinite(Date.parse(meta.sentAt));
    if(!clarification&&!delivered)return null;
    const original=clarification?meta.clarification.question:meta.stockShopping?.question||meta.recommendation?.question;
    if(typeof original!=='string'||!original.trim()||original.length>6000||requiredHandoffCategory(original)||actualOrder(original)||explicitReference(original)||!directShopping(normalize(original)))return null;
    return [normalize(original),...later];
  }
  return null;
}

/** A request to find purchasable stock across the catalog, never an order promise. */
export function stockShoppingIntent(question,history=[]){
  const current=normalize(question),safeHistory=Array.isArray(history)?history:[];
  if(!current||current.length>6000||actualOrder(current)||explicitReference(current)||requiredHandoffCategory(current,safeHistory))return null;
  if(/(?:这|這|那|本)(?:一)?(?:款|件|条|條|个|個|商品)|它/.test(current)&&!/(?:其他|别的|別的).{0,8}(?:款|商品|衣服)|哪[些几幾]款|有什[么麼]|有哪些(?:款|商品)|推荐|推薦|帮.{0,8}(?:找|选|選|挑)|幫.{0,8}(?:找|选|選|挑)/.test(current))return null;
  if(/不要现货|不要現貨|不需要现货|不需要現貨|不用现货|不用現貨/.test(current)&&!dispatchOf(current))return null;
  const direct=directShopping(current);
  const previous=conditionReply(current)?pendingQuestion(safeHistory):null;
  if(!direct&&!previous)return null;
  const parts=[...(previous||[]),current],questionText=[...new Set(parts)].join('\n').slice(0,6000);
  let category=null,size=null,season=null,dispatch=null,color=null,temperatureC=null;
  for(const part of parts){
    const nextSize=sizeOf(part),nextTemperature=temperatureOf(part);
    category=categoryOf(part)||category;size=nextSize||size;season=seasonOf(part)||season;dispatch=dispatchOf(part)||dispatch;color=colorOf(part)||color;
    if(nextTemperature!==null){temperatureC=nextTemperature;if(!nextSize&&size?.ambiguous)size=null;}
  }
  if(!season&&temperatureC!==null&&temperatureC<=10)season='winter';
  const ambiguousBare=temperatureC===null&&!size?/(?:要|适合|適合|穿|选|選)\s*([1-9]\d?)(?:\s*(?:穿的|穿|的))?(?:[?？。!！]|$)/.exec(current)||/^(?:要|是|就)?\s*([1-9]\d?)\s*(?:穿的|穿)?$/.exec(current):null;
  const requested=/(?:推荐|推薦|再来|再來|挑|选|選|找|给我|給我|要)\s*([1-9]\d{0,2}|[一二两兩三四五六七八九十]{1,3})\s*(?:款|件|个|個)(?!\s*加)/.exec(current);
  return {stockShopping:true,question:questionText,key:category?.key||null,category:category?.category||null,season,size,inStock:true,dispatch,...(temperatureC!==null?{temperatureC}:{}),...(ambiguousBare?{ambiguousNumber:Number(ambiguousBare[1])}:{}),...(color?{color}:{}),maxResults:recommendationLimit(requested?requestedCount(requested[1]):undefined)};
}
