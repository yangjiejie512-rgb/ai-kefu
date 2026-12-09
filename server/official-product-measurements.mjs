import {requiredHandoffCategory} from '../shared/reception-policy.mjs';
import {safeProductThumb} from './wechat/catalog.mjs';
import {sentRecommendationCard} from '../shared/product-recommendation-context.mjs';

const normalize=value=>typeof value==='string'?value.normalize('NFKC').trim():'';
const object=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const metaOf=message=>{try{return typeof message?.meta==='string'?JSON.parse(message.meta):message?.meta||{};}catch{return {};}};
const officialSources=new Set(['wechat-official-online-product','official-size-chart-image']);
const fields=[
  ['衣长',/衣长|衣長|衣服长度|(?:garment|body|shirt|coat)\s*length/i],
  ['裤长',/裤长|褲長|(?:trouser|pants?)\s*length/i],
  ['袖长',/袖长|袖長|sleeve\s*length/i],
  ['胸围',/胸围|胸圍|\bbust\b|chest\s*(?:circumference|measurement)/i],
  ['肩宽',/肩宽|肩寬|shoulder\s*width/i],
  ['腰围',/腰围|腰圍|\bwaist\b/i],
  ['臀围',/臀围|臀圍|\bhips?\b/i],
  ['领围',/领围|領圍|collar\s*circumference/i],
  ['袖口',/袖口|\bcuff\b/i],
  ['领口',/领口|領口|\bneckline\b/i],
  ['下摆',/下摆|下擺|\bhem\b/i],
];
const canonicalField=name=>/建议|建議|推荐|推薦|适合|適合|净体|淨體|人体|人體|体重|體重|suggested|recommended|body\s*(?:bust|chest|waist|hip)/i.test(normalize(name))?null:fields.find(([,pattern])=>pattern.test(normalize(name)))?.[0];
const switchesProduct=/新款|另(?:外)?一(?:个|件|款)|别的(?:款|件|商品)|其他(?:款|商品)|其它(?:款|商品)|换(?:一款|个款|一件|个商品)|不(?:是|问|要).{0,6}这(?:款|件)|another\s+(?:product|item|style)/i;
const mixedQuestion=/多少钱|价格|优惠|折扣|面料|材质|成分|物流|快递|发货|到货|库存|现货|颜色|掉色|起球|机洗|手洗|厚度|厚薄|保暖|穿搭|搭配|穿.{0,8}(?:多大|什么码|哪.*码|合适)|(?:选|推荐|建议).{0,6}(?:尺码|码)|合身|适合我|\b(?:price|material|fabric|shipping|delivery|fit|recommend)\b/i;
const chartRequest=value=>/^(?:(?:你好|您好|亲|请|麻烦|能不能|可以|能|给我|帮我|给您|这款|这个|的|发|发下|发一下|发个|发一张|给|看|看看|看下|看一下|想看|有|有没有|一下|个|一张|图片|原图|吗|嘛|呢|谢谢))*(?:尺码表|尺寸表|尺碼表|尺寸對照表|尺码对照表)(?:(?:发|发下|发一下|给我|看看|看下|一下|图片|原图|吗|嘛|呢|谢谢))*$/.test(normalize(value).replace(/\[商品卡片\]\s*\d{1,32}/g,'').replace(/[\s\p{P}\p{S}]/gu,''));
const uncertain=/冲突|矛盾|不一致|不匹配|其他商品|其它商品|其他款|其它款|不同商品|不同款|跨商品|对应关系不明|无法对应|数字不清|单位不明|看不清|模糊|conflict|mismatch|unclear|unreadable/i;
const canonicalSize=value=>normalize(value).toUpperCase().replace(/\s*(?:码|碼)$/,'').replace(/^XXL$/,'2XL').replace(/^XXXL$/,'3XL').replace(/^XXXXL$/,'4XL').replace('均碼','均码');
const sizeMatches=text=>[...normalize(text).matchAll(/(?<![a-z0-9])(?:[2-9]XL|XXXXL|XXXL|XXL|XL|XS|S|M|L|均码|均碼)(?![a-z0-9])/gi)].map(match=>canonicalSize(match[0]));
const lengthUnit=value=>{
  const original=normalize(value),key=original.toLowerCase();
  return /^(?:cm|厘米|公分|mm|毫米|m|米|寸|英寸|in|inch|inches)$/.test(key)
    ?{original,key:({厘米:'cm',公分:'cm',毫米:'mm',米:'m',英寸:'in',inch:'in',inches:'in'}[key]||key)}:null;
};
function numericCell(value){
  const original=normalize(value);
  if(!/^\d+(?:\.\d+)?(?:\s*[-—–~～至到±]\s*\d+(?:\.\d+)?)?$/.test(original))return null;
  const numbers=original.match(/\d+(?:\.\d+)?/g).map(Number);
  if(numbers.some(number=>!Number.isFinite(number)||number<=0||number>10000))return null;
  if(numbers.length===2&&!original.includes('±')&&numbers[0]>numbers[1])return null;
  return {original,key:original.replace(/\s+/g,'').replace(/[—–~～至到]/g,'-')};
}
function valueOf(measurement){
  return measurement?.isRange===true?`${normalize(measurement.left)}–${normalize(measurement.right)}`:measurement?.value;
}
function trustworthy(source,accountId,now){
  const age=now-Date.parse(source?.fetchedAt);
  return officialSources.has(source?.source)&&typeof source.id==='string'&&source.id.length>0&&source.id.length<=500
    &&source.accountId===accountId&&typeof source.nativeProductId==='string'&&/^\d{1,32}$/.test(source.nativeProductId)
    &&source.status===5&&source.dataType===1&&typeof source.fetchedAt==='string'&&Number.isFinite(age)&&age>=-5000&&age<300000;
}
function activeContext(history){
  let active=[],blocked=false;
  for(const message of history.slice(-64)){
    if(['human','system'].includes(message?.role)){active=[];blocked=false;continue;}
    if(message?.role==='assistant'){
      const value=metaOf(message);
      if(value.mode==='product-recommendation'){
        active=[message];
        continue;
      }
      if(value.action==='handoff'&&value.handoffBlocking!==false){active=[];blocked=true;}
      continue;
    }
    if(message?.role==='buyer')active.push(message);
  }
  // A new native card is an explicit product boundary, including its old size.
  const card=active.findLastIndex(message=>metaOf(message).msgType==='product_share');
  return {messages:card>=0?active.slice(card):active.slice(-16),blocked};
}
function chartCells(sources,requested){
  const cells=new Map();let invalid=false;
  const add=(source,size,name,value,rawUnit)=>{
    const field=canonicalField(name);if(!requested.includes(field))return;
    const label=normalize(size),sizeKey=canonicalSize(label),unit=lengthUnit(rawUnit),number=numericCell(value);
    if(!label||label.length>100||!sizeKey||!unit||!number){invalid=true;return;}
    const key=JSON.stringify([sizeKey,field]),existing=cells.get(key);
    if(existing&&(existing.number.key!==number.key||existing.unit.key!==unit.key)){invalid=true;return;}
    if(existing){existing.sourceIds.add(source.id);return;}
    cells.set(key,{size:label.replace(/(?:码|碼)$/,''),sizeKey,field,number,unit,sourceIds:new Set([source.id])});
  };
  const table=(source,chart)=>{
    if(!object(chart))return;
    if(chart.clear===false||(Array.isArray(chart.warnings)?chart.warnings:[]).some(note=>uncertain.test(note))){invalid=true;return;}
    const specs=Array.isArray(chart.specifications)?chart.specifications:[];
    if(specs.length>20){invalid=true;return;}
    for(const spec of specs){
      if(!requested.includes(canonicalField(spec?.name)))continue;
      if(!Array.isArray(spec.values)||spec.values.length>60){invalid=true;continue;}
      for(const value of spec.values)add(source,value?.size,spec.name,valueOf({...value,isRange:spec.isRange}),spec.unit);
    }
    const columns=Array.isArray(chart.columns)?chart.columns:[];
    const rows=Array.isArray(chart.rows)?chart.rows:[];
    if(rows.length>60||columns.length>20){invalid=true;return;}
    for(const row of rows){
      const size=row?.size||row?.label;
      if(Array.isArray(row?.measurements)){
        if(row.measurements.length>20){invalid=true;continue;}
        for(const measurement of row.measurements)add(source,size,measurement?.name,valueOf(measurement),measurement?.unit);
      }
      if(object(row?.values))for(const column of columns)add(source,size,column?.name,row.values[column?.name],column?.unit);
    }
  };
  for(const source of sources){
    const chart=source.sizeChart;
    if(!object(chart)||chart.available!==true||source.source==='wechat-official-online-product'&&chart.enabled!==true)continue;
    if((Array.isArray(source.warnings)?source.warnings:[]).some(note=>uncertain.test(note))){invalid=true;continue;}
    if(Array.isArray(chart.tables)&&chart.tables.length){
      if(chart.tables.length>4){invalid=true;continue;}
      for(const item of chart.tables)table(source,item);
    }else table(source,chart);
  }
  return invalid?null:[...cells.values()];
}
function sendableChartSources(sources){
  const official=sources.filter(source=>source.source==='wechat-official-online-product');
  const galleries=official.map(source=>new Set([...(Array.isArray(source.detailImages)?source.detailImages:[]),...(Array.isArray(source.chartImageCandidates)?source.chartImageCandidates:[])].filter(url=>typeof url==='string'&&url.startsWith('https://')&&safeProductThumb(url)===url)));
  return sources.filter(source=>source.source==='official-size-chart-image'&&source.sizeChart?.available===true&&Array.isArray(source.sizeChart.imageUrls)
    &&source.sizeChart.imageUrls.some(url=>galleries.length&&galleries.every(gallery=>gallery.has(url))
      &&Array.isArray(source.sizeChart.tables)&&source.sizeChart.tables.some(table=>table?.imageUrl===url&&table.clear!==false)));
}

/** Only repeats explicit, fresh, same-shop official garment measurements. */
export function officialProductMeasurementReference({question,history=[],sources=[],accountId,clock=()=>Date.now()}={}){
  const current=normalize(question),tableOnly=chartRequest(current);
  let requested=fields.filter(([,pattern])=>pattern.test(current)).map(([name])=>name);
  if(!current||current.length>6000||!requested.length&&!tableOnly||mixedQuestion.test(current)||switchesProduct.test(current)||requiredHandoffCategory(current))return null;
  if(typeof accountId!=='string'||!accountId.trim()||accountId.length>100||!Array.isArray(sources)||!Array.isArray(history))return null;
  const candidates=sources.filter(source=>officialSources.has(source?.source));
  if(!candidates.length||candidates.some(source=>source.accountId!==accountId)||new Set(candidates.map(source=>source.nativeProductId)).size!==1)return null;
  const now=clock(),trusted=candidates.filter(source=>trustworthy(source,accountId,now));
  if(!trusted.length)return null;
  const nativeProductId=trusted[0].nativeProductId,context=activeContext(history),active=context.messages;
  if(context.blocked)return null;
  for(const message of active){
    const meta=metaOf(message),card=meta.productCard;
    if(meta.mode==='product-recommendation'&&(!sentRecommendationCard(message,accountId)||card.id!==nativeProductId))return null;
    if(meta.msgType==='product_share'&&(!card||String(card.id)!==nativeProductId||card.accountId&&card.accountId!==accountId))return null;
  }
  if(requiredHandoffCategory(current,active))return null;
  // Never transfer old facts to an unverified URL, a typed different product,
  // or a product switch. Identity is established by the caller's official fetch.
  if(/https?:\/\/|www\./i.test(current))return null;
  const productCodes=current.match(/(?<!\d)\d{4,32}(?!\d)/g)||[];
  if(productCodes.some(code=>code!==nativeProductId&&!trusted.some(source=>normalize(source.sku)===code||new RegExp('^'+code+'(?:\\D|$)').test(normalize(source.title)))))return null;
  const lastSwitch=active.findLastIndex(message=>switchesProduct.test(normalize(message.body)));
  if(lastSwitch>=0)return null;
  const cells=chartCells(trusted,tableOnly?fields.map(([name])=>name):requested);if(!cells?.length)return null;
  if(tableOnly)requested=[...new Set(cells.map(cell=>cell.field))];
  let sizeKeys=sizeMatches(current);
  if(!sizeKeys.length){
    // Only the buyer's explicit size after the last product/human boundary is
    // usable. An assistant's suggested size is never treated as buyer choice.
    for(const message of active.filter(message=>message.role==='buyer')){const found=sizeMatches(message.body);if(found.length)sizeKeys=found;}
  }
  sizeKeys=[...new Set(sizeKeys)];
  const rowKeys=[...new Set(cells.map(cell=>cell.sizeKey))],selected=sizeKeys.length?rowKeys.filter(key=>sizeKeys.includes(key)):rowKeys;
  const base={officialProductMeasurementReference:true,actionSourceId:null};
  if(tableOnly&&(requested.length>3||selected.length>6||selected.some(key=>requested.some(field=>!cells.some(cell=>cell.sizeKey===key&&cell.field===field))))){
    const charts=sendableChartSources(trusted);
    if(charts.length)return {...base,action:'answer',answerScope:'knowledge',knowledgeCoverage:'complete',sourceIds:charts.map(source=>source.id),reply:'这款有尺码表，您想看哪个码的具体尺寸？',reason:'已确认当前同店官方清晰尺码表及对应原图，完整表格不适合简短列出；不声称原图已经发送。'};
    return {...base,action:'clarify',answerScope:'general',knowledgeCoverage:'needs-buyer-info',sourceIds:[],reply:'您想看哪个尺码的具体尺寸呢？告诉我尺码，我按这款尺码表的原值帮您查。',reason:'已有官方表格但不适合简短列出，且未确认可发送的官方原图；先询问目标尺码，不承诺发送图片。'};
  }
  if(sizeKeys.some(key=>!rowKeys.includes(key))||!selected.length||!sizeKeys.length&&selected.length>6){
    return {...base,action:'clarify',answerScope:'general',knowledgeCoverage:'needs-buyer-info',sourceIds:[],reply:sizeKeys.length?'这款尺码表里暂时没有找到您说的尺码，请确认一下要看哪个码的尺寸。':'您想看哪个尺码的尺寸呢？告诉我尺码，我按这款尺码表的原值帮您查。',reason:'目标尺码未明确或未在当前官方表格中找到，不能自行选择尺码或猜测尺寸。'};
  }
  // For a multi-field question, every displayed row must cover every field.
  if(selected.some(key=>requested.some(field=>!cells.some(cell=>cell.sizeKey===key&&cell.field===field))))return null;
  const used=cells.filter(cell=>selected.includes(cell.sizeKey));
  const measurements=selected.map(key=>{
    const row=used.filter(cell=>cell.sizeKey===key);
    return `${row[0].size}码${row.map(cell=>`${cell.field}${cell.number.original}${cell.unit.original}`).join('、')}`;
  }).join('，');
  return {...base,action:'answer',answerScope:'knowledge',knowledgeCoverage:'complete',sourceIds:[...new Set(used.flatMap(cell=>[...cell.sourceIds]))],reply:`这款尺码表标注：${measurements}。`,reason:'逐项引用当前同店在售商品官方尺码表中的尺码、测量数字和原单位；不换算、不推测合身或其他款数据。'};
}
