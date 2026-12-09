import {immediateHandoffCategory,requestsHuman} from './reception-policy.mjs';
import {afterSalesMoneyOrWrongGoods} from './after-sales-intent.mjs';

const normalize=value=>typeof value==='string'?value.normalize('NFKC').toLowerCase():'';
const compact=value=>normalize(value).replace(/[\s\p{P}\p{S}]/gu,'');
const metaOf=row=>{try{return typeof row?.meta==='string'?JSON.parse(row.meta):row?.meta||{};}catch{return {};}};
const excluded=/退款|退货|退貨|退钱|退錢|退换|退換|换货|換貨|换码|換碼|售后|售後|赔偿|賠償|赔付|賠付|补发|補發|补寄|補寄|发票|發票|开票|開票|票据|票據|报销|報銷|地址|备注|備註|取消|拦截|攔截|破损|破損|破了|坏了|壞了|开线|開線|爆线|爆線|脱线|脫線|裂开|裂開|有洞|污渍|污漬|缩水|縮水|掉色|起球|过敏|過敏|质量|品質|品质|假货|假貨|少发|少發|漏发|漏發|发错|發錯|错发|錯發|没收到|沒收到|未收到|还没到|還沒到|没有到|沒有到|未到货|未到貨|\b(?:refund|return|exchange|invoice|damaged|defective|broken|missing|wrong item)\b/iu;
const otherQuestion=/库存|庫存|有货|有貨|现货|現貨|预售|預售|多少钱|多少錢|价格|價格|优惠|優惠|便宜|讲价|講價|降价|降價|打折|折扣|砍价|砍價|运费|運費|发货|發貨|物流|快递|快遞|面料|材质|材質|成分|厚度|保暖|怎么洗|怎麼洗|机洗|機洗|手洗|洗涤|洗滌|(?:胸围|胸圍|腰围|腰圍|臀围|臀圍|肩宽|肩寬|衣长|衣長|袖长|袖長|裤长|褲長|尺寸|长度|長度).{0,8}(?:多少|几|幾|多长|多長|多宽|多寬)|\b(?:stock|price|shipping|fabric|material|wash|measurement)\b/iu;
const receipt=/收到|收到了|已到货|已到貨|已经到货|已經到貨|到货了|到貨了|到手|拿到|试穿|試穿|穿上|上身|\b(?:received|arrived|tried on)\b/iu;
const hypothetical=/(?:如果|假如|万一|萬一|要是|等|等到|到时候|到時候).{0,12}(?:收到|到货|到貨|到手|试穿|試穿)|(?:还没|還沒|没有|沒有|尚未|未).{0,4}(?:收到|到货|到貨|到手)|收到(?:后|後|以后|以後).{0,12}(?:会不会|會不會|万一|萬一)|\b(?:if|when|once).{0,18}(?:arrives|arrive|received|receive)\b/iu;
const fitConcern=/有点大|有點大|有点小|有點小|太大|太小|偏大|偏小|大了|小了|有点松|有點鬆|太松|太鬆|偏松|偏鬆|松了|鬆了|有点紧|有點緊|太紧|太緊|偏紧|偏緊|紧了|緊了|不合身|不合适|不合適|\b(?:too big|too small|too loose|too tight|doesn.t fit)\b/iu;
const bodyAreas=[['shoulders',/肩(?:膀|部|宽|寬)?/u],['chest',/胸(?:围|圍|部|口)?/u],['waist',/腰(?:围|圍|部|身)?/u],['hips',/臀|胯/u],['sleeves',/袖(?:子|长|長|口)?/u],['length',/衣长|衣長|裤长|褲長|裙长|裙長|长度|長度/u],['legs',/大腿|裤腿|褲腿/u]];

// A descriptive fit report can start a conversation. It cannot clear an
// unresolved person request, a required operation, or a reviewed handoff.
function protectedHistory(history){
  let pending=false;
  for(const row of history){
    const meta=metaOf(row);
    if(row?.role==='human'||row?.role==='system'&&/^(?:人工已接管；|已交回 AI|已交回AI)/u.test(row.body||'')){pending=false;continue;}
    if(row?.role==='buyer'&&(requestsHuman(row.body||'')||immediateHandoffCategory(row.body||'')))pending=true;
    if(row?.role==='assistant'&&meta.action==='handoff'&&(meta.handoffBlocking===true||['invoice','after-sales'].includes(meta.handoffCategory)||meta.trainingRuleId||meta.requiredTrainingRuleId))pending=true;
  }
  return pending;
}

/** Buyer-reported fit only: neither a size recommendation nor return eligibility. */
export function postPurchaseSizingQuestion(question,history=[]){
  const raw=normalize(question),text=compact(question),rows=Array.isArray(history)?history:[];
  const protectedQuestion=value=>excluded.test(value)||/[退换換破坏壞洞裂脏髒污]/u.test(value)||/(?:没|沒|未|漏)(?:缝|縫)|拉链|拉鏈|扣子/u.test(value)||afterSalesMoneyOrWrongGoods(value).related||requestsHuman(value)||immediateHandoffCategory(value);
  if(!text||raw.length>6000||!fitConcern.test(raw)||protectedQuestion(raw)||otherQuestion.test(raw)||protectedHistory(rows))return null;
  const boundary=rows.findLastIndex(row=>['human','system'].includes(row?.role)||row?.role==='assistant'&&metaOf(row).action!=='clarify');
  const active=rows.slice(boundary+1).filter(row=>row?.role==='buyer').slice(-8).map(row=>normalize(row.body));
  const context=[...active,raw].join('\n');
  if(!receipt.test(context)||hypothetical.test(context)||protectedQuestion(active.join('\n'))||otherQuestion.test(active.join('\n')))return null;
  const currentSizes=[...raw.matchAll(/(?<![a-z0-9])([2-9]?x{1,5}l|xs|[sml])(?:码|碼)?(?![a-z0-9])/giu)].map(match=>match[1].toUpperCase());
  const contextSizes=[...context.matchAll(/(?:拍|买|買|订|訂|收到|收到了)(?:了|的|到的|的是|的是)?\s*([2-9]?x{1,5}l|xs|[sml])(?:码|碼)?(?![a-z0-9])/giu)].map(match=>match[1].toUpperCase());
  const sizes=[...new Set(currentSizes.length>1?[]:currentSizes.length===1?currentSizes:contextSizes)];
  if(!sizes.length&&!/衣服|裤|褲|裙|外套|上衣|毛衣|针织|針織|试穿|試穿|穿上|上身|\b(?:garment|shirt|pants|trousers|dress|jacket|coat|tried on)\b/iu.test(context))return null;
  const large=/有点大|有點大|太大|偏大|大了|松|鬆|\b(?:too big|too loose)\b/iu.test(raw);
  const small=/有点小|有點小|太小|偏小|小了|紧|緊|\b(?:too small|too tight)\b/iu.test(raw);
  return {kind:'post-purchase-sizing',question,purchasedSize:sizes.length===1?sizes[0]:null,direction:large&&!small?'large':small&&!large?'small':'unspecified',bodyAreas:bodyAreas.filter(([,pattern])=>pattern.test(raw)).map(([area])=>area)};
}
