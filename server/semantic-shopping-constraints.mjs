const clean=value=>typeof value==='string'?value.normalize('NFKC').replace(/<[^>]*>/gu,' ').replace(/\s+/gu,' ').trim():'';
const uncertain=/可能|也许|也許|或许|或許|大概|不确定|不確定|待核实|待核實|看情况|看情況|对比|對比|相比|另一款|其他款|其它款|其他商品|其它商品|模特搭配|搭配的|搭配展示|示例|举例|舉例|如果|假如|\b(?:may|might|perhaps|comparison|compared|example|if)\b/iu;
const seasonKey=/季节|季節|season/iu,styleKey=/风格|風格|场景|場景|场合|場合|style|occasion/iu;
const thicknessKey=/厚薄|厚度|保暖|加绒|加絨|透气|透氣|thickness|thermal|insulation|breathab/iu;
const lengthKey=/裙长|裙長|裤长|褲長|长短|長短|衣长类型|衣長類型|衣长型|衣長型|款长|款長|长型|長型|length/iu;
const summer=/夏季|夏天|夏款|夏装|夏裝|春夏|summer/iu;
const transitional=/春秋|春季|秋季|春装|春裝|秋装|秋裝|spring|autumn|fall/iu;
const winter=/冬季|冬天|冬款|冬装|冬裝|秋冬|winter/iu;
const thin=/薄款|轻薄|輕薄|超薄|薄型|透气|透氣|\b(?:lightweight|light weight|thin|breathable)\b/iu;
const thick=/加厚|厚款|厚实|厚實|超厚|加绒|加絨|羊羔绒|羊羔絨|\b(?:thick|thickened|heavyweight|fleece[- ]lined)\b/iu;
const normal=/常规|常規|普通厚度|厚薄适中|厚薄適中|中等厚度|\b(?:regular|medium thickness|normal thickness)\b/iu;
const mid=/中长款|中長款|中长裙|中長裙|及膝|过膝|過膝|\bmidi\b|knee[- ]length|mid[- ]length/iu;
const long=/长裤|長褲|长款|長款|长裙|長裙|拖地|及踝|long[- ]length|full[- ]length|\blong\b/iu;
const short=/短裤|短褲|短裙|短款|短型|迷你|mini|\bshort\b/iu;
const styleTerms={casual:/休闲|休閒|\bcasual\b/iu,commute:/通勤|职场|職場|商务|商務|\b(?:office|business)\b/iu,sport:/运动|運動|\b(?:sport|sports|sporty|sportswear|athletic)\b/iu,sweet:/甜美|甜系|少女风|少女風|\bsweet\b/iu,simple:/简约|簡約|极简|極簡|\b(?:minimalist|simple)\b/iu};
const featureNegated=(value,pattern)=>{
  const fragments=value.split(/[，,。；;！!？?]/u);
  return fragments.some(part=>pattern.test(part)&&/(?:不适合|不適合|不适用|不適用|不属于|不屬於|并非|並非|不是|不能|不太|不够|不夠|未注明|未标注|未標註|没有|沒有|无此|無此|^非|^不|\b(?:not|non|without|unsuitable)\b)/iu.test(part));
};
function entries(sources){
  const rows=[];
  for(const source of Array.isArray(sources)?sources.slice(0,12):[]){
    if(!source||typeof source.id!=='string'||!source.id)continue;
    for(const attr of Array.isArray(source.attrs)?source.attrs.slice(0,200):[]){
      const name=clean(attr?.name),value=clean(attr?.value);if(!name||!value||value.length>600)continue;
      rows.push({name,value,text:name+'：'+value,path:typeof attr.sourcePath==='string'?attr.sourcePath:'product.attrs',sourceId:source.id,structured:true});
    }
    const description=typeof source.description==='string'&&source.description.length<=12000?source.description:'';
    for(const raw of description.split(/[。；;\n]+/u)){const value=clean(raw);if(value&&value.length<=400)rows.push({name:'',value,text:value,path:'product.desc_info.desc',sourceId:source.id,structured:false});}
  }
  return rows;
}

/** Sources are fresh same-product official evidence, fenced by the caller.
 * Additional semantic conditions need positive facts, never a marketing title. */
export function semanticShoppingConstraints(sources,requestedPreferences,{key}={}){
  const preferences=requestedPreferences&&typeof requestedPreferences==='object'&&!Array.isArray(requestedPreferences)?requestedPreferences:{},requirements=new Map();
  const add=(id,label,attrKey,match,conflict)=>requirements.set(id,{label,attrKey,match,conflict});
  if(preferences.season==='summer'||preferences.climate==='hot')add('summer','夏季',seasonKey,summer,winter);
  if(preferences.season==='spring-autumn')add('transitional','春秋季',seasonKey,transitional,/夏季|夏款|冬季|冬款|秋冬|summer|winter/iu);
  if(preferences.style){
    if(!Object.hasOwn(styleTerms,preferences.style))return {reason:'当前风格要求暂时无法按官方资料核实。'};
    add('style','所需风格',styleKey,styleTerms[preferences.style]);
  }
  if(preferences.length==='midi')add('midi','中长款',lengthKey,mid,/短款|短裤|短褲|短裙|迷你|拖地|及踝|(?<!中)长款|(?<!中)長款|(?<!中)长裙|(?<!中)長裙|mini|ankle[- ]length/iu);
  // The existing length guard covers skirts. Trousers and tops need their
  // own explicit length labels; a centimetre measurement cannot prove a cut.
  if(['long','short'].includes(preferences.length)&&!['dress','skirt','skirt-separate','long-skirt'].includes(key)){
    add('length',preferences.length==='long'?'长款':'短款',lengthKey,preferences.length==='long'?long:short,preferences.length==='long'?short:long);
  }
  if(preferences.warmth==='normal')add('normal-thickness','常规厚度',thicknessKey,normal,thick);
  if(preferences.warmth==='none')add('lightweight','轻薄、不加厚',thicknessKey,thin,thick);
  if(preferences.climate==='hot')add('hot-weather','适合偏热天气的轻薄或透气资料',thicknessKey,thin,thick);
  const highWarmth=preferences.warmth==='high'||preferences.climate==='very-cold'||preferences.region==='东北'&&preferences.season==='winter';
  if(preferences.climate==='cold'&&!highWarmth){add('cold-season','冬季',seasonKey,winter,/夏季|夏款|春夏|summer/iu);add('cold-thickness','偏冷天气的加厚资料',thicknessKey,thick,thin);}
  if(!requirements.size)return {facts:[]};
  const rows=entries(sources),facts=[];
  for(const requirement of requirements.values()){
    let proof=null;
    for(const row of rows){
      if(row.structured&&!requirement.attrKey.test(row.name))continue;
      if(uncertain.test(row.value))continue;
      if(requirement.conflict?.test(row.value)&&!featureNegated(row.value,requirement.conflict))return {reason:'当前官方资料与买家要求的'+requirement.label+'存在冲突，不能忽略该条件推荐。'};
      if(!requirement.match.test(row.value))continue;
      if(featureNegated(row.value,requirement.match))return {reason:'当前官方资料没有确认所需的'+requirement.label+'，不能按该条件推荐。'};
      if(!row.structured&&requirement.label==='常规厚度'&&!/厚薄|厚度|厚款|thickness|normal thickness|medium thickness/iu.test(row.value))continue;
      if(!row.structured&&requirement.attrKey===seasonKey&&!/(?:适合|適合|适用|適用|季|款|穿着|穿著|summer|spring|autumn|winter)/iu.test(row.value))continue;
      if(!row.structured&&requirement.attrKey===styleKey&&!/(?:风|風|风格|風格|款|穿搭|设计|設計|style|casual|sport|office|business|minimalist)/iu.test(row.value))continue;
      proof||=row;
    }
    if(!proof)return {reason:'还没有从当前官方参数或详情核实'+requirement.label+'，不能仅凭标题或忽略买家条件推荐。'};
    facts.push({text:proof.text,path:proof.path,sourceId:proof.sourceId});
  }
  return {facts:[...new Map(facts.map(fact=>[fact.sourceId+'\0'+fact.path+'\0'+fact.text,fact])).values()]};
}
