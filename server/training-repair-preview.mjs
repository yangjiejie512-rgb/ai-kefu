import {AppError} from './assistant.mjs';
import {isBlockingHandoff} from '../shared/reception-policy.mjs';

const metadata=message=>{try{return typeof message.meta==='string'?JSON.parse(message.meta):message.meta||{};}catch{return {};}};

function pendingCategory(history){
  for(let index=history.length-1;index>=0;index--){
    const item=history[index],meta=metadata(item);
    if(item.role!=='assistant'||meta.action!=='handoff'||meta.delivery==='cancelled'||!['after-sales','invoice','manual'].includes(meta.handoffCategory))continue;
    const triggerIndex=meta.replyTo?history.findIndex(message=>message.id===meta.replyTo):history.slice(0,index).findLastIndex(message=>message.role==='buyer');
    if(isBlockingHandoff(meta,history[triggerIndex]?.body||'',history.slice(0,Math.max(0,triggerIndex))))return meta.handoffCategory;
  }
  return null;
}

// Reconstruct a read-only preview at the original reply boundary. Buyer text,
// cards and message IDs come from stored messages rather than the repair form;
// the selected wrong answer and later topics are never model context.
export function createTrainingRepairPreview({db,preview}){
  return async input=>{
    if(!input.conversationId)return preview({question:input.question,history:input.history||[],accountId:input.accountId,fallbackProductId:input.productId,currentMessages:[]});
    const conversation=db.prepare('SELECT c.id,ca.account_id FROM conversations c LEFT JOIN conversation_accounts ca ON ca.conversation_id=c.id WHERE c.id=?').get(input.conversationId);
    if(!conversation||conversation.account_id!==(input.accountId||null))throw new AppError('原会话的店铺范围已变化，请重新核对案例。',409);
    const answer=db.prepare("SELECT rowid,meta FROM messages WHERE id=? AND conversation_id=? AND role='assistant'").get(input.sourceMessageId,input.conversationId);
    if(!answer)throw new AppError('原AI回复已不可用，请重新选择案例。',409);
    const messages=db.prepare('SELECT * FROM messages WHERE conversation_id=? AND rowid<? ORDER BY rowid DESC LIMIT 128').all(input.conversationId,answer.rowid).reverse();
    const replyTo=metadata(answer).replyTo;
    const anchor=typeof replyTo==='string'?messages.findIndex(message=>message.id===replyTo&&message.role==='buyer'):messages.findLastIndex(message=>message.role==='buyer');
    if(anchor<0)throw new AppError('无法核对原问题的消息边界，请手动描述案例。',409);
    const original=messages.slice(0,anchor+1),boundary=original.findLastIndex(message=>message.role!=='buyer');
    const currentMessages=original.slice(boundary+1),question=currentMessages.map(message=>message.body||'').join('\n');
    if(!question.trim()||question.length>12000)throw new AppError('原问题无法完整预览，请手动描述案例。',409);
    const receptionHistory=db.prepare(`SELECT id,role,body,meta FROM messages WHERE conversation_id=? AND rowid<? AND rowid>COALESCE(
      (SELECT rowid FROM messages WHERE conversation_id=? AND rowid<? AND role IN ('human','system') ORDER BY rowid DESC LIMIT 1),0
    ) ORDER BY rowid`).all(input.conversationId,answer.rowid,input.conversationId,answer.rowid);
    return preview({question,history:original.slice(0,boundary+1),currentMessages,conversationId:input.conversationId,accountId:input.accountId,fallbackProductId:input.productId,requiredCategory:pendingCategory(receptionHistory)});
  };
}
