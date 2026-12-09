import {verifiedProductRecommendation} from './product-recommendations.mjs';
import {MAX_RECOMMENDATION_LIMIT,recommendationLimit} from '../shared/recommendation-limits.mjs';

const object=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const text=value=>typeof value==='string'?value.normalize('NFKC').replace(/\s+/gu,' ').trim():'';
const nativeId=value=>typeof value==='string'&&/^\d{1,32}$/.test(value)?value:null;
const fresh=(stamp,startedAt,at)=>typeof stamp==='string'&&Number.isFinite(Date.parse(stamp))&&Date.parse(stamp)>=startedAt-1000&&Date.parse(stamp)<=at+1000&&at-Date.parse(stamp)<60000;
const categories={pants:'裤子',jeans:'牛仔裤',dress:'连衣裙',skirt:'裙子','long-skirt':'长裙','skirt-separate':'半身裙',top:'上衣',shirt:'衬衫',sweater:'毛衣',hoodie:'卫衣',outerwear:'外套',coat:'大衣','padded-jacket':'棉服','down-jacket':'羽绒服'};
const garment=/裤|褲|裙|外套|上衣|夹克|夾克|大衣|风衣|風衣|棉服|棉衣|棉袄|羽绒服|羽絨服|衬衫|襯衫|衬衣|襯衣|卫衣|衛衣|毛衣|针织衫|針織衫|t恤|背心|马甲|\b(?:pants|trousers|jeans|skirt|dress|jacket|coat|shirt|blouse|sweater|hoodie|cardigan|top)\b/i;
const winter=/秋冬|冬季|冬款|冬装|冬裝|\bwinter\b/i;
const summer=/春夏|夏季|夏款|夏装|夏裝|\bsummer\b/i;
const warmth=/加厚|厚款|厚实|厚實|保暖/u;
const seasonKey=/季节|季節|适穿季|適穿季|适用季|適用季|\bseason\b/i;
const isSize=name=>/尺码|尺碼|大小|\bsize\b/i.test(name);
const isColor=name=>/颜色|顏色|色彩|色号|色號|\bcolou?r\b/i.test(name);
const color=value=>text(value).toUpperCase().split(/[（(【/|]/u)[0].replace(/[\s\p{P}\p{S}]/gu,'').replace(/色$/u,'');
function skuLabel(attrs){
  const selected=attrs.filter(attr=>isColor(attr.name)||isSize(attr.name));
  const values=(selected.length?selected:attrs).map(attr=>{
    if(isColor(attr.name))return color(attr.value);
    if(isSize(attr.name)){const canonical=size(attr.value);return canonical&&/^X{2,9}L$/u.test(canonical)?(canonical.length-1)+'XL':canonical||text(attr.value);}
    return text(attr.value);
  });
  const label=values.filter(Boolean).join('／');
  return label&&label.length<=70?label:null;
}
function size(value){
  const normalized=text(value).toUpperCase().replace(/^尺[码碼]\s*[:：]?\s*/u,'');
  const match=/^(\d{1,2}XL|X{1,9}L|X{1,3}S|S|M|L|均码|均碼|\d{1,3}(?:\/\d{1,3}[A-Z]?)?)(?=$|[^A-Z0-9])/u.exec(normalized);
  if(!match)return null;
  const raw=match[1].replace('均碼','均码');
  return /^(?:[2-9]|10)XL$/.test(raw)?'X'.repeat(Number(raw.slice(0,-2)))+'L':raw;
}
function normalizedIntent(intent){
  if(!object(intent)||intent.stockShopping!==true||intent.inStock!==true)return null;
  const key=intent.key||null,category=intent.category||null;
  if((key||category)&&categories[key]!==category)return null;
  if(intent.season!=null&&intent.season!=='winter')return null;
  if(intent.dispatch!=null&&!['fast','tomorrow'].includes(intent.dispatch))return null;
  if(intent.temperatureC!=null&&(!Number.isFinite(intent.temperatureC)||intent.temperatureC< -40||intent.temperatureC>50))return null;
  if(intent.ambiguousNumber!=null&&(!Number.isFinite(intent.ambiguousNumber)||intent.ambiguousNumber<0||intent.ambiguousNumber>999))return null;
  if(intent.size!=null&&(!object(intent.size)||typeof intent.size.value!=='string'||typeof intent.size.ambiguous!=='boolean'||intent.size.value.length>60))return null;
  const requested=intent.size?size(intent.size.value):null;
  const ambiguous=intent.size&&(intent.size.ambiguous===true||/^[0-9]\s*[码碼号號]?$/u.test(text(intent.size.value)));
  if(intent.size&&!requested&&!ambiguous)return null;
  if(intent.size&&!ambiguous&&!/^(?:\d{1,2}XL|X{1,9}L|X{1,3}S|S|M|L|均码|均碼|\d{1,3}(?:\/\d{1,3}[A-Z]?)?)$/iu.test(text(intent.size.value)))return null;
  if(intent.color!=null&&(typeof intent.color!=='string'||!color(intent.color)||intent.color.length>60))return null;
  return {stockShopping:true,inStock:true,question:text(intent.question).slice(0,6000),key,category,season:intent.season||null,size:intent.size?{value:text(intent.size.value),ambiguous:!!ambiguous}:null,color:intent.color?text(intent.color):null,dispatch:intent.dispatch||null,maxResults:recommendationLimit(intent.maxResults),
    ...(intent.temperatureC!=null?{temperatureC:intent.temperatureC}:{}),...(intent.ambiguousNumber!=null?{ambiguousNumber:intent.ambiguousNumber}:{}),
    ...(Array.isArray(intent.excludeProductIds)?{excludeProductIds:[...new Set(intent.excludeProductIds.filter(nativeId))].slice(0,100)}:{})};
}
const failure=reason=>({valid:false,reason});

/** Shared preparation/delivery guard: only live ordinary stock proves spot goods. */
export function verifyStockShoppingCard(card,accountId,pid,startedAt,at,intent){
  if(arguments.length===1&&object(card)&&object(card.card)){
    const options=card;card=options.card;accountId=options.accountId;pid=options.nativeProductId||options.pid;intent=options.intent;
    at=typeof options.clock==='function'?options.clock():Date.now();startedAt=Number.isFinite(options.startedAt)?options.startedAt:at;
  }
  const request=normalizedIntent(intent);
  if(!request||request.size?.ambiguous||request.ambiguousNumber!=null)return failure('尺码或筛选条件尚未确认。');
  if(!object(card)||!nativeId(pid)||card.id!==pid||card.accountId!==accountId||card.status!==5||!text(card.title)||text(card.title).length>300||!fresh(card.checkedAt,startedAt,at)||typeof card.isCurrent==='function'&&!card.isCurrent())return failure('商品当前店铺、在售状态或读取时间无法核实。');
  const official=card.officialProduct;
  if(!object(official)||official.accountId!==accountId||official.nativeProductId!==pid||official.status!==5||official.dataType!==1||!fresh(official.fetchedAt,startedAt,at))return failure('商品缺少本店当前线上详情。');
  const sources=Array.isArray(card.officialProductEvidence)?card.officialProductEvidence:[card.officialProductEvidence];
  if(!sources.length||sources.some(source=>!object(source)||source.source!=='wechat-official-online-product'||!text(source.id)||source.accountId!==accountId||source.nativeProductId!==pid||source.status!==5||source.dataType!==1||!fresh(source.fetchedAt,startedAt,at)))return failure('商品详情来源与店铺、商品或最新读取时间不一致。');
  const title=text(card.title),facts=[];
  if(request.key){
    const verified=verifiedProductRecommendation(card,accountId,pid,startedAt,at,request);
    if(!verified.facts)return failure(verified.reason||'商品当前类别无法确认。');
    facts.push(...verified.facts);
  }else if(!garment.test(title))return failure('尚不能确认是所需服饰商品。');
  let seasonProof=null;
  if(request.season==='winter'){
    const attrs=sources.flatMap(source=>(Array.isArray(source.attrs)?source.attrs:[]).filter(attr=>seasonKey.test(text(attr?.name))).map(attr=>({source,attr})));
    const winterAttrs=attrs.filter(({attr})=>winter.test(text(attr.value))&&!summer.test(text(attr.value))&&!/非冬|不适合冬|不適合冬|不是冬/u.test(text(attr.value)));
    if(summer.test(title)||attrs.some(({attr})=>summer.test(text(attr.value))&&!winter.test(text(attr.value))))return failure('商品当前名称或季节参数与冬款条件冲突。');
    const explicit=winterAttrs[0];
    if(explicit)seasonProof={text:text(explicit.attr.name)+'：'+text(explicit.attr.value),path:text(explicit.attr.sourcePath)||'product.attrs',sourceId:explicit.source.id};
    else if(winter.test(title)&&!/非冬|不是冬|不适合冬|不適合冬/u.test(title))seasonProof={text:'当前商品名称标注：'+title,path:'product.title',sourceId:sources[0].id};
    else if(request.temperatureC!=null&&request.temperatureC<=10&&warmth.test(title)&&!/不保暖|非加厚|不是加厚/u.test(title))seasonProof={text:'当前商品名称标注：'+title+'；不代表适温保证。',path:'product.title',sourceId:sources[0].id,kind:'warmth-label'};
    else if(request.temperatureC!=null&&request.temperatureC<=10){
      const proof=sources.flatMap(source=>(Array.isArray(source.attrs)?source.attrs:[]).filter(attr=>/厚薄|厚度|保暖/u.test(text(attr?.name))&&warmth.test(text(attr?.value))&&!/不保暖|非加厚|不是加厚/u.test(text(attr?.value))).map(attr=>({source,attr})))[0];
      if(!proof)return failure('尚未核实当前商品有冬季、加厚或保暖标注。');
      seasonProof={text:text(proof.attr.name)+'：'+text(proof.attr.value)+'；不代表适温保证。',path:text(proof.attr.sourcePath)||'product.attrs',sourceId:proof.source.id,kind:'warmth-label'};
    }
    else return failure('尚未从当前名称或季节参数核实为冬款。');
    facts.push(seasonProof);
  }
  const inventories=sources.filter(source=>source.inventory!=null);
  if(!inventories.length)return failure('尚未读取实时普通线上库存。');
  const rows=[],seen=new Set();
  for(const source of inventories){
    const inventory=source.inventory;
    if(!object(inventory)||inventory.scope!=='wechat-online-stock'||inventory.stockRead!==true||inventory.countsSource!=='batchgetstock'||inventory.quantityScope!=='normal'||!Array.isArray(inventory.skus)||!inventory.skus.length||inventory.skus.length>200)return failure('库存不是实时普通线上库存，不能当作现货依据。');
    for(const sku of inventory.skus){
      if(!object(sku)||!nativeId(sku.id)||seen.has(sku.id))return failure('实时SKU记录重复或编号无效。');
      seen.add(sku.id);
      if(!Array.isArray(sku.attrs)||!sku.attrs.length||sku.attrs.length>20||sku.attrs.some(attr=>!object(attr)||!text(attr.name)||!text(attr.value)||text(attr.name).length>100||text(attr.value).length>200)||new Set(sku.attrs.map(attr=>text(attr.name))).size!==sku.attrs.length)continue;
      if(!Number.isSafeInteger(sku.stock)||sku.stock<=0||sku.stockType!==0||!/^data\.spu_stock_list\[\d+\]\.sku_stock\[\d+\]\.normal_stock_num$/u.test(sku.stockSourcePath||'')||!/^product\.(?:skus\[\d+\]|spu_deliver_info)\.sku_deliver_info$/u.test(sku.deliverySourcePath||''))continue;
      const sizes=sku.attrs.filter(attr=>isSize(attr.name)),colors=sku.attrs.filter(attr=>isColor(attr.name));
      if(request.size&&(sizes.length!==1||size(sizes[0].value)!==size(request.size.value)))continue;
      if(request.color&&(colors.length!==1||color(colors[0].value)!==color(request.color)))continue;
      const label=skuLabel(sku.attrs);if(!label)continue;
      rows.push({id:sku.id,label,attrs:sku.attrs.map(attr=>({name:text(attr.name),value:text(attr.value)})),stock:sku.stock,stockType:0,sourceId:source.id,stockSourcePath:sku.stockSourcePath,deliverySourcePath:sku.deliverySourcePath,sourcePath:text(sku.sourcePath)||'product.skus'});
    }
  }
  if(!rows.length)return failure('尚未核实符合所选尺码、颜色且库存大于0的现货规格。');
  return {valid:true,title,checkedAt:card.checkedAt,matchingSkuIds:rows.map(row=>row.id),matchingSkus:rows,dispatchVerified:false,
    proof:{accountId,nativeProductId:pid,status:5,dataType:1,checkedAt:card.checkedAt,countsSource:'batchgetstock',quantityScope:'normal',stockType:0,sourceIds:[...new Set(rows.map(row=>row.sourceId))],season:seasonProof,categoryFacts:facts,scope:'wechat-online-stock'}};
}

function clarification(intent,question,reason,details={}){
  const ambiguous=intent?.size?.ambiguous;
  return {mode:'stock-shopping',action:'clarify',answerScope:'general',knowledgeCoverage:'needs-buyer-info',conversationIntent:'shopping',
    reply:intent?.ambiguousNumber!=null?'您说的“'+intent.ambiguousNumber+'”是指气温、尺码，还是其他要求？请补充一下单位，我再帮您查现货。':ambiguous?'您说的“'+intent.size.value+'”是XL这样的尺码标注，还是商品标注的数字尺码？请先确认一下，我再按对应尺码查现货。':'这次还没有核实到符合条件的现货规格，暂时不能把旧库存或预售当作现货推荐。您可以补充想看的款式或颜色，我继续按这个方向查。',
    reason,sources:[],attachments:[],productCards:[],model:null,usage:null,stockShopping:{question:text(intent?.question||question).slice(0,6000)},stockRecommendation:{intent,items:[],verified:false,...details},clarification:{kind:'stock-shopping',question:text(intent?.question||question).slice(0,6000),stage:ambiguous?'size':intent?.ambiguousNumber!=null?'number':'unverified-stock'}};
}

function previouslyDeliveredIds(history,accountId,request,at){
  const ids=new Set();
  for(const row of (Array.isArray(history)?history:[]).slice(-64).toReversed()){
    if(['human','system'].includes(row?.role))break;
    let meta;try{meta=typeof row?.meta==='string'?JSON.parse(row.meta):row?.meta||{};}catch{break;}
    if(!object(meta)||meta.handoffBlocking||meta.handoffCategory||meta.action==='handoff'||meta.endsPreviousTopic||meta.ordinaryConversation?.endsPreviousTopic||meta.ordinaryConversation?.resetsOrderContext)break;
    if(row?.role==='buyer'){
      if(meta.msgType&&meta.msgType!=='text'||/订单|訂單|退款|退货|退貨|换货|換貨|发票|發票|开票|開票|人工|物流|快递|快遞|https?:\/\/|\b\d{10,32}\b/u.test(text(row.body)))break;
      continue;
    }
    if(row?.role!=='assistant')continue;
    if(meta.mode!=='stock-shopping')break;
    if(meta.action!=='answer'||meta.remote!==true||meta.delivery!=='sent'||typeof meta.sentAt!=='string'||!Number.isFinite(Date.parse(meta.sentAt))||Date.parse(meta.sentAt)>at+300000||at-Date.parse(meta.sentAt)>48*60*60*1000)continue;
    const items=meta.stockRecommendation?.items,cards=meta.productCards;
    if(meta.stockRecommendation?.verified!==true||!Array.isArray(items)||!items.length||items.length>MAX_RECOMMENDATION_LIMIT||!Array.isArray(cards)||cards.length!==items.length)continue;
    if(items.some(item=>!nativeId(item?.nativeProductId)||item.proof?.accountId!==accountId||item.proof.nativeProductId!==item.nativeProductId||!cards.some(card=>card?.id===item.nativeProductId&&card.accountId===accountId&&card.status===5)))continue;
    const previous=meta.stockRecommendation?.intent;
    if(previous?.key&&request.key&&previous.key!==request.key||previous?.color&&request.color&&color(previous.color)!==color(request.color)||previous?.size&&!previous.size.ambiguous&&request.size&&!request.size.ambiguous&&size(previous.size.value)!==size(request.size.value))break;
    for(const item of items)ids.add(item.nativeProductId);
  }
  return [...ids];
}

// Cache titles only narrow the search; every final category fact is checked live.
function categoryCandidate(title,key){
  if(!key)return true;
  const skirt=/裙|\b(?:skirt|dress)\b/iu.test(title);
  if(['skirt','long-skirt','skirt-separate','dress'].includes(key))return skirt;
  if(skirt)return false;
  return ({pants:/裤|褲|\b(?:pants|trousers|jeans)\b/iu,jeans:/牛仔|\bjeans\b/iu,top:/上衣|小衫|恤|衬|襯|卫衣|衛衣|毛衣|针织|針織|马甲|馬甲|背心|\b(?:top|shirt|blouse|sweater|hoodie|vest)\b/iu,shirt:/衬|襯|\b(?:shirt|blouse)\b/iu,sweater:/毛衣|针织|針織|\b(?:sweater|cardigan)\b/iu,hoodie:/卫衣|衛衣|\bhoodie\b/iu,outerwear:/外套|夹克|夾克|大衣|风衣|風衣|棉服|棉衣|棉袄|棉襖|羽绒|羽絨|\b(?:jacket|coat|parka)\b/iu,coat:/大衣|\b(?:overcoat|wool coat)\b/iu,'padded-jacket':/棉服|棉衣|棉袄|棉襖/u,'down-jacket':/外套|羽绒|羽絨|大衣|夹克|夾克|\b(?:jacket|coat|parka)\b/iu})[key]?.test(title)===true;
}
function rotateComparable(rows,random){
  const ordered=rows.slice().sort((a,b)=>b.priority-a.priority||a.order-b.order),result=[];
  for(let start=0;start<ordered.length;){
    let end=start+1;while(end<ordered.length&&ordered[end].priority===ordered[start].priority)end++;
    const tier=ordered.slice(start,end);
    for(let index=tier.length-1;index>0;index--){let value;try{value=random();}catch{}const fraction=Number.isFinite(value)?Math.max(0,Math.min(1-Number.EPSILON,value)):1-Number.EPSILON;const other=Math.floor(fraction*(index+1));[tier[index],tier[other]]=[tier[other],tier[index]];}
    result.push(...tier);start=end;
  }
  const styles=new Set(),distinct=[],duplicates=[];
  for(const row of result){(styles.has(row.sku)?duplicates:distinct).push(row);styles.add(row.sku);}
  return [...distinct,...duplicates];
}

/** Bounded catalog search; every returned card has a live matching spot SKU. */
export function createStockShoppingRecommendations({readCatalog,readProduct,clock=()=>Date.now(),random=Math.random}={}){
  return {async prepare({intent,accountId,question='',history=[],maxResults}={}){
    if(typeof accountId!=='string'||!accountId.trim()||typeof readCatalog!=='function'||typeof readProduct!=='function')return null;
    const request=normalizedIntent(intent);
    if(!request)return intent?.stockShopping===true?clarification(null,question,'现货推荐条件尚未确认。'):null;
    const requestedLimit=request.maxResults;request.maxResults=recommendationLimit(request.maxResults,maxResults);
    if(request.ambiguousNumber!=null)return clarification(request,question,'数字缺少单位，不能直接推定为温度或尺码。',{checked:0,candidatesTruncated:false});
    if(request.size?.ambiguous)return clarification(request,question,'数字尺码不能直接等同于5XL。',{checked:0,candidatesTruncated:false});
    let catalog;try{catalog=await readCatalog(accountId);}catch{return clarification(request,question,'商品目录暂时无法读取，未发送未经核实的现货链接。');}
    if(!Array.isArray(catalog?.items))return clarification(request,question,'商品目录格式无法核实。');
    const ids=new Set(),excluded=new Set(request.excludeProductIds||[]),seenIds=new Set(previouslyDeliveredIds(history,accountId,request,clock())),rows=[];
    for(const row of catalog.items.slice(0,10000)){
      const pid=nativeId(row?.id),title=text(row?.title);
      if(!pid||ids.has(pid)||excluded.has(pid)||row.accountId&&row.accountId!==accountId||row.status!==5||!title||!garment.test(title)||!categoryCandidate(title,request.key))continue;
      const cold=request.temperatureC!=null&&request.temperatureC<=10;
      ids.add(pid);rows.push({id:pid,sku:text(row.sku)||pid,order:rows.length,priority:(request.season==='winter'?(winter.test(title)?10:cold&&warmth.test(title)?8:0)+(cold&&warmth.test(title)?3:0)-(summer.test(title)?10:0)-(cold&&/薄款|轻薄|輕薄/u.test(title)?3:0):0)+(request.category&&title.includes(request.category)?5:0)});
    }
    const seenStyles=new Set(rows.filter(row=>seenIds.has(row.id)).map(row=>row.sku));
    const pick=typeof random==='function'?random:Math.random,candidates=rotateComparable(rows,pick),wasSeen=row=>seenIds.has(row.id)||seenStyles.has(row.sku),unseen=candidates.filter(row=>!wasSeen(row)),seen=candidates.filter(wasSeen);
    const selected=[],selectedSkus=new Set(),searchBudget=48;let checked=0,unseenChecked=0,reusedPrevious=false,lastReason='本次候选中尚未核实到符合要求的现货规格。';
    async function scan(pool){
      let visited=0;
      for(let offset=0;offset<pool.length&&checked<searchBudget&&selected.length<request.maxResults;offset+=3){
      const batch=await Promise.all(pool.slice(offset,offset+Math.min(3,searchBudget-checked)).map(async row=>{
        const startedAt=clock();checked++;
        visited++;
        try{const card=await readProduct(accountId,row.id,{inventory:true}),verified=verifyStockShoppingCard(card,accountId,row.id,startedAt,clock(),request);return {card,verified,startedAt};}
        catch{return {verified:failure('候选当前库存读取未完成。')};}
      }));
      for(const item of batch){
        if(!item.verified.valid){lastReason=item.verified.reason;continue;}
        const sku=text(item.card.sku)||item.card.id;
        if(selected.length>=request.maxResults||selectedSkus.has(sku))continue;
        selectedSkus.add(sku);selected.push(item);
      }
      }
      return visited;
    }
    unseenChecked=await scan(unseen);
    // Repeat a freshly checked old choice only after exhausting the new candidates.
    // A single new match is returned alone rather than padded with old choices.
    if(!selected.length&&unseenChecked===unseen.length&&checked<searchBudget&&seen.length){await scan(seen);reusedPrevious=selected.length>0;}
    const current=selected.map(item=>({...item,verified:verifyStockShoppingCard(item.card,accountId,item.card.id,item.startedAt,clock(),request)})).filter(item=>item.verified.valid);
    const details={checked,candidatesTruncated:candidates.length>checked,searchBudget,requestedLimit,effectiveLimit:request.maxResults,reusedPrevious};
    if(!current.length)return clarification(request,question,lastReason,details);
    const productCards=current.map(({card})=>({id:card.id,title:card.title,accountId,status:5,checkedAt:card.checkedAt}));
    const items=current.map(({card,verified})=>({nativeProductId:card.id,matchingSkuIds:verified.matchingSkuIds,matchingSkus:verified.matchingSkus,proof:verified.proof,checkedAt:verified.checkedAt,dispatchVerified:false}));
    const sources=current.map(({card,verified})=>({id:'wechat-stock-shopping:'+accountId+':'+card.id,source:'wechat-stock-shopping-recommendation',accountId,nativeProductId:card.id,status:5,dataType:1,title:card.title+' · 实时线上现货规格',checkedAt:card.checkedAt,fetchedAt:card.checkedAt,countsSource:'batchgetstock',quantityScope:'normal',verifiedSourceIds:verified.proof.sourceIds,
      body:['当前本店在售商品：'+card.title,...verified.matchingSkus.map(sku=>sku.attrs.map(attr=>attr.name+'：'+attr.value).join('；')+'；线上普通可售库存：'+sku.stock+'；销售设置：现货。'),'只代表微信小店线上可售库存，不是仓库盘点，也不承诺发货日期。'].join('\n').slice(0,22000),sourcePaths:[...new Set(verified.matchingSkus.flatMap(sku=>[sku.sourcePath,sku.stockSourcePath,sku.deliverySourcePath]).concat(verified.proof.categoryFacts.map(fact=>fact.path)))]}));
    const sizeLabel=request.size?'已按您要的'+request.size.value+'核对，':'';
    const dispatch=request.dispatch==='tomorrow'?'目前只能核实线上有货，明天能否发出尚未确认。':request.dispatch==='fast'?'目前只能核实线上有货，具体发货时效还没有确认。':'';
    const temperature=request.temperatureC!=null?'按您说的约'+request.temperatureC+'℃，先给您看这些'+(request.season==='winter'?'标注冬季、加厚或保暖的':'')+'现货款；穿着感受还和内搭、活动有关。':'';
    const list=current.map(({card,verified},index)=>{
      const labels=[];for(const sku of verified.matchingSkus.slice(0,4)){if(labels.length&&labels.join('、').length+sku.label.length+1>76)break;labels.push(sku.label);}
      return (index+1)+'、'+(card.title.length>32?card.title.slice(0,32)+'…':card.title)+'：'+labels.join('、')+(verified.matchingSkus.length>labels.length?'（先列出'+labels.length+'个已核实规格）':'');
    }).join('\n');
    const repeat=reusedPrevious?'这次没有核实到新的合适现货，下面是您之前看过、刚刚重新核实的款式。':'';
    const next=requestedLimit>request.maxResults&&current.length===request.maxResults?'想继续看可以再告诉我，我再查下一批。':'';
    const reply=temperature+sizeLabel+repeat+'这次核实到'+current.length+'款，以下规格当前有线上可售库存，并设置为现货：\n'+list+'\n以上仅列已核实规格，其他颜色或尺码需另查。我把商品卡片发您看看。'+dispatch+next;
    return {mode:'stock-shopping',action:'answer',answerScope:'knowledge',knowledgeCoverage:'complete',conversationIntent:'shopping',officialRecommendation:true,reply,reason:'按本店当前商品详情、普通库存查询和所选规格核对现货，不用预售或旧库存代替。',sources,attachments:[],productCards,model:null,usage:null,stockShopping:{question:request.question||text(question).slice(0,6000)},stockRecommendation:{intent:request,items,verified:true,...details}};
  }};
}
