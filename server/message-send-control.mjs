import {AppError} from './assistant.mjs';

function fail(message,code,status=409){const error=new AppError(message,status);error.code=code;throw error;}
const parse=value=>{try{const result=JSON.parse(value);return result&&typeof result==='object'&&!Array.isArray(result)?result:null;}catch{return null;}};

// Cancelling a queue entry is not a platform recall. Only newly enqueued,
// definitely unsubmitted human messages can be cancelled through this path.
function cancel({db,cid,mid,actor,buyer,isDeliveryActive=false,clock=()=>Date.now()}){
  if(typeof cid!=='string'||!cid||typeof mid!=='string'||!mid||cid.length>100||mid.length>100)fail('会话或消息编号无效。','MESSAGE_INVALID',400);
  const row=db.prepare('SELECT o.*,m.role,m.meta FROM wechat_outbox o JOIN messages m ON m.id=o.message_id AND m.conversation_id=o.conversation_id WHERE o.message_id=? AND o.conversation_id=?').get(mid,cid);
  if(!row)fail('没有找到当前会话可取消的微信消息。','MESSAGE_NOT_FOUND',404);
  const binding=db.prepare('SELECT account_id FROM conversation_accounts WHERE conversation_id=?').get(cid);
  if(!buyer||buyer.conversation_id!==cid||binding?.account_id!==row.account_id||buyer.account_id!==row.account_id||buyer.open_id!==row.open_id)fail('当前消息的买家或店铺已变化，请重新打开会话。','MESSAGE_SCOPE_CHANGED',409);
  const meta=parse(row.meta),payload=parse(row.payload);
  if(row.kind!=='human'||row.role!=='human'||meta?.remote!==true)fail('这里只能取消尚未发送的人工消息。','MESSAGE_NOT_HUMAN',400);
  if(!actor||!['owner','support'].includes(actor.role)||actor.role!=='owner'&&meta.senderUserId!==actor.id)fail('只能取消自己尚未发送的人工消息。','ACCESS_FORBIDDEN',403);
  if(row.status==='cancelled'&&meta.cancelSource==='manual')return {ok:true,cancelled:true,alreadyCancelled:true,platformRecalled:false,id:mid,delivery:'cancelled',cancelledAt:meta.cancelledAt};
  if(row.status!=='queued')fail('这条消息已发送或已处理，当前系统不能撤回已发送的微信消息。','MESSAGE_ALREADY_SUBMITTED');
  if(!payload||payload.sendCancellationVersion!==1||meta.sendCancellationVersion!==1)fail('这条旧消息无法确认是否已经提交微信，请先核对发送状态。','MESSAGE_SUBMISSION_UNCERTAIN');
  if(isDeliveryActive||row.attempts!==0||payload.deliveredParts||payload.sendAttemptStarted||meta.sendAttemptStartedAt||meta.wechatSentParts?.length)fail('这条消息已经开始发送或正在核对回执，无法保证取消，请先核对发送状态。','MESSAGE_ALREADY_SUBMITTED');
  const cancelledAt=new Date(clock()).toISOString();
  const next={...meta,delivery:'cancelled',cancelSource:'manual',cancelledAt,cancelledBy:actor.legacyLocal?null:actor.id};
  const changed=db.prepare("UPDATE wechat_outbox SET status='cancelled' WHERE id=? AND status='queued' AND attempts=0 AND payload=?").run(row.id,row.payload);
  if(changed.changes!==1)fail('发送状态已变化，请刷新后核对。','MESSAGE_SUBMISSION_UNCERTAIN');
  db.prepare('UPDATE messages SET meta=? WHERE id=? AND conversation_id=?').run(JSON.stringify(next),mid,cid);
  return {ok:true,cancelled:true,platformRecalled:false,id:mid,delivery:'cancelled',cancelledAt};
}

export function cancelUnsubmittedHumanMessage(input){
  const {db}=input,ownTransaction=!db.isTransaction;
  if(ownTransaction)db.exec('BEGIN IMMEDIATE');
  try{const result=cancel(input);if(ownTransaction)db.exec('COMMIT');return result;}
  catch(error){if(ownTransaction)db.exec('ROLLBACK');throw error;}
}
