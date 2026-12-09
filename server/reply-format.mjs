import { AppError } from './assistant.mjs';
import { quoteMessagePreview } from '../src/message-actions.mjs';
export function nativeProductId(input){
  let value=String(input??'').trim();
  if(value.startsWith('https://')){
    let url;try{url=new URL(value);}catch{throw new AppError('商品链接格式不正确。');}
    if(!['channels.weixin.qq.com','store.weixin.qq.com','shop.weixin.qq.com'].includes(url.hostname)||url.username||url.password)throw new AppError('请选择本店商品，或填写微信小店商品ID。');
    value=url.searchParams.get('product_id')||url.searchParams.get('productId')||(url.pathname.includes('product')?url.searchParams.get('id'):'')||'';
  }
  if(!/^[0-9]{1,32}$/.test(value))throw new AppError('请从本店商品列表选择，或填写完整的微信小店商品ID。');
  return value;
}
export function messageQuote(db,cid,mid){
  if(!mid)return null;
  if(typeof mid!=='string')throw new AppError('引用消息格式不正确。');
  const row=db.prepare("SELECT id,role,body,meta FROM messages WHERE id=? AND conversation_id=? AND role!='system'").get(mid,cid);
  if(!row)throw new AppError('只能引用当前会话中的消息。');
  let meta={};try{meta=JSON.parse(row.meta||'{}');}catch{}
  return {id:row.id,role:row.role,text:quoteMessagePreview({...row,meta}).slice(0,120)};
}
export function outgoingText(text,quote){
  return quote?`【引用${quote.role==='buyer'?'买家':'客服'}：${quote.text}】\n${text}`:text;
}
