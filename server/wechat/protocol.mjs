import { createHash, createDecipheriv, timingSafeEqual } from 'node:crypto';

// WeChat uint64 identifiers must be preserved before JavaScript rounds them.
const exactIds=new Set(['order_id','ec_order_id','ewaybill_order_id','product_id','sku_id','after_sale_order_id','aftersale_id','ds_order_id','address_id']);
export function parseWeChatJson(text){
  return JSON.parse(text,function(key,value,context){return typeof value==='number'&&!Number.isSafeInteger(value)&&(exactIds.has(key)||Array.isArray(this))&&/^\d+$/.test(context?.source||'')?context.source:value;});
}

export function signature(...parts) {
  return createHash('sha1').update(parts.map(String).sort().join('')).digest('hex');
}

export function sameSecret(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const left = Buffer.from(a), right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

export function checkSignature(query, token, encrypted) {
  const timestamp = query.get('timestamp'), nonce = query.get('nonce');
  if (!/^\d{1,15}$/.test(timestamp || '') || !nonce || nonce.length > 128) return false;
  const supplied = query.get(encrypted === undefined ? 'signature' : 'msg_signature');
  if (!/^[a-f0-9]{40}$/.test(supplied || '')) return false;
  // Retries may arrive hours later; signed payload IDs are deduplicated after decryption.
  return sameSecret(supplied, signature(token, timestamp, nonce, ...(encrypted === undefined ? [] : [encrypted])));
}

export function decryptEvent(encrypted, encodingAESKey, appId) {
  if (!/^[A-Za-z0-9+/]{43}$/.test(encodingAESKey || '')) throw new Error('Invalid callback key');
  if (typeof encrypted !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(encrypted) || encrypted.length % 4) throw new Error('Invalid ciphertext');
  const key = Buffer.from(encodingAESKey + '=', 'base64'), bytes = Buffer.from(encrypted, 'base64');
  if (key.length !== 32 || bytes.length < 32 || bytes.length % 16) throw new Error('Invalid ciphertext length');
  const decipher = createDecipheriv('aes-256-cbc', key, key.subarray(0, 16));
  decipher.setAutoPadding(false);
  const padded = Buffer.concat([decipher.update(bytes), decipher.final()]);
  const padding = padded.at(-1);
  if (padding < 1 || padding > 32 || !padded.subarray(-padding).every(byte => byte === padding)) throw new Error('Invalid padding');
  const plain = padded.subarray(0, -padding);
  if (plain.length < 21) throw new Error('Invalid payload');
  const length = plain.readUInt32BE(16), end = 20 + length;
  if (end >= plain.length || !sameSecret(plain.subarray(end).toString('utf8'), appId)) throw new Error('Callback AppID mismatch');
  const event = parseWeChatJson(plain.subarray(20, end).toString('utf8'));
  if (!event || Array.isArray(event) || typeof event !== 'object') throw new Error('Invalid event');
  return event;
}

export function publicRelayUrl(value) {
  let url;
  try { url = new URL(value); } catch { throw new Error('请填写公网 HTTPS 域名，例如 https://kf.example.com。'); }
  // A receiver on this same Windows computer needs no public relay round trip.
  // Only this fixed loopback endpoint is permitted over HTTP.
  if(url.origin==='http://127.0.0.1:4318'&&url.pathname==='/'&&!url.username&&!url.password&&!url.search&&!url.hash)return url.origin;
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || url.pathname !== '/' || (url.port && !['443','8443'].includes(url.port))) throw new Error('中继地址须为不带路径或密码的 HTTPS 地址，端口支持443或8443。');
  return url.origin;
}

export function publicCallbackUrl(value){
  let url;try{url=new URL(value);}catch{throw new Error('请填写微信接收消息的完整公网地址。');}
  if(!['http:','https:'].includes(url.protocol)||url.username||url.password||url.search||url.hash||url.pathname!=='/wechat/callback'||url.port)throw new Error('微信回调地址须使用HTTP 80或HTTPS 443，路径为 /wechat/callback。');
  return url.href;
}
