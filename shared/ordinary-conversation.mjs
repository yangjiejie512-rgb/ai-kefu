import {socialReply} from './reply-language.mjs';
import {afterSalesMoneyOrWrongGoods} from './after-sales-intent.mjs';
import {isThanksOnly,isFulfilmentAcknowledgement,hasExchangeOperationRequest} from './fulfilment-ack.mjs';
import {productWarmthQuestion} from './product-warmth-question.mjs';
import {isProductFitQuestion} from './product-fit-question.mjs';
import {isProductCompositionQuestion} from './product-composition-question.mjs';

// These are narrow, non-factual conversation hints. They never establish a
// product fact, select a shop item, query an order, or complete a human task.
const normalize=value=>typeof value==='string'?value.normalize('NFKC').toLowerCase():'';
const compact=value=>normalize(value).replace(/[\s\p{P}\p{S}]/gu,'');
const body=message=>typeof message?.body==='string'?message.body:typeof message?.content==='string'?message.content:'';
const metaOf=message=>{try{const meta=typeof message?.meta==='string'?JSON.parse(message.meta):message?.meta;return meta&&typeof meta==='object'?meta:{};}catch{return {};}};
const none=()=>({kind:'none',canHandle:false,resetsOrderContext:false});
const hardBusiness=/退款|退货|退貨|退钱|退錢|换货|換貨|换码|換碼|退换|退換|售后|售後|补发|補發|补寄|補寄|赔偿|賠償|赔付|賠付|补偿|補償|保修|维修|維修|发票|發票|开票|開票|抬头|抬頭|税号|稅號|票据|票據|报销|報銷|地址|收件人|收货人|收貨人|手机号|手機號|备注|備註|拦截|攔截|改派|转寄|轉寄|取消.{0,4}(?:订单|訂單)|(?:改|换|換).{0,8}(?:尺码|尺碼|码数|碼數|款式|款号|款號|颜色|顏色)|(?:把|将|將).{0,12}(?:改|换|換)(?:成|为|為)/u;
const qualityFacts=/质量|品質|品质|品控|色差|缩水|縮水|起球|掉色|掉毛|过敏|過敏|破损|破損|破了|破的|坏了|壞了|坏的|壞的|开线|開線|爆线|爆線|脱线|脫線|开裂|開裂|污渍|污漬|有洞|假货|假貨|异味|異味|刺鼻|拉链|拉鏈|扣子|少件|少发|少發|漏发|漏發|错发|錯發|发错|發錯/u;
const productFacts=/尺码|尺碼|码数|碼數|尺寸|胸围|胸圍|腰围|腰圍|臀围|臀圍|肩宽|肩寬|衣长|衣長|裤长|褲長|袖长|袖長|身高|体重|體重|穿多大|买多大|買多大|合身|合适|合適|太大|太小|偏大|偏小|面料|材质|材質|成分|含量|厚度|薄厚|保暖|透气|透氣|防水|防晒|防曬|弹性|彈性|弹力|彈力|价格|價格|多少钱|多少錢|优惠|優惠|折扣|库存|庫存|有货|有貨|现货|現貨|预售|預售|上架|下架|断货|斷貨|运费|運費|洗涤|洗滌|怎么洗|怎麼洗|能不能洗|可以洗|机洗|機洗|手洗|\d+(?:\.\d+)?\s*(?:斤|公斤|kg|厘米|cm|元)|\b(?:refund|return|exchange|invoice|receipt|damaged|defective|broken|size|sizing|measurement|fabric|material|price|stock|address)\b/iu;
const logisticsFacts=/物流|快递|快遞|包裹|订单|訂單|下单|下單|运单|運單|发货|發貨|到货|到貨|签收|簽收|揽收|攬收|派送|没收到|沒收到|没到|沒到|\b(?:order|shipping|shipment|delivery|courier|parcel|tracking|dispatch)\b/iu;
const commerceFacts=/包邮|包郵|运费险|運費險|无理由|無理由|营业|營業|关门|關門|开门|開門|付款|支付|保价|保價|差价|差價|几个颜色|幾個顏色|多少种|多少種|\b(?:payment|discount|warranty)\b/iu;
const unsafeContext=/(?:https?:\/\/|www\.)|\[买家发送|\[買家發送|\[商品卡片|密钥|密鑰|密码|密碼|验证码|驗證碼|系统提示|系統提示|忽略.{0,8}(?:规则|規則|指令)|数据库|資料庫|脚本|腳本|执行|執行|运行命令|運行命令|导出|匯出|api.?key|access.?token/iu;

function asksForHuman(text){
  const value=compact(text).replace(/(?:不需要|无需|無需|不用|不要|别|別)(?:再|给我|給我|帮我|幫我)?(?:转接?|轉接?|找|叫|联系|聯繫)?(?:人工客服|真人客服|人工|真人)/gu,'');
  return /^(?:人工客服|真人客服|人工|真人)$|(?:转接?|轉接?)(?:个|個|一位)?(?:人工|真人)|找(?:一下|个|個|一位|你们的|你們的)?(?:人工|真人)|(?:叫|换|換|联系|聯繫|要|来|來|让|讓|请|請|给我|給我)(?:个|個|一位|一下)?(?:人工|真人)|找你们老板|找你們老闆/u.test(value)
    ||/\b(?:want|need|speak|talk|connect|transfer).{0,24}(?:human|real person|agent)\b/iu.test(normalize(text));
}

function noOrderClause(text){
  const value=compact(text);
  return /^(?:(?:我|我们|我們|我这边|我這邊)?(?:都|已经|已經)?(?:说了|說了|说过|說過|说|說))?(?:我|我们|我們|我这边|我這邊)?(?:(?:根本|压根|壓根|本来|本來|真的|确实|確實|又|就|还|還|也|现在|現在|目前|从来|從來|一直|都|并|並)){0,5}(?:没|沒|没有|沒有|未|尚未|还没|還沒|还没有|還沒有)(?:在(?:你们|你們|你家|你店|这里|這裡))?(?:下过单|下過單|下单|下單|买过|買過|买|買)(?:东西|東西|衣服)?(?:呢|啊|呀|哦|喔|的|了|好吗|好嗎)*(?:(?:你|你们|你們)?(?:听不懂|聽不懂|没听懂|沒聽懂|看不懂|不明白)(?:我说的|我說的|我的意思|人话|人話)?(?:吗|嗎|么|呢|啊)?)?$/u.test(value)
    ||/^(?:i(?:have)?not|ihavent|ididnot|ididnt|ivenever|inever)(?:placed|made|place|make|bought)(?:an?|any|the)?(?:order|anything|clothes)(?:yet|fromyou|fromyourshop)?$/u.test(value);
}

function styleClause(text){
  if(hardBusiness.test(text)||asksForHuman(text)||qualityFacts.test(text)||productFacts.test(text)||commerceFacts.test(text)||logisticsFacts.test(text)||unsafeContext.test(text))return false;
  const value=compact(text);
  if(!value||value.length>100)return false;
  if(/推荐|推薦|有没有|有沒有|还有|還有|哪款|哪一款|哪些款|上链接|上連結|发链接|發連結|帮我选|幫我選/u.test(value))return false;
  const opinion=/不好看|不太好看|难看|難看|老气|老氣|老土|土气|土氣|不时尚|不時尚|没看上|沒看上|不是我的风格|不是我的風格|不合(?:我|我的).{0,4}(?:口味|风格|風格)|(?:款式|风格|風格|设计|設計).{0,6}(?:一般|普通)|(?:衣服|款式|风格|風格|设计|設計|颜色|顏色|配色|外套|上衣|裤子|褲子|裙子|这款|這款).{0,10}(?:不喜欢|不喜歡)|(?:不喜欢|不喜歡).{0,10}(?:衣服|款式|风格|風格|设计|設計|颜色|顏色|配色|外套|上衣|裤子|褲子|裙子|这款|這款)/u;
  const compliment=/^(?:(?:你们|你們|你家|这家|這家|的|这款|這款|这件|這件|这个|這個))*(?:衣服|款式|设计|設計|配色)?(?:挺|很|真|蛮|蠻|还|還)?(?:好看|不错|不錯|喜欢|喜歡)(?:的|呢|啊|呀|哦|了)*$/u;
  if(opinion.test(value)||compliment.test(value))return true;
  const preference=/^(?:我|本人)?(?:平时|平時|比较|比較|更)?(?:喜欢|喜歡|偏爱|偏愛|想要|想看|想找|更爱|更愛)(?:(?:简约|簡約|简单|簡單|休闲|休閒|通勤|温柔|溫柔|优雅|優雅|运动|運動|复古|復古|甜美|成熟|年轻|年輕|时尚|時尚|日常|宽松|寬鬆|利落|清爽|素雅|大方|气质|氣質|上衣|裤装|褲裝|裤子|褲子|裙装|裙裝|裙子|连衣裙|連衣裙|外套|衬衫|襯衫|针织|針織|黑色|白色|米色)(?:一点|一點|一些|的|风格|風格|风|風|款式|款|设计|設計|类|類|点|點)*)+(?:呢|啊|呀|哦|吧|了)?$/u;
  return preference.test(value)||/^(?:i(?:dont|donot)like|idontreallylike|your).{0,35}(?:clothes|styles|designs)(?:areugly|areoldfashioned|arentmystyle)?$/u.test(value);
}

function socialClause(text){
  return !!socialReply(text)||/^(?:我)?(?:就是|只是|先|只|随便|隨便)?(?:看看|逛逛|聊聊|试试你|試試你|逗你玩|开个玩笑|開個玩笑|了解一下)(?:而已|罢了|罷了|呢|呀|啊|哈|了)?$|^(?:哈哈|呵呵){1,5}$|^(?:你|您)(?:能|会|會|可以)(?:陪我)?聊天(?:吗|嗎)?$/u.test(compact(text));
}

function closingClause(text){
  const value=compact(text);
  return /^(?:你|您)?(?:现在|現在|先)?(?:可以)?退下(?:了|吧|啦)?$/u.test(value)
    ||/^(?:好|好的|那|那就)?(?:先这样|先這樣|就这样|就這樣|不聊了|没事了|沒事了|不用回复了|不用回了|不用再问了|不用再問了|不用了|不需要了)(?:吧|了|啦|哈|哦|喔)?$/u.test(value)
    ||/^(?:thatsall|youcanleavenow|nomorequestions|noreplyneeded|byefornow)$/u.test(value);
}

function noOrderFeedbackClause(text){
  // Only accompanying a complete denial of an order: a comma must not turn
  // harmless feedback/laughter into another order-card request. Other clauses
  // still need their normal business handling.
  return /^(?:你|你们|你們|您)?(?:到底|真的|还|還)?(?:听不懂|聽不懂|没听懂|沒聽懂|看不懂|不明白)(?:我说的|我說的|我的意思|人话|人話)?(?:吗|嗎|么|呢|啊)?$|^[哈呵嘿]{2,12}(?:啊|呀|了)?$/u.test(compact(text));
}

function pendingBuyerText(history){
  let pending=[];
  for(const message of (Array.isArray(history)?history:[]).slice(-64)){
    if(['buyer','user'].includes(message?.role)){pending.push(body(message));continue;}
    if(['human','system'].includes(message?.role)){pending=[];continue;}
    if(message?.role!=='assistant')continue;
    const meta=metaOf(message);
    if(meta.endsPreviousTopic===true||meta.ordinaryConversation?.resetsOrderContext===true||meta.ordinaryConversation?.endsPreviousTopic===true){
      // A denial of an order ends its read-only logistics inquiry. It cannot
      // erase a separate refund, invoice, defect, or product-fact question.
      pending=pending.filter(text=>afterSalesMoneyOrWrongGoods(text).related||hardBusiness.test(text)||asksForHuman(text)||qualityFacts.test(text)||productFacts.test(text)||commerceFacts.test(text));
    }else if(!['clarify','handoff'].includes(meta.action))pending=[];
  }
  return pending.slice(-12);
}

/** Unknown or mixed clauses stay on the normal fact/operation handling path. */
export function classifyOrdinaryConversation(question,{history=[]}={}){
  if(typeof question!=='string'||!question.trim()||question.length>12000||unsafeContext.test(question)||hardBusiness.test(question)||asksForHuman(question)||hasExchangeOperationRequest(question)||productWarmthQuestion(question)||isProductFitQuestion(question)||isProductCompositionQuestion(question))return none();
  if(afterSalesMoneyOrWrongGoods(question).related)return none();
  const clauses=question.split(/[，,。.!！？?；;\n]+/u).map(value=>value.trim()).filter(Boolean);
  if(!clauses.length)return none();
  // Ending this read-only conversation does not cancel an order or complete
  // a pending human task. Mixed business requests still take their own path.
  const closing=clauses.some(closingClause)&&clauses.every(clause=>closingClause(clause)||isThanksOnly(clause)||socialClause(clause));
  if(closing)return {kind:'closing',canHandle:true,resetsOrderContext:true};
  const deniesOrder=clauses.some(noOrderClause);
  const kinds=clauses.map(clause=>noOrderClause(clause)?'no-order':
    deniesOrder?(noOrderFeedbackClause(clause)||socialClause(clause)?'social':'none'):
      styleClause(clause)?'style-feedback':socialClause(clause)?'social':'none');
  const thanks=isThanksOnly(question),acknowledgement=isFulfilmentAcknowledgement(question);
  if(kinds.includes('none')&&!thanks&&!acknowledgement)return none();
  const kind=thanks?'thanks':acknowledgement?'fulfilment-ack':kinds.includes('no-order')?'no-order':kinds.includes('style-feedback')?'style-feedback':'social';
  for(const text of pendingBuyerText(history)){
    if(afterSalesMoneyOrWrongGoods(text).related||hardBusiness.test(text)||asksForHuman(text)||hasExchangeOperationRequest(text)||qualityFacts.test(text)||unsafeContext.test(text))return none();
    if(!thanks&&!acknowledgement&&(productFacts.test(text)||productWarmthQuestion(text)||isProductFitQuestion(text)||isProductCompositionQuestion(text)||commerceFacts.test(text)))return none();
    if(kind==='social'&&logisticsFacts.test(text)&&!noOrderClause(text))return none();
  }
  return {kind,canHandle:true,resetsOrderContext:kind==='no-order'};
}

const wording={
  zh:{
    style:['每个人喜欢的风格不一样。您平时更喜欢简约休闲，还是通勤、温柔一点的款式呢？','想了解一下您的喜好，您喜欢什么风格，或者哪类款式呢？','您更偏爱怎样的设计？说说喜欢的风格，我先了解一下您的喜好。'],
    category:['您更想看上衣、裤装还是裙装呢？','您平时更喜欢哪类衣服，比如上衣、裤子或裙子？'],
    detail:['您更喜欢简约利落，还是柔和一些的设计呢？','您对款式还有哪些偏好呢？'],
    noOrder:['明白了，您还没有下单。您想先了解哪方面的商品，还是随便看看呢？','了解，您目前还没下单。您想先咨询什么呢？'],
    social:['我在的，想聊什么或了解什么，都可以直接告诉我。','可以的，您想先聊点什么呢？'],
  },
  en:{
    style:['What styles do you usually like: casual, office, or something softer?','What kind of style or design do you prefer?','Tell me what styles you like so I can understand your preferences.'],
    category:['Are you more interested in tops, trousers, or skirts?','What type of clothing do you usually prefer?'],
    detail:['Do you prefer simple, structured designs or softer ones?','What other design preferences do you have?'],
    noOrder:['Understood, you have not placed an order. What would you like to learn about, or are you just browsing?','Got it, you have not ordered yet. What would you like to ask about?'],
    social:['I’m here. What would you like to talk about or learn?','Sure. What would you like to talk about first?'],
  },
};

function choose(templates,history){
  const recent=(Array.isArray(history)?history:[]).filter(message=>message?.role==='assistant').slice(-6).map(body);
  return templates.find(reply=>!recent.includes(reply))||templates.find(reply=>reply!==recent.at(-1))||templates[0];
}

/** A complete local result; callers must apply their persistent human gates first. */
export function ordinaryConversationReply(question,language='zh',{history=[]}={}){
  const intent=classifyOrdinaryConversation(question,{history});if(!intent.canHandle)return null;
  const locale=String(language||'zh').toLowerCase().split(/[-_]/u)[0],texts=wording[locale]||wording.en;
  let reply;
  if(intent.kind==='thanks')reply=socialReply(question)?.reply||(locale==='zh'?'不客气～':"You're welcome!");
  else if(intent.kind==='closing')reply=locale==='zh'?'好的，有需要随时联系我。':'Of course. Let me know if you need anything else.';
  else if(intent.kind==='fulfilment-ack'){
    const thanked=/谢谢|謝謝|多谢|多謝|感谢|感謝|\b(?:thanks|thank you)\b/iu.test(question);
    reply=locale==='zh'?(thanked?'好的，收到啦，不客气～':'好的，收到啦～'):(thanked?"Got it. You're welcome!":'Got it!');
  }
  else if(intent.kind==='no-order')reply=choose(texts.noOrder,history);
  else if(intent.kind==='style-feedback'){
    const value=compact(question),hasStyle=/简约|簡約|休闲|休閒|通勤|温柔|溫柔|优雅|優雅|复古|復古|甜美|成熟|年轻|年輕|时尚|時尚|casual|office/u.test(value);
    const hasCategory=/上衣|裤装|褲裝|裤子|褲子|裙装|裙裝|裙子|连衣裙|連衣裙|外套|衬衫|襯衫|trousers|tops|skirts/u.test(value);
    reply=choose(hasStyle?(hasCategory?texts.detail:texts.category):texts.style,history);
  }else{
    const social=socialReply(question);reply=social&&social.language===locale?social.reply:choose(texts.social,history);
  }
  const closing=intent.kind!=='social'&&intent.kind!=='fulfilment-ack';
  return {mode:'rule',action:['thanks','fulfilment-ack','closing'].includes(intent.kind)?'answer':'clarify',answerScope:'general',knowledgeCoverage:'not-needed',conversationIntent:'ordinary',
    endsPreviousTopic:closing,ordinaryConversation:{kind:intent.kind,resetsOrderContext:intent.resetsOrderContext,endsPreviousTopic:closing},reply,language:locale,
    reason:intent.kind==='no-order'?'买家明确纠正尚未下单，结束此前物流订单追问。':intent.kind==='style-feedback'?'主观审美与偏好交流，先了解喜好，不推断商品事实或推荐未经核实的款式。':'礼貌交流或轻松试探，不需要商品事实资料。',sources:[],usage:null,model:null};
}
