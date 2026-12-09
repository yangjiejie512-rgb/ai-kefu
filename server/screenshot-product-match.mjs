import {safeProductThumb}from'./wechat/catalog.mjs';

const object=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const text=value=>typeof value==='string'?value.normalize('NFKC').trim():'';
const nativeId=value=>typeof value==='string'&&/^\d{1,32}$/.test(value)?value:null;
const compact=value=>text(value).toLocaleLowerCase().replace(/[\s\p{P}\p{S}]/gu,'');
const categoryPatterns=[
  ['dress',/连衣(?:长|短|中长)?裙|連衣(?:長|短|中長)?裙|吊带裙|吊帶裙|\bdress(?:es)?\b/i],
  ['skirt',/半身(?:长|短|中长)?裙|半身(?:長|短|中長)?裙|半裙|长裙|長裙|短裙|裙子|\bskirts?\b/i],
  ['pants',/裤|褲|\b(?:pants|trousers|jeans)\b/i],
  ['outerwear',/外套|夹克|夾克|棉服|棉衣|棉袄|棉襖|羽绒服|羽絨服|大衣|风衣|風衣|\b(?:coat|jacket|parka)\b/i],
  ['top',/上衣|小衫|衬衫|襯衫|衬衣|襯衣|卫衣|衛衣|毛衣|针织衫|針織衫|t恤|开衫|開衫|背心|马甲|馬甲|\b(?:top|shirt|blouse|hoodie|sweater|cardigan|vest|t-shirt)\b/i],
];
function categoriesOf(value){
  const matches=categoryPatterns.filter(([,pattern])=>pattern.test(value)).map(([key])=>key);
  // A generic "上衣" suffix does not turn an explicitly named coat into a
  // second category. Specific contradictory garments remain ambiguous.
  return matches.includes('outerwear')&&!/衬衫|襯衫|卫衣|衛衣|毛衣|针织衫|針織衫|t恤|背心|马甲|馬甲/i.test(value)?matches.filter(key=>key!=='top'):matches;
}
function normalizedTitle(value){
  let title=text(value);
  if(!title||title.length>800||/…|⋯|\.{3,}|标题.{0,4}(?:不清|模糊|截断)|未识别|待核实|看不清|\[.{0,8}省略/.test(title))return null;
  title=title.replace(/^\s*(?:商品(?:名称|标题)|产品名称|品名)\s*[:：]\s*/,'');
  title=title.replace(/\s*(?:[￥¥]\s*\d+(?:\.\d{1,2})?|(?:价格|售价|到手价)\s*[:：]?\s*\d+(?:\.\d{1,2})?\s*元?).*$/s,'');
  title=title.replace(/\s*(?:立即购买|去购买|加入购物车|加入购物袋|联系客服|查看详情)\s*$/,'');
  const han=(title.match(/\p{Script=Han}/gu)||[]).length,latin=(title.match(/[a-z]/gi)||[]).length;
  if(han<10&&!(latin>=32&&(title.match(/[a-z]+/gi)||[]).length>=4))return null;
  return compact(title);
}
function explicitTitles(descriptions){
  const titles=new Set();let uncertain=false;
  for(const description of descriptions){
    if((Array.isArray(description?.warnings)?description.warnings:[]).some(note=>/标题|商品名称|product title/i.test(note)&&/不清|模糊|截断|不完整|看不清|truncat|unclear|unreadable/i.test(note)))uncertain=true;
    const values=[description?.productTitle];
    for(const line of text(description?.text).split(/[\r\n]+/).slice(0,60))if(/^\s*(?:商品(?:名称|标题)|产品名称|品名)\s*[:：]/.test(line))values.push(line);
    for(const value of values){const title=normalizedTitle(value);if(title)titles.add(title);}
  }
  return {titles:[...titles],uncertain};
}
const visibleFeatures=value=>[...new Set(text(value).match(/中长款|中長款|短款|长款|長款|宽松|寬鬆|修身|直筒|阔腿|闊腿|弯刀|彎刀|连帽|連帽|翻领|翻領|圆领|圓領|立领|立領|长袖|長袖|短袖|无袖|無袖|高腰|低腰|开衫|開衫|套头|套頭|印花|条纹|條紋|格纹|格紋|拼色|纯色|純色|紫色|浅紫|淺紫|深紫|绿色|綠色|浅绿|淺綠|深绿|深綠|黑色|白色|灰色|咖色|卡其|棕色|米色|奶白|杏色|蓝色|藍色|藏青|粉色|红色|紅色|黄色|黃色/g)||[])];
const fresh=(stamp,startedAt,at)=>typeof stamp==='string'&&Number.isFinite(Date.parse(stamp))&&Date.parse(stamp)>=startedAt-1000&&Date.parse(stamp)<=at+1000&&at-Date.parse(stamp)<60000;
function validCard(card,accountId,pid,startedAt,at,{image=false}={}){
  if(!object(card)||card.accountId!==accountId||card.id!==pid||card.status!==5||!text(card.title)||!fresh(card.checkedAt,startedAt,at)||typeof card.isCurrent==='function'&&!card.isCurrent()||image&&!safeProductThumb(card.thumb))return false;
  const product=card.officialProduct;
  if(!object(product)||product.accountId!==accountId||product.nativeProductId!==pid||product.status!==5||product.dataType!==1||!fresh(product.fetchedAt,startedAt,at))return false;
  const sources=Array.isArray(card.officialProductEvidence)?card.officialProductEvidence:[card.officialProductEvidence];
  return sources.length>0&&sources.every(source=>source&&source.source==='wechat-official-online-product'&&typeof source.id==='string'&&source.id&&source.accountId===accountId&&source.nativeProductId===pid&&source.status===5&&source.dataType===1&&fresh(source.fetchedAt,startedAt,at));
}
const appearance=card=>JSON.stringify([card.id,card.accountId,compact(card.title),safeProductThumb(card.thumb)]);

/** Screenshot similarity proposes a candidate; only exact full OCR titles bind. */
export function createScreenshotProductMatch({readCatalog,readProduct,compare,clock=()=>Date.now()}={}){
  return {async match({accountId,descriptions=[],conversationId}={}){
    if(typeof accountId!=='string'||!accountId.trim()||!Array.isArray(descriptions)||!descriptions.length||typeof readCatalog!=='function'||typeof readProduct!=='function')return null;
    const images=descriptions.slice(0,4).filter(object);if(!images.length)return null;
    let catalog;try{catalog=await readCatalog(accountId);}catch{return null;}
    if(!Array.isArray(catalog?.items))return null;
    const rows=[],ids=new Set(),duplicatedIds=new Set();
    for(const item of catalog.items.slice(0,5000)){
      const pid=nativeId(item?.id),title=text(item?.title);
      if(!pid||!title||title.length>800||item.status!==5||item.accountId&&item.accountId!==accountId)continue;
      if(ids.has(pid)){duplicatedIds.add(pid);continue;}ids.add(pid);
      rows.push({id:pid,title,sku:text(item.sku).toLocaleLowerCase(),normalizedTitle:normalizedTitle(title)});
    }
    const explicit=explicitTitles(images),exact=explicit.titles.length===1&&!explicit.uncertain?rows.filter(row=>row.normalizedTitle===explicit.titles[0]):[];
    const exactRow=exact.length===1?exact[0]:null;
    const duplicateSku=exactRow?.sku&&rows.some(row=>row.id!==exactRow.id&&row.sku===exactRow.sku);
    let exactCard=null;
    if(exactRow&&!duplicatedIds.has(exactRow.id)&&!duplicateSku){
      const startedAt=clock();
      try{
        const card=await readProduct(accountId,exactRow.id);
        if(validCard(card,accountId,exactRow.id,startedAt,clock())&&normalizedTitle(card.title)===explicit.titles[0])return {card,matchKind:'title',candidateCount:1,confirmationRequired:false,matchedTitle:card.title};
        if(validCard(card,accountId,exactRow.id,startedAt,clock(),{image:true}))exactCard=card;
      }catch{/* A failed current read never authorizes a cached-title match. */}
    }
    if(typeof compare!=='function')return null;
    const titleText=images.map(value=>text(value.productTitle)).filter(Boolean).join('\n');
    const descriptionText=images.map(value=>[text(value.summary),text(value.text)].join('\n')).join('\n').slice(0,14000);
    const titleCategories=categoriesOf(titleText),queryCategories=titleCategories.length?titleCategories:categoriesOf(descriptionText);
    if(queryCategories.length>1)return null;
    const category=queryCategories[0]||null,features=visibleFeatures(titleText+'\n'+descriptionText);
    if(!category&&!features.length&&!exact.length)return null;
    const priorities=rows.map((row,index)=>{
      const categories=categoriesOf(row.title);
      if(category&&(categories.length!==1||categories[0]!==category))return null;
      const overlap=features.filter(feature=>row.title.includes(feature)).length;
      const exactTitle=exact.some(item=>item.id===row.id),prefix=explicit.titles.some(value=>row.normalizedTitle?.startsWith(value)||value.startsWith(row.normalizedTitle||'!'));
      if(!category&&!exactTitle&&overlap<2)return null;
      return {...row,score:(exactTitle?100:0)+(prefix?20:0)+overlap*3,order:index};
    }).filter(Boolean).sort((a,b)=>b.score-a.score||a.order-b.order).slice(0,8);
    if(!priorities.length)return null;
    const candidates=[];
    for(let index=0;index<priorities.length;index+=3){
      const batch=await Promise.all(priorities.slice(index,index+3).map(async row=>{
        if(exactCard?.id===row.id&&validCard(exactCard,accountId,row.id,Date.parse(exactCard.checkedAt),clock(),{image:true})){
          const currentCategory=categoriesOf(exactCard.title);
          return category&&(currentCategory.length!==1||currentCategory[0]!==category)?null:exactCard;
        }
        const startedAt=clock();try{
          const card=await readProduct(accountId,row.id);
          if(!validCard(card,accountId,row.id,startedAt,clock(),{image:true}))return null;
          const currentCategory=categoriesOf(card.title);
          return category&&(currentCategory.length!==1||currentCategory[0]!==category)?null:card;
        }catch{return null;}
      }));candidates.push(...batch.filter(Boolean));
    }
    if(!candidates.length)return null;
    let result;try{result=await compare({accountId,descriptions:images,candidates,conversationId});}catch{return null;}
    const selected=candidates.find(card=>card.id===result?.productId);
    if(!selected||result.visual!==true)return null;
    const startedAt=clock();let current;
    try{current=await readProduct(accountId,selected.id);}catch{return null;}
    if(!validCard(current,accountId,selected.id,startedAt,clock(),{image:true})||appearance(current)!==appearance(selected))return null;
    return {card:current,matchKind:'visual-candidate',candidateCount:candidates.length,confirmationRequired:true,
      model:typeof result.model==='string'?result.model:null,provider:typeof result.provider==='string'?result.provider:null,usage:object(result.usage)?result.usage:null};
  }};
}
