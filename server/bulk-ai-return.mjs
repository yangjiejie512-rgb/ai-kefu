import {AppError}from'./assistant.mjs';

const fail=(text,status=400)=>{
  const error=new AppError(text,status);
  if(status===401||status===403){error.isAccessError=true;error.code=status===401?'AUTH_REQUIRED':'ACCESS_FORBIDDEN';}
  throw error;
};
const marker='已批量交回 AI；从下一条买家消息开始自动接待。';

/** All channels and shops share this owner-only transaction, with no filters. */
export function createBulkAIReturn({db,assignments,conversationActivity,wechat,message,clock=()=>Date.now()}={}){
  if(!db||typeof assignments?.completeAll!=='function'||typeof conversationActivity?.record!=='function'||typeof wechat?.takeover!=='function'||typeof message!=='function'||typeof clock!=='function')throw Error('Invalid bulk AI return configuration');
  function owner(actor){
    const row=typeof actor?.id==='string'?db.prepare('SELECT id,role,disabled FROM access_users WHERE id=?').get(actor.id):null;
    if(!row||row.disabled)fail('请先登录客服后台。',401);
    if(row.role!=='owner')fail('只有店主可以将所有会话批量交回 AI。',403);
    return row;
  }
  function returnAll(actor,input={}){
    if(!input||typeof input!=='object'||Array.isArray(input))fail('批量操作参数无效。');
    // This owns the complete mode/assignment/history/outbox transaction.
    if(db.isTransaction)throw Error('Bulk AI return requires its own transaction');
    let conversationIds=[];
    db.exec('BEGIN IMMEDIATE');
    try{
      const by=owner(actor);
      conversationIds=db.prepare("SELECT id FROM conversations WHERE mode='human' ORDER BY id").all().map(row=>row.id);
      // This rechecks actual DB role and membership even for an empty batch.
      assignments.completeAll(by,{conversationIds});
      const update=db.prepare("UPDATE conversations SET mode='ai',version=version+1 WHERE id=? AND mode='human'");
      for(const cid of conversationIds){
        if(update.run(cid).changes!==1)throw Error('Bulk AI return conversation changed');
        conversationActivity.record(cid,by,{kind:'returned-to-ai'});
        // A system boundary prevents an in-flight preview from rescheduling
        // the old buyer question after the conversation version changes.
        message(cid,'system',marker);
      }
      // takeover is synchronous: it cancels queued rows in this same database
      // and clears timers, without sending or generating any buyer reply.
      // Keep it inside the transaction so cleanup errors cannot leave a
      // committed partial result. A cleared timer on a rolled-back human case
      // cannot send an old AI reply.
      for(const cid of conversationIds)wechat.takeover(cid);
      db.exec('COMMIT');
    }catch(error){if(db.isTransaction)db.exec('ROLLBACK');throw error;}
    return {ok:true,returnedCount:conversationIds.length,conversationIds};
  }
  return {returnAll};
}
