import {replyLanguage} from './reply-language.mjs';
import {pendingBuyerOrderSelection} from './buyer-order-selection.mjs';

const textOf=value=>String(value||'').normalize('NFKC').trim();
const compact=value=>textOf(value).toLowerCase().replace(/[\s\p{P}\p{S}]/gu,'');
const metaOf=message=>{try{return typeof message?.meta==='string'?JSON.parse(message.meta):message?.meta||{};}catch{return {};}};
const orderId=value=>typeof value==='string'&&/^\d{10,32}$/u.test(value)?value:null;

function changedPrice(question){
  const text=compact(question),english=textOf(question).toLowerCase();
  if(!text)return false;
  if(/^(?:(?:亲|親|请问|請問|你们|你們|你|现在|現在))*(?:能不能|可不可以|可以|能|可否)(?:给我|給我|帮我|幫我)?比.{0,18}(?:便宜|低)(?:一?点|一?點|些)?(?:吗|嗎|不|呢)?$/u.test(text))return false;
  // These comparisons describe a changed price or a purchase that was dearer.
  // They do not assert that an order exists or that any reason is verified.
  if(/(?:买|買|拍)(?:贵|貴)了|(?:比|较|較)(?:我|我们|我們|之前|以前|原来|原來|昨天|前天|刚才|剛才|上次|先前|当时|當時).{0,18}(?:便宜|贵|貴|低|高)|(?:我.{0,6}(?:买|買|拍|付)|之前|以前|原来|原來|昨天|上次).{0,12}比(?:现在|現在|今天|目前).{0,8}(?:贵|貴|便宜|高|低)/u.test(text))return true;
  if(/(?:买完|買完|下单后|下單後|下完单|下完單|刚买|剛買|刚拍|剛拍|才买|才買|才下单|才下單).{0,16}(?:便宜|降价|降價|涨价|漲價)/u.test(text))return true;
  if(/(?:我|昨天|之前|上次).{0,8}(?:买|買|拍|付).{0,6}\d+(?:元|块|塊)?.{0,10}(?:现在|現在|今天).{0,6}\d+/u.test(text))return true;
  if(/\b(?:cheaper|more expensive|lower|higher)\b.{0,30}\bthan\b.{0,25}\b(?:paid|bought|before|yesterday|ordered)\b|\bi\s+(?:paid|was charged)\s+more\b/iu.test(english))return true;

  // Asking for a future concession is bargaining, even if it says “现在”.
  if(/(?:能不能|能否|可不可以|可以|能|可否|给我|給我|帮我|幫我).{0,5}(?:再便宜|便宜(?:点|點|一点|一點|些)|降价|降價)|(?:以后|以後|将来|將來|还会|還會|会不会|會不會|什么时候|什麼時候).{0,6}(?:便宜|降价|降價|涨价|漲價)/u.test(text))return false;
  if(/\b(?:can|could|would|will)\s+(?:you|it|the price)\b.{0,25}\b(?:make|offer|give|lower|reduce|drop|cheaper|discount)\b/iu.test(english))return false;
  return /(?:降价|降價|掉价|掉價|调价|調價|涨价|漲價|提价|提價)(?:了|啦)|(?:降了|涨了|漲了|调了|調了)价|(?:现在|現在|今天|目前|如今|刚刚|剛剛).{0,10}(?:便宜|贵|貴|降价|降價|涨价|漲價|价格低|價格低).{0,3}(?:了|啦|咯|呢)|(?:怎么|怎麼|为什么|為什麼|咋).{0,8}(?:现在|現在|今天|目前).{0,8}(?:便宜|贵|貴|降价|降價|涨价|漲價)/u.test(text)
    ||/\b(?:price|cost)\b.{0,18}\b(?:dropped|fallen|decreased|increased|changed|went down|went up)\b|\b(?:cheaper|more expensive|lower|higher)\b.{0,15}\b(?:now|today|than before)\b|\b(?:now|today)\b.{0,15}\b(?:cheaper|more expensive)\b|\bwhy\s+did\b.{0,20}\b(?:lower|reduce|raise|increase|drop)\b.{0,12}\b(?:price|cost)\b/iu.test(english);
}

const orderCard=message=>{
  const meta=metaOf(message);
  return message?.role==='buyer'&&(!meta.msgType||meta.msgType==='order_share')&&!!orderId(meta.orderCard?.id);
};
const productCard=message=>message?.role==='buyer'&&(metaOf(message).msgType==='product_share'||!!metaOf(message).productCard);
const filler=/^(?:(?:请|請|麻烦|麻煩|给你|給你|给您|給您|这|這|那|一|个|個|笔|筆|单|單|订单|訂單|订单号|訂單號|订单编号|訂單編號|卡片|买家|買家|就是|是|看一下|看下|看看|查下|查一下|核实下|核實下|对应|對應|已经|已經|刚才|剛才|上面|前面|之前|早就|发过去|發過去|发给|發給|发|發|了|的|您|你|我|啊|呀|呢|喔|哦|吗|嗎|不|没|沒|都|已|不是|不都|不就|还|還|又))*$/u;
function isSupplement(question,messages=[]){
  if(messages.some(productCard))return false;
  const raw=textOf(question);
  if(orderId(raw))return true;
  const hasCard=messages.some(orderCard);
  const bare=compact(raw.replace(/\[(?:(?:买家|買家)(?:发送了|發送了|发送的|發送的)?)?(?:订单|訂單)卡片\]/gu,'')
    .replace(/(?:订单(?:号|编号)?|訂單(?:號|編號)?|order\s*(?:card|id|number|no\.?))\s*[:：#]?\s*\d{10,32}/giu,'')
    .replace(/\b\d{10,32}\b/gu,''));
  if(hasCard&&(!bare||filler.test(bare)||/^(?:hereis|heres|thisis)?(?:my|the|this|that)?order(?:card)?(?:pleasecheck)?$/u.test(bare)))return true;
  if(!bare)return /(?:订单|訂單|order)/iu.test(raw)&&/\d{10,32}/u.test(raw);
  if(bare.length>100||/链接|連結|商品|款号|款號|尺码|尺碼|物流|发货|發貨/u.test(bare))return false;
  if(filler.test(bare)&&(/发|發/u.test(bare)||/(?:看|查|核实|核實).{0,4}(?:订单|訂單)|(?:订单|訂單).{0,4}(?:看|查|核实|核實)/u.test(bare)))return true;
  return /^(?:ialreadysent(?:it|you(?:my|the)?order(?:card)?)|isent(?:it|you(?:my|the)?order(?:card)?)|already(?:sent|shared)(?:it|myorder|theorder)|didntisendyou(?:my|the)?order(?:card)?|sentit|senttheorder)$/u.test(bare);
}

function verifiedOrderContext(meta){
  const expected=orderId(meta.clarification?.orderId),verified=meta.orderPrice;
  return meta.mode==='ai-order-price'&&!!expected&&verified?.verified===true&&orderId(verified.orderId)===expected&&typeof verified.accountId==='string'&&!!verified.accountId;
}
function verifiedProductStage(meta){
  return meta.clarification?.stage==='product'&&verifiedOrderContext(meta);
}
function isVerifiedRecall(question,messages=[]){
  if(messages.some(productCard))return false;
  const value=compact(question);
  if(/^(?:这|這|那)(?:一)?(?:单|單|笔|筆)(?:订单|訂單)?(?:现在|現在|今天|目前)?(?:到底)?(?:便宜多少|贵多少|貴多少|差多少|价格差多少|價格差多少|多少钱|多少錢|价格|價格|再查(?:一下)?|重新查(?:一下)?)?(?:啊|呢|呀|吧|吗|嗎)?$/u.test(value))return true;
  if(/^(?:便宜多少|贵多少|貴多少|差多少|差价多少|差價多少)(?:啊|呢|呀|吧|吗|嗎)?$/u.test(value))return true;
  if(/^(?:请|請|麻烦|麻煩|帮我|幫我)?(?:再|重新|现在|現在)?(?:查|查查|查询|查詢|核实|核實|看|看看|看下|查下|更新)(?:一下)?(?:(?:这|這|那)(?:一)?(?:单|單|笔|筆)(?:订单|訂單)?|价格|價格|差价|差價)?(?:价格|價格|差价|差價)?(?:啊|呢|吧|了)?$/u.test(value)&&/再|重新|更新|订单|訂單|[这這那](?:一)?[单單笔筆]|价格|價格|差价|差價/u.test(value))return true;
  return /^(?:thisorder|thatorder|checkagain|pleasecheckagain|howmuchcheaper|howmuchmoreexpensive|whatisthedifference|thisordernowhowmuchcheaper)$/u.test(value);
}
function isProductSupplement(question,messages=[]){
  if(messages.some(productCard)||messages.some(orderCard))return false;
  const text=compact(question);
  if(!text||text.length>90||/https?:|www|[?？]|为什么|為什麼|怎么|怎麼|如何|多少|多大|什么|什麼|哪[个個]?码|面料|材质|材質|厚度|衣长|衣長|胸围|胸圍|身高|体重|體重|物流|发货|發貨|退款|退货|退貨|补差|補差|发票|發票|人工|推荐|推薦|想买|想買|购买|購買|下单|下單/u.test(text))return false;
  const value=text.replace(/^(?:就是|是|我说的|我說的|我选|我選|我要|选|選|要|看)/u,'').replace(/(?:这个|這個|这件|這件|那件|这款|這款|那款|的|啊|呀|呢)$/u,'');
  if(/^(?:第)?(?:[1-9]|1\d|20|一|二|两|兩|三|四|五|六|七|八|九|十|十一|十二|十三|十四|十五|十六|十七|十八|十九|二十)(?:个|個|件|款|项|項)?$/u.test(value))return true;
  if(/^(?:first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth)(?:one|item)?$/u.test(value))return true;
  if(/^(?:(?:货号|貨號|款号|款號))?(?=[a-z0-9_-]*\d)[a-z0-9][a-z0-9_-]{2,39}$/iu.test(value))return true;
  const size='(?:[2-9]?x{1,5}l|[xsml]|均码|均碼|\\d{2,3}(?:码|碼|号|號))';
  if(new RegExp(`^${size}(?:码|碼)?$`,'iu').test(value))return true;
  if(new RegExp(`^[\\p{Script=Han}]{1,18}${size}(?:码|碼)?$`,'iu').test(value))return true;
  if(/^[\p{Script=Han}]{1,15}色$/u.test(value)||/^(?:黑|白|灰|蓝|藍|红|紅|绿|綠|黄|黃|紫|粉|棕|咖啡|卡其|藏青|米白|深灰|浅灰|淺灰)$/u.test(value))return true;
  return /^(?:牛仔裤|牛仔褲|弯刀裤|彎刀褲|裤子|褲子|长裤|長褲|外套|上衣|衬衫|襯衫|毛衣|针织衫|針織衫|羽绒服|羽絨服|棉服|裙子|长裙|長裙|连衣裙|連衣裙)$/u.test(value);
}

/** Intent only. Cards and IDs remain candidates until server-side ownership checks. */
export function orderPriceInquiry(question,history=[],{currentMessages=[]}={}){
  const current=textOf(question);
  if(changedPrice(current))return {question:current};
  const orderSelection=pendingBuyerOrderSelection(current,history,{currentMessages,mode:'ai-order-price'});
  if(orderSelection)return {question:[orderSelection.question,current].join('\n').slice(0,6000)};
  const messages=Array.isArray(currentMessages)?currentMessages:[],currentIds=new Set(messages.map(message=>message?.id).filter(Boolean));
  const prior=(Array.isArray(history)?history:[]).filter(message=>!currentIds.has(message?.id)).slice(-48);
  const boundary=prior.findLastIndex(message=>['assistant','human','system'].includes(message?.role));
  const last=prior[boundary],meta=metaOf(last);
  if(last?.role!=='assistant'||meta.handoffBlocking||meta.endsPreviousTopic||meta.ordinaryConversation?.endsPreviousTopic||meta.ordinaryConversation?.resetsOrderContext||meta.clarification?.kind!=='order-price'||typeof meta.clarification.question!=='string'||!changedPrice(meta.clarification.question))return null;
  const pending=meta.action==='clarify',verifiedAnswer=meta.action==='answer'&&verifiedOrderContext(meta);
  if(!pending&&!verifiedAnswer)return null;
  // Any intervening new buyer topic ends this pending comparison. A later card
  // cannot silently restart it after a product question or human intervention.
  const productStage=verifiedProductStage(meta);
  const continues=(body,rows)=>pending?(isSupplement(body,rows)||productStage&&isProductSupplement(body,rows))
    :isVerifiedRecall(body,rows)||isSupplement(body,rows)&&(rows.some(orderCard)||/\d{10,32}/u.test(String(body)));
  if(prior.slice(boundary+1).some(message=>message?.role==='buyer'&&!continues(message.body,[message])))return null;
  if(!continues(current,messages))return null;
  const suffix=orderId(current)?'订单号：'+current:current;
  return {question:[textOf(meta.clarification.question),suffix].filter(Boolean).join('\n').slice(0,6000)};
}

export function orderPriceClarification(question,reason='先核对买家要比较的订单、规格和实付金额，不把降价原因猜成议价话术。'){
  const original=textOf(question).slice(0,6000),language=replyLanguage(original);
  return {mode:'ai-order-price',action:'clarify',answerScope:'general',knowledgeCoverage:'needs-buyer-info',conversationIntent:'shopping',language,
    reply:language==='en'?'Please send the order card or full order number you want to compare, so I can check the item, option and amount paid first.':'请发一下您要比较的订单卡片或完整订单号，我先核对商品、规格和实付金额。',
    clarification:{kind:'order-price',question:original},reason,sources:[],attachments:[],model:null,usage:null};
}
