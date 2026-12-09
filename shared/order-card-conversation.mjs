const metadata=message=>{try{return typeof message?.meta==='string'?JSON.parse(message.meta):message?.meta||{};}catch{return {};}};

// A card identifies a possible order. It does not express a refund request,
// prove ownership, or tell us which question the buyer wants answered.
export function isOrderCardOnly(question,currentMessages=[]){
  if(typeof question!=='string')return false;
  const buyers=currentMessages.filter(message=>message?.role==='buyer');
  if(buyers.length&&buyers.some(message=>{const meta=metadata(message);return meta.msgType!=='order_share'||!/^\d{1,32}$/.test(String(meta.orderCard?.id||''));}))return false;
  const value=question.normalize('NFKC').replace(/\[(?:买家发送了|買家發送了)?(?:订单|訂單)卡片\]/gu,'').replace(/[\s\p{P}\p{S}]/gu,'');
  return value===''&&(buyers.length>0||/订单卡片|訂單卡片/u.test(question));
}

export function orderCardQuestion(question,currentMessages=[]){
  const count=currentMessages.filter(message=>message?.role==='buyer'&&metadata(message).orderCard?.id).length;
  return {mode:'order-card-question',action:'clarify',answerScope:'general',knowledgeCoverage:'needs-buyer-info',
    reply:count>1?'订单卡片收到了，您想咨询哪笔订单、什么问题呢？':'订单卡片收到了，您想咨询这笔订单的什么问题呢？',
    clarification:{kind:'order-question'},reason:'买家仅提供订单卡片，先了解咨询意图，不推断退款、换货或发货问题。',sources:[],model:null,usage:null};
}
