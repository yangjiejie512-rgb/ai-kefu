// Detect only visible placeholders. This does not recover, extract, or verify
// contact details and must never be used to infer who hid part of a message.
export function hasHiddenAddressOrPhone(value){
  if(typeof value!=='string'||!value)return false;
  const text=value.replace(/https?:\/\/[^\s<>]+/g,'')
    .replace(/(?<!\*)(\*{1,3})(?!\*)([^*\n]+)\1(?!\*)/g,'$2')
    .replace(/[０-９]/g,character=>String(character.charCodeAt(0)-0xff10));
  // An eleven-character mobile number with multiple masked positions is a
  // stronger signal than an arbitrary number containing a single asterisk.
  for(const phone of text.matchAll(/(?<![\dA-Za-z])1[3-9][\d*＊xX×●•]{9}(?![\dA-Za-z])/g)){
    const prefix=text.slice(Math.max(0,phone.index-20),phone.index);
    if(/(?:款号|货号|商品(?:ID|编号)?|SKU|订单号|运单号|单号)\s*[:：]?\s*$/iu.test(prefix))continue;
    if((phone[0].match(/[*＊xX×●•]/g)||[]).length>=2)return true;
  }
  // Require either an explicit contact label or an address boundary. Three
  // placeholders avoid mistaking ordinary *emphasis* or **bold** for masking.
  return /(?:手机(?:号|号码)?|电话号码?|联系电话|收件电话|收货电话)\s*[:：]\s*[*＊●•]{3,}/.test(text)
    ||/(?:收货地址|收件地址|详细地址|新地址|地址)\s*[:：]\s*[*＊●•]{3,}/.test(text)
    ||/[\u4e00-\u9fff]{2,12}(?:省|自治区|特别行政区|市|区|县|镇|乡|街道|村|路|街|巷|号|栋|幢|楼|室)[ \t]*[*＊●•]{3,}/.test(text);
}

export function shouldShowAddressVisibilityNotice(message){
  if(message?.role!=='buyer')return false;
  const meta=message.meta||{};
  if(![undefined,null,'','text','reference'].includes(meta.msgType)||meta.voice||meta.images?.length||meta.attachments?.length)return false;
  return hasHiddenAddressOrPhone(message.body);
}
