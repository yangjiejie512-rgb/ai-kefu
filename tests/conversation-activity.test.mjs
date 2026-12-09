import test from 'node:test';
import assert from 'node:assert/strict';
import {openStore,now} from '../server/store.mjs';
import {createAccessControl} from '../server/access.mjs';
import {createAssignmentStore} from '../server/assignment.mjs';
import {createAftersales} from '../server/aftersales.mjs';
import {createConversationActivity} from '../server/conversation-activity.mjs';

const iso=offset=>new Date(1_800_000_000_000+offset).toISOString();
function fixture(t,{withOwner=true,withSources=true}={}){
  const db=openStore(':memory:',false);createAccessControl(db);
  const addUser=(id,role,name=id)=>db.prepare('INSERT INTO access_users VALUES (?,?,?,?,?,?,?,?)').run(id,id,name,role,'PRIVATE-PASSWORD-HASH',0,now(),now());
  if(withOwner)addUser('owner','owner','店主甲');addUser('support-a','support','客服甲');addUser('support-b','support','客服乙');addUser('disabled','support','停用客服');db.prepare("UPDATE access_users SET disabled=1 WHERE id='disabled'").run();
  for(const [id,platform] of [['shop-wechat','wechat'],['shop-douyin','douyin']])db.prepare('INSERT INTO channel_accounts VALUES (?,?,?,?,?,?,?)').run(id,platform,id,'','',now(),now());
  for(const [id,account] of [['chat-one','shop-wechat'],['chat-two','shop-douyin']]){db.prepare('INSERT INTO conversations VALUES (?,?,?,?,?,?,?)').run(id,'测试买家',null,'seat-presale','human',0,now());db.prepare('INSERT INTO conversation_accounts VALUES (?,?)').run(id,account);}
  if(withSources){createAssignmentStore({db});createAftersales({db,platformCall:()=>{throw Error('No platform calls allowed in activity tests');},getBuyer:()=>null});}
  let time=1_800_000_000_000;const activity=createConversationActivity({db,clock:()=>time});t.after(()=>db.close());
  const message=(id,{cid='chat-one',role='human',meta={},body='PRIVATE-MESSAGE-BODY',at=1000}={})=>db.prepare('INSERT INTO messages VALUES (?,?,?,?,?,?)').run(id,cid,role,body,typeof meta==='string'?meta:JSON.stringify(meta),iso(at));
  const plan=(id,{cid='chat-one',by='support-a',operation='request-refund',state='submitted',amount=500,at=3000}={})=>db.prepare('INSERT INTO aftersales_plans(id,conversation_id,account_id,prepared_by,operation,payload,source_hash,summary,amount_cents,state,expires_at,created_at,result,order_ref,description) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(id,cid,cid==='chat-one'?'shop-wechat':'shop-douyin',by,operation,'{"PRIVATE-ORDER-PAYLOAD":"https://secret.example/?token=PRIVATE-URL"}','PRIVATE-SOURCE-HASH','PRIVATE-ORDER-SUMMARY buyer-name phone-number',amount,state,time+300000,iso(at),'{"PRIVATE-RESULT":"private-order-id"}','PRIVATE-ORDER-ID','PRIVATE-DESCRIPTION');
  return {db,activity,addUser,message,plan,owner:{id:'owner',role:'owner'},a:{id:'support-a',role:'support'},b:{id:'support-b',role:'support'},setTime:offset=>{time=1_800_000_000_000+offset;}};
}

test('every active staff member shares the same conversation history across registered channels',t=>{
  const f=fixture(t);f.message('one',{meta:{senderUserId:f.a.id,delivery:'sent'}});f.message('two',{cid:'chat-two',meta:{senderUserId:f.b.id,delivery:'queued'}});
  f.db.prepare('INSERT INTO conversation_assignments VALUES (?,?,?,?,?,?,?,?)').run('chat-one',f.a.id,'active',1,'manual',iso(0),iso(0),f.owner.id);
  assert.deepEqual(f.activity.list('chat-one',f.owner),f.activity.list('chat-one',f.b));assert.equal(f.activity.list('chat-one',f.b).items[0].actorName,'客服甲');assert.equal(f.activity.list('chat-two',f.a).items[0].actorName,'客服乙');
  assert.deepEqual(f.activity.list('chat-two',f.owner).items.map(r=>r.id),['message:two']);
});

test('existing messages, assignments, plans, owner confirmation and recorded operations form one chronological history',t=>{
  const f=fixture(t);f.message('human-one',{at:1000,meta:{senderUserId:f.a.id,senderName:'FORGED-NAME',delivery:'sent'}});
  f.db.prepare('INSERT INTO conversation_assignment_log VALUES (?,?,?,?,?,?,?)').run('assign-one','chat-one',null,f.b.id,f.owner.id,'assigned',iso(2000));
  f.plan('plan-one');f.db.prepare('INSERT INTO aftersales_action_log VALUES (?,?,?,?,?)').run('confirm-one','plan-one',f.owner.id,'confirmed-submit',iso(4000));f.setTime(5000);f.activity.record('chat-one',f.b,{kind:'renamed',detail:'PRIVATE-BUYER-REMARK'});
  const items=f.activity.list('chat-one',f.a).items;assert.deepEqual(items.map(r=>r.kind),['reply','assignment','aftersales-prepared','aftersales-confirmed','renamed']);assert.deepEqual(items.map(r=>r.actorName),['客服甲','店主甲','客服甲','店主甲','客服乙']);assert.equal(items[2].amountCents,500);assert.equal(items[3].state,'submitted');assert.equal(items[3].planId,'plan-one');assert.ok(items[1].detail.includes('客服乙'));
  const serialized=JSON.stringify(items);assert.equal(serialized.includes('PRIVATE-'),false);assert.equal(serialized.includes('FORGED-NAME'),false);assert.equal(serialized.includes('https://'),false);assert.equal(serialized.includes('payload'),false);assert.equal(serialized.includes('password'),false);
});

test('current database identity wins over forged actor names and roles, and inactive or nonexistent accounts are rejected',t=>{
  const f=fixture(t);const forged={id:f.a.id,displayName:'FORGED-OWNER-NAME',role:'owner',actorId:f.owner.id};const row=f.activity.record('chat-one',forged,{kind:'takeover',actorId:f.owner.id,actorName:'FORGED'});assert.equal(row.actorId,f.a.id);assert.equal(row.actorName,'客服甲');
  for(const actor of [null,{},'owner',{id:'missing',role:'owner'},{id:'disabled',role:'owner'}]){assert.throws(()=>f.activity.list('chat-one',actor),e=>e.status===401&&e.isAccessError);assert.throws(()=>f.activity.record('chat-one',actor,{kind:'retry'}),e=>e.status===401);}
  f.db.prepare("UPDATE access_users SET disabled=1 WHERE id='support-a'").run();assert.throws(()=>f.activity.record('chat-one',forged,{kind:'retry'}),e=>e.status===401);
});

test('legacy local access works only before an owner exists and persists a safe local-operator label',t=>{
  const f=fixture(t,{withOwner:false});const legacy={legacyLocal:true,displayName:'FORGED',role:'owner'};const row=f.activity.record('chat-one',legacy,{kind:'takeover'});assert.equal(row.actorId,null);assert.equal(row.actorName,'本机店主');assert.equal(f.activity.list('chat-one',legacy).items[0].actorName,'本机店主');
  f.addUser('owner','owner','新店主');assert.throws(()=>f.activity.list('chat-one',legacy),e=>e.status===401);assert.throws(()=>f.activity.record('chat-one',legacy,{kind:'retry'}),e=>e.status===401);assert.equal(f.activity.list('chat-one',f.owner).items[0].actorName,'本机店主');
});

test('renamed, disabled and deleted historical operators use database names or safe fallbacks without metadata aliases',t=>{
  const f=fixture(t);f.message('old',{meta:{senderUserId:f.a.id,senderName:'PRIVATE-OLD-NAME'}});f.message('legacy',{meta:{senderName:'PRIVATE-LEGACY-NAME'},at:2000});
  f.db.prepare("UPDATE access_users SET display_name='客服甲新名',disabled=1 WHERE id='support-a'").run();assert.equal(f.activity.list('chat-one',f.b).items[0].actorName,'客服甲新名');f.db.prepare("DELETE FROM access_users WHERE id='support-a'").run();const rows=f.activity.list('chat-one',f.b).items;assert.equal(rows[0].actorName,'历史客服（账号已删除）');assert.equal(rows[0].actorId,null);assert.equal(rows[1].actorName,'历史客服');assert.equal(JSON.stringify(rows).includes('PRIVATE-'),false);
});

test('record accepts only fixed operation kinds and never persists supplied private detail or caller-supplied identity',t=>{
  const f=fixture(t);for(const kind of ['renamed','retry','recall','takeover','returned-to-ai']){const row=f.activity.record('chat-one',f.a,{kind,detail:'PRIVATE password=123 https://secret.example/?token=secret',actorId:f.owner.id});assert.equal(row.actorId,f.a.id);assert.equal(row.detail.includes('PRIVATE'),false);}
  assert.equal(f.activity.record('chat-one',f.a,{kind:'return-ai'}).kind,'returned-to-ai');assert.equal(f.activity.record('chat-one',f.a,'renamed','PRIVATE').kind,'renamed');
  for(const input of [null,[],{},'unknown',{kind:'constructor'},{kind:'refund-paid'},{kind:'retry',detail:{}},{kind:'retry',detail:'x'.repeat(501)}])assert.throws(()=>f.activity.record('chat-one',f.a,input),e=>e.status===400);
  const stored=JSON.stringify(f.db.prepare('SELECT * FROM conversation_operations').all());assert.equal(stored.includes('PRIVATE'),false);assert.equal(stored.includes('https://'),false);assert.equal(f.db.prepare("SELECT mode FROM conversations WHERE id='chat-one'").get().mode,'human');assert.equal(f.db.prepare('SELECT COUNT(*) n FROM messages').get().n,0);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM conversation_assignment_log').get().n,0);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM aftersales_plans').get().n,0);
});

test('all activity sources are scoped by conversation, including confirmation logs joined through their actual plan',t=>{
  const f=fixture(t);f.message('visible');f.message('hidden-message',{cid:'chat-two'});f.plan('hidden-plan',{cid:'chat-two'});f.db.prepare('INSERT INTO aftersales_action_log VALUES (?,?,?,?,?)').run('hidden-confirm','hidden-plan',f.owner.id,'confirmed-submit',iso(4000));f.db.prepare('INSERT INTO conversation_assignment_log VALUES (?,?,?,?,?,?,?)').run('hidden-assignment','chat-two',null,f.b.id,f.owner.id,'assigned',iso(2000));f.activity.record('chat-two',f.b,{kind:'recall'});
  assert.deepEqual(f.activity.list('chat-one',f.a).items.map(r=>r.id),['message:visible']);for(const cid of ['',null,42,[],{},'x'.repeat(101),'bad\nconversation']){assert.throws(()=>f.activity.list(cid,f.a),e=>e.status===400);assert.throws(()=>f.activity.record(cid,f.a,{kind:'retry'}),e=>e.status===400);}
  for(const cid of ['missing',"chat-one' OR 1=1 --"]){assert.throws(()=>f.activity.list(cid,f.a),e=>e.status===404);assert.throws(()=>f.activity.record(cid,f.a,{kind:'retry'}),e=>e.status===404);}
});

test('reading does not manufacture audit entries or mutate conversations, permissions, assignments or financial records',t=>{
  const f=fixture(t);f.plan('existing');f.message('reply',{meta:{senderUserId:f.a.id}});f.activity.record('chat-one',f.a,{kind:'takeover'});
  const snapshot=()=>JSON.stringify(['conversation_operations','conversations','messages','access_users','conversation_assignments','conversation_assignment_log','aftersales_plans','aftersales_action_log'].map(table=>f.db.prepare('SELECT * FROM '+table+' ORDER BY rowid').all()));const before=snapshot();for(let i=0;i<3;i++)f.activity.list('chat-one',f.b);assert.equal(snapshot(),before);
});

test('ordinary system prompts are omitted while attributed operation markers are safe and linked duplicates are removed',t=>{
  const f=fixture(t);const operation=f.activity.record('chat-one',f.a,{kind:'takeover'});const rawOperationId=operation.id.slice('operation:'.length);
  f.message('prompt',{role:'system',body:'人工已接管：PRIVATE'});f.message('no-marker',{role:'system',meta:{senderUserId:f.a.id},at:2000});f.message('legacy-marker',{role:'system',meta:{senderUserId:f.a.id,operationKind:'renamed',senderName:'PRIVATE'},at:3000});f.message('linked-duplicate',{role:'system',meta:{senderUserId:f.a.id,activityKind:'takeover',activityRecordId:rawOperationId},at:4000});f.message('unknown-kind',{role:'system',meta:{senderUserId:f.a.id,activityKind:'PRIVATE'},at:5000});f.message('malformed',{role:'system',meta:'{not-json'});f.message('bad-human-meta',{meta:'{not-json',at:6000});f.message('bad-delivery',{meta:{delivery:{toString:null}},at:7000});
  const rows=f.activity.list('chat-one',f.b).items;assert.deepEqual(rows.map(r=>r.id),[operation.id,'message:legacy-marker','message:bad-human-meta','message:bad-delivery']);assert.equal(JSON.stringify(rows).includes('PRIVATE'),false);
});

test('automatic assignment is attributed to the system and absent optional source tables do not prevent shared operations',t=>{
  const f=fixture(t);f.db.prepare('INSERT INTO conversation_assignment_log VALUES (?,?,?,?,?,?,?)').run('auto','chat-one',null,f.a.id,null,'auto-assigned',iso(1000));const auto=f.activity.list('chat-one',f.b).items[0];assert.equal(auto.actorName,'系统');assert.ok(auto.detail.includes('客服甲'));
  const minimal=fixture(t,{withSources:false});minimal.activity.record('chat-one',minimal.a,{kind:'recall'});assert.equal(minimal.activity.list('chat-one',minimal.b).items.length,1);
});

test('malformed historical financial and operation data cannot expose raw payloads, states, URLs or invalid identifiers',t=>{
  const f=fixture(t);f.plan('bad-plan',{state:'PRIVATE-RAW-STATE',operation:'PRIVATE-OPERATION',amount:-500});f.db.prepare("UPDATE aftersales_plans SET created_at='PRIVATE-INVALID-TIME' WHERE id='bad-plan'").run();
  f.db.prepare('INSERT INTO conversation_operations VALUES (?,?,?,?,?,?)').run('https://private.example/SECRET','chat-one',f.a.id,'retry','PRIVATE-IMPORTED-DETAIL',iso(1000));f.db.prepare("UPDATE access_users SET display_name='客服 https://private.example/?token=PRIVATE' WHERE id='support-a'").run();const result=f.activity.list('chat-one',f.b),serialized=JSON.stringify(result);assert.equal(serialized.includes('PRIVATE'),false);assert.equal(serialized.includes('https://'),false);assert.equal(serialized.includes('SECRET'),false);const plan=result.items.find(r=>r.kind==='aftersales-prepared');assert.equal(plan.state,'unknown');assert.equal(plan.amountCents,null);assert.equal(plan.createdAt,null);
});

test('the newest 500 entries are returned in stable chronological order and older history is explicitly marked truncated',t=>{
  const f=fixture(t);for(let i=0;i<510;i++)f.message('human-'+i,{at:i,meta:{senderUserId:f.a.id}});for(let i=0;i<520;i++)f.message('ordinary-system-'+i,{role:'system',at:10000+i});const first=f.activity.list('chat-one',f.b),again=f.activity.list('chat-one',f.owner);assert.equal(first.items.length,500);assert.equal(first.truncated,true);assert.equal(first.items[0].id,'message:human-10');assert.equal(first.items.at(-1).id,'message:human-509');assert.deepEqual(first,again);
});
