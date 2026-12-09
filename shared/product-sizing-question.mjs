const normalize=value=>typeof value==='string'?value.normalize('NFKC').trim():'';

// These are garment-fit enquiries, not evidence of a size or a measured length.
// Explicit complaints/operations keep their existing after-sales route.
const otherTask=/退货|退貨|退款|换货|換貨|换码|換碼|改地址|开发票|開發票|转人工|轉人工|(?:已经|已經|刚|剛)?收到.{0,12}(?:太短|短了|不合适|不合適)|\b(?:refund|return|exchange|invoice)\b/iu;
export function isHeightFitQuestion(value){
  const text=normalize(value);
  return !otherTask.test(text)&&/(?:(?:身高|个高|個高)\s*(?:1[3-9]\d|20\d|210)\s*(?:cm|厘米|公分|高)?|(?:1[3-9]\d|20\d|210)\s*(?:cm|厘米|公分|高))\s*(?:能不能|可不可以|可以|能|是否|会不会|會不會)?\s*穿(?:吗|嗎|么|麼|不|得|着|著|起来|起來|合适|合適|下)?/iu.test(text);
}

export function isGarmentLengthConcern(value){
  const text=normalize(value);
  if(!text||otherTask.test(text))return false;
  return /(?:裤子?|褲子?|衣服|衣摆|衣擺|裙子?|袖子?|这条|這條|这件|這件|这款|這款).{0,16}(?:太短|偏短|会短|會短|短不短|短吗|短嗎|短了|够不够长|夠不夠長|够长|夠長)|(?:担心|擔心|怕).{0,8}(?:裤子?|褲子?|衣服|裙子?|袖子?).{0,8}短|(?:裤长|褲長|衣长|衣長|裙长|裙長|袖长|袖長).{0,8}(?:够不够|夠不夠|够吗|夠嗎|合适|合適)|(?:个高|個高|身高|(?:1[3-9]\d|20\d|210)\s*(?:cm|厘米|公分|高)).{0,16}(?:会短|會短|太短|偏短|短吗|短嗎)|(?:穿上|穿着|穿著|穿起来|穿起來).{0,8}(?:会短|會短|太短|偏短|短吗|短嗎)/iu.test(text);
}

export function isProductSizingQuestion(value){
  const text=normalize(value);
  return !otherTask.test(text)&&(/尺码|尺碼|码数|碼數|尺寸|穿.{0,12}(?:码|碼|加|多大)|买.{0,8}(?:码|碼|多大)|身高|体重|體重|胸围|胸圍|腰围|腰圍|臀围|臀圍|肩宽|肩寬|衣长|衣長|裤长|褲長|袖长|袖長|\d+(?:\.\d+)?\s*(?:斤|公斤|kg|厘米|cm)|\b(?:size|sizing|measurements?)\b/iu.test(text)||isHeightFitQuestion(text)||isGarmentLengthConcern(text));
}

// A colloquial "裤子会短吗" needs an actual length table, not only SKU weight
// labels. Expand its lookup field only after the caller has verified the item.
export function withGarmentLengthField(value,verifiedTitle=''){
  const text=normalize(value);
  if(!isGarmentLengthConcern(text)||/裤长|褲長|衣长|衣長|裙长|裙長|袖长|袖長/u.test(text))return value;
  const subject=/裤|褲/u.test(text)?'裤长':/袖/u.test(text)?'袖长':/衣服|衣摆|衣擺/u.test(text)?'衣长'
    :/裤|褲/u.test(verifiedTitle)?'裤长':/外套|上衣|衬衫|衬衣|卫衣|毛衣|针织衫|棉服|羽绒服|大衣/u.test(verifiedTitle)?'衣长':null;
  if(!subject||text.length>5950)return value;
  return text+'\n[本轮长度问题：需要核实'+subject+']';
}
