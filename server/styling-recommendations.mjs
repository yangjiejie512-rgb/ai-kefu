import {verifiedProductRecommendation}from'./product-recommendations.mjs';
import {createHash}from'node:crypto';
import {safeProductThumb}from'./wechat/catalog.mjs';

const object=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const nativeId=value=>typeof value==='string'&&/^\d{1,32}$/.test(value)?value:null;
const normalize=value=>typeof value==='string'?value.normalize('NFKC').replace(/\s+/gu,' ').trim():'';
const categories=Object.freeze({
  pants:'裤子',jeans:'牛仔裤',skirt:'裙子','long-skirt':'长裙','skirt-separate':'半身裙',dress:'连衣裙',
  top:'上衣',shirt:'衬衫',sweater:'毛衣',hoodie:'卫衣',outerwear:'外套',coat:'大衣','padded-jacket':'棉服','down-jacket':'羽绒服',
});
const categoryOf=intent=>typeof intent?.key==='string'&&typeof intent?.category==='string'&&categories[intent.key]===intent.category?{key:intent.key,category:intent.category}:null;
const patterns={
  pants:/裤|褲|\b(?:pants|trousers|jeans)\b/iu,jeans:/牛仔.{0,8}[裤褲]|\bjeans\b/iu,
  skirt:/裙|\b(?:skirt|dress)\b/iu,'long-skirt':/裙|\b(?:skirt|dress)\b/iu,'skirt-separate':/裙|\bskirt\b/iu,dress:/连衣.{0,3}裙|連衣.{0,3}裙|\bdress\b/iu,
  top:/上衣|小衫|T恤|衬|襯|卫衣|衛衣|毛衣|针织|針織|马甲|馬甲|背心|\b(?:top|shirt|blouse|sweater|hoodie|t-shirt|vest)\b/iu,
  shirt:/衬|襯|\b(?:shirt|blouse)\b/iu,sweater:/毛衣|针织衫|針織衫|\b(?:sweater|cardigan)\b/iu,hoodie:/卫衣|衛衣|\bhoodie\b/iu,
  outerwear:/外套|夹克|夾克|大衣|棉服|棉衣|羽绒|羽絨|\b(?:jacket|coat|parka)\b/iu,coat:/大衣|\b(?:overcoat|wool coat)\b/iu,
  'padded-jacket':/棉服|棉衣|棉袄|棉襖/iu,'down-jacket':/外套|夹克|夾克|大衣|羽绒|羽絨|\b(?:jacket|coat|parka)\b/iu,
};
const preferencesOf=value=>object(value)?{
  ...(['long','short'].includes(value.length)?{length:value.length}:{}),
  ...(Array.isArray(value.excludedLengths)?{excludedLengths:[...new Set(value.excludedLengths.filter(item=>['long','short'].includes(item)))]}:{}),
  ...(['separate','dress'].includes(value.type)?{type:value.type}:{}),
}:{};
const styleLabels={casual:'休闲风',office:'通勤风',minimal:'简约风',sweet:'温柔风',feminine:'温柔风',sporty:'运动风',sport:'运动风',elegant:'优雅风',formal:'正式风',retro:'复古风',vintage:'复古风',street:'街头风'};
function locatorPriority(title,intent,anchor){
  // These hints only choose which IDs to inspect within a bounded budget.
  // Current official facts and the actual image comparison still decide.
  const styles={casual:/休闲|牛仔|直筒|阔腿|宽松|工装|casual|jeans|relaxed/iu,office:/通勤|西裤|西装|简约|office|tailored/iu,
    minimal:/简约|简洁|极简|minimal/iu,sport:/运动|卫裤|束脚|工装|sport/iu,sporty:/运动|卫裤|束脚|工装|sport/iu,
    feminine:/温柔|优雅|法式|浪漫|feminine/iu,sweet:/温柔|甜美|优雅|法式|浪漫|sweet/iu,
    formal:/通勤|西裤|西装|正式|formal|tailored/iu,vintage:/复古|牛仔|灯芯绒|vintage|retro/iu,retro:/复古|牛仔|灯芯绒|vintage|retro/iu};
  let score=styles[intent.style]?.test(title)?3:0;
  const winter=/秋冬|冬季|冬款|加厚|保暖|winter/iu,summer=/春夏|夏季|夏款|夏装|清凉|凉感|summer/iu;
  const season=normalize(anchor.title),cold=winter.test(season),warm=summer.test(season);
  if(cold&&!warm)score+=(winter.test(title)?6:0)-(summer.test(title)?8:0);
  else if(warm&&!cold)score+=(summer.test(title)?6:0)-(winter.test(title)?8:0);
  return score;
}
const fresh=(stamp,at)=>typeof stamp==='string'&&Number.isFinite(Date.parse(stamp))&&Date.parse(stamp)<=at+1000&&at-Date.parse(stamp)<60000;
export function stylingProductSignature(card){
  if(!object(card)||!nativeId(card.id)||typeof card.accountId!=='string'||!normalize(card.title))return null;
  const sources=Array.isArray(card.officialProductEvidence)?card.officialProductEvidence:[card.officialProductEvidence];
  const labels=key=>sources.flatMap(source=>(Array.isArray(source?.[key])?source[key]:[]).map(item=>[normalize(item?.name),normalize(item?.value)])).sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)));
  return createHash('sha256').update(JSON.stringify({id:card.id,accountId:card.accountId,title:normalize(card.title),thumb:typeof card.thumb==='string'?card.thumb:'',attrs:labels('attrs'),skuAttributes:labels('skuAttributes'),description:sources.map(source=>normalize(source?.description))})).digest('hex');
}
function verifiedAnchor(card,accountId,at){
  if(!object(card)||card.accountId!==accountId||!nativeId(card.id)||!normalize(card.title)||card.status!==5||!fresh(card.checkedAt,at)||typeof card.isCurrent==='function'&&!card.isCurrent())return false;
  const product=card.officialProduct;
  if(!object(product)||product.accountId!==accountId||product.nativeProductId!==card.id||product.status!==5||product.dataType!==1||!fresh(product.fetchedAt,at))return false;
  const sources=Array.isArray(card.officialProductEvidence)?card.officialProductEvidence:[card.officialProductEvidence];
  return sources.length>0&&sources.every(source=>object(source)&&source.source==='wechat-official-online-product'&&source.accountId===accountId&&source.nativeProductId===card.id&&source.status===5&&source.dataType===1&&fresh(source.fetchedAt,at));
}
function replyReason(value){
  const reason=normalize(value);
  // The ranking provides an aesthetic opinion. It cannot add operational,
  // price, fabric, stock or guaranteed-fit promises to a verified product ID.
  if(!reason||reason.length>240||/[<>]|https?:|www\.|\b(?:stock|ship|guarantee|cotton|wool|refund|price)\b|现货|有货|无货|库存|发货|到货|送达|包邮|退货|退款|保证|绝对|一定|肯定|合身|百分百|纯棉|羊毛|羊绒|羽绒|含绒|填充|\d+(?:\.\d+)?\s*(?:元|块|折|厘米|cm|%)/iu.test(reason))return '';
  return reason.replace(/[。.!！]+$/u,'');
}
function clarification({intent,question,reason,stage='unverified-catalog',checked=0,candidatesTruncated=false,missingTarget=false,missingAnchor=false}){
  const style=styleLabels[intent?.style]||'',category=categoryOf(intent)?.category||'';
  const reply=missingAnchor?'您把想搭配的这件商品卡片或款号发来，我先看对应款式，再帮您挑搭配。'
    :missingTarget?(style?'按您说的'+style+'来搭配。':'')+'您想配裤装、裙装，还是上衣呢？'
      :(style?'您说的'+style+'我记住了。':'')+'这次还没找到能核实并确认适合搭配的'+(category||'商品')+'链接。'+(category?'您有偏好的颜色或款式吗？我继续按这个方向找。':'您可以说说想搭配哪一类衣服。');
  return {mode:'product-styling',action:'clarify',answerScope:'general',knowledgeCoverage:'needs-buyer-info',conversationIntent:'shopping',reply,reason,
    sources:[],attachments:[],model:null,usage:null,
    styling:{style:intent?.style||null,key:intent?.key||null,category:category||null,verified:false,checked,candidatesTruncated},
    clarification:{kind:'styling',question:normalize(question).slice(0,6000),stage,style:intent?.style||null,category:category||null,key:intent?.key||null}};
}

/** Compare current, same-shop garments before sending one actual product card. */
export function createStylingRecommendations({readCatalog,verifyProduct,rankCandidates,clock=()=>Date.now()}={}){
  return {async prepare({intent,accountId,question='',history=[],anchor}={}){
    if(!intent?.styling||typeof accountId!=='string'||!accountId.trim())return null;
    const clarify=(reason,options={})=>clarification({intent,question,reason,...options});
    const category=categoryOf(intent);
    if(!category)return clarify('尚未明确希望搭配的商品类别，只补问缺少的类别，不重复询问已给出的风格。',{missingTarget:true,stage:'target'});
    if(!verifiedAnchor(anchor,accountId,clock()))return clarify('尚未取得可确认的当前主商品，不能拿其他商品或买家描述代替当前款式。',{missingAnchor:true,stage:'anchor'});
    let catalog;
    try{catalog=await readCatalog(accountId);}catch{return clarify('本店商品目录暂时无法读取，本次没有发送未经核验的搭配商品。');}
    if(!object(catalog)||!Array.isArray(catalog.items))return clarify('本店商品目录格式无法核实，本次没有发送搭配商品。');
    const seen=new Set(),rows=[],distinct=[],duplicates=[],skuKeys=new Set();
    for(const item of catalog.items){
      const pid=nativeId(item?.id),title=normalize(item?.title);
      if(!pid||seen.has(pid)||pid===anchor.id||item.accountId&&item.accountId!==accountId||item.status!==5||!patterns[category.key].test(title))continue;
      seen.add(pid);rows.push({pid,sku:normalize(item.sku)||pid,priority:locatorPriority(title,intent,anchor),order:rows.length});
    }
    rows.sort((a,b)=>b.priority-a.priority||a.order-b.order);
    for(const row of rows){(skuKeys.has(row.sku)?duplicates:distinct).push(row.pid);skuKeys.add(row.sku);}
    const candidateIds=[...distinct,...duplicates],chosenIds=candidateIds.slice(0,8),candidates=[];
    let checked=0;
    const verificationIntent={...category,preferences:preferencesOf(intent.preferences)};
    // Bound platform pressure while still gathering a comparison set rather
    // than accepting whichever catalog row happens to appear first.
    for(let offset=0;offset<chosenIds.length;offset+=3){
      const results=await Promise.all(chosenIds.slice(offset,offset+3).map(async pid=>{
        const startedAt=clock();checked++;
        try{
          const card=await verifyProduct(accountId,pid),verified=verifiedProductRecommendation(card,accountId,pid,startedAt,clock(),verificationIntent);
          return verified.facts&&card.id!==anchor.id&&safeProductThumb(card.thumb)?card:null;
        }catch{return null;}
      }));
      candidates.push(...results.filter(Boolean));
    }
    const options={checked,candidatesTruncated:candidateIds.length>8};
    if(!candidates.length)return clarify('本次候选尚未通过当前店铺、商品类别或在售状态核验；未将目录缓存当作可发送商品。',options);
    if(typeof rankCandidates!=='function')return clarify('搭配比较服务尚未连接，不能假装已经比较图片或直接发送目录第一款。',options);
    const comparedSignatures=new Map(candidates.map(card=>[card.id,stylingProductSignature(card)]));
    const anchorSignature=stylingProductSignature(anchor);
    let ranked;
    try{ranked=await rankCandidates({anchor,candidates,intent,question,history});}catch{return clarify('商品搭配比较暂时未完成，未将未比较商品直接作为审美推荐发送。',options);}
    const selectedId=nativeId(ranked?.productId),selected=candidates.find(card=>card.id===selectedId);
    if(!selected)return clarify('搭配结果未指向已核验的候选商品，本次没有发送其他商品代替。',options);
    if(ranked.visual!==true||!safeProductThumb(anchor.thumb)||!safeProductThumb(selected.thumb))return clarify('主商品与搭配候选的图片尚未完成有效比对，不能假装已看过图片并直接发送搭配推荐。',options);
    if(!verifiedAnchor(anchor,accountId,clock()))return clarify('主商品资料在比较过程中已过期或变化，需要重新核实再搭配。',options);
    // Ranking can take time. Read the selected garment again and also let the
    // connector recheck it at delivery; a model never authorizes stale cards.
    const startedAt=clock();let current,verified;
    try{
      current=await verifyProduct(accountId,selectedId);
      verified=verifiedProductRecommendation(current,accountId,selectedId,startedAt,clock(),verificationIntent);
    }catch{return clarify('所选搭配商品的当前状态无法重新核实，本次没有发送。',options);}
    if(!verified.facts||typeof current.isCurrent==='function'&&!current.isCurrent())return clarify('所选搭配商品的类别或在售状态已变化，本次没有发送旧商品卡。',options);
    const signature=stylingProductSignature(current);
    if(signature!==comparedSignatures.get(selectedId)||anchorSignature!==stylingProductSignature(anchor)||!verifiedAnchor(anchor,accountId,clock()))return clarify('商品外观、参数或主商品资料在搭配比较后发生变化，需要重新比较，本次没有发送旧搭配结论。',options);
    const style=styleLabels[intent.style]||'',opinion=replyReason(ranked.reason),checkedAt=current.checkedAt;
    const source={id:`wechat-recommendation:${accountId}:${selectedId}`,source:'wechat-product-recommendation',accountId,nativeProductId:selectedId,status:5,dataType:1,
      title:verified.title+' · 微信实时商品核验',checkedAt,fetchedAt:checkedAt,
      body:['商品名称：'+verified.title,'本店官方接口当前核验状态：在售。',...verified.facts.map(fact=>fact.text)].join('\n'),
      sourcePaths:['product.title','product.status',...new Set(verified.facts.map(fact=>fact.path))],verifiedSourceIds:[...new Set(verified.facts.map(fact=>fact.sourceId))]};
    const stylingSource={id:`styling-comparison:${accountId}:${anchor.id}:${selectedId}`,source:'ai-styling-comparison',accountId,nativeProductId:selectedId,anchorProductId:anchor.id,
      title:'AI 图片搭配参考',checkedAt,fetchedAt:checkedAt,body:(style?'买家风格偏好：'+style+'。\n':'')+'已比较当前主商品与候选商品图片。'+(opinion?'\n主观搭配建议：'+opinion+'。':'')+'\n搭配为审美参考，不是人工审核的商品事实，也不代表尺码合适、材质或库存承诺。'};
    const reply=(style?'按您说的'+style+'，':'')+'我觉得这款'+category.category+'可以作为搭配参考。'+(opinion?opinion+'。':'')+'我把商品卡片发给您，点开看看款式。';
    return {mode:'product-recommendation',action:'answer',answerScope:'knowledge',knowledgeCoverage:'complete',conversationIntent:'shopping',officialRecommendation:true,
      reply,reason:'已结合主商品与买家风格偏好比较已核验候选，并再次确认所选商品的当前类别与在售状态；搭配结论为审美参考，不承诺尺码、材质或库存。',sources:[source,stylingSource],attachments:[],
      productCard:{id:selectedId,title:verified.title,accountId,status:5,checkedAt},
      productMatch:{status:'unmatched',productId:null,nativeProductId:selectedId,officialVerified:true,title:verified.title},
      styling:{question:normalize(intent.question||question).slice(0,6000),originalQuestion:normalize(intent.originalQuestion||question).slice(0,6000),anchorId:anchor.id,style:intent.style||null,...category},
      recommendation:{...category,preferences:preferencesOf(intent.preferences),verified:true,accountId,nativeProductId:selectedId,checkedAt,
        styling:{anchorId:anchor.id,style:intent.style||null,visual:true,compared:candidates.length,selectedSignature:signature,candidateImage:safeProductThumb(current.thumb),anchorImage:safeProductThumb(anchor.thumb)}},
      model:typeof ranked.model==='string'?ranked.model:null,usage:object(ranked.usage)?ranked.usage:null,...(typeof ranked.provider==='string'?{provider:ranked.provider}:{})};
  }};
}
