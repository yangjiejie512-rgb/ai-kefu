const normalized=value=>typeof value==='string'?value.normalize('NFKC').toLowerCase().replace(/\s+/gu,' ').trim():'';
const compact=value=>normalized(value).replace(/[\s\p{P}\p{S}]/gu,'');
const metadata=message=>{try{return typeof message?.meta==='string'?JSON.parse(message.meta):message?.meta||{};}catch{return {};}};
const garment=/裤|褲|衣|裙|外套|棉服|羽绒|羽絨|毛衣|袜|襪|pants|trousers|jeans|clothes|jacket|coat|dress|skirt/u;
const damage=/磨破|磨穿|磨坏|磨壞|磨损|磨損|破了|破的|破损|破損|坏了|壞了|裂了|裂开|裂開|开裂|開裂|开线|開線|脱线|脫線|爆线|爆線|有洞|起球|缩水|縮水|掉色|褪色|脱皮|脫皮|秃[噜鲁嚕魯]皮|禿[噜鲁嚕魯]皮|剐破|刮破|蹭破|damaged|wornout|torn|ripped|frayed/u;
const longWear=/(?:穿|用|洗)(?:了|着|著)?(?:很久|好久|多年|几年|幾年|[一二两兩三四五六七八九十\d]+年|一段(?:时间|時間)?|一阵(?:子|时间|時間)?|一陣(?:子|時間)?|久了)|旧(?:裤|褲|衣|外套)|舊(?:褲|衣|外套)|以前(?:的)?(?:裤|褲|衣)|原来那(?:条|條|件)|去年|前年|old(?:pants|trousers|jeans|clothes|jacket|coat)|worn(?:for)?(?:years|months)|wornout/u;
const accidentalWear=/摔(?:了)?(?:一)?(?:跤|跟头|跟頭)|跌(?:了)?(?:一)?(?:跤|跟头|跟頭)|摔倒|跌倒|剐蹭|刮蹭|蹭破|刮破|剐破|磕破|勾破|划破|劃破|磨破|磨穿|磨损|磨損|fell|falling|scrap(?:ed|ing)|snagged/u;
const externalAccident=/摔(?:了)?(?:一)?(?:跤|跟头|跟頭)|跌(?:了)?(?:一)?(?:跤|跟头|跟頭)|摔倒|跌倒|剐蹭|刮蹭|蹭破|刮破|剐破|磕破|勾破|划破|劃破|fell|falling|scrap(?:ed|ing)|snagged/u;
const invoice=/发票|發票|开票|開票|抬头|抬頭|税号|稅號|报销|報銷|票据|票據|invoice/u;
const afterOperation=/售后|售後|退货|退貨|退款|退钱|退錢|退换|退換|换货|換貨|换码|換碼|换尺码|換尺碼|补发|補發|补寄|補寄|补偿|補償|赔偿|賠償|赔付|賠付|维修|維修|保修|理赔|理賠|少发|少發|漏发|漏發|错发|錯發|发错|發錯|缺件|退差价|補差價|补差价|改.{0,6}(?:地址|收件人|收货人)|取消.{0,5}(?:订单|訂單)|(?:订单|訂單).{0,5}取消|拦截|攔截|refund|returnmy|exchangemy|replacemy|warranty/u;
const storeReference=/(?:在|从|從)(?:你们|你們|你家|你店|本店|这家店|這家店|你这|你這).{0,16}(?:买|買|拍|下单|下單|订|訂)|(?:你们家|你們家|你家|你店|本店).{0,12}(?:买的|買的|买了|買了|发来的|發來的|寄来的|寄來的)|(?:你们|你們|你家|你店|本店)(?:家)?(?:给我|給我)?(?:发|發|寄|送)(?:给我|給我|过来|過來|来|來)?的?(?:裤子|褲子|衣服|外套|裙子)|(?:你们|你們|你家|你店|本店)(?:家)?的?(?:裤子|褲子|衣服|外套|裙子)|your(?:shop|store).{0,16}(?:bought|ordered)|boughtfromyou/u;
const recentReceipt=/(?:刚|剛|才|今天|昨天|前天|刚刚|剛剛).{0,5}(?:收到|收货|收貨|到货|到貨|拆包|拆开|拆開)|(?:收到|收货|收貨|到货|到貨|拆包|拆开|拆開).{0,8}(?:就|发现|發現|已经|已經|就是)|justreceived|arriveddamaged/u;
const shortUse=/(?:才|只|刚|剛|仅|僅).{0,4}(?:穿|洗|用).{0,8}(?:天|次|周|回)|(?:穿|洗|用了?).{0,4}(?:一|两|兩|二|三|四|五|[1-5])(?:天|次|回).{0,5}(?:就|便)|(?:穿|用)(?:了)?(?:没多久|沒多久|不久|一段|一阵|一陣).{0,4}(?:就|便)|一(?:穿|洗).{0,4}(?:就|便)/u;
const blame=/质量问题|品質問題|品质问题|质量太差|质量不好|品质太差|品质不好|什么质量|什麼品質|怎么回事|咋回事|你们怎么|你們怎麼|qualityproblem|defective/u;

function humanRequest(text){
  const value=text.replace(/(?:不需要|无需|不用|不要|别)(?:再|给我|帮我)?(?:转接?|找|叫|联系)?(?:人工客服|真人客服|人工|真人)/gu,'');
  return /^(?:人工客服|真人客服|人工|真人)$|转(?:接)?(?:个|一位)?人工|找(?:一下|个|一位|你们的)?(?:人工|真人)|(?:叫|换|联系|要|来|让|请|给我)(?:个|一位|一下)?(?:人工|真人)|(?:人工客服|真人客服).{0,3}(?:过来|出来|接待|回复)|找你们老板|(?:human|live|real)(?:agent|support|person)/u.test(value);
}
function purchaseRequest(text){
  const value=text.replace(/(?:(?:你|您|主播|刚才|之前|上面)(?:给我|为我)?)?推荐的|(?:你|您)(?:给我|为我)推荐(?:的)?/gu,'这款')
    .replace(/(?:不要|不用|别|无需)(?:给我|帮我|再)?(?:推荐|挑|选|买|购买)|不是(?:要|想)?(?:买|购买|推荐)/gu,'');
  return garment.test(value)&&(/推荐|推薦|帮.{0,5}(?:挑|选|選|找)|幫.{0,5}(?:挑|選|找)|有没有.{0,12}(?:款|件|条|條)|有(?:哪些|哪几|哪幾|几|幾).{0,12}(?:款|裤|褲|衣)|想.{0,5}(?:买|買|购买|購買)|(?:买|買|购买|購買).{0,6}(?:新|一条|一條|几条|幾條|一件|几件|幾件)|recommend|lookingfor|buynew/u.test(value));
}
function localRisk(value,{orderReference=false,productReference=false}={}){
  const text=compact(value),hasDamage=damage.test(text)&&(garment.test(text)||productReference||recentReceipt.test(text)||storeReference.test(text)||/收到|收货|收貨|到货|到貨|订单|訂單|这单|這單/u.test(text)),oldWearBackground=hasDamage&&(longWear.test(text)||accidentalWear.test(text));
  const afterSalesOperation=afterOperation.test(text),invoiceRequest=invoice.test(text),human=humanRequest(text);
  const actualStoreProblem=hasDamage&&(recentReceipt.test(text)||shortUse.test(text)||blame.test(text)&&(!oldWearBackground||storeReference.test(text))||storeReference.test(text)&&!longWear.test(text)&&!externalAccident.test(text)
    ||/(?:这单|這單|这笔|這筆|订单|訂單|刚买|剛買|新买|新買).{0,28}(?:破|坏|壞|裂|洞|起球|掉色|缩水|縮水)/u.test(text)
    ||orderReference&&/(?:这条|這條|这件|這件|刚才那|剛才那)/u.test(text));
  // A clear request to buy another personal garment is itself the current
  // task; absence of an age/accident story must not invent a store defect.
  // Receipt, merchant and active product/order references still need care.
  const unlinkedNewPurchase=purchaseRequest(text)&&!storeReference.test(text)&&!/收到|收货|收貨|到货|到貨|拆包|received|arrived/u.test(text)&&!orderReference&&!productReference;
  const ambiguousDamage=hasDamage&&!actualStoreProblem&&(/收到|收货|收貨|到货|到貨|拆包|received|arrived/u.test(text)||!oldWearBackground&&!unlinkedNewPurchase);
  return {hasDamage,oldWearBackground,actualStoreProblem,afterSalesOperation,invoiceRequest,humanRequest:human,ambiguousDamage};
}

/** Hard facts for a semantic router. A model label cannot cancel these risks. */
export function shoppingTaskRisk(question,history=[],{currentMessages=[],accountId=null,mode='ai'}={}){
  history=receptionTopicHistory(question,history,{currentMessages,accountId,mode});
  let pendingProtectedTask=false,orderReference=false,productReference=false;
  const currentIds=new Set((Array.isArray(currentMessages)?currentMessages:[]).map(message=>message?.id).filter(Boolean));
  for(const message of (Array.isArray(history)?history:[]).slice(-32).filter(message=>!currentIds.has(message?.id))){
    const meta=metadata(message);
    if(['human','system'].includes(message?.role)||meta.endsPreviousTopic||meta.ordinaryConversation?.endsPreviousTopic||meta.ordinaryConversation?.resetsOrderContext){pendingProtectedTask=false;orderReference=false;productReference=false;continue;}
    if(message?.role!=='buyer')continue;
    if(meta.msgType==='product_share'||meta.productCard&&!meta.orderCard){productReference=true;if(!pendingProtectedTask)orderReference=false;continue;}
    if(meta.orderCard||meta.msgType==='order_share'){orderReference=true;continue;}
    const risk=localRisk(message.body,{orderReference,productReference});
    if(risk.actualStoreProblem||risk.afterSalesOperation||risk.invoiceRequest||risk.humanRequest||risk.ambiguousDamage)pendingProtectedTask=true;
  }
  if((Array.isArray(currentMessages)?currentMessages:[]).some(message=>metadata(message).orderCard||metadata(message).msgType==='order_share'))orderReference=true;
  if((Array.isArray(currentMessages)?currentMessages:[]).some(message=>metadata(message).productCard||metadata(message).msgType==='product_share'))productReference=true;
  const risk=localRisk(question,{orderReference,productReference});
  return {...risk,pendingProtectedTask,protectedTask:pendingProtectedTask||risk.actualStoreProblem||risk.afterSalesOperation||risk.invoiceRequest||risk.humanRequest||risk.ambiguousDamage};
}

/** An old garment or accident explains why the buyer now wants to buy another. */
export function classifyShoppingTask(question,history=[],options={}){
  const text=normalized(question);
  if(!text||text.length>12000)return {kind:'none',ignoreWearDamage:false,oldWearBackground:false,reason:'empty-or-oversized'};
  const risk=shoppingTaskRisk(question,history,options),newPurchase=purchaseRequest(compact(text));
  if(risk.protectedTask)return {kind:risk.ambiguousDamage&&!risk.actualStoreProblem&&!risk.pendingProtectedTask&&!risk.afterSalesOperation&&!risk.invoiceRequest&&!risk.humanRequest?'ambiguous':'after-sales',ignoreWearDamage:false,newPurchase,oldWearBackground:risk.oldWearBackground,reason:risk.pendingProtectedTask?'pending-protected-task':risk.actualStoreProblem?'current-store-quality':risk.ambiguousDamage?'unclear-damaged-delivery':'protected-operation',...risk};
  if(newPurchase)return {kind:'new-shopping',ignoreWearDamage:risk.hasDamage,newPurchase:true,oldWearBackground:risk.oldWearBackground,reason:risk.hasDamage?'wear-background-new-purchase':'new-purchase',...risk};
  return {kind:'none',ignoreWearDamage:false,newPurchase:false,oldWearBackground:risk.oldWearBackground,reason:'no-current-shopping-request',...risk};
}
export const shoppingTask=classifyShoppingTask;

// Internal classifier input only. Callers must first prove ignoreWearDamage;
// the buyer's original words remain intact for recommendations and evidence.
export const maskHistoricalWearDamage=value=>String(value||'').replace(/磨破|磨穿|磨坏|磨壞|磨损|磨損|破了|破的|破损|破損|坏了|壞了|裂了|裂开|裂開|开裂|開裂|开线|開線|脱线|脫線|爆线|爆線|有洞|起球了?|缩水了?|縮水了?|掉色了?|褪色了?|脱皮|脫皮|秃[噜鲁嚕魯]皮|禿[噜鲁嚕魯]皮|剐破|刮破|蹭破|damaged|wornout|torn|ripped|frayed/gu,'磨耗背景');
import {receptionTopicHistory} from './reception-topic.mjs';

