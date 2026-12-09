import {randomUUID,createHash} from 'node:crypto';
import {AppError} from './assistant.mjs';

const MAX_ITEMS=500;
const operationDetails=Object.freeze({
  renamed:'更新买家备注',retry:'人工确认重试回复，送达以平台回执为准',
  recall:'撤回工作台消息',takeover:'人工接管会话','returned-to-ai':'将会话交回AI接待',
  'send-cancelled':'取消尚未开始发送的人工消息',
});
const aliases=Object.freeze({'return-ai':'returned-to-ai'});
const afterOperations=Object.freeze({
  'refund-difference':'退差价','request-refund':'代申请退款','request-exchange':'代申请换货',
  'accept-refund':'同意退款','accept-return':'同意退货/换货申请','exchange-ship':'登记换货发货',
});
const afterStates=Object.freeze({prepared:'待店主确认',executing:'提交中',submitted:'平台已受理',failed:'提交失败',unknown:'结果待核实'});
const deliveryDetails=Object.freeze({sent:'人工回复：微信已接收',queued:'人工回复：等待发送',failed:'人工回复：发送失败',cancelled:'人工回复：已取消'});
const fail=(message,status=400)=>{const error=new AppError(message,status);if(status===401||status===403){error.isAccessError=true;error.code=status===401?'AUTH_REQUIRED':'ACCESS_FORBIDDEN';}throw error;};
const own=(object,key)=>Object.hasOwn(object,key);
const canonicalKind=value=>typeof value==='string'?(own(aliases,value)?aliases[value]:value):null;
const parsedMeta=value=>{try{const parsed=JSON.parse(value);return parsed&&typeof parsed==='object'&&!Array.isArray(parsed)?parsed:{};}catch{return {};}};
const publicId=value=>{const text=String(value??'');return /^[A-Za-z0-9:_-]{1,128}$/.test(text)?text:createHash('sha256').update(text).digest('hex').slice(0,24);};
const timestamp=value=>{if(typeof value!=='string')return null;const time=Date.parse(value);return Number.isFinite(time)?new Date(time).toISOString():null;};
const safeAmount=value=>Number.isSafeInteger(value)&&value>=0?value:null;
// Display names are read from access_users, never from message metadata or a
// supplied request actor. Also keep a malformed historical name from becoming
// a URL or exposing a pasted credential in the shared audit surface.
const safeName=value=>typeof value==='string'?value.replace(/https?:\/\/\S+/gi,'[链接]').replace(/\b(?:bearer\s+\S+|sk-[A-Za-z0-9_-]{8,})/gi,'[已隐藏]').replace(/[\u0000-\u001f\u007f]/g,'').trim().slice(0,80):'';

export function createConversationActivity({db,clock=()=>Date.now(),isMember=()=>true}={}){
  if(!db)throw new Error('Conversation activity requires a database');
  db.exec(`CREATE TABLE IF NOT EXISTS conversation_operations(
    id TEXT PRIMARY KEY,conversation_id TEXT NOT NULL REFERENCES conversations(id),
    actor_id TEXT,kind TEXT NOT NULL,detail TEXT NOT NULL,created_at TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS conversation_operations_history ON conversation_operations(conversation_id,created_at,id);`);
  const exists=table=>!!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table);
  const hasUsers=()=>exists('access_users');
  const currentUser=id=>typeof id==='string'&&id.length<=128&&hasUsers()?db.prepare('SELECT id,display_name,username,role,disabled FROM access_users WHERE id=?').get(id):null;
  function actor(value){
    if(value?.legacyLocal&&(!hasUsers()||!db.prepare("SELECT 1 FROM access_users WHERE role='owner'").get()))return {id:null,legacyLocal:true};
    const user=currentUser(value?.id);
    if(!user||user.disabled||!['owner','support'].includes(user.role)||!isMember(user.id))fail('请先登录有店铺权限的客服账号。',401);
    return user;
  }
  function conversation(cid){
    if(typeof cid!=='string'||!cid||cid.length>100||/[\u0000-\u001f\u007f]/.test(cid))fail('会话编号无效。');
    if(!db.prepare('SELECT 1 FROM conversations WHERE id=?').get(cid))fail('会话不存在。',404);
  }
  function people(){
    const cache=new Map();
    return (id,{system=false,legacy=false}={})=>{
      if(legacy)return {actorId:null,actorName:'本机店主'};
      if(!id)return {actorId:null,actorName:system?'系统':'历史客服'};
      if(!cache.has(id))cache.set(id,currentUser(id));
      const user=cache.get(id);
      return user?{actorId:user.id,actorName:safeName(user.display_name)||safeName(user.username)||'客服'}:{actorId:null,actorName:'历史客服（账号已删除）'};
    };
  }
  function operationItem(row,person){
    const kind=canonicalKind(row.kind);
    if(!kind||!own(operationDetails,kind))return null;
    // Rendering uses the same allowlist as writes. Never echo arbitrary detail
    // from a legacy/imported database back into the shared activity log.
    return {id:'operation:'+publicId(row.id),kind,...person(row.actor_id,{legacy:row.actor_id===null}),detail:operationDetails[kind],createdAt:timestamp(row.created_at)};
  }
  function record(cid,value,input,legacyDetail){
    const by=actor(value);conversation(cid);
    const options=typeof input==='string'?{kind:input,detail:legacyDetail}:input;
    if(!options||typeof options!=='object'||Array.isArray(options))fail('操作记录格式无效。');
    const kind=canonicalKind(options.kind);
    if(!kind||!own(operationDetails,kind))fail('不支持记录此操作。');
    if(options.detail!==undefined&&(typeof options.detail!=='string'||options.detail.length>500))fail('操作说明须为500字以内的文字。');
    const row={id:randomUUID(),conversation_id:cid,actor_id:by.id,kind,detail:operationDetails[kind],created_at:new Date(clock()).toISOString()};
    db.prepare('INSERT INTO conversation_operations(id,conversation_id,actor_id,kind,detail,created_at) VALUES (?,?,?,?,?,?)').run(row.id,cid,row.actor_id,kind,row.detail,row.created_at);
    return operationItem(row,people());
  }
  function list(cid,value){
    actor(value);conversation(cid);const person=people(),items=[];
    const add=item=>{if(item)items.push(item);};
    const kinds=[...Object.keys(operationDetails),...Object.keys(aliases)],kindParams=kinds.map(()=>'?').join(',');
    const operationRows=db.prepare('SELECT id,actor_id,kind,created_at FROM conversation_operations WHERE conversation_id=? AND kind IN ('+kindParams+') ORDER BY created_at DESC,id DESC LIMIT ?').all(cid,...kinds,MAX_ITEMS+1);
    for(const row of operationRows)add(operationItem(row,person));
    const operationIds=new Set(operationRows.map(row=>row.id));
    const messageRows=db.prepare(`SELECT id,role,meta,created_at FROM messages WHERE conversation_id=? AND (role='human' OR
      (role='system' AND CASE WHEN json_valid(meta) THEN json_type(meta,'$.senderUserId')='text' AND
      coalesce(nullif(json_extract(meta,'$.activityKind'),''),json_extract(meta,'$.operationKind')) IN (${kindParams}) ELSE 0 END))
      ORDER BY created_at DESC,rowid DESC LIMIT ?`).all(cid,...kinds,MAX_ITEMS+1);
    for(const row of messageRows){
      const meta=parsedMeta(row.meta);
      if(row.role==='human'){
        add({id:'message:'+publicId(row.id),kind:'reply',...person(meta.senderUserId),detail:typeof meta.delivery==='string'&&own(deliveryDetails,meta.delivery)?deliveryDetails[meta.delivery]:'保存人工回复',createdAt:timestamp(row.created_at)});
      }else{
        // Ordinary system prompts duplicate takeovers/assignments. Only an
        // explicitly attributed operation marker contributes a legacy record.
        const kind=canonicalKind(meta.activityKind||meta.operationKind);
        if(!meta.senderUserId||!kind||!own(operationDetails,kind)||operationIds.has(meta.activityRecordId))continue;
        add({id:'message:'+publicId(row.id),kind,...person(meta.senderUserId),detail:operationDetails[kind],createdAt:timestamp(row.created_at)});
      }
    }
    if(exists('conversation_assignment_log')){
      const rows=db.prepare('SELECT id,previous_user_id,user_id,actor_id,action,created_at FROM conversation_assignment_log WHERE conversation_id=? ORDER BY created_at DESC,rowid DESC LIMIT ?').all(cid,MAX_ITEMS+1);
      for(const row of rows){
        const assigned=person(row.user_id).actorName;
        const labels={assigned:'指定负责人：'+assigned,claimed:'认领会话',released:'释放会话，等待分配',handling:'开始人工接待','claimed-for-reply':'认领会话并准备回复','returned-to-ai':'结束人工接待，交回AI','auto-assigned':'自动分配给：'+assigned,'queued-unassigned':'等待分配，暂无可接待人员','disabled-assignee-released':'原负责人已停用，会话等待重新分配',transferred:'转交给：'+assigned,'transfer-accepted':'接收同事转交的会话'};
        const system=['auto-assigned','queued-unassigned','disabled-assignee-released'].includes(row.action);
        add({id:'assignment:'+publicId(row.id),kind:'assignment',...person(row.actor_id,{system}),detail:own(labels,row.action)?labels[row.action]:'会话分配已更新',createdAt:timestamp(row.created_at)});
      }
    }
    if(exists('aftersales_plans')){
      const plans=db.prepare('SELECT id,prepared_by,operation,amount_cents,state,created_at FROM aftersales_plans WHERE conversation_id=? ORDER BY created_at DESC,rowid DESC LIMIT ?').all(cid,MAX_ITEMS+1);
      for(const plan of plans){
        const operation=own(afterOperations,plan.operation)?afterOperations[plan.operation]:'售后处理',state=own(afterStates,plan.state)?plan.state:'unknown',amount=safeAmount(plan.amount_cents);
        add({id:'aftersales-plan:'+publicId(plan.id),kind:'aftersales-prepared',...person(plan.prepared_by),detail:'准备'+operation+'方案；当前状态：'+afterStates[state],createdAt:timestamp(plan.created_at),amountCents:amount,state,planId:publicId(plan.id)});
      }
      if(exists('aftersales_action_log')){
        const rows=db.prepare(`SELECT l.id,l.actor_id,l.action,l.created_at,p.id AS plan_id,p.operation,p.amount_cents,p.state FROM aftersales_action_log l
          JOIN aftersales_plans p ON p.id=l.plan_id WHERE p.conversation_id=? AND l.action='confirmed-submit' ORDER BY l.created_at DESC,l.rowid DESC LIMIT ?`).all(cid,MAX_ITEMS+1);
        for(const row of rows){
          if(row.action!=='confirmed-submit')continue;
          const operation=own(afterOperations,row.operation)?afterOperations[row.operation]:'售后处理',state=own(afterStates,row.state)?row.state:'unknown';
          add({id:'aftersales-action:'+publicId(row.id),kind:'aftersales-confirmed',...person(row.actor_id),detail:'确认提交'+operation+'；当前状态：'+afterStates[state],createdAt:timestamp(row.created_at),amountCents:safeAmount(row.amount_cents),state,planId:publicId(row.plan_id)});
        }
      }
    }
    items.sort((a,b)=>(Date.parse(a.createdAt)||0)-(Date.parse(b.createdAt)||0)||a.id.localeCompare(b.id));
    return {items:items.slice(-MAX_ITEMS),truncated:items.length>MAX_ITEMS};
  }
  return {list,record};
}
