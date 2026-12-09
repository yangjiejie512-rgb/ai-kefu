// Supplement the standard refund/return keywords with colloquial money flows
// and wrong-goods descriptions. This is an intent boundary, not proof that a
// refund, delivery or payment occurred, and never authorizes an operation.
const normalize=value=>String(value||'').normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]/gu,'');
const money='(?<!多少|价|價)(?:钱|錢|货款|貨款|款项|款項|金额|金額|差价|差價)';
const person='(?:我|你|您|他|她|我们|我們|你们|你們|商家|卖家|賣家|买家|買家)';
const flowQualifiers='(?:原路|全部|都|也|先|再|又|已经|已經|还没|還沒|没有|沒有|能不能|能|可以|要|该|該|应该|應該|什么时候|什麼時候|啥时候|多久|怎么|怎麼|是否|到底|为什么|為什麼|还|還|会|會|给我|給我|给你|給你|就|的|请|請|麻烦|麻煩|'+person+')';
const moneyFirst=new RegExp(money+flowQualifiers+'{0,6}(?:退|还|還)(?:回|回来|回來|回去|给|給|到|一?下|了|吗|嗎|么|不)');
const moneyAfter=new RegExp('(?:退|还|還)(?:回|回来|回來|回去|给|給|到)?(?:'+person+'|的|那笔|那筆|这笔|這筆|全部|一部分|点|點|了|一下){0,3}'+money);
const moneyRecipient=new RegExp('(?:退|还|還)(?:回)?(?:给|給)'+person+'(?:的|那笔|那筆|这笔|這筆|全部|一部分|剩下|应退|應退){0,3}(?:[0-9一二三四五六七八九十百千万零两兩.]+(?:元|块|塊)?)?'+money);
const wrongGoods=/(?:收|拿|取)(?:到|到了|着|著)?(?:错|錯)(?:了)?(?:货|貨|件|包裹|快递|快遞)|(?:寄|发|發|送)(?:错|錯|反)(?:了)?(?:货|貨|件|包裹|快递|快遞)|(?:货|貨|件|包裹|快递|快遞)(?:给|給)?(?:寄|发|發|送)(?:错|錯|反)|(?:收|拿)(?:到|到了)(?:的)?(?:是)?(?:别人|別人|其他人|别家|別家)(?:的)?(?:货|貨|件|包裹|快递|快遞)|(?:收|拿|寄|发|發)(?:到|到了)?(?:的)?(?:货|貨|包裹|快递|快遞).{0,5}(?:不对|不對|不是我的)|(?:串单|串單|串货|串貨|错件|錯件)/u;

export function afterSalesMoneyOrWrongGoods(text){
  const value=normalize(text);
  const missingAccessory=!/如果|假如|万一|萬一|要是|会不会|會不會|收到(?:后|後|时|時)会|收到(?:後|后|时|時)會/.test(value)
    &&/(?:收到|收到了|拿到|到手|拆开|拆開).{0,18}(?:没有|沒有|没带|沒帶|没给|沒給|少了|缺少|缺了).{0,6}(?:围巾|圍巾|围脖|腰带|腰帶|帽子|胸针|胸針|配件|附件|内搭|內搭|赠品|贈品)/u.test(value);
  const wrong=wrongGoods.test(value)||missingAccessory;
  // Explicit personal loans/rent are not shop refunds. Do not let such a side
  // topic suppress a separate order, goods or refund request in the same text.
  if(!wrong&&/借给|借給|借的|借你|借我|借钱|借錢|房租|租金|贷款|貸款/u.test(value)
    &&!/订单|訂單|商品|衣服|裤子|褲子|裙子|货|貨|退款|退钱|退錢|退给|退給|商家|卖家|賣家|店铺|店鋪/u.test(value))return {related:false,requiresHumanOperation:false};
  const moneyFlow=moneyFirst.test(value)||moneyAfter.test(value)||moneyRecipient.test(value);
  // A description of mismatched goods remains an after-sales inquiry. Actual
  // money arrangements (especially "I refund you, then you pay me back") must
  // be checked by a person even if a generic approved return policy exists.
  const concreteMoneyArrangement=moneyFlow&&(
    new RegExp('(?:把|将|將)(?:(?:我|你|您|这|這|那|之前|刚才|剛才|本次|全部|这笔|這筆|那笔|那筆|一笔|一筆|剩下)(?:的)?){0,3}'+money+'.{0,10}(?:退|还|還)').test(value)
    ||new RegExp(person+'.{0,5}(?:先|再|就|又|会|會|能不能|可以|要|帮我|幫我|给我|給我){0,3}(?:退|还|還)(?:回)?(?:给|給)'+person).test(value)
    ||/(?:先退|先还|先還).{0,24}(?:再|又|然后|然後)|(?:退|还|還)(?:回)?(?:给|給).{0,20}(?:好吗|好嗎|行吗|行嗎|可以吗|可以嗎)/u.test(value)
  );
  return {related:wrong||moneyFlow,requiresHumanOperation:concreteMoneyArrangement};
}
