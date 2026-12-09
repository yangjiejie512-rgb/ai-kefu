// Classifies a clothing effect question, never a promise about body shape,
// weight loss, the correct size or what a particular garment can achieve.
const normalized=value=>typeof value==='string'?value.normalize('NFKC').toLowerCase().replace(/\s+/gu,' ').trim():'';
const compact=value=>normalized(value).replace(/[\s\p{P}\p{S}]/gu,'');
const areaTerms={belly:/小肚子|肚子|肚腩|腹部|腰腹/u,waist:/腰/u,arms:/胳膊|手臂|臂膀/u,hips:/臀|屁股|胯/u,legs:/大腿|腿/u};
const area=/小肚子|肚子|肚腩|腹部|腰腹|腰上|腰部|胳膊|手臂|臀部|屁股|胯部|大腿|腿上|赘肉|贅肉/u;
const garment=/衣服|衣|外套|裤|褲|裙|毛衣|棉服|棉袄|羽绒|羽絨|穿|上身|这款|這款|那款|本款|这件|這件|这条|這條|\b(?:wear|garment|clothes|jacket|pants|trousers|dress|skirt)\b/iu;
const currentReference=/(?:这|這|那|本|该|該)(?:一)?(?:款|件|条|條|个|個)|它|上身|穿起来|穿起來/u;
const health=/减肥|減肥|减重|減重|瘦身|吸脂|抽脂|整形|手术|手術|吃什么|吃什麼|怎么吃|怎麼吃|怎么瘦|怎麼瘦|如何瘦|治疗|治療|诊断|診斷|病情|什么病|什麼病|怀孕|懷孕|孕检|孕檢|腹痛|肚子痛|\b(?:diet|diagnos|disease|surgery|liposuction|weight loss)\b/iu;

export function productFitQuestion(question){
  const raw=normalized(question),text=compact(question);
  if(!text||raw.length>12000||health.test(raw))return null;
  if(/包子|饺子|餃子|肉馅|肉餡|冰箱|冷藏|冷冻|冷凍|藏獒/u.test(text)&&!garment.test(raw))return null;
  const directHide=/(?:遮|藏)(?:得住|得了|住|起|着|著)?(?:肉|赘肉|贅肉|小肚子|肚子|肚腩|腰腹|大腿|胳膊|手臂|屁股|臀部)|\b(?:hide|conceal|cover)\s+(?:my\s+|the\s+)?(?:belly|tummy|fat|stomach)\b/iu.test(raw);
  const areaHide=area.test(text)&&/(?:遮|藏|盖|蓋|挡|擋)(?:得住|得了|住|起来|起來)?/u.test(text);
  const bodyWear=area.test(text)&&garment.test(raw)&&(/显|顯|明显|明顯|看得出来|看得出來|凸|突出|鼓出来|鼓出來/u.test(text)||/(?:有肉|肉多|赘肉|贅肉|肚子大|小肚子|肚腩).{0,12}(?:能穿|可以穿|穿得|穿着|穿著|适合|適合)|(?:穿|上身).{0,10}(?:合适|合適|适合|適合)|(?:穿|适合|適合).{0,12}(?:有肉|肉多|赘肉|贅肉|小肚子|肚腩)/u.test(text));
  const visualSlimness=/显(?:得)?(?:很|更|太|特别|特別|非常)?(?:瘦|胖|壮|壯|臃肿)|顯(?:得)?(?:很|更|太|特別|非常)?(?:瘦|胖|壯|臃腫)|显不显(?:瘦|胖)|顯不顯(?:瘦|胖)|(?:穿起来|穿起來|上身|穿着|穿著|看起来|看起來).{0,10}(?:胖不胖|会胖|會胖|瘦|胖|臃肿|臃腫)|\b(?:look|looks)\s+(?:slim|slimmer|fat|bulky)\b/iu.test(raw);
  const concealment=directHide||areaHide||bodyWear;
  if(!concealment&&!visualSlimness)return null;
  const searchText=text.replace(/(?:(?:你|您|主播|刚才|剛才|之前|上面)(?:给我|給我|为我|為我)?)?推荐(?:给我|給我)?的/gu,'这款');
  const shopping=/推荐|推薦|帮.{0,5}(?:挑|选|找)|幫.{0,5}(?:挑|選|找)|(?:想|要|打算|准备|準備).{0,4}(?:买|買)|(?:有没有|有沒有|有没|有無).{0,20}(?:遮肉|藏肉|显瘦|顯瘦|微胖).{0,12}(?:的|款|衣|裤|褲|裙)/u.test(searchText);
  if(shopping&&!currentReference.test(text))return null;
  const mixedTopics=[];
  const add=(key,pattern)=>{if(pattern.test(raw))mixedTopics.push(key);};
  add('after-sales',/退款|退货|退貨|退钱|退錢|换货|換貨|换码|換碼|售后|售後|赔偿|賠償|赔付|賠付|补发|補發|补寄|補寄|维修|維修|质量问题|品質問題|破损|破損|开线|開線|有洞|假货|假貨|过敏|過敏|改.{0,6}(?:地址|订单|訂單)|取消.{0,6}(?:订单|訂單)|\b(?:refund|return|exchange|damaged|defective)\b/iu);
  if(!mixedTopics.includes('after-sales')&&(/(?:想|要|需要|能|可以|帮我|幫我|给我|給我|怎么|怎麼).{0,6}(?:退|换|換)(?:$|一下|掉|了|吗|嗎|呢|货|貨|回去)|(?:退|换|換)(?:了|掉|回去)|(?:改|换|換).{0,8}(?:码|碼|颜色|顏色)|(?:改|换|換)(?:成|为|為)?(?:xs|s|m|l|\d?xl)/iu.test(raw)))mixedTopics.push('after-sales');
  add('invoice',/发票|發票|开票|開票|抬头|抬頭|税号|稅號|\binvoice\b/iu);
  add('manual',/人工|真人客服|转接|轉接|找客服|\b(?:human|live agent)\b/iu);
  const selectedSize=/(?<![a-z0-9])(?:[2-6]?x{1,4}l|xxl|xl|xs|s|m|l)(?:码|碼)?(?![a-z0-9])/iu.test(raw);
  const sizingText=raw.replace(/(?:尺码|尺碼|码数|碼數|尺寸|\bsize)?\s*(?<![a-z0-9])(?:[2-6]?x{1,4}l|xxl|xl|xs|s|m|l)(?:码|碼)?(?:尺码|尺碼)?(?![a-z0-9])/giu,'已选规格');
  const independentSizing=/尺码|尺碼|码数|碼數|均码|均碼|尺寸|穿多大|穿.{0,5}(?:什么|什麼|哪|几|幾).{0,2}(?:码|碼)|(?:选|選|买|買).{0,4}(?:码|碼)|胸围|胸圍|腰围|腰圍|臀围|臀圍|肩宽|肩寬|袖长|袖長|衣长|衣長|裤长|褲長|\b(?:size|sizing|measurements?)\b/iu.test(sizingText)
    ||selectedSize&&/合适|合適|合身|偏大|偏小|太大|太小|能穿|穿得|怎么选|怎麼選|如何选|如何選/u.test(sizingText);
  // A supplied size may identify the stock/dispatch SKU. That label is not
  // another request for a size recommendation or garment measurement.
  const stockOrDispatch=/有货|有貨|现货|現貨|库存|庫存|断货|斷貨|补货|補貨|上架|下架|发货|發貨|发出|發出|物流|快递|快遞|预售|預售|什么时候到|什麼時候到|\b(?:stock|available|availability|dispatch|shipping|delivery)\b/iu.test(raw);
  if(independentSizing||selectedSize&&!stockOrDispatch)mixedTopics.push('sizing');
  add('stock',/有货|有貨|现货|現貨|库存|庫存|断货|斷貨|补货|補貨|上架|下架|\b(?:stock|available|availability)\b/iu);
  if(productWarmthQuestion(raw))mixedTopics.push('warmth');
  add('material',/面料|材质|材質|成分|含量|纯棉|純棉|聚酯|填充|弹性|彈性|弹力|彈力|松紧|鬆緊|透气|透氣|防水|防晒|防曬|扎不扎|扎皮肤|扎皮膚|手感|柔软|柔軟|软不软|軟不軟|硬不硬|\b(?:fabric|material|cotton|filling|stretch|elastic|breathable|waterproof)\b/iu);
  add('care',/洗护|洗護|洗涤|洗滌|怎么洗|怎麼洗|如何洗|能洗|机洗|機洗|手洗|水洗|干洗|乾洗|保养|保養|晾晒|晾曬|熨烫|熨燙|\b(?:wash|washing|laundry|clean|ironing)\b/iu);
  add('dispatch',/发货|發貨|发出|發出|物流|快递|快遞|预售|預售|什么时候到|什麼時候到|\b(?:dispatch|shipping|delivery)\b/iu);
  add('price',/多少钱|多少錢|价格|價格|价钱|價錢|优惠|優惠|折扣|便宜|最低|底价|底價|(?:讲|講|议|議|还|還|砍|让|讓)(?:个|個|一下|下)?(?:价|價)|打折|\b(?:price|cost|discount|cheaper|bargain)\b/iu);
  add('color',/颜色|顏色|几种色|幾種色|什么色|什麼色|\bcolou?rs?\b/iu);
  add('accessory',/围巾|圍巾|腰带|腰帶|配件|赠送|贈送|附送|\b(?:scarf|belt|accessories)\b/iu);
  if(shopping)mixedTopics.push('shopping');
  const purchasedComplaint=/(?:收到|收货|收貨|买的|買的|买了|買了|拍了|订单|訂單)/u.test(text)&&/(?:不遮|不藏|显胖|顯胖|一点也不|一點也不)|(?:遮|藏|盖|蓋|挡|擋)(?:不住|不了|不到)/u.test(text);
  if(purchasedComplaint&&!mixedTopics.includes('after-sales'))mixedTopics.push('after-sales');
  return {kind:'body-fit',concealment,visualSlimness,bodyAreas:Object.entries(areaTerms).filter(([,pattern])=>pattern.test(text)).map(([key])=>key),
    quantifiedEffect:visualSlimness&&/(?:瘦|胖|细|細).{0,10}(?:多少|几|幾|[一二三四五六七八九十两兩百]+|\d+).{0,3}(?:斤|公斤|kg|厘米|cm|码|碼)/iu.test(text),
    absoluteEffect:/(?:保证|保證|一定|肯定|绝对|絕對|完全|百分之百|100%|所有身材|任何身材|每个人|每個人).{0,16}(?:遮|藏|盖|蓋|挡|擋|显|顯|瘦|胖)|(?:遮|藏|盖|蓋|挡|擋|显|顯|瘦|胖).{0,12}(?:全部|完全|百分之百|100%|一定|绝对|絕對)/iu.test(raw),
    exclusive:mixedTopics.length===0,mixedTopics};
}

export const isProductFitQuestion=question=>productFitQuestion(question)!==null;
import {productWarmthQuestion} from './product-warmth-question.mjs';

