import {classifyLogisticsIntent,logisticsInquiry} from './logistics-intent.mjs';
import {isEmotionOnlyBuyerMessage} from './buyer-emotion.mjs';
import {afterSalesMoneyOrWrongGoods} from './after-sales-intent.mjs';
import {hasExchangeOperationRequest} from './fulfilment-ack.mjs';
import {shoppingTask,maskHistoricalWearDamage} from './shopping-task.mjs';
import {currentReceptionTopic,receptionTopicHistory} from './reception-topic.mjs';
import {productFitQuestion} from './product-fit-question.mjs';

const normalize = text => text.normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '');

function messageMeta(message){try{return typeof message.meta==='string'?JSON.parse(message.meta):message.meta||{};}catch{return {};}}
function receptionText(text,history){
  history=receptionTopicHistory(text,history);
  // A completed answer ends its topic. Keep unanswered buyer fragments and
  // clarification turns, while persistent human requests are tracked separately.
  const handled=history.findLastIndex(message=>message.role==='human'||message.role==='system'||message.role==='assistant'&&(messageMeta(message).action!=='clarify'||messageMeta(message).endsPreviousTopic||messageMeta(message).ordinaryConversation?.endsPreviousTopic||messageMeta(message).ordinaryConversation?.resetsOrderContext));
  const buyerMessages=history.slice(handled+1).filter(message=>message.role==='buyer').slice(-12).map(message=>message.body||'');
  return normalize([...buyerMessages,text].join(''));
}

export function requiredHandoffCategory(text, history=[]) {
  const task=shoppingTask(text,history),original=receptionText(text,history),question=task.ignoreWearDamage?maskHistoricalWearDamage(original):original;
  if(/invoice|factura|facture|rechnung|fattura|fatura|請求書|領収書|영수증|세금계산서|сч[её]тфактур|فاتورة/.test(question))return 'invoice';
  if(/refund|return|exchange|after.?sales|damaged|wrongitem|missingitem|change.{0,12}(?:address|size|style|order)|order.{0,8}notes|devoluci[oó]n|devolver|reembolso|rembourse|retourner|r[üu]ckgabe|erstattung|rimborso|返品|返金|交換|住所.{0,6}変更|サイズ.{0,6}変更|환불|반품|교환|возврат|استرداد/.test(question))return 'after-sales';
  if(/order|placed|bought/.test(question)&&/(?:change|switch|make|replace).{0,16}(?:to|with)[xsml0-9]/.test(question))return 'after-sales';
  if (/发票|發票|开票|開票|票据|票據|抬头|抬頭|税号|稅號|增值税|增值稅|电子票|電子票|专票|專票|普票|报销|報銷|invoice/.test(question)) return 'invoice';
  if (/(?:开|開).{0,8}(?:张|張|电子|電子|普通|增值税|增值稅)?票/.test(question)) return 'invoice';
  if (productFitQuestion(question)?.mixedTopics.includes('after-sales')) return 'after-sales';
  if (task.actualStoreProblem) return 'after-sales';
  if (afterSalesMoneyOrWrongGoods(question).related) return 'after-sales';
  if (hasExchangeOperationRequest(question)) return 'after-sales';
  if (/售后|售後|退货|退貨|退款|退钱|退錢|退换|退換|换货|換貨|换码|換碼|换尺码|退差价|退差價|补差价|補差價|返差价|返差價|补发|補發|补寄|補寄|补偿|補償|赔偿|赔付|賠償|賠付|理赔|理賠|维修|維修|保修|少发|少發|漏发|漏發|错发|錯發|发错|發錯|缺件|少件|破损|破損|假货|假貨|过敏|過敏|质量问题|品質問題|怎么退|怎么换|退到哪里|退哪儿|退回去|寄回去|退回地址|退件/.test(question)) return 'after-sales';
  if (/(?:还|還)?(?:能|可以|能不能|可不可以|能否|可否)(?:退|换|換)(?:吗|嗎|么|呢|不|一下|货|貨)|(?:七天|7天|七日|7日)无理由/.test(question)) return 'after-sales';
  if (/备注|備註|改.{0,8}(?:地址|收件人|收货人|手机号)|修改.{0,8}(?:订单|訂單)|取消.{0,6}(?:订单|訂單)|(?:订单|訂單).{0,6}取消|拦截|攔截|改派|转寄|轉寄|催发货|催發貨/.test(question)) return 'after-sales';
  if (/(?:改|换|換).{0,8}(?:码数|碼數|尺码|尺碼|码|碼|款式|款号|款號|颜色|顏色)|(?:xs|s|m|l|\d?xl|均码|均碼).{0,3}(?:改|换|換).{0,3}(?:成|为|為)?(?:xs|s|m|l|\d?xl|均码|均碼)|(?:把|将|將).{0,12}(?:改|换|換)(?:成|为|為)/.test(question)) return 'after-sales';
  if (/(?:想|要|能不能|可以|帮我|幫我|麻烦|麻煩).{0,8}(?:退|换|換)(?:一下|掉|了|回去|成|一件|个|件|吗|嗎|货|貨|款|码|碼)|(?:这件|這件|衣服|裤子|褲子|裙子|这单|這單).{0,8}(?:退了|退掉|换掉|換掉|不想要了)/.test(question)) return 'after-sales';
  if (/(?:订单|訂單|下单|下單|买了|買了|买的|買的).{0,30}(?:改成|改为|改為|换成|換成|换一件|換一件)/.test(question)) return 'after-sales';
  const logistics=classifyLogisticsIntent(text,history);
  if(logistics.kind==='human'&&['invoice','manual'].includes(logistics.handoffCategory))return logistics.handoffCategory;
  if(logistics.kind==='human'&&['logistics-operation','after-sales-operation'].includes(logistics.reason))return logistics.handoffCategory;
  if (!logisticsInquiry(text,history)&&/(?:快递|快遞|包裹|物流).{0,14}(?:丢|丟|没收到|沒收到|没到|沒到|不动|不動|没动|沒動|停滞|停滯|延误|延誤|放|签收|簽收)|(?:通知|联系|聯繫).{0,6}快递|(?:还没|還沒|没有|沒有|一直不|怎么还不).{0,5}(?:收到|到货|到貨|发货|發貨)/.test(question)) return 'after-sales';
  if (/(?:收到|买的|買的|洗了|穿了|衣服|裤子|褲子|裙子).{0,14}(?:破了|坏了|壞了|起球了|缩水了|縮水了|掉色了|开线了|開線了|有污渍|有污漬)|(?:拉链|拉鏈|扣子).{0,6}(?:坏|壞|掉了)|(?:买了|買了|收到).{0,10}(?:太大|太小|不合适|不合適)/.test(question)) return 'after-sales';
  if (/(?:袖口|领口|領口|下摆|下擺|衣服|裤子|褲子|裙子|针脚|針腳|车线|車線).{0,10}(?:爆线|爆線|裂开|裂開|开裂|開裂|脱线|脫線|有洞)/.test(question)) return 'after-sales';
  if (requestsHuman(question)) return 'manual';
  return null;
}

// These requests must never be fulfilled by selecting a canned text. Other
// after-sales questions may first try an applicable, owner-approved fixed reply.
export function immediateHandoffCategory(text,history=[]){
  const category=requiredHandoffCategory(text,history);
  if(category!=='after-sales')return category;
  const question=receptionText(text,history);
  if(afterSalesMoneyOrWrongGoods(question).requiresHumanOperation)return 'after-sales';
  if(hasExchangeOperationRequest(question))return 'after-sales';
  if(/(?:帮我|幫我|给我|給我|替我|请你|請你|麻烦你|麻煩你|申请|申請|办理|辦理|直接|我要|我想要|要求|同意|确认|確認|操作|处理|處理)(?:(?:直接|先|现在|現在|就|马上|馬上|申请|申請|办理|辦理|处理|處理)){0,3}(?:退|补|補|返)(?:还|還)?(?:一下|个|個)?差(?:价|價)|^(?:退|补|補|返)(?:还|還)?(?:一下|个|個)?差(?:价|價)(?:吧|啊|呀|呢|了)?$/.test(question))return 'after-sales';
  const logistics=classifyLogisticsIntent(text,history);
  if(logistics.kind==='human'&&['logistics-operation','after-sales-operation'].includes(logistics.reason))return logistics.handoffCategory;
  if(/备注|備註|改.{0,8}(?:地址|收件人|收货人|手机号)|修改.{0,8}(?:订单|訂單)|取消.{0,6}(?:订单|訂單)|(?:订单|訂單).{0,6}取消|拦截|攔截|改派|转寄|轉寄|催发货|催發貨/.test(question))return 'after-sales';
  if(/(?:改|换|換).{0,8}(?:码数|碼數|尺码|尺碼|码|碼|款式|款号|款號|颜色|顏色)|(?:xs|s|m|l|\d?xl|均码|均碼).{0,3}(?:改|换|換).{0,3}(?:成|为|為)?(?:xs|s|m|l|\d?xl|均码|均碼)|(?:把|将|將).{0,12}(?:改|换|換)(?:成|为|為)/.test(question))return 'after-sales';
  if(/(?:订单|訂單|下单|下單|买了|買了|买的|買的).{0,30}(?:改成|改为|改為|换成|換成|换一件|換一件)/.test(question))return 'after-sales';
  if(/(?:通知|联系|聯繫).{0,8}(?:快递|快遞|仓库|倉庫)|(?:快递|快遞|包裹).{0,12}(?:放楼下|放樓下|放门口|放門口|改派|转寄|轉寄)/.test(question))return 'after-sales';
  if(/(?:帮我|幫我|给我|給我|替我|帮忙|幫忙|麻烦你|麻煩你|请你|請你).{0,12}(?:申请|申請|同意|操作|处理|處理|办理|辦理|发起|發起|执行|執行|直接退|退款|退钱|退錢|补发|補發|赔付|賠付)|(?:同意|批准|确认|確認).{0,6}(?:退款|退货|退貨|换货|換貨)|(?:帮我|幫我|给我|給我).{0,8}(?:退掉|退了|退货|退貨|换货|換貨)/.test(question))return 'after-sales';
  if(/change.{0,12}(?:address|size|style|order)|order.{0,8}notes|(?:please|can|could|would).{0,12}(?:you)?.{0,8}(?:refund|cancel|replace).{0,8}(?:me|my|order)|住所.{0,6}変更|サイズ.{0,6}変更/.test(question))return 'after-sales';
  if(requestsHuman(question))return 'manual';
  return null;
}

export function isBlockingHandoff(meta,triggerText='',history=[],current={}){
  if(typeof current.question==='string'&&['after-sales','invoice'].includes(meta?.handoffCategory)
    &&!meta.trainingRuleId&&!meta.requiredTrainingRuleId&&!meta.fixedReplyId
    &&!String(meta.mode||'').startsWith('fixed')&&!/training/u.test(String(meta.mode||''))
    &&currentReceptionTopic(current.question,current.currentHistory||history,current).independent)return false;
  // An old model/rule damage label cannot permanently convert an explicit
  // new-purchase task into after-sales. Real operations and reviewed handoff
  // rules retain their priority; no historical record is rewritten.
  if(meta?.handoffCategory==='after-sales'&&!meta.trainingRuleId&&!meta.requiredTrainingRuleId&&!meta.fixedReplyId
    &&!String(meta.mode||'').startsWith('fixed')&&!/training/u.test(String(meta.mode||''))){
    const task=shoppingTask(triggerText,history);
    if(task.kind==='new-shopping'&&task.ignoreWearDamage&&!task.protectedTask&&!requiredHandoffCategory(triggerText,history))return false;
  }
  // A model's label cannot turn a purely emotional message into a permanent
  // after-sales/invoice lock. Earlier genuine requests retain their own waits.
  if(isEmotionOnlyMessage(triggerText)&&!requiredHandoffCategory(triggerText,history))return false;
  if(meta?.handoffCategory!=='invoice'&&logisticsInquiry(triggerText,history))return false;
  if(typeof meta?.handoffBlocking==='boolean')return meta.handoffBlocking;
  if(['invoice','after-sales'].includes(meta?.handoffCategory))return true;
  return requestsHuman(triggerText)||history.some(message=>message.role==='buyer'&&requestsHuman(message.body||''));
}

export function requestsHuman(text) {
  const question = normalize(text).replace(/(?:不需要|无需|不用|不要|别)(?:再|给我|帮我)?(?:转接?|找|叫|联系)?(?:人工客服|真人客服|人工|真人)/g, '');
  return /^(?:人工客服|真人客服|人工|真人)$|转(?:接)?(?:个|一位)?人工|找(?:一下|个|一位|你们的)?(?:人工|真人)|(?:叫|换|联系|要|来|让|请|给我)(?:个|一位|一下)?(?:人工|真人)|(?:人工客服|真人客服).{0,3}(?:过来|出来|接待|回复)|找你们老板/.test(question);
}

export function isEmotionOnlyMessage(text,history=[]) {
  const handled=history.findLastIndex(message=>message.role==='human'||message.role==='system'||message.role==='assistant'&&(messageMeta(message).action!=='clarify'||messageMeta(message).endsPreviousTopic||messageMeta(message).ordinaryConversation?.endsPreviousTopic||messageMeta(message).ordinaryConversation?.resetsOrderContext));
  return isEmotionOnlyBuyerMessage(text,{history:history.slice(handled+1)})&&!requiredHandoffCategory(text,history)&&!requestsHuman(text);
}

