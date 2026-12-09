import { requestsHuman, isEmotionOnlyMessage, requiredHandoffCategory, isBlockingHandoff } from '../shared/reception-policy.mjs';

// Messages arrive in database insertion order. A later buyer message or AI answer
// must not dismiss an unacknowledged request for a person.
export function pendingHandoffs({conversations,messages}) {
  const pending=new Map();
  const byId=new Map(messages.map(message=>[message.id,message]));
  const latestBuyers=new Map();
  const histories=new Map();
  for(const message of messages){
    const cid=message.conversation_id;
    const history=histories.get(cid)||[];history.push(message);histories.set(cid,history);
    if(message.role==='buyer')latestBuyers.set(cid,message);
    if(message.role==='human'||(message.role==='system'&&message.body.startsWith('人工已接管；'))){
      pending.delete(cid);
    }else if(message.role==='buyer'&&!message.meta?.remote&&requestsHuman(message.body)&&!['after-sales','invoice'].includes(requiredHandoffCategory(message.body))){
      pending.set(cid,{messageId:message.id,reason:'买家明确要求人工客服',kind:'request',handoffBlocking:true});
    }else if(message.role==='assistant'&&message.meta?.action==='handoff'&&(message.meta.handoffCategory||pending.get(cid)?.kind!=='request')){
      if(message.meta.remote&&['queued','cancelled'].includes(message.meta.delivery))continue;
      const buyer=message.meta.replyTo?byId.get(message.meta.replyTo):latestBuyers.get(cid);
      if(!message.meta.handoffCategory&&buyer?.role==='buyer'&&buyer.conversation_id===cid&&isEmotionOnlyMessage(buyer.body))continue;
      const triggerIndex=history.findIndex(m=>m.id===buyer?.id);
      const handled=history.findLastIndex(m=>m.role==='human'||m.role==='system');
      const triggerHistory=history.slice(handled+1,Math.max(handled+1,triggerIndex));
      if(buyer?.role==='buyer'&&buyer.conversation_id===cid&&isEmotionOnlyMessage(buyer.body)&&!requiredHandoffCategory(buyer.body,triggerHistory))continue;
      const blocking=isBlockingHandoff(message.meta,buyer?.body||'',triggerHistory);
      if(pending.get(cid)?.handoffBlocking&&!blocking)continue;
      pending.set(cid,{
        messageId:message.id,reason:message.meta.reason||'AI 建议人工核实后处理',
        kind:blocking?'required':'suggestion',handoffBlocking:blocking,
        handoffCategory:message.meta.handoffCategory,
      });
    }else if(message.role==='assistant'&&['answer','clarify'].includes(message.meta?.action)&&!['queued','cancelled','failed'].includes(message.meta?.delivery)&&!pending.get(cid)?.handoffBlocking){
      pending.delete(cid);
    }
  }
  return conversations.filter(c=>c.mode!=='human'&&pending.has(c.id)).map(c=>({...c,...pending.get(c.id)}));
}

export function workspaceHandoffs(data,actor,owner=actor?.role==='owner'){
  const pending=pendingHandoffs(data);
  for(const conversation of data.conversations){
    if(conversation.mode!=='human'||conversation.assignment_state!=='waiting')continue;
    const transfer=conversation.assignment_kind==='transfer';
    if(transfer&&(!actor?.id||conversation.assigned_user_id!==actor.id))continue;
    pending.push({...conversation,messageId:'assignment-'+conversation.assignment_version,
      reason:transfer?'同事已将这段会话转交给你，可以继续处理。':'会话已释放，等待人工接待',
      kind:transfer?'transfer':'request'});
  }
  return pending.filter(conversation=>owner||!conversation.assigned_user_id||conversation.assigned_user_id===actor?.id);
}
