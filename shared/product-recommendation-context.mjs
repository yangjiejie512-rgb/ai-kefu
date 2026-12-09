import {MAX_RECOMMENDATION_LIMIT}from'./recommendation-limits.mjs';

const metaOf=message=>{
  try{
    const value=typeof message?.meta==='string'?JSON.parse(message.meta):message?.meta;
    return value&&typeof value==='object'&&!Array.isArray(value)?value:{};
  }catch{return {};}
};

/** Server-recorded, fully delivered AI recommendation; still requires a fresh product read. */
export function sentRecommendationCard(message,accountId){
  if(message?.role!=='assistant'||typeof accountId!=='string'||!accountId.trim())return null;
  const meta=metaOf(message),card=meta.productCard;
  // The connector sets delivery=sent only after every part, including the
  // final product card, has a successful platform receipt. Partial sends,
  // previews, queued retries and failures cannot establish buyer context.
  return meta.mode==='product-recommendation'&&meta.officialRecommendation===true&&meta.action==='answer'
    &&meta.remote===true&&meta.delivery==='sent'&&typeof meta.sentAt==='string'&&Number.isFinite(Date.parse(meta.sentAt))
    &&!meta.handoffBlocking&&!meta.handoffCategory&&card?.accountId===accountId&&card.status===5
    &&typeof card.id==='string'&&/^\d{1,32}$/.test(card.id)&&(!card.type||card.type==='product')?card:null;
}

/** A multi-card result is usable only after all cards have platform receipts. */
export function sentRecommendationCards(message,accountId){
  const legacy=sentRecommendationCard(message,accountId);if(legacy)return [legacy];
  if(message?.role!=='assistant'||typeof accountId!=='string'||!accountId)return [];
  const meta=metaOf(message),cards=meta.productCards;
  if(meta.mode!=='stock-shopping'||meta.action!=='answer'||meta.officialRecommendation!==true||meta.stockRecommendation?.verified!==true
    ||meta.remote!==true||meta.delivery!=='sent'||typeof meta.sentAt!=='string'||!Number.isFinite(Date.parse(meta.sentAt))
    ||meta.handoffBlocking||meta.handoffCategory||!Array.isArray(cards)||!cards.length||cards.length>MAX_RECOMMENDATION_LIMIT)return [];
  if(cards.some(card=>card?.accountId!==accountId||card.status!==5||typeof card.id!=='string'||!/^\d{1,32}$/.test(card.id))||new Set(cards.map(card=>card.id)).size!==cards.length)return [];
  const items=meta.stockRecommendation.items;
  if(!Array.isArray(items)||items.length!==cards.length||cards.some(card=>!items.some(item=>item.nativeProductId===card.id)))return [];
  return cards;
}

/** Server-recorded shopping requirements, never facts about the garment. */
export function sentRecommendationShoppingContext(message,accountId){
  const cards=sentRecommendationCards(message,accountId);if(!cards.length)return null;
  const meta=metaOf(message),value=meta.mode==='stock-shopping'?meta.stockRecommendation?.intent:meta.recommendation;
  if(!value||typeof value!=='object'||Array.isArray(value)||meta.mode==='product-recommendation'&&value.verified!==true
    ||value.accountId&&value.accountId!==accountId||value.nativeProductId&&!cards.some(card=>card.id===value.nativeProductId))return null;
  const raw=value.preferences&&typeof value.preferences==='object'?value.preferences:{},preferences={};
  if(['long','short'].includes(raw.length))preferences.length=raw.length;
  if(Array.isArray(raw.excludedLengths))preferences.excludedLengths=[...new Set(raw.excludedLengths.filter(length=>['long','short'].includes(length)))];
  if(['separate','dress'].includes(raw.type))preferences.type=raw.type;
  if(raw.delegated===true)preferences.delegated=true;
  if(raw.season==='winter')preferences.season='winter';
  if(raw.warmth==='high')preferences.warmth='high';
  if(raw.region==='东北')preferences.region='东北';
  if(raw.climate==='very-cold')preferences.climate='very-cold';
  return {accountId,cards,category:typeof value.category==='string'?value.category:null,key:typeof value.key==='string'?value.key:null,preferences};
}

export function selectedRecommendationCard(message,accountId,question=''){
  const cards=sentRecommendationCards(message,accountId);if(!cards.length)return null;
  const selections=[...String(question).normalize('NFKC').matchAll(/第\s*([一二三四五六七八九十\d]+)\s*(?:款|件|条|个|张|(?=[和及与與或、]))|(?:^|[\s，,。])([一二三四五六七八1-8])\s*号/g)]
    .map(match=>({一:1,二:2,三:3,四:4,五:5,六:6,七:7,八:8,九:9,十:10}[match[1]||match[2]]||Number(match[1]||match[2])));
  const unique=[...new Set(selections)];
  if(!unique.length)return cards.length===1?cards[0]:null;
  return unique.length===1&&unique[0]>=1&&unique[0]<=cards.length?cards[unique[0]-1]:null;
}
