import test from 'node:test';
import assert from 'node:assert/strict';
import {openStore,now} from '../server/store.mjs';
import {createAccessControl} from '../server/access.mjs';
import {createAssignmentStore} from '../server/assignment.mjs';

function fixture(t,{withUsers=true,isMember,hasSessions}={}){
  const db=openStore(':memory:');createAccessControl(db);let time=1_800_000_000_000;
  const addUser=(id,role='support',disabled=false)=>db.prepare('INSERT INTO access_users VALUES (?,?,?,?,?,?,?,?)').run(id,id,id==='owner'?'店主':id,role,'not-a-real-password-hash',+disabled,now(),now());
  if(withUsers){addUser('owner','owner');addUser('agent-a');addUser('agent-b');addUser('disabled','support',true);}
  for(let i=1;i<=6;i++)db.prepare('INSERT INTO conversations VALUES (?,?,?,?,?,?,?)').run('chat-'+i,'测试买家'+i,null,'seat-presale','ai',0,now());
  const assignments=createAssignmentStore({db,clock:()=>time,isMember,hasSessions});t.after(()=>db.close());
  return {db,assignments,addUser,advance:ms=>{time+=ms;},actor:id=>({id,role:id==='owner'?'owner':'support'}),owner:{id:'owner',role:'owner'},a:{id:'agent-a',role:'support'},b:{id:'agent-b',role:'support'}};
}

test('the first claimant owns a conversation and simultaneous stale claims cannot steal it',t=>{
  const {assignments,a,b}=fixture(t);const initial=assignments.get('chat-1');assert.equal(initial.assignment_version,0);assert.equal(initial.assigned_user_id,null);
  const first=assignments.claim('chat-1',a,{expectedVersion:0});assert.equal(first.assigned_user_id,a.id);assert.equal(first.assignment_version,1);
  assert.throws(()=>assignments.claim('chat-1',b,{expectedVersion:0}),e=>e.status===409);
  assert.throws(()=>assignments.claim('chat-1',b),e=>e.status===409);
  assert.equal(assignments.claim('chat-1',a,{expectedVersion:1}).assignment_version,1);
});

test('support agents cannot assign, release, complete or answer another agent conversation',t=>{
  const {assignments,a,b,owner}=fixture(t);assignments.claim('chat-1',a);
  assert.throws(()=>assignments.assign('chat-1',b,{userId:b.id}),e=>e.status===403);
  assert.throws(()=>assignments.release('chat-1',b),e=>e.status===403);
  assert.throws(()=>assignments.complete('chat-1',b),e=>e.status===409);
  assert.throws(()=>assignments.assertCanHandle('chat-1',b),e=>e.status===409);
  assert.throws(()=>assignments.assertCanHandle('chat-1',owner),e=>e.status===409);
  const reassigned=assignments.assign('chat-1',owner,{userId:b.id,expectedVersion:1});assert.equal(reassigned.assigned_user_id,b.id);
  assert.equal(assignments.assertCanHandle('chat-1',b).assignment_state,'active');
});

test('manual coworker transfer checks the version and human ownership and waits for its recipient',t=>{
  const {assignments,db,a,b,owner,advance}=fixture(t),cid='chat-1';
  const first=assignments.claim(cid,a,{expectedVersion:0});
  assignments.heartbeat(b,{status:'away'});
  const next={userId:b.id,expectedVersion:first.assignment_version};
  assert.throws(()=>assignments.transfer(cid,a,next),e=>e.status===409);
  db.prepare("UPDATE conversations SET mode='human' WHERE id=?").run(cid);
  assert.throws(()=>assignments.transfer(cid,a,{userId:b.id}),/版本/);
  assert.throws(()=>assignments.transfer(cid,a,{...next,expectedVersion:0}),e=>e.status===409);
  assert.throws(()=>assignments.transfer(cid,owner,next),e=>e.status===403);
  assert.throws(()=>assignments.transfer(cid,a,{...next,userId:a.id}),/另一位客服/);
  const waiting=assignments.transfer(cid,a,next);
  assert.equal(waiting.assigned_user_id,b.id);
  assert.equal(waiting.assignment_state,'waiting');
  assert.equal(waiting.assignment_kind,'transfer');
  assert.throws(()=>assignments.assertCanHandle(cid,a),e=>e.status===409);
  assert.throws(()=>assignments.acceptTransfer(cid,a,{expectedVersion:waiting.assignment_version}),e=>e.status===403);
  advance(90_001);
  assignments.heartbeat(owner,{status:'online'});
  assert.deepEqual(assignments.handoff(cid),waiting);
  assignments.heartbeat(b,{status:'offline'});
  assert.throws(()=>assignments.acceptTransfer(cid,b,{expectedVersion:waiting.assignment_version}),e=>e.status===409);
  assignments.heartbeat(b,{status:'online'});
  const active=assignments.acceptTransfer(cid,b,{expectedVersion:waiting.assignment_version});
  assert.equal(active.assignment_state,'active');
  assert.equal(active.assignment_version,waiting.assignment_version+1);
  assert.equal(active.assignment_kind,'transfer');
  assert.deepEqual(assignments.assertCanHandle(cid,b),active);
  assert.deepEqual(db.prepare("SELECT previous_user_id,user_id,actor_id,action FROM conversation_assignment_log WHERE action LIKE 'transfer%' ORDER BY rowid").all().map(row=>({...row})),[
    {previous_user_id:a.id,user_id:b.id,actor_id:a.id,action:'transferred'},
    {previous_user_id:b.id,user_id:b.id,actor_id:b.id,action:'transfer-accepted'},
  ]);
});

test('coworker transfer rejects recipients without live membership and a direct response accepts a valid transfer',t=>{
  const expired=new Set(),revoked=new Set();
  const {assignments,db,a,b,advance}=fixture(t,{hasSessions:id=>!expired.has(id),isMember:id=>!revoked.has(id)});
  const cid='chat-1';
  db.prepare("UPDATE conversations SET mode='human' WHERE id=?").run(cid);
  const first=assignments.claim(cid,a);
  const transfer=(userId=b.id)=>assignments.transfer(cid,a,{userId,expectedVersion:first.assignment_version});
  assert.throws(()=>transfer(),e=>e.status===409);
  assignments.heartbeat(b,{status:'offline'});
  assert.throws(()=>transfer(),e=>e.status===409);
  assert.throws(()=>transfer('disabled'),/停用/);
  assignments.heartbeat(b,{status:'online'});
  advance(90_001);
  assert.throws(()=>transfer(),e=>e.status===409);
  assignments.heartbeat(b,{status:'online'});
  expired.add(b.id);
  assert.throws(()=>transfer(),e=>e.status===409);
  expired.clear();
  revoked.add(b.id);
  assert.throws(()=>transfer(),/尚未加入/);
  revoked.clear();
  const pending=transfer();
  const accepted=assignments.assertCanHandle(cid,b);
  assert.equal(accepted.assignment_state,'active');
  assert.equal(accepted.assignment_version,pending.assignment_version+1);
  assert.equal(db.prepare("SELECT action FROM conversation_assignment_log ORDER BY rowid DESC LIMIT 1").get().action,'transfer-accepted');
});

test('the owner can reassign or release with version checks but cannot use missing or disabled logins',t=>{
  const {assignments,owner,a}=fixture(t);const assigned=assignments.assign('chat-1',owner,{userId:a.id,expectedVersion:0});assert.equal(assigned.assignment_state,'waiting');
  assert.throws(()=>assignments.assign('chat-1',owner,{userId:'agent-b',expectedVersion:0}),e=>e.status===409);
  assert.throws(()=>assignments.release('chat-1',owner,{expectedVersion:0}),e=>e.status===409);
  assert.throws(()=>assignments.assign('chat-1',owner,{userId:'disabled'}),/停用/);assert.throws(()=>assignments.assign('chat-1',owner,{userId:'missing'}),/不存在/);
  assert.equal(assignments.release('chat-1',owner,{expectedVersion:assigned.assignment_version}).assigned_user_id,null);
});

test('AI handoffs select only online available agents and balance their outstanding workload',t=>{
  const {assignments,a,b,owner}=fixture(t);assignments.heartbeat(a,{available:true});assignments.heartbeat(b,{available:true});assignments.heartbeat(owner,{available:false});
  const recipients=[];for(let i=1;i<=6;i++)recipients.push(assignments.handoff('chat-'+i).assigned_user_id);
  assert.equal(recipients.filter(id=>id===a.id).length,3);assert.equal(recipients.filter(id=>id===b.id).length,3);assert.equal(recipients.includes(owner.id),false);
  const agents=assignments.agents(owner);assert.equal(agents.find(row=>row.id===a.id).assignedCount,3);assert.equal(agents.find(row=>row.id==='disabled').eligible,false);
  assert.equal(JSON.stringify(agents).includes('password'),false);assert.equal(JSON.stringify(agents).includes('not-a-real-password-hash'),false);
});

test('offline handoffs stay in a real unassigned queue and a later heartbeat can distribute them',t=>{
  const {assignments,a,owner}=fixture(t);const waiting=assignments.handoff('chat-1');assert.equal(waiting.assigned_user_id,null);assert.equal(waiting.assignment_state,'waiting');
  assert.equal(assignments.agents(owner).find(row=>row.id===owner.id).online,false);
  const heartbeat=assignments.heartbeat(a,{available:true});assert.equal(heartbeat.assignments.find(row=>row.conversationId==='chat-1').assigned_user_id,a.id);
});

test('a stale tab heartbeat preserves a pause from another tab until the login explicitly resumes',t=>{
  const {assignments,a,advance}=fixture(t);
  assert.equal(assignments.heartbeat(a,{}).agent.eligible,true);
  const paused=assignments.heartbeat(a,{available:false});assert.equal(paused.agent.available,false);
  advance(25_000);
  const staleTab=assignments.heartbeat(a,{});assert.equal(staleTab.agent.available,false);assert.equal(staleTab.agent.online,true);assert.notEqual(staleTab.agent.lastSeen,paused.agent.lastSeen);
  assert.equal(assignments.handoff('chat-1').assigned_user_id,null);
  advance(25_000);assert.equal(assignments.heartbeat(a).agent.available,false);assert.equal(assignments.get('chat-1').assigned_user_id,null);
  const resumed=assignments.heartbeat(a,{available:true});assert.equal(resumed.agent.eligible,true);assert.equal(assignments.get('chat-1').assigned_user_id,a.id);
});

test('automatic waiting assignments expire after presence timeout, while active human work is not stolen',t=>{
  const {assignments,a,b,advance}=fixture(t);assignments.heartbeat(a,{available:true});assignments.handoff('chat-1');assignments.handoff('chat-2');assignments.assertCanHandle('chat-2',a);
  advance(90_001);assignments.heartbeat(b,{available:true});
  assert.equal(assignments.get('chat-1').assigned_user_id,b.id);assert.equal(assignments.get('chat-2').assigned_user_id,a.id);assert.equal(assignments.get('chat-2').assignment_state,'active');
});

test('manual owner routing is preserved offline, and disabled assignees return to the eligible queue',t=>{
  const {assignments,db,owner,a,b}=fixture(t);assignments.assign('chat-1',owner,{userId:a.id});assignments.heartbeat(b,{available:true});assert.equal(assignments.get('chat-1').assigned_user_id,a.id);
  db.prepare('UPDATE access_users SET disabled=1 WHERE id=?').run(a.id);assignments.autoAssignPending();assert.equal(assignments.get('chat-1').assigned_user_id,b.id);
  assert.throws(()=>assignments.assertCanHandle('chat-1',a),e=>e.status===401);
});

test('taking a reply atomically claims its conversation and returning it to AI frees assignment load',t=>{
  const {assignments,a,b}=fixture(t);assert.throws(()=>assignments.assertCanHandle('chat-1',a,{claimUnassigned:false}),e=>e.status===409);
  const handling=assignments.assertCanHandle('chat-1',a);assert.equal(handling.assigned_user_id,a.id);assert.equal(handling.assignment_state,'active');
  const completed=assignments.complete('chat-1',a);assert.equal(completed.assigned_user_id,null);assert.equal(completed.assignment_state,'resolved');assert.equal(assignments.agents(a).find(row=>row.id===a.id).assignedCount,0);
  assignments.heartbeat(b,{available:true});assert.equal(assignments.handoff('chat-1').assigned_user_id,b.id);
});

test('actor roles are checked from stored users and legacy local access ends when an owner exists',t=>{
  const f=fixture(t,{withUsers:false}),legacy={id:'local',role:'owner',legacyLocal:true};assert.equal(f.assignments.assertCanHandle('chat-1',legacy).legacyLocal,true);
  f.addUser('owner','owner');f.addUser('agent-a');assert.throws(()=>f.assignments.assertCanHandle('chat-1',legacy),e=>e.status===401);
  assert.throws(()=>f.assignments.assign('chat-1',{id:'agent-a',role:'owner'},{userId:'owner'}),e=>e.status===403);
  assert.throws(()=>f.assignments.heartbeat({id:'missing',role:'owner'},{available:true}),e=>e.status===401);
});

test('assignment errors roll back state and completed histories are inspectable without secrets',t=>{
  const {assignments,db,a}=fixture(t);assignments.claim('chat-1',a);const before=assignments.get('chat-1');
  assert.throws(()=>assignments.release('chat-1',a,{expectedVersion:-1}),/版本/);assert.deepEqual(assignments.get('chat-1'),before);
  assert.throws(()=>assignments.get('missing'),e=>e.status===404);assert.throws(()=>assignments.heartbeat(a,{available:'yes'}),/状态/);
  const decorated=assignments.decorate([{id:'chat-1',buyer:'买家'},{id:'chat-2',buyer:'另一位买家'}]);assert.equal(decorated[0].assigned_name,a.id);assert.equal(decorated[1].assigned_user_id,null);
  assert.equal(db.prepare('SELECT count(*) n FROM conversation_assignment_log').get().n,1);
});

test('online, away and explicit offline preferences survive empty heartbeats and support legacy inputs',t=>{
  const {assignments,a,advance}=fixture(t);
  const online=assignments.heartbeat(a).agent;
  assert.equal(online.status,'online');assert.equal(online.receptionStatus,'online');assert.equal(online.online,true);assert.equal(online.available,true);assert.equal(online.eligible,true);
  const away=assignments.heartbeat(a,{status:'away'}).agent;
  assert.equal(away.status,'away');assert.equal(away.online,true);assert.equal(away.available,false);assert.equal(away.eligible,false);
  advance(25_000);
  const staleTab=assignments.heartbeat(a,{}).agent;
  assert.equal(staleTab.receptionStatus,'away');assert.equal(staleTab.status,'away');assert.notEqual(staleTab.lastSeen,away.lastSeen);
  const offline=assignments.heartbeat(a,{status:'offline'}).agent;
  assert.equal(offline.status,'offline');assert.equal(offline.receptionStatus,'offline');assert.equal(offline.online,false);assert.equal(offline.eligible,false);
  advance(25_000);
  const background=assignments.heartbeat(a,{}).agent;
  assert.equal(background.status,'offline');assert.equal(background.receptionStatus,'offline');assert.notEqual(background.lastSeen,offline.lastSeen);
  assert.equal(assignments.heartbeat(a,{available:false}).agent.status,'away');
  assert.equal(assignments.heartbeat(a,{available:true}).agent.status,'online');
});

test('invalid or contradictory reception updates leave persisted preference and assignments unchanged',t=>{
  const {assignments,db,a,advance}=fixture(t);assignments.heartbeat(a,{status:'away'});advance(1000);
  const before=db.prepare('SELECT * FROM agent_presence WHERE user_id=?').get(a.id);
  for(const input of [null,[],123,{status:null},{status:'挂起'},{status:'Online'},{status:1},{available:0},{status:'online',available:false},{status:'away',available:true},{status:'offline',available:true}]){
    assert.throws(()=>assignments.heartbeat(a,input),error=>error.status===400);
    assert.deepEqual(db.prepare('SELECT * FROM agent_presence WHERE user_id=?').get(a.id),before);
  }
  assert.equal(db.prepare('SELECT count(*) AS n FROM conversation_assignment_log').get().n,0);
  assert.equal(assignments.heartbeat(a,{status:'offline',available:false}).agent.status,'offline');
  assert.equal(assignments.heartbeat(a,{status:'away',available:false}).agent.status,'away');
});

test('away agents receive manual transfers and can claim and reply while new automatic work goes elsewhere',t=>{
  const {assignments,owner,a,b}=fixture(t);
  assignments.heartbeat(a,{status:'away'});assignments.heartbeat(b,{status:'online'});
  assert.equal(assignments.handoff('chat-1').assigned_user_id,b.id);
  assert.equal(assignments.assign('chat-2',owner,{userId:a.id}).assigned_user_id,a.id);
  assert.equal(assignments.assertCanHandle('chat-2',a).assignment_state,'active');
  assert.equal(assignments.claim('chat-3',a).assigned_user_id,a.id);
  assert.equal(assignments.assertCanHandle('chat-3',a).assignment_state,'active');
  assert.equal(assignments.agents(owner).find(agent=>agent.id===a.id).status,'away');
});

test('switching to away preserves both an automatic waiting case and the current owner when peers become eligible',t=>{
  const {assignments,a,b}=fixture(t);assignments.heartbeat(a,{status:'online'});
  const waiting=assignments.handoff('chat-1');assert.equal(waiting.assigned_user_id,a.id);
  assignments.heartbeat(a,{status:'away'});assert.deepEqual(assignments.get('chat-1'),waiting);
  assignments.heartbeat(b,{status:'online'});assert.deepEqual(assignments.get('chat-1'),waiting);
  assert.equal(assignments.handoff('chat-2').assigned_user_id,b.id);
  assignments.assertCanHandle('chat-1',a);
  const active=assignments.get('chat-1');assignments.autoAssignPending();assert.deepEqual(assignments.get('chat-1'),active);
});

test('explicit offline stops new handling and routing but retains existing active and manually assigned cases',t=>{
  const {assignments,db,owner,a}=fixture(t);assignments.heartbeat(a,{status:'online'});
  assignments.handoff('chat-1');
  db.prepare("UPDATE conversations SET mode='human' WHERE id='chat-2'").run();
  const active=assignments.assign('chat-2',owner,{userId:a.id});assert.equal(active.assignment_state,'active');
  const manual=assignments.assign('chat-3',owner,{userId:a.id});
  assignments.heartbeat(a,{status:'offline'});
  assert.equal(assignments.get('chat-1').assigned_user_id,null);
  assert.deepEqual(assignments.get('chat-2'),active);assert.deepEqual(assignments.get('chat-3'),manual);
  assert.throws(()=>assignments.claim('chat-4',a),error=>error.status===409&&/离线/.test(error.message));
  assert.throws(()=>assignments.assertCanHandle('chat-2',a),error=>error.status===409&&/离线/.test(error.message));
  assert.throws(()=>assignments.assign('chat-4',owner,{userId:a.id}),error=>error.status===409&&/离线/.test(error.message));
  assert.equal(assignments.get('chat-4').assignment_version,0);
  assignments.heartbeat(a,{status:'away'});
  assert.equal(assignments.assertCanHandle('chat-2',a).assigned_user_id,a.id);
  assert.equal(assignments.assign('chat-4',owner,{userId:a.id}).assigned_user_id,a.id);
  assert.equal(assignments.get('chat-1').assigned_user_id,null);
});

test('disconnection or last-session logout reports offline without discarding a persisted away preference',t=>{
  const {assignments,a,owner,advance}=fixture(t);assignments.heartbeat(a,{status:'away'});
  advance(90_001);
  const timedOut=assignments.agents(owner).find(agent=>agent.id===a.id);
  assert.equal(timedOut.status,'offline');assert.equal(timedOut.receptionStatus,'away');assert.equal(timedOut.online,false);
  assert.equal(assignments.heartbeat(a).agent.status,'away');
  assignments.offline(a);
  const loggedOut=assignments.agents(owner).find(agent=>agent.id===a.id);
  assert.equal(loggedOut.status,'offline');assert.equal(loggedOut.receptionStatus,'away');
  assert.equal(assignments.heartbeat(a).agent.status,'away');
});

test('loss of login sessions makes a fresh heartbeat ineligible until authentication is restored',t=>{
  const sessions=new Set(['agent-a']);
  const {assignments,a,owner}=fixture(t,{hasSessions:id=>sessions.has(id)});
  assignments.heartbeat(a,{status:'away'});assert.equal(assignments.agents(owner).find(agent=>agent.id===a.id).status,'away');
  sessions.delete(a.id);
  assert.equal(assignments.heartbeat(a).agent.status,'offline');assert.equal(assignments.handoff('chat-1').assigned_user_id,null);
  sessions.add(a.id);assert.equal(assignments.heartbeat(a).agent.status,'away');assert.equal(assignments.get('chat-1').assigned_user_id,null);
});

test('legacy availability migrates once and a restart cannot convert explicit offline back to away',t=>{
  const db=openStore(':memory:');t.after(()=>db.close());createAccessControl(db);
  const time=1_800_000_000_000;
  for(const [id,role]of [['owner','owner'],['agent-a','support'],['agent-b','support']])db.prepare('INSERT INTO access_users VALUES (?,?,?,?,?,?,?,?)').run(id,id,id,role,'not-a-real-password-hash',0,now(),now());
  db.exec('CREATE TABLE agent_presence(user_id TEXT PRIMARY KEY REFERENCES access_users(id),available INTEGER NOT NULL DEFAULT 0,last_seen INTEGER NOT NULL,last_assigned_at INTEGER NOT NULL DEFAULT 0)');
  db.prepare('INSERT INTO agent_presence VALUES (?,?,?,?)').run('agent-a',1,time,0);db.prepare('INSERT INTO agent_presence VALUES (?,?,?,?)').run('agent-b',0,time,0);
  const first=createAssignmentStore({db,clock:()=>time}),owner={id:'owner'},a={id:'agent-a'};
  assert.equal(first.agents(owner).find(agent=>agent.id==='agent-a').status,'online');
  assert.equal(first.agents(owner).find(agent=>agent.id==='agent-b').status,'away');
  first.heartbeat(a,{status:'offline'});
  const restarted=createAssignmentStore({db,clock:()=>time+1000});
  assert.equal(restarted.heartbeat(a,{}).agent.status,'offline');
  assert.equal(db.prepare('SELECT available FROM agent_presence WHERE user_id=?').get(a.id).available,0);
});

test('away and offline preferences never bypass disabled-account or revoked-member checks',t=>{
  const revoked=new Set();
  const {assignments,db,owner,a,b}=fixture(t,{isMember:id=>!revoked.has(id)});
  assignments.heartbeat(a,{status:'away'});assignments.assign('chat-1',owner,{userId:a.id});
  revoked.add(a.id);
  assert.throws(()=>assignments.heartbeat({...a,role:'owner'},{status:'online'}),error=>error.status===401);
  assert.throws(()=>assignments.assertCanHandle('chat-1',a),error=>error.status===401);
  assert.throws(()=>assignments.assign('chat-2',owner,{userId:a.id}),/尚未加入/);
  assignments.autoAssignPending();assert.equal(assignments.get('chat-1').assigned_user_id,null);
  assert.equal(assignments.agents(owner).some(agent=>agent.id===a.id),false);
  assignments.heartbeat(b,{status:'offline'});db.prepare('UPDATE access_users SET disabled=1 WHERE id=?').run(b.id);
  assert.throws(()=>assignments.heartbeat(b,{status:'away'}),error=>error.status===401);
  assert.throws(()=>assignments.claim('chat-3',b),error=>error.status===401);
});
