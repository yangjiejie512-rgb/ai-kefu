import {randomUUID} from 'node:crypto';
import {AppError} from './assistant.mjs';

const fail=(message,status=400)=>{const error=new AppError(message,status);if([401,403].includes(status)){error.isAccessError=true;error.code=status===401?'AUTH_REQUIRED':'ACCESS_FORBIDDEN';}throw error;};

// Assignment belongs to a backend login, not to a platform shop login. Both the
// request actor and assignee are re-read from the database on every mutation.
export function createAssignmentStore({db,clock=()=>Date.now(),presenceTtlMs=90_000,isMember=()=>true,hasSessions=()=>true,hasQueuedHuman=()=>false}={}){
  if(!db||!Number.isFinite(presenceTtlMs)||presenceTtlMs<1000)throw new Error('Invalid assignment configuration');
  db.exec(`CREATE TABLE IF NOT EXISTS agent_presence(
    user_id TEXT PRIMARY KEY REFERENCES access_users(id),available INTEGER NOT NULL DEFAULT 0,
    last_seen INTEGER NOT NULL,last_assigned_at INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS conversation_assignments(
      conversation_id TEXT PRIMARY KEY REFERENCES conversations(id),assigned_user_id TEXT REFERENCES access_users(id),
      state TEXT NOT NULL DEFAULT 'waiting' CHECK(state IN ('waiting','active','resolved')),
      version INTEGER NOT NULL DEFAULT 0,assignment_kind TEXT NOT NULL DEFAULT 'auto',
      assigned_at TEXT,updated_at TEXT NOT NULL,assigned_by TEXT REFERENCES access_users(id));
    CREATE INDEX IF NOT EXISTS assignment_user_state ON conversation_assignments(assigned_user_id,state);
    CREATE TABLE IF NOT EXISTS conversation_assignment_log(
      id TEXT PRIMARY KEY,conversation_id TEXT NOT NULL REFERENCES conversations(id),
      previous_user_id TEXT,user_id TEXT,actor_id TEXT,action TEXT NOT NULL,created_at TEXT NOT NULL);`);
  // Upgrade existing reception preferences once. Restarting must never turn
  // a deliberately offline/away login back into an automatic recipient.
  if(!db.prepare("SELECT 1 FROM pragma_table_info('agent_presence') WHERE name='reception_status'").get()){
    const own=!db.isTransaction;if(own)db.exec('BEGIN IMMEDIATE');
    try{
      if(!db.prepare("SELECT 1 FROM pragma_table_info('agent_presence') WHERE name='reception_status'").get()){
        db.exec("ALTER TABLE agent_presence ADD COLUMN reception_status TEXT NOT NULL DEFAULT 'online' CHECK(reception_status IN ('online','away','offline'))");
        db.exec("UPDATE agent_presence SET reception_status=CASE WHEN available=1 THEN 'online' ELSE 'away' END");
      }
      if(own)db.exec('COMMIT');
    }catch(error){if(own)db.exec('ROLLBACK');throw error;}
  }
  const timestamp=()=>new Date(clock()).toISOString();
  const presence=id=>db.prepare('SELECT available,reception_status,last_seen FROM agent_presence WHERE user_id=?').get(id);
  const preference=row=>row?.reception_status||(!row||row.last_seen==null||row.available?'online':'away');
  const explicitlyOffline=id=>preference(presence(id))==='offline';
  const assertReceptionEnabled=by=>{if(!by.legacyLocal&&explicitlyOffline(by.id))fail('当前为离线状态，请先切换为在线或挂机后再接待。',409);};

  const user=id=>db.prepare("SELECT id,username,display_name,role,disabled FROM access_users WHERE id=?").get(id);
  const conversation=cid=>{
    if(typeof cid!=='string'||!cid||cid.length>100)fail('会话编号无效。');
    const value=db.prepare('SELECT id,mode FROM conversations WHERE id=?').get(cid);
    if(!value)fail('会话不存在。',404);return value;
  };
  const current=cid=>db.prepare('SELECT * FROM conversation_assignments WHERE conversation_id=?').get(cid);
  function actor(value){
    if(value?.legacyLocal&&!db.prepare("SELECT 1 FROM access_users WHERE role='owner'").get())return {id:null,role:'owner',legacyLocal:true,display_name:'本机店主'};
    const row=typeof value?.id==='string'?user(value.id):null;
    if(!row||row.disabled||!['owner','support'].includes(row.role)||!isMember(row.id))fail('请先登录有店铺权限的客服账号。',401);
    return row;
  }
  function transaction(fn){
    const own=!db.isTransaction;if(own)db.exec('BEGIN IMMEDIATE');
    try{const result=fn();if(own)db.exec('COMMIT');return result;}catch(error){if(own)db.exec('ROLLBACK');throw error;}
  }
  function checkVersion(row,expectedVersion,required=false){
    if(expectedVersion===undefined&&!required)return;
    if(!Number.isSafeInteger(expectedVersion)||expectedVersion<0)fail('会话分配版本无效。');
    if((row?.version||0)!==expectedVersion)fail('会话分配已被其他人更新，请刷新后重试。',409);
  }
  function write(cid,previous,{userId=null,state='waiting',kind='manual',by=null,action}){
    const time=timestamp(),version=(previous?.version||0)+1,assignedAt=userId?(previous?.assigned_user_id===userId?previous.assigned_at:time):null;
    db.prepare(`INSERT INTO conversation_assignments(conversation_id,assigned_user_id,state,version,assignment_kind,assigned_at,updated_at,assigned_by)
      VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(conversation_id) DO UPDATE SET assigned_user_id=excluded.assigned_user_id,state=excluded.state,
      version=excluded.version,assignment_kind=excluded.assignment_kind,assigned_at=excluded.assigned_at,updated_at=excluded.updated_at,assigned_by=excluded.assigned_by`)
      .run(cid,userId,state,version,kind,assignedAt,time,by);
    db.prepare('INSERT INTO conversation_assignment_log VALUES (?,?,?,?,?,?,?)').run(randomUUID(),cid,previous?.assigned_user_id||null,userId,by,action,time);
    if(userId)db.prepare('UPDATE agent_presence SET last_assigned_at=? WHERE user_id=?').run(clock(),userId);
    return get(cid);
  }
  function get(cid){
    conversation(cid);const row=current(cid),assigned=row?.assigned_user_id?user(row.assigned_user_id):null;
    return {assigned_user_id:row?.assigned_user_id||null,assigned_name:assigned?.display_name||assigned?.username||null,
      assigned_user_disabled:!!assigned&&(!!assigned.disabled||!isMember(assigned.id)),assignment_version:row?.version||0,assignment_state:row?.state||'none',
      assignment_kind:row?.assignment_kind||null,assigned_at:row?.assigned_at||null,assignment_updated_at:row?.updated_at||null};
  }
  const decorate=conversations=>conversations.map(item=>({...item,...get(item.id)}));
  function agents(value){
    actor(value);const time=clock();
    return db.prepare(`SELECT u.id,u.username,u.display_name,u.role,u.disabled,p.available,p.reception_status,p.last_seen,
      (SELECT count(*) FROM conversation_assignments a WHERE a.assigned_user_id=u.id AND a.state IN ('waiting','active')) AS assigned_count,
      (SELECT count(*) FROM conversation_assignments a WHERE a.assigned_user_id=u.id AND a.state='waiting') AS waiting_count
      FROM access_users u LEFT JOIN agent_presence p ON p.user_id=u.id ORDER BY u.role,u.display_name,u.id`).all().filter(row=>isMember(row.id)).map(row=>{
        const receptionStatus=preference(row),connected=!row.disabled&&hasSessions(row.id)&&Number.isFinite(row.last_seen)&&row.last_seen>=time-presenceTtlMs;
        return {id:row.id,userId:row.username,username:row.username,displayName:row.display_name,role:row.role,disabled:!!row.disabled,
          receptionStatus,status:connected?receptionStatus:'offline',
          available:receptionStatus==='online',online:connected&&receptionStatus!=='offline',eligible:connected&&receptionStatus==='online',
          lastSeen:row.last_seen?new Date(row.last_seen).toISOString():null,assignedCount:row.assigned_count,waitingCount:row.waiting_count,
        };
      });
  }
  function assign(cid,value,{userId,expectedVersion}={}){
    const by=actor(value);if(by.role!=='owner')fail('只有店主可以指定或重新分配客服。',403);
    if(typeof userId!=='string'||!userId)fail('请选择接待客服。');
    const assignee=user(userId);if(!assignee||assignee.disabled||!['owner','support'].includes(assignee.role)||!isMember(assignee.id))fail('该客服不存在、尚未加入店铺或账号已停用。');
    if(explicitlyOffline(userId))fail('该客服当前为离线状态，请选择在线或挂机的客服。',409);
    return transaction(()=>{
      const c=conversation(cid),row=current(cid);checkVersion(row,expectedVersion);
      if(row?.assigned_user_id===userId&&row.state!=='resolved')return get(cid);
      return write(cid,row,{userId,state:c.mode==='human'?'active':'waiting',kind:'manual',by:by.id,action:'assigned'});
    });
  }
  function transfer(cid,value,{userId,expectedVersion}={}){
    return transaction(()=>{
      const by=actor(value),c=conversation(cid),row=current(cid);
      if(by.legacyLocal||row?.assigned_user_id!==by.id)fail('只能转交自己负责的会话。',403);
      if(c.mode!=='human'||!['active','waiting'].includes(row.state))fail('只能转交正在人工接待的会话。',409);
      checkVersion(row,expectedVersion,true);
      if(typeof userId!=='string'||!userId||userId.length>128||userId===by.id)fail('请选择另一位客服接收会话。');
      const target=user(userId);
      if(!target||target.disabled||!['owner','support'].includes(target.role)||!isMember(target.id))fail('该客服不存在、尚未加入店铺或账号已停用。');
      const reception=presence(userId);
      if(!Number.isFinite(reception?.last_seen)||preference(reception)==='offline'||!hasSessions(userId)||reception.last_seen<clock()-presenceTtlMs)fail('该客服当前未在线，请选择在线或挂机的客服。',409);
      if(hasQueuedHuman(cid))fail('这段会话还有待发送的人工回复，请等待发送结束后再转交。',409);
      return write(cid,row,{userId,state:'waiting',kind:'transfer',by:by.id,action:'transferred'});
    });
  }
  const isPendingTransfer=row=>row?.state==='waiting'&&row.assignment_kind==='transfer';
  const activateTransfer=(cid,row,by)=>write(cid,row,{userId:by.id,state:'active',kind:'transfer',by:by.id,action:'transfer-accepted'});
  function acceptTransfer(cid,value,{expectedVersion}={}){
    return transaction(()=>{
      const by=actor(value),c=conversation(cid),row=current(cid);
      if(by.legacyLocal||row?.assigned_user_id!==by.id)fail('只能接收转交给自己的会话。',403);
      checkVersion(row,expectedVersion,true);
      if(c.mode!=='human'||!isPendingTransfer(row))fail('这段会话没有等待你接收的转交。',409);
      assertReceptionEnabled(by);
      return activateTransfer(cid,row,by);
    });
  }
  function claim(cid,value,{expectedVersion}={}){
    const by=actor(value);if(by.legacyLocal)return get(cid);assertReceptionEnabled(by);
    return transaction(()=>{
      const c=conversation(cid),row=current(cid);checkVersion(row,expectedVersion);
      if(row?.assigned_user_id&&row.assigned_user_id!==by.id)fail('这段会话已由其他客服接待，请勿重复回复。',409);
      if(row?.assigned_user_id===by.id&&row.state!=='resolved')return get(cid);
      return write(cid,row,{userId:by.id,state:c.mode==='human'?'active':'waiting',kind:'manual',by:by.id,action:'claimed'});
    });
  }
  function release(cid,value,{expectedVersion}={}){
    const by=actor(value);
    return transaction(()=>{
      conversation(cid);const row=current(cid);checkVersion(row,expectedVersion);
      if(row?.assigned_user_id&&row.assigned_user_id!==by.id&&by.role!=='owner')fail('只能释放自己负责的会话。',403);
      if(!row?.assigned_user_id&&row?.state==='waiting')return get(cid);
      return write(cid,row,{state:'waiting',kind:'manual',by:by.id,action:'released'});
    });
  }
  function assertCanHandle(cid,value,{claimUnassigned=true}={}){
    const by=actor(value);if(by.legacyLocal){conversation(cid);return {legacyLocal:true,...get(cid)};}assertReceptionEnabled(by);
    return transaction(()=>{
      conversation(cid);const row=current(cid);
      if(row?.assigned_user_id&&row.assigned_user_id!==by.id)fail('该会话已分配给其他客服，请先由店主重新分配。',409);
      if(!row?.assigned_user_id&&!claimUnassigned)fail('请先认领这段会话。',409);
      if(row?.assigned_user_id===by.id&&row.state==='active')return get(cid);
      if(row?.assigned_user_id===by.id&&isPendingTransfer(row))return activateTransfer(cid,row,by);
      return write(cid,row,{userId:by.id,state:'active',kind:'manual',by:by.id,action:row?.assigned_user_id?'handling':'claimed-for-reply'});
    });
  }
  function complete(cid,value){
    const by=actor(value);if(by.legacyLocal){conversation(cid);return get(cid);}
    return transaction(()=>{
      conversation(cid);const row=current(cid);
      if(row?.assigned_user_id&&row.assigned_user_id!==by.id)fail('该会话由其他客服负责，请先重新分配。',409);
      if(row?.state==='resolved'&&!row.assigned_user_id)return get(cid);
      return write(cid,row,{state:'resolved',kind:'manual',by:by.id,action:'returned-to-ai'});
    });
  }
  // The ordinary single-case action deliberately keeps its assignee check.
  // Only this explicit owner operation may resolve another agent's cases.
  function completeAll(value,{conversationIds}={}){
    const by=actor(value);
    if(by.legacyLocal||by.role!=='owner')fail('只有已登录的店主可以批量交回 AI。',403);
    if(!Array.isArray(conversationIds)||conversationIds.some(cid=>typeof cid!=='string'||!cid||cid.length>100||/[\u0000-\u001f\u007f]/.test(cid)))fail('批量会话列表无效。');
    return transaction(()=>{
      const selected=[...new Set(conversationIds)].map(cid=>conversation(cid)),completed=[];
      for(const c of selected){
        // A caller-supplied list can never change an already-AI assignment.
        if(c.mode!=='human')continue;
        const row=current(c.id);
        if(row?.state==='resolved'&&!row.assigned_user_id)continue;
        write(c.id,row,{state:'resolved',kind:'manual',by:by.id,action:'returned-to-ai'});completed.push(c.id);
      }
      return {completedCount:completed.length,conversationIds:completed};
    });
  }
  function handoff(cid){
    return transaction(()=>{
      conversation(cid);let row=current(cid);
      if(row?.state==='active')return get(cid);
      if(row?.assigned_user_id&&row.state==='waiting'){
        const assigned=user(row.assigned_user_id),currentPresence=presence(row.assigned_user_id);
        // Away suppresses new automatic work, not work already assigned. Manual
        // owner routing also keeps its historical offline queue semantics.
        const retained=currentPresence&&preference(currentPresence)!=='offline'&&hasSessions(row.assigned_user_id)&&currentPresence.last_seen>=clock()-presenceTtlMs;
        if(assigned&&!assigned.disabled&&isMember(assigned.id)&&(row.assignment_kind==='manual'||isPendingTransfer(row)||retained))return get(cid);
      }
      const next=db.prepare(`SELECT u.id FROM access_users u JOIN agent_presence p ON p.user_id=u.id
        WHERE u.disabled=0 AND u.role IN ('owner','support') AND p.reception_status='online' AND p.last_seen>=?
        ORDER BY (SELECT count(*) FROM conversation_assignments a WHERE a.assigned_user_id=u.id AND a.state IN ('waiting','active')),
        p.last_assigned_at,u.created_at,u.id`).all(clock()-presenceTtlMs).find(row=>isMember(row.id)&&hasSessions(row.id));
      if(!next&&row?.state==='waiting'&&!row.assigned_user_id)return get(cid);
      return write(cid,row,{userId:next?.id||null,state:'waiting',kind:'auto',action:next?'auto-assigned':'queued-unassigned'});
    });
  }
  function autoAssignPending(cids){
    if(cids!==undefined&&(!Array.isArray(cids)||cids.length>10000||cids.some(id=>typeof id!=='string')))fail('待分配会话列表无效。');
    return transaction(()=>{
      // Disabled accounts must not retain a live queue; a merely offline active
      // colleague keeps their case until an explicit release/reassignment.
      for(const row of db.prepare("SELECT a.* FROM conversation_assignments a JOIN access_users u ON u.id=a.assigned_user_id WHERE u.disabled=1 AND a.state IN ('waiting','active')").all())write(row.conversation_id,row,{state:'waiting',kind:'auto',action:'disabled-assignee-released'});
      for(const row of db.prepare("SELECT * FROM conversation_assignments WHERE assigned_user_id IS NOT NULL AND state IN ('waiting','active')").all())if(!isMember(row.assigned_user_id))write(row.conversation_id,row,{state:'waiting',kind:'auto',action:'disabled-assignee-released'});
      const ids=cids||db.prepare("SELECT conversation_id FROM conversation_assignments WHERE state='waiting' ORDER BY updated_at,conversation_id").all().map(row=>row.conversation_id);
      return [...new Set(ids)].map(cid=>({conversationId:cid,...handoff(cid)}));
    });
  }
  function heartbeat(value,input={}){
    const by=actor(value);
    if(!input||typeof input!=='object'||Array.isArray(input))fail('接待状态无效。');
    const {available,status}=input;
    if(available!==undefined&&typeof available!=='boolean'||status!==undefined&&!['online','away','offline'].includes(status))fail('接待状态无效。');
    if(status!==undefined&&available!==undefined&&available!==(status==='online'))fail('接待状态与接收新会话设置不一致。');
    if(by.legacyLocal)return {agent:null,agents:[],assignments:[]};
    return transaction(()=>{
      // Plain background heartbeats refresh liveness only. An old tab cannot
      // silently undo an explicit away/offline selection made in another tab.
      const previous=presence(by.id),nextStatus=status??(available===undefined?preference(previous):available?'online':'away');
      db.prepare(`INSERT INTO agent_presence(user_id,available,reception_status,last_seen) VALUES (?,?,?,?)
        ON CONFLICT(user_id) DO UPDATE SET available=excluded.available,reception_status=excluded.reception_status,last_seen=excluded.last_seen`).run(by.id,+(nextStatus==='online'),nextStatus,clock());
      const assignments=autoAssignPending();return {agent:agents(by).find(row=>row.id===by.id),agents:agents(by),assignments};
    });
  }
  function offline(value){const by=actor(value);if(!by.legacyLocal)db.prepare('UPDATE agent_presence SET last_seen=0 WHERE user_id=?').run(by.id);return {ok:true};}
  return {get,decorate,agents,heartbeat,offline,assign,transfer,acceptTransfer,claim,release,assertCanHandle,complete,completeAll,handoff,autoAssignPending,presenceTtlMs};
}
