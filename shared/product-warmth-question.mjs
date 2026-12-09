const normalize=value=>typeof value==='string'?value.normalize('NFKC').replace(/\s+/gu,' ').trim():'';

// This identifies a garment fact question, never the answer or the garment.
// In particular a weather forecast and a request for warmer recommendations
// must not become claims about an arbitrary previously viewed product.
export function productWarmthQuestion(question){
  const value=normalize(question);if(!value||value.length>6000)return false;
  if(/退款|退货|退貨|换货|換貨|补发|補發|发票|發票|开票|開票|人工|售后|售後/u.test(value))return false;
  const current=/(?:这|這|那|本)(?:一)?(?:款|件|条|條)|它/u.test(value);
  if(!current&&/推荐|推薦|帮.{0,5}(?:挑|选)|幫.{0,5}(?:挑|選)|想(?:买|買|找)|有没有.{0,10}(?:款|件|条|條)|有沒有.{0,10}(?:款|件|條)|(?:其他|其它|别的).{0,5}(?:款|件)/u.test(value))return false;
  return /厚(?:吗|嗎|嘛|么|麼|不厚|薄|度|实|實|一点|一點|一些)|薄(?:吗|嗎|嘛|么|麼|不薄|厚|款|一点|一點|一些)|多厚|多薄|加厚|加[绒絨]|带[绒絨]|帶[绒絨]|有[绒絨]|无[绒絨]|無[绒絨]|内里|內裡|里料|里衬|裏襯|填充|充[绒絨]|保暖|暖和/u.test(value)
    ||/(?:多少度|几度|幾度|什么温度|什麼溫度|温度|溫度|多冷|零下|(?:[+-]?\d+(?:\.\d+)?)\s*(?:度|℃|°(?:C)?)).{0,16}(?:穿|适合|適合|合适|合適)|(?:穿|适合|適合|合适|合適).{0,16}(?:多少度|几度|幾度|什么温度|什麼溫度|温度|溫度|多冷|零下|\d+\s*(?:度|℃|°(?:C)?))/iu.test(value)
    ||/\b(?:is (?:it|this) thick|how thick|warm enough|what temperature.{0,12}(?:wear|suitable)|(?:wear|suitable).{0,12}(?:temperature|degrees))\b/iu.test(value);
}
