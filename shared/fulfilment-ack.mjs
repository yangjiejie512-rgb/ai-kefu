const compact=value=>typeof value==='string'?value.normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]/gu,''):'';

/** Whole-message gratitude, never a request hidden behind a polite ending. */
export function isThanksOnly(question){
  const text=compact(question);
  if(!text||text.length>160)return false;
  if(/谢谢|謝謝|多谢|多謝|感谢|感謝|辛苦/u.test(text)
    &&/^(?:(?:亲亲?|親親?|您好|你好|好|好的|好哒|好噠|好嘞|嗯|嗯嗯|行|收到|明白|了解|那就这样|那就這樣|谢谢|謝謝|多谢|多謝|感谢|感謝|辛苦)(?:你|您|啦|了|啊|呀|哦|喔|哈|哟|唷|噢|呢|哒|噠|帮忙|幫忙|帮助|幫助|解答|耐心解答|耐心回答)*)+$/u.test(text))return true;
  return /^(?:(?:ok|okay|alright|great|gotit|understood|yes)?(?:thanks(?:alot|verymuch|somuch)?|thankyou(?:verymuch|somuch)?|manythanks|thx|cheers)(?:foryourhelp|forhelping|foryourpatience|foranswering)?)+$|^(?:merci|gracias|danke|ありがとう(?:ございます)?|감사합니다)$/u.test(text);
}

// “换好的裤子” is a completed modifier; “换好再发” still requests work.
// This does not establish that the exchange actually occurred.
function withoutCompletedExchange(text){
  return text.replace(/(?:换|換)(?:好|完)(?:了)?的(?=那|这|這|一|裤|褲|衣|裙|外套|商品|货|貨)/gu,'完成的')
    .replace(/(?:已经|已經|已)(?:换|換)(?:好|完)(?:了)?/gu,'完成')
    .replace(/(?:换|換)(?:好|完)了(?!再|后|後)/gu,'完成');
}
export function hasExchangeOperationRequest(question){
  const raw=compact(question);
  if(!raw)return false;
  if(/(?:换|換)好(?:了)?(?:再|后|後)/u.test(raw))return true;
  if(/(?:改|换|換)(?:成|为|為)(?:[2-9]?x{1,5}l|[sml]|均码|均碼|\d{2,3}码)(?=$|码|碼|号|號|吧|啊|呀|谢谢|謝謝)/u.test(raw))return true;
  const text=withoutCompletedExchange(raw);
  return /(?:帮我|幫我|给我|給我|替我|我要|我想要|麻烦你|麻煩你|麻烦|麻煩|请你|請你|请|請).{0,14}(?:换|換)(?:一(?:条|條|件|个|個)|一下|好|掉|成|裤子|褲子|衣服|裙子|外套|这条|這條|这件|這件|那条|那條|那件|商品|尺码|尺碼|颜色|顏色)|^(?:亲|親|你好|您好)?(?:换|換)(?:一(?:条|條|件)|一下|好|掉|成|裤子|褲子|衣服|裙子|外套)/u.test(text);
}

/** Acknowledge an urgency preference; do not claim dispatch, notification or exchange. */
export function isFulfilmentAcknowledgement(question){
  const raw=compact(question);
  if(!raw||raw.length>220||hasExchangeOperationRequest(question))return false;
  if(/https?:|www|退款|退货|退貨|退钱|退錢|换货|換貨|换码|換碼|退换|退換|补发|補發|补差|補差|赔|賠|售后|售後|发票|發票|开票|開票|地址|收件人|收货人|手机号|备注|備註|取消|拦截|攔截|改派|转寄|轉寄|(?:改|换|換).{0,8}(?:成|为|為|尺码|尺碼|颜色|顏色)|人工|真人|老板|老闆|质量|品質|品质|破|坏|壞|缩水|縮水|掉色|开线|開線|漏发|漏發|少发|少發|没收到|沒收到|还没收到|還沒收到|发错|發錯|错发|錯發|丢失|丟失/u.test(raw))return false;
  if(/什么时候|什麼時候|何时|何時|多久|几天|幾天|几号|幾號|能不能|可不可以|是否|发了吗|發了嗎|发了没|發了沒|发没发|發沒發|什么时候|查物流|物流到|(?:今天|明天|后天|後天|今晚|最晚|保证|保證|一定).{0,12}(?:发|發|到)|(?:联系|聯繫|通知|告知|安排).{0,8}(?:仓库|倉庫|快递|快遞)|帮我催|幫我催|催发货|催發貨|催单|催單|催一下|加急/u.test(raw))return false;
  if(/改|换|換/u.test(withoutCompletedExchange(raw)))return false;
  return /(?:抓紧|抓緊|尽快|儘快|赶紧|趕緊|快点|快點|早点|早點|早些|麻烦|麻煩).{0,10}(?:发货|發貨|发出|發出|发来|發來|发出来|發出來|寄出|寄来|寄來|寄过来|寄過來)|(?:发货|發貨|发出|發出|寄出).{0,6}(?:快点|快點|早点|早點|尽快|儘快)/u.test(raw);
}
