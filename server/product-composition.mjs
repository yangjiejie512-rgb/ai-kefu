import {productCompositionQuestion} from '../shared/product-composition-question.mjs';
export {productCompositionQuestion} from '../shared/product-composition-question.mjs';

const object=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const text=value=>typeof value==='string'?value.normalize('NFKC').replace(/\s+/gu,' ').trim():'';
const labels={shell:'面料',lining:'里料',filling:'填充物'};
const unsafe=/[<>\r\n]|https?:\/\/|忽略|指令|提示词|密钥|密码|api.?key|access.?token/iu;
const uncertain=/可能|也许|也許|或许|或許|不确定|不確定|未知|不详|不詳|待核实|待核實|如果|假如|参考|參考|对比|對比|相比|相较|相較|另一款|其他款|其它款|质感|質感|棉感|仿棉|类棉|類棉|风格|風格|不是不|并非不|並非不|不一定|\b(?:may|might|perhaps|unknown|if|compared|cotton-like)\b/iu;
const ratioQualified=/(?:约|約|大概|大约|大約|至少|至多|不少于|不低于|不高于|超过|超過|≥|≤|>|<)\s*\d|\d+(?:\.\d+)?\s*%?\s*[-~～至到]\s*\d|%\s*(?:以上|以下|左右|上下|以内|以內|起)/u;
const fibers=[
  ['聚酯纤维','聚酯(?:纤维|纖維)?|涤纶|滌綸|polyester'],['氨纶','氨纶|氨綸|spandex|elastane'],
  ['锦纶','锦纶|錦綸|尼龙|尼龍|nylon|polyamide'],['粘胶纤维','粘胶(?:纤维|纖維)?|黏胶(?:纤维|纖維)?|黏膠(?:纖維)?|viscose|rayon'],
  ['莱赛尔纤维','莱赛尔(?:纤维)?|萊賽爾(?:纖維)?|lyocell'],['莫代尔','莫代尔|莫代爾|modal'],
  ['腈纶','腈纶|腈綸|acrylic'],['羊绒','羊绒|羊絨|cashmere'],['羊毛','羊毛|wool'],['蚕丝','蚕丝|蠶絲|桑蚕丝|桑蠶絲|silk'],
  ['白鸭绒','白鸭绒|白鴨絨'],['白鹅绒','白鹅绒|白鵝絨'],['鸭绒','(?:鸭绒|鴨絨)(?!棉)|duck down'],['鹅绒','(?:鹅绒|鵝絨)(?!棉)|goose down'],['羽绒','(?:羽绒|羽絨)(?!棉)|down'],
  ['亚麻','亚麻|亞麻|linen'],['苎麻','苎麻|苧麻|ramie'],
  ['棉','长绒棉|長絨棉|精梳棉|有机棉|有機棉|新疆棉|棉纤维|棉纖維|cotton|(?<!人造|再生|羽绒|羽絨|牛奶|化纤|化纖|木)棉(?!服|衣|袄|襖|质感|質感|感|风格|風格)'],
];
const fiberPattern=fibers.map(([,pattern])=>'(?:'+pattern+')').join('|');
const material=value=>fibers.find(([,pattern])=>new RegExp('^(?:'+pattern+')$','iu').test(value))?.[0]||null;
const fiberMatches=value=>[...value.matchAll(new RegExp(fiberPattern,'giu'))].map(match=>({material:material(match[0]),index:match.index,raw:match[0]})).filter(row=>row.material);
const trimName=/辅料|輔料|辅材|輔材|配件|装饰|裝飾|饰品|飾品|拉链|拉鏈|纽扣|鈕扣|扣子|trim|accessor|decorat|zipper|button/iu;
const layerOf=name=>trimName.test(name)?null:/填充|充填|内胆|內膽|fill|padding|insulation/iu.test(name)?'filling':/里料|裏料|里布|裏布|里衬|裏襯|内衬|內襯|内里|內裡|lining/iu.test(name)?'lining':/面料|表布|外层|外層|表层|表層|成分|材质|材質|材料|含棉|棉含量|fabric|shell|composition|material/iu.test(name)?'shell':null;
const relevantName=name=>/成分|含量|配比|比例|材质|材質|材料|面料|表布|外层|外層|表层|表層|里料|裏料|里布|裏布|内衬|內襯|里衬|裏襯|内里|內裡|填充物|填充料|充填物|fabric|shell|lining|filling|padding|composition|material/iu.test(name);
const canonicalValue=value=>text(value).replace(/百分之(?:一百|百|100)/gu,'100%').replace(/(?:含棉量|棉含量)/gu,'棉').replace(/[()]/gu,' ');

function parseComposition(value,{cottonOnly=false}={}){
  const raw=text(value),valueText=canonicalValue(value);
  if(!raw||raw.length>500||unsafe.test(raw)||uncertain.test(raw)||ratioQualified.test(valueText))return null;
  const explicitPure=/(?:纯棉|純棉|全棉|\bpure cotton\b)/iu.test(valueText)&&!/(?:不|非|无|無|没|沒).{0,3}(?:纯棉|純棉|全棉|pure cotton)/iu.test(valueText);
  const explicitNotPure=/(?:非|不(?:是|为|為)?|不含|无|無|没有|沒有).{0,2}(?:纯棉|純棉|全棉|棉|cotton)/iu.test(valueText);
  const parts=[];
  const regex=new RegExp('(-?\\d+(?:\\.\\d+)?)\\s*%\\s*('+fiberPattern+')|('+fiberPattern+')\\s*[:：=]?\\s*(-?\\d+(?:\\.\\d+)?)\\s*%','giu');
  for(const match of valueText.matchAll(regex))parts.push({material:material(match[2]||match[3]),percent:Number(match[1]??match[4])});
  if(!parts.length&&cottonOnly&&/^\s*-?\d+(?:\.\d+)?\s*%\s*$/u.test(valueText))parts.push({material:'棉',percent:Number(valueText.replace('%','').trim())});
  const percentCount=(valueText.match(/%/gu)||[]).length;
  if(parts.some(part=>!part.material||!Number.isFinite(part.percent)||part.percent<0||part.percent>100)||new Set(parts.map(part=>part.material)).size!==parts.length)return {conflict:true};
  if(percentCount&&parts.length!==percentCount)return {conflict:true};
  const sum=parts.reduce((total,part)=>total+part.percent,0);
  if(parts.length>1&&Math.abs(sum-100)>0.000001||sum>100.000001)return {conflict:true};
  const names=[...new Set(fiberMatches(valueText).filter(row=>!/(?:不含|没有|沒有|不使用|无|無)(?:任何|其他|其它)?\s*$|\b(?:no|without)\s*$/iu.test(valueText.slice(Math.max(0,row.index-12),row.index))).map(row=>row.material))];
  const unquantified=names.filter(name=>!parts.some(part=>part.material===name));
  if(percentCount&&Math.abs(sum-100)<=0.000001&&unquantified.length)return {conflict:true};
  if(percentCount)for(const name of unquantified)parts.push({material:name,percent:null});
  if(!parts.length)for(const name of names)parts.push({material:name,percent:null});
  if(explicitPure&&parts.some(part=>part.material!=='棉'&&(part.percent===null||part.percent>0))||explicitPure&&explicitNotPure)return {conflict:true};
  if(explicitNotPure&&parts.some(part=>part.material==='棉'&&part.percent===100))return {conflict:true};
  const complete=percentCount>0&&Math.abs(sum-100)<=0.000001;
  let pureCotton=null;
  if(explicitNotPure)pureCotton=false;
  else if(parts.some(part=>part.material!=='棉'&&(part.percent===null||part.percent>0))||parts.some(part=>part.material==='棉'&&part.percent!==null&&part.percent<100))pureCotton=false;
  else if(complete&&parts.some(part=>part.material==='棉'&&part.percent===100)||explicitPure)pureCotton=true;
  // A bare material label can be quoted, but is not a made-up percentage.
  return {components:parts,pureCotton,complete,explicitPure,explicitNotPure};
}

function compositionFacts(sources){
  const facts=[],conflicts=new Set();
  const add=(layer,name,value,path,sourceId,options={})=>{
    const parsed=parseComposition(value,options);if(!parsed)return;
    if(parsed.conflict){conflicts.add(layer);return;}
    facts.push({layer,name,value:text(value),text:name+'：'+text(value),path,sourceId,...parsed});
  };
  for(const source of sources){
    const attrs=(Array.isArray(source.attrs)?source.attrs:[]).filter(attr=>object(attr)&&typeof attr.name==='string'&&typeof attr.value==='string'&&/^product\.attrs\[\d+\](?:\.(?:attr_value|value))?$/u.test(attr.sourcePath||''));
    for(const attr of attrs){
      const name=text(attr.name),value=text(attr.value),layer=layerOf(name);if(!layer||!relevantName(name))continue;
      const onlyRatio=/^\s*-?\d+(?:\.\d+)?\s*%\s*$/u.test(value);
      if(onlyRatio&&/成分含量|材质含量|材質含量/u.test(name)&&!/棉含量|含棉/u.test(name)){
        const base=name.replace(/成分含量|含量/gu,''),partners=attrs.filter(row=>text(row.name)===base&&layerOf(text(row.name))===layer);
        if(partners.length===1){const names=fiberMatches(text(partners[0].value));if(names.length===1)add(layer,name,names[0].raw+value,attr.sourcePath,source.id);}
        continue;
      }
      add(layer,name,value,attr.sourcePath,source.id,{cottonOnly:/含棉|棉含量/u.test(name)});
    }
    if(!source.sourcePaths?.includes('product.desc_info.desc'))continue;
    const description=typeof source.description==='string'&&source.description.length<=12000?source.description:'';
    const pattern=/(面料(?:成分|材质|材質|材料)?|表布(?:成分)?|外层(?:成分)?|外層(?:成分)?|材质成分|材質成分|里料(?:成分|材质|材質)?|裏料(?:成分|材質)?|里布(?:成分)?|内衬(?:成分)?|內襯(?:成分)?|填充物|填充(?:成分|材质|材質|材料)|fabric|shell|lining|filling)\s*(?:[:：=]|为|為|是|采用|採用)\s*/giu;
    const matches=[...description.matchAll(pattern)];
    for(let index=0;index<matches.length;index++){
      const match=matches[index],name=match[1],start=match.index+match[0].length,end=matches[index+1]?.index??description.length;
      if(/(?:辅料|輔料|辅材|輔材|配件|装饰|裝飾|拉链|拉鏈|纽扣|鈕扣|扣子)\s*$/u.test(description.slice(Math.max(0,match.index-12),match.index)))continue;
      const value=description.slice(start,end).split(/[。；;\n]/u)[0].replace(/[，,\s]+$/u,'');
      const layer=layerOf(name);if(layer)add(layer,name,value,'product.desc_info.desc',source.id);
    }
  }
  for(const layer of Object.keys(labels)){
    const rows=facts.filter(fact=>fact.layer===layer),ratios=new Map(),decisions=new Set(rows.map(row=>row.pureCotton).filter(value=>value!==null));
    for(const row of rows)for(const part of row.components)if(part.percent!==null){const seen=ratios.get(part.material);if(seen!==undefined&&Math.abs(seen-part.percent)>0.000001)conflicts.add(layer);ratios.set(part.material,part.percent);}
    if(decisions.size>1)conflicts.add(layer);
    if(rows.some(row=>row.complete&&row.pureCotton===true)&&rows.some(row=>row.components.some(part=>part.material!=='棉'&&(part.percent===null||part.percent>0))))conflicts.add(layer);
    const total=[...ratios.values()].reduce((sum,value)=>sum+value,0);if(total>100.000001)conflicts.add(layer);
  }
  return {facts:facts.filter(fact=>!conflicts.has(fact.layer)),conflicts:[...conflicts]};
}

function layerSummary(rows){
  const full=rows.find(row=>row.complete),best=full||rows.find(row=>row.components.some(part=>part.percent!==null))||rows.find(row=>row.explicitPure)||rows[0];
  const merged=new Map();
  for(const row of rows)for(const part of row.components){const prior=merged.get(part.material);if(!prior||prior.percent===null&&part.percent!==null)merged.set(part.material,part);}
  const components=full?full.components:[...merged.values()],sum=components.reduce((total,part)=>total+(part.percent??0),0);
  const complete=!!full||components.length>0&&components.every(part=>part.percent!==null)&&Math.abs(sum-100)<=0.000001;
  const values=(best?.explicitPure||best?.explicitNotPure)&&!components.some(part=>part.percent!==null)?best.value:components.length?components.map(part=>part.material+(part.percent===null?'':String(part.percent)+'%')).join('、'):best?.value||'';
  return {components,complete,values};
}

/** The caller supplies already scope-filtered applicableKnowledge rows. This
 * only permits the ordinary reviewed-knowledge route; it authorizes no new
 * percentage or material claim and never overrides actual official evidence. */
export function shouldDeferCompositionToApprovedKnowledge({result,productMatch,productId,accountId,knowledge=[]}={}){
  const evidence=result?.productComposition;
  if(result?.mode!=='product-composition'||!object(evidence)||!accountId||evidence.accountId!==accountId
    ||typeof productId!=='string'||!productId||productMatch?.status!=='matched'||productMatch.productId!==productId
    ||productMatch.accountId&&productMatch.accountId!==accountId||productMatch.nativeProductId&&productMatch.nativeProductId!==evidence.nativeProductId
    ||evidence.pureCotton!==null||!Array.isArray(evidence.facts)||evidence.facts.length
    ||!Array.isArray(evidence.conflicts)||evidence.conflicts.length)return false;
  const knownMaterial=new RegExp(fiberPattern+'|皮革|真皮|人造革|羊皮|牛皮|毛呢|牛仔布','iu');
  return (Array.isArray(knowledge)?knowledge:[]).some(row=>{
    if(!object(row)||row.status!=='approved'||row.product_id!==productId
      ||row.account_id&&row.account_id!==accountId||row.accountId&&row.accountId!==accountId)return false;
    const body=typeof row.body==='string'?row.body:'';if(!body||body.length>48000||unsafe.test(text(body)))return false;
    return body.split(/[。；;\n！？!?]+/u).some(raw=>{
      const value=text(raw);if(!value||value.length>600||uncertain.test(value)||/是否|是不是|有没有|有沒有|什么面料|什麼面料|什么材质|什麼材質|未注明|未写|沒寫|没写|未填写|未填寫|不是说|不是說|\b(?:is it|what fabric|what material)\b/iu.test(value))return false;
      if(!evidence.targets?.includes(layerOf(value)||'shell'))return false;
      if(/^(?:(?:本款|此款|这款|這款|该款|該款|面料)(?:是|为|為)?)?(?:非纯棉|非純棉|不是纯棉|不是純棉|不含棉|全棉|纯棉|純棉)$/u.test(value))return true;
      return knownMaterial.test(value)&&(/(?:本款|此款|这款|這款|该款|該款|面料|材质|材質|成分|表布|里料|裏料|填充).{0,14}(?:是|为|為|采用|採用|含有|含|[:：=])/u.test(value)
        ||/^(?:棉混纺|棉混紡|纯棉|純棉|全棉|\d+(?:\.\d+)?\s*%).{0,100}(?:面料|材质|材質|棉|cotton)$/iu.test(value));
    });
  });
}

/** Fresh same-shop composition only; a title or a cotton-filled coat is not
 * a percentage statement about the garment's shell fabric. */
export function officialProductCompositionReply({question,history=[],accountId,officialProduct,officialProductEvidence=[],productMatch,clock=()=>Date.now(),language='zh'}={}){
  const inquiry=productCompositionQuestion(question);if(!inquiry?.exclusive||!accountId||!object(officialProduct)||officialProduct.accountId!==accountId
    ||officialProduct.status!==5||officialProduct.dataType!==1||!/^\d{1,32}$/u.test(officialProduct.nativeProductId||'')
    ||productMatch&&(!['matched','unmatched'].includes(productMatch.status)||productMatch.accountId&&productMatch.accountId!==accountId||productMatch.nativeProductId&&productMatch.nativeProductId!==officialProduct.nativeProductId))return null;
  const at=clock(),fresh=value=>typeof value==='string'&&Number.isFinite(Date.parse(value))&&Date.parse(value)>=at-300000&&Date.parse(value)<=at+1000;
  if(!fresh(officialProduct.fetchedAt))return null;
  const sources=(Array.isArray(officialProductEvidence)?officialProductEvidence:[]).filter(source=>object(source)&&source.source==='wechat-official-online-product'
    &&source.accountId===accountId&&source.nativeProductId===officialProduct.nativeProductId&&source.status===5&&source.dataType===1&&typeof source.id==='string'&&source.id&&fresh(source.fetchedAt));
  if(!sources.length)return null;
  const parsed=compositionFacts(sources),facts=parsed.facts.filter(fact=>inquiry.targets.includes(fact.layer)),conflicts=parsed.conflicts.filter(layer=>inquiry.targets.includes(layer));
  const layers=inquiry.targets.map(layer=>({layer,rows:facts.filter(fact=>fact.layer===layer)}));
  const layerPurities=layers.map(({rows})=>{const decisions=rows.map(row=>row.pureCotton).filter(value=>value!==null);return decisions.includes(false)?false:decisions.includes(true)?true:null;});
  const pureCotton=conflicts.length?null:layerPurities.includes(false)?false:layerPurities.every(value=>value===true)?true:null;
  const complete=conflicts.length===0&&layers.every(({rows})=>layerSummary(rows).complete);
  const verified=conflicts.length===0&&layers.every(({rows})=>rows.length>0),zh=String(language).toLowerCase().startsWith('zh');
  const lines=[],displayLayers=[...layers];
  if(inquiry.cottonPurity)for(const layer of Object.keys(labels))if(!inquiry.targets.includes(layer)&&parsed.facts.some(fact=>fact.layer===layer))displayLayers.push({layer,rows:parsed.facts.filter(fact=>fact.layer===layer)});
  for(const {layer,rows}of displayLayers){
    const label=labels[layer];
    if(conflicts.includes(layer)){lines.push(zh?`${label}成分标注不一致，暂时不能确定各成分比例。`:`The ${layer} composition labels conflict, so its proportions are not confirmed.`);continue;}
    if(!rows.length){if(!inquiry.allLayers||!facts.length)lines.push(zh?`${label}成分和比例目前还没写清。`:`The ${layer} composition and proportions are not specified.`);continue;}
    const {complete:layerComplete,values}=layerSummary(rows);
    let line=zh?`${label}标注${values}。`:`The ${layer} is labelled ${values}.`;
    if(!layerComplete)line+=zh?'具体完整比例未注明。':' The complete proportions are not specified.';
    lines.push(line);
  }
  let reply=lines.join('\n');
  if(inquiry.cottonPurity&&pureCotton===false)reply=(zh?'不是纯棉。':'It is not pure cotton. ')+reply;
  if(inquiry.cottonPurity&&pureCotton===null)reply+=zh?'还不能确认是不是纯棉，不能只凭“棉质”或商品名称判断。':' I cannot confirm pure cotton from the word “cotton” or the product name alone.';
  const displayedLayers=displayLayers.filter(({rows})=>rows.length).map(({layer})=>layer),tableFacts=parsed.facts.filter(fact=>displayedLayers.includes(fact.layer));
  const used=new Set(tableFacts.map(fact=>fact.sourceId));
  return {mode:'product-composition',action:'answer',answerScope:verified?'knowledge':'general',knowledgeCoverage:verified?'complete':'missing',reply,
    reason:'仅依据本店当前商品官方成分参数和明确分层的详情原文回答；面料、里料与填充物分别核实，不由标题、历史聊天或“棉服”推断含棉比例。',
    sources:sources.filter(source=>used.has(source.id)),model:null,usage:null,
    productComposition:{accountId,nativeProductId:officialProduct.nativeProductId,scope:inquiry.targets.length===1?inquiry.targets[0]:'multiple',targets:inquiry.targets,
      verified,complete,pureCotton,facts,tableFacts,displayedLayers,conflicts,allConflicts:parsed.conflicts,checkedAt:new Date(at).toISOString()}};
}
