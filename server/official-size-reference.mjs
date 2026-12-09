import {requiredHandoffCategory} from '../shared/reception-policy.mjs';

const normalize=value=>String(value||'').normalize('NFKC');
const meta=message=>{try{return typeof message?.meta==='string'?JSON.parse(message.meta):message?.meta||{};}catch{return {};}};
const unit=value=>value.toLowerCase()==='斤'?'jin':'kg';
const kg=(value,valueUnit)=>valueUnit==='jin'?value/2:value;
const selecting=/穿.{0,8}(?:多大|什么(?:尺)?码|哪[个种]?码|几个加|几加)|买.{0,4}(?:多大|什么码)|(?:选|挑|推荐|建议).{0,6}(?:尺码|码)|(?:尺码|尺寸).{0,5}(?:推荐|建议|怎么选)|\b(?:which|what).{0,12}size\b|\bsize.{0,12}(?:recommend|choose)\b/i;
const otherTopic=/面料|材质|物流|快递|发货|退款|退货|换货|发票|地址|备注|价格|多少钱|颜色|穿搭|搭配|你好|在吗|谢谢/;
const mixedFacts=/多少钱|价格|多少元|优惠|折扣|什么(?:面料|材质|成分)|(?:面料|材质|成分).{0,6}(?:是|什么|啥|多少|怎样|怎么样|如何|吗|呢)|(?:多久|几天|什么时候|何时).{0,6}(?:到|送达|发货)|(?:到货|发货|物流|快递).{0,8}(?:多久|几天|什么时候|何时|到哪|在哪|多少|情况)|(?:衣长|裤长|肩宽|胸围|腰围).{0,5}(?:多少|多长|几厘米|几公分)|(?:颜色|库存|现货).{0,6}(?:哪些|什么|多少|吗|呢)|会.{0,4}(?:掉色|起球)|\b(?:price|cost|material|fabric|shipping|delivery)\b/i;
const sizePattern=/^\s*(XS|S|M|L|XL|XXL|XXXL|XXXXL|[2-9]XL|均码|均碼)(?:码|碼)?\s*\(?\s*(?:(?:建议|建議|适合|適合|推荐|推薦)?(?:体重|體重)?\s*[:：]?\s*)?(\d+(?:\.\d+)?)\s*(斤|公斤|千克|kg)?\s*[-—–~～至到]\s*(\d+(?:\.\d+)?)\s*(斤|公斤|千克|kg)\s*\)?/i;
const canonical=size=>({XXL:'2XL',XXXL:'3XL',XXXXL:'4XL'}[size.toUpperCase()]||size.toUpperCase());

function activeBuyerTexts(history){
  let active=[];
  for(const message of history.slice(-64)){
    if(message?.role==='buyer'){active.push(normalize(message.body));continue;}
    if(['human','system'].includes(message?.role)){active=[];continue;}
    if(message?.role!=='assistant')continue;
    const value=meta(message);
    if(value.action==='clarify')continue;
    if(value.action==='handoff'&&value.handoffCategory==='manual'&&value.handoffBlocking===false&&/回复动作示范无效|无效.{0,8}动作|动作.{0,8}校验/.test(value.reason||''))continue;
    active=[];
  }
  return active.slice(-12);
}

function trustworthy(source,now){
  return source?.source==='wechat-official-online-product'
    &&typeof source.id==='string'&&source.id.length>0&&source.id.length<=500
    &&typeof source.accountId==='string'&&source.accountId.trim().length>0&&source.accountId.length<=100
    &&typeof source.nativeProductId==='string'&&/^\d{1,32}$/.test(source.nativeProductId)
    &&source.status===5&&source.dataType===1&&Array.isArray(source.skuAttributes)
    &&typeof source.fetchedAt==='string'&&Number.isFinite(Date.parse(source.fetchedAt))
    &&now-Date.parse(source.fetchedAt)>=-5000&&now-Date.parse(source.fetchedAt)<300000;
}

function rowsFrom(sources){
  const rows=[],rangesBySize=new Map();
  for(const source of sources)for(const attr of source.skuAttributes.slice(0,200)){
    if(!/尺码|尺碼|尺寸|码数|碼數|\bsize\b/i.test(attr?.name||''))continue;
    const value=normalize(attr?.value);if(value.length>500)continue;
    const match=value.match(sizePattern);if(!match)continue;
    const low=Number(match[2]),high=Number(match[4]),valueUnit=unit(match[5]);
    if(!(low>0)||!(high>=low)||high>2000||match[3]&&unit(match[3])!==valueUnit)continue;
    const key=canonical(match[1]),range=JSON.stringify([kg(low,valueUnit),kg(high,valueUnit)]);
    if(rangesBySize.has(key)&&rangesBySize.get(key)!==range)return null;
    rangesBySize.set(key,range);
    rows.push({size:match[1].toUpperCase(),key,low,high,lowText:match[2],highText:match[4],unitText:match[5],unit:valueUnit,sourceId:source.id});
  }
  return rows;
}

function weightFrom(text){
  // A correction at the end may replace an earlier explicit value even when
  // the corrected number omitted its unit: ask instead of reusing old weight.
  const correction=[...text.matchAll(/说错了|說錯了|打错了|打錯了|不对|不對|更正|实际是|實際是/g)].at(-1);
  if(correction){
    const remainder=text.slice(correction.index+correction[0].length).replace(/^[\s,，。:：]*(?:应该是|應該是|是)?\s*/,'');
    const replacement=weightFrom(remainder);if(replacement)return replacement;
    const bare=remainder.match(/^(\d+(?:\.\d+)?)(?!\d)(?=\s*(?:[,，。?？]|穿|选|選|买|買|$))/);
    if(bare&&Number(bare[1])>0&&Number(bare[1])<=2000)return {ambiguous:true,display:bare[1]};
  }
  const matches=[...text.matchAll(/(?<![\d.\-—–~～至到])(\d+(?:\.\d+)?)\s*(多)?\s*(斤|公斤|千克|kg)/gi)];
  if(matches.length){
    const values=matches.map(match=>({value:Number(match[1]),high:Number(match[1])+(match[2]&&Number.isInteger(Number(match[1]))?9:0),unit:unit(match[3]),display:match[1]+(match[2]||'')+match[3]})).filter(value=>value.value>0&&value.value<=2000);
    if(!values.length)return null;
    if(new Set(values.map(value=>kg(value.value,value.unit))).size>1&&!correction)return {ambiguous:true,multiple:true};
    return values.at(-1);
  }
  const implied=text.match(/(?:体重|體重|我(?:是|有|现在|現在|目前)?|重)\s*(?:是|为|為|约|約|大概|大约|大約)?\s*(\d+(?:\.\d+)?)(?!\d|\s*(?:厘米|公分|cm|米|码|碼))/i)
    ||text.match(/^\s*(\d+(?:\.\d+)?)\s*(?:穿|选|買|买|$)/);
  return implied&&Number(implied[1])>0&&Number(implied[1])<=2000?{ambiguous:true,display:implied[1]}:null;
}

/** Facts-only fallback; never approves knowledge or executes reply actions. */
export function officialSizeReference({question,history=[],sources=[],clock=()=>Date.now()}={}){
  const current=normalize(question),active=activeBuyerTexts(Array.isArray(history)?history:[]);
  if(mixedFacts.test(current)||/(?:什么|哪些|几种|有没有).{0,4}颜色|有货吗|有没有货|现货吗|(?:机洗|手洗|保暖|透气).{0,4}(?:吗|么|不)|how\s*much/i.test(current))return null;
  if(!selecting.test(current)&&(!active.some(text=>selecting.test(text))||otherTopic.test(current)))return null;
  if(/对比|区别|各个码|各码|全部尺码/.test(current))return null;
  const buyerTexts=[...active,current],context=buyerTexts.join('\n');
  if(requiredHandoffCategory(context))return null;
  const now=clock(),trusted=Array.isArray(sources)?sources.filter(source=>trustworthy(source,now)):[];
  if(!trusted.length||new Set(trusted.map(source=>JSON.stringify([source.accountId,source.nativeProductId]))).size!==1)return null;
  const rows=rowsFrom(trusted);if(!rows?.length)return null;
  let weight=null;
  for(const text of buyerTexts){const supplied=weightFrom(text);if(supplied)weight=supplied;}
  if(!weight)return null;
  const base={officialSizeReference:true,actionSourceId:null};
  if(weight.ambiguous)return {...base,action:'clarify',answerScope:'general',knowledgeCoverage:'needs-buyer-info',reply:weight.multiple?'您这边提到了不同的体重，是想给哪一位选码呢？请确认一下对应体重和单位。':`您说的${weight.display}是体重吗？请确认单位是斤还是公斤，我再按这款的规格标注帮您看。`,sourceIds:[],reason:'买家体重或单位尚未明确，不能猜测后直接推荐尺码。'};
  const low=kg(weight.value,weight.unit),high=kg(weight.high,weight.unit);
  const matches=rows.filter(row=>low>=kg(row.low,row.unit)&&high<=kg(row.high,row.unit));
  if(!matches.length)return null;
  const references=[...new Map(matches.map(row=>[row.key,row])).values()],sourceIds=[...new Set(matches.map(row=>row.sourceId))];
  const labels=references.map(row=>`${row.size}（${row.lowText}–${row.highText}${row.unitText}）`).join('或');
  const common={...base,answerScope:'knowledge',sourceIds};
  if(references.length>1)return {...common,action:'clarify',knowledgeCoverage:'needs-buyer-info',reply:`这款规格标注中，您说的${weight.display}落在${labels}的重叠范围。您平时穿什么码、更喜欢合身还是宽松呢？还需结合版型核对，不能只凭体重硬选一个码。`,reason:'明确体重同时命中多个尺码区间，先补充偏好与尺寸信息。'};
  const reference=`按这款线上规格标注，${weight.display}可先参考${labels}。`;
  if(/肚子|小腹|腰腹|腰粗|肚腩|腰围|腰圍/.test(context)){
    const waistKnown=/(?:腰围|腰圍).{0,6}\d/.test(context),preferenceKnown=/喜欢.{0,4}(?:合身|宽松)|想.{0,4}(?:合身|宽松)|要宽松|偏宽松/.test(context);
    const followup=!waistKnown?'方便说一下腰围、平时喜欢合身还是宽松吗？':!preferenceKnown?'您更喜欢合身还是宽松的穿着效果呢？':'您平时这类衣服穿什么码呢？还需要结合本款的实测尺寸核对。';
    return {...common,action:'clarify',knowledgeCoverage:'needs-buyer-info',reply:reference+followup+'体重标注仅供参考，不能据此保证腰腹合适。',reason:'保留商家明确的体重档参考，补问腰腹或穿着偏好，不凭体型自行升码。'};
  }
  return {...common,action:'answer',knowledgeCoverage:'complete',reply:reference+'这是商家的建议体重范围，选码仅供参考，实际合身还要结合身形和穿着偏好，不能保证一定合身。',reason:'使用当前同店在售商品SKU明确标注的体重区间提供尺码参考，不依赖猜测或回复动作。'};
}
