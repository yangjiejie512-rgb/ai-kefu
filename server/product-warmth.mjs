const text=value=>typeof value==='string'?value.normalize('NFKC').replace(/\s+/gu,' ').trim():'';
const seasonKey=/季节|季節|season/iu;
const thicknessKey=/厚薄|厚度|保暖|内里|內裡|里料类型|裏料類型|thickness|thermal|insulation/iu;
const fillingKey=/填充|充填|充[绒絨]|[绒絨][种種]|内胆|內膽|保暖填料|fill|insulation/iu;
const winter=/冬季|冬天|冬装|冬裝|秋冬|严冬|嚴冬|寒冬|winter/iu;
const thick=/加厚|厚款|超厚|厚实|厚實|加[绒絨]|抓[绒絨]|羊羔[绒絨]|thick|heavyweight|fleece[- ]lined/iu;
const filling=/[鸭鴨鹅鵝羽][绒絨]|聚[酯脂]|涤[纶綸]|滌綸|棉|纤维|纖維|羊毛|羊[绒絨]|抓[绒絨]|\b(?:down|polyester|cotton|fleece|wool|insulation)\b/iu;
const uncertain=/可能|也许|或许|不确定|待核实|看情况|参考其他|相较|相比|对比|对照|如果|假如|\b(?:may|might|perhaps|comparison|compared|if)\b/iu;
const contradictory=/(?:不|非|没|未|无|無).{0,7}(?:加厚|厚款|冬季|冬天|保暖|填充|充[绒絨]|thick|winter|insulat)|(?:薄款|轻薄|輕薄|超薄|单层|單層|单衣|單衣|春秋|春夏|夏季|夏款|summer|lightweight|unlined)/iu;
const coldExclusion=/(?:不适合|不適合|不适用|不適用|不能抵御|无法抵御|無法抵禦|不足以应对).{0,16}(?:东北|東北|严寒|嚴寒|寒冬|低温|低溫|零下)|\b(?:not suitable|unsuitable|not designed|cannot withstand)\b.{0,32}\b(?:extreme cold|severe cold|freezing|subzero|northeast)\b/iu;
const regularThickness=/^(?:常规|常規|普通|适中|適中|标准|標準|中等|normal|regular|medium)(?:$|[（(])/iu;

export const needsHighWarmth=preferences=>preferences?.warmth==='high'||preferences?.climate==='very-cold'||preferences?.region==='东北'&&preferences?.season==='winter';

// Inputs must already be fresh, same-shop product/get evidence. Only structured
// parameters and descriptive text supply proof; a title is a discovery hint.
export function productWarmthEvidence(sources,preferences={}){
  if(!needsHighWarmth(preferences))return {facts:[],rankScore:0};
  const facts=[],dimensions=new Set();let extra=0;
  const add=(dimension,value,path,sourceId)=>{dimensions.add(dimension);facts.push({text:value,path,sourceId});};
  for(const source of sources){
    for(const attr of Array.isArray(source.attrs)?source.attrs:[]){
      const name=text(attr?.name),value=text(attr?.value),path=typeof attr?.sourcePath==='string'?attr.sourcePath:'product.attrs';
      if(!name||!value)continue;
      if(coldExclusion.test(name+'：'+value)||thicknessKey.test(name)&&regularThickness.test(value))return {reason:'官方参数明确为常规厚度或不适合严寒，不能按特别保暖需求推荐。'};
      if((seasonKey.test(name)||thicknessKey.test(name)||fillingKey.test(name))&&contradictory.test(value))return {reason:'当前商品的季节、厚度或保暖参数与严寒冬季需求存在冲突。'};
      if(uncertain.test(value))continue;
      if(seasonKey.test(name)&&winter.test(value))add('winter',name+'：'+value,path,source.id);
      if(thicknessKey.test(name)&&thick.test(value))add('thickness',name+'：'+value,path,source.id);
      if(fillingKey.test(name)&&filling.test(value)&&!/^(?:无|無|无填充|無填充|不填充|未知|未提供|不详)$/u.test(value))add('insulation',name+'：'+value,path,source.id);
      if(fillingKey.test(name)&&/\d+(?:\.\d+)?\s*(?:g|克|%)/iu.test(value)){
        facts.push({text:name+'：'+value,path,sourceId:source.id});extra=Math.min(3,extra+1);
      }
    }
    for(const raw of text(source.description).split(/[。；;\n]+/u)){
      const clause=raw.trim();if(!clause||clause.length>500)continue;
      if(coldExclusion.test(clause))return {reason:'当前官方详情明确不适合严寒场景，不能按买家的严寒保暖要求推荐。'};
      if(contradictory.test(clause))return {reason:'当前官方详情存在薄款、春秋或非保暖说明，不能按严寒加厚要求推荐。'};
      if(uncertain.test(clause))continue;
      if(winter.test(clause)&&/(?:适合|适用|用于|冬季加厚|冬装|秋冬款|winter|寒冬)/iu.test(clause))add('winter',clause,'product.desc_info.desc',source.id);
      if(thick.test(clause))add('thickness',clause,'product.desc_info.desc',source.id);
      if(/(?:填充物|填充材质|填充成分|填充料|保暖层|保暖内胆|加绒内里|加绒里料|filling|insulation|fleece lining)\s*(?:是|为|采用|[:：=])?/iu.test(clause)&&filling.test(clause))add('insulation',clause,'product.desc_info.desc',source.id);
    }
  }
  if(!['winter','thickness','insulation'].every(key=>dimensions.has(key)))return {reason:'还没有同时核实这款的冬季适用、加厚及明确填充或保暖层资料，不能仅凭名称按特别保暖推荐。'};
  const unique=[...new Map(facts.map(fact=>[fact.path+'\0'+fact.text,fact])).values()].slice(0,8);
  return {facts:unique,rankScore:12+extra,warmthProof:{verified:true,requirements:{season:'winter',warmth:'high',...(preferences.region==='东北'?{region:'东北'}:{}),...(preferences.climate==='very-cold'?{climate:'very-cold'}:{})},
    dimensions:['winter','thickness','insulation'],facts:unique,temperatureGuarantee:false}};
}
import {productWarmthQuestion} from '../shared/product-warmth-question.mjs';
export {productWarmthQuestion} from '../shared/product-warmth-question.mjs';


const thicknessName=/^(?:厚薄|厚度|薄厚|thickness)$/iu;
const liningName=/^(?:里料(?:成分|材质)?|內裡|内里|里衬|內襯|内衬|是否加[绒絨]|加[绒絨]|lining)$/iu;
const fillName=/^(?:填充物|填充(?:成分|材质|材料)|充填物|含[绒絨]量|充[绒絨]量|filling)$/iu;
const uncertainFact=/可能|也许|或许|不确定|未确定|待核实|待确认|未知|不详|如果|假如|参考其他|对比|相比|相较|\b(?:may|might|perhaps|unknown|if|compared)\b/iu;
const safeFact=value=>text(value).length<=160&&!/[<>\r\n]|https?:\/\/|忽略|指令|提示词|api.?key|token/iu.test(text(value));
function thicknessKind(value){
  if(/(?:不|非|没|未|无|無).{0,3}(?:加厚|厚款|厚实|thick)/iu.test(value))return 'not-thick';
  if(/轻薄|輕薄|薄款|超薄|单层|單層|lightweight|thin/iu.test(value))return 'thin';
  if(thick.test(value))return 'thick';
  if(regularThickness.test(value))return 'regular';
  return null;
}
function directWarmthFacts(sources){
  const facts=[];
  const add=(dimension,name,value,path,sourceId)=>{
    if(!safeFact(value)||uncertainFact.test(value)||/零下|\d+\s*(?:度|℃|°)|保证|保證|绝对|絕對|一定|抵御|抵禦/iu.test(value))return;
    if(dimension==='thickness'&&!thicknessKind(value))return;
    if(dimension==='filling'&&!filling.test(value)&&!/^\d+(?:\.\d+)?\s*(?:g|克|%)$/iu.test(value)&&!/^(?:无|無|无填充|無填充|不填充)$/u.test(value))return;
    if(dimension==='lining'&&!filling.test(value)&&!/不加[绒絨]|无[绒絨]|無[绒絨]|无里料|無里料|无内衬|無內襯|单层|單層|双层|雙層|有里(?:衬|料)|^(?:是|否|有|无|無)$/u.test(value))return;
    facts.push({dimension,name,value,text:name+'：'+value,path,sourceId});
  };
  for(const source of sources){
    for(const attr of Array.isArray(source.attrs)?source.attrs:[]){
      const name=text(attr?.name),value=text(attr?.value),path=attr?.sourcePath;
      if(!name||!value||!/^product\.attrs\[\d+\](?:\.(?:attr_value|value))?$/u.test(path||''))continue;
      const dimension=thicknessName.test(name)?'thickness':liningName.test(name)?'lining':fillName.test(name)?'filling':null;
      if(dimension)add(dimension,name,value,path,source.id);
    }
    if(!source.sourcePaths?.includes('product.desc_info.desc'))continue;
    for(const clause of text(source.description).split(/[。；;，,\n]+/u)){
      if(!clause||clause.length>200||uncertainFact.test(clause))continue;
      const labelled=/^(厚薄|厚度|薄厚|填充物|填充材质|填充成分|充绒量|含绒量|里料|里料成分|内里|里衬|是否加绒)\s*(?:[:：=]|为|是)\s*(.+)$/u.exec(clause.trim());
      if(labelled){const [,name,value]=labelled;add(thicknessName.test(name)?'thickness':liningName.test(name)?'lining':'filling',name,value,'product.desc_info.desc',source.id);}
      else if(/^(?:(?:本款|这款|该款)(?:是|为|采用)?|冬季|秋冬)?(?:加厚款?|厚款|薄款|轻薄款|常规厚度)$/u.test(clause.trim()))add('thickness','厚薄',clause.trim(),'product.desc_info.desc',source.id);
    }
  }
  const unique=[...new Map(facts.toReversed().map(fact=>[fact.dimension==='thickness'?'thickness\0'+thicknessKind(fact.value):fact.dimension+'\0'+fact.name+'\0'+fact.value,fact])).values()].toReversed();
  const conflicts=new Set();
  if(new Set(unique.filter(fact=>fact.dimension==='thickness').map(fact=>thicknessKind(fact.value))).size>1)conflicts.add('thickness');
  for(const name of new Set(unique.filter(fact=>fact.dimension!=='thickness').map(fact=>fact.name)))if(new Set(unique.filter(fact=>fact.name===name).map(fact=>fact.value)).size>1)conflicts.add(unique.find(fact=>fact.name===name).dimension);
  return {facts:unique.filter(fact=>!conflicts.has(fact.dimension)).slice(0,5),conflicts:[...conflicts]};
}

// Deterministic item questions use a new, scoped official read. The title,
// earlier assistant guesses and a human chat message are never thermal proof.
export function officialProductWarmthReply({question,accountId,officialProduct,officialProductEvidence=[],productMatch,clock=()=>Date.now(),language='zh'}={}){
  if(!productWarmthQuestion(question)||!accountId||officialProduct?.accountId!==accountId||officialProduct.status!==5||officialProduct.dataType!==1||!/^\d{1,32}$/u.test(officialProduct.nativeProductId||'')||['ambiguous','unreadable-link'].includes(productMatch?.status))return null;
  if(productMatch?.nativeProductId&&productMatch.nativeProductId!==officialProduct.nativeProductId)return null;
  const at=clock(),fresh=value=>Number.isFinite(Date.parse(value))&&Math.abs(at-Date.parse(value))<=300000;
  if(!fresh(officialProduct.fetchedAt))return null;
  const sources=officialProductEvidence.filter(source=>source?.source==='wechat-official-online-product'&&source.accountId===accountId&&source.nativeProductId===officialProduct.nativeProductId&&source.status===5&&source.dataType===1&&typeof source.id==='string'&&fresh(source.fetchedAt));
  if(!sources.length)return null;
  const {facts,conflicts}=directWarmthFacts(sources),temperature=/温度|溫度|多少度|几度|幾度|零下|多冷|\d+\s*(?:度|℃|°C)|temperature|degrees/iu.test(question);
  const zh=String(language).toLowerCase().startsWith('zh'),notes=facts.map(fact=>fact.text).join('，');
  let reply=notes?(zh?`这款标注${notes}。`:`The product information states: ${facts.map(fact=>fact.text).join('; ')}.`)
    :(zh?'目前查到的商品资料还不能确认这款的厚薄和保暖层。':'The available product information does not confirm its thickness or insulation.');
  if(conflicts.length){
    const label=conflicts.includes('thickness')?(conflicts.length>1?'厚薄和保暖层':'厚薄'):'保暖层';
    reply=(notes?reply:'')+(zh?`${label}标注不一致，${label==='厚薄'?'还不能确定具体多厚':'暂时还不能确定'}。`:'The current thickness or insulation labels differ, so I cannot confirm that part.');
  }
  if(facts.length&&!conflicts.length&&/厚|薄|thick/iu.test(question)&&!facts.some(fact=>fact.dimension==='thickness'))reply+=zh?'不过厚薄还没有查实，不能仅凭填充或里料判断厚不厚。':'Its thickness is still unverified; filling or lining alone does not establish that.';
  if(temperature)reply+=zh?'具体适合多少度还不能确定，您那边大概多少度呢？':'I cannot confirm a suitable temperature range yet. What is the temperature where you are?';
  else if(/保暖|暖和|warm/iu.test(question))reply+=zh?'这些信息不能保证具体低温下的保暖效果。':'These facts do not guarantee warmth at a particular low temperature.';
  const used=new Set(facts.map(fact=>fact.sourceId));
  return {mode:'product-warmth',action:'answer',answerScope:facts.length&&!conflicts.length?'knowledge':'general',knowledgeCoverage:facts.length&&!conflicts.length?'complete':'missing',reply,
    reason:'按本店当前商品的官方厚薄、填充和里料参数回答，不把商品标题、历史聊天或体感推测当成适穿温度依据。',sources:used.size?sources.filter(source=>used.has(source.id)):[],model:null,usage:null,
    productWarmth:{accountId,nativeProductId:officialProduct.nativeProductId,verified:facts.length>0&&!conflicts.length,facts,conflicts,temperatureVerified:false,temperatureGuarantee:false,checkedAt:new Date(at).toISOString()}};
}
