import test from 'node:test';
import assert from 'node:assert/strict';
import {openStore,readSettings} from '../server/store.mjs';
import {createHumanLearning} from '../server/human-learning.mjs';
import {HUMAN_LEARNING_BEHAVIORS} from '../server/human-learning-model.mjs';

// All rows are synthetic and every extraction is a stub. This suite has no
// network or production database/credential access.
const at='2026-12-03T10:00:00.000Z',aid='learning-preservation-shop',otherAid='learning-preservation-other';
const owner={id:'learning-owner',role:'owner'},staff={id:'learning-staff',role:'support'};
const proposal=(patch={})=>({kind:'clarification',behavior:'retain-known-context',task:'clarify',title:'保留已给条件',intent:'买家改选时保留仍适用的信息',suggestion:'根据买家已说的条件，只补充缺少的信息',...patch});
const snapshots=db=>Object.fromEntries(['settings','knowledge','knowledge_accounts','knowledge_platforms','fixed_replies','training_samples','training_sample_actions','channel_accounts','conversations','conversation_accounts','messages'].map(name=>[name,JSON.stringify(db.prepare('SELECT * FROM '+name+' ORDER BY rowid').all())]));

function fixture(t,{extract,oldSource=false}={}){
  const db=openStore(':memory:',false);let serial=0,time=Date.parse(at),revoked=false;const extracted=[];
  db.exec(`CREATE TABLE access_users(id TEXT PRIMARY KEY,role TEXT NOT NULL,disabled INTEGER NOT NULL);
    CREATE TABLE wechat_outbox(id TEXT PRIMARY KEY,account_id TEXT,conversation_id TEXT,message_id TEXT,open_id TEXT,kind TEXT,payload TEXT,reply_to TEXT,status TEXT,attempts INTEGER,retry_at INTEGER,created_at TEXT);`);
  for(const a of [aid,otherAid])db.prepare('INSERT INTO channel_accounts VALUES (?,?,?,?,?,?,?)').run(a,'wechat',a,'','',at,at);
  for(const a of [owner,staff])db.prepare('INSERT INTO access_users VALUES (?,?,0)').run(a.id,a.role);
  const settings={...readSettings(db),merchantDispatchPolicy:{preserved:'15-to-10'},merchantAccessoryPolicy:{attachedIncluded:true,excludedItems:['项链']},modelProfiles:{'qwen3.7-flash':{enableThinking:false}},unknownFutureSetting:{keep:true}};
  db.prepare('UPDATE settings SET value=? WHERE id=1').run(JSON.stringify(settings));
  db.prepare('INSERT INTO fixed_replies VALUES (?,?,?,?,?,?,?)').run('saved-fixed',JSON.stringify(['店主原文']),'  店主已确认原文\n保留换行。  ','exact',1,at,at);
  db.prepare('INSERT INTO knowledge VALUES (?,?,?,?,?,?,?,?)').run('saved-knowledge',null,'已审核事实','这条审核知识不能被自动学习修改。','店铺政策','approved',at,at);
  function conversation(accountId=aid){const id='learning-chat-'+(++serial);db.prepare('INSERT INTO conversations VALUES (?,?,?,?,?,?,?)').run(id,'合成买家',null,'seat-presale','human',3,at);db.prepare('INSERT INTO conversation_accounts VALUES (?,?)').run(id,accountId);return id;}
  function message(cid,role,body,meta={}){const id='learning-message-'+(++serial);db.prepare('INSERT INTO messages VALUES (?,?,?,?,?,?)').run(id,cid,role,body,JSON.stringify(meta),new Date(time).toISOString());return id;}
  function source({accountId=aid,cid=conversation(accountId),role='human',body='您刚才说的颜色我看到了，尺码想选哪一个呢？',delivery='sent',boxStatus='sent',boxAccountId=accountId,boxConversationId=cid,kind='human',box=true,question='米白那份，号码按刚才说的来'}={}){
    message(cid,'buyer',question);const id=message(cid,role,body,{delivery,senderUserId:staff.id,senderName:'PRIVATE-STAFF-NAME',remote:true});
    if(box)db.prepare('INSERT INTO wechat_outbox VALUES (?,?,?,?,?,?,?,?,?,?,?,?)').run('learning-outbox-'+(++serial),boxAccountId,boxConversationId,id,'PRIVATE-OPEN-ID',kind,JSON.stringify({content:body,deliveredParts:1}),null,boxStatus,0,0,at);
    return {id,cid,accountId};
  }
  const old=oldSource?source():null;
  const learning=createHumanLearning({db,clock:()=>time,isMember:id=>!revoked&&[owner.id,staff.id].includes(id),extract:async input=>{extracted.push(structuredClone(input));return extract?extract(input):{ok:true,proposals:[proposal()],usage:{input:12,output:3}};}});
  t.after(async()=>{await learning.close();db.close();});
  return {db,learning,extracted,source,message,conversation,old,settings,advance:ms=>{time+=ms;},revoke:()=>{revoked=true;},examples:(accountId=aid)=>learning.examples({accountId,question:'米白那份，号码按刚才说的来',task:'clarify'}),entries:()=>learning.list(owner).items};
}

test('automatic learning leaves approved settings, knowledge, fixed wording, original messages and manual conversation modes untouched',async t=>{
  const f=fixture(t);f.source();const before=snapshots(f.db);
  await f.learning.process();await f.learning.process();assert.equal(f.extracted.length,1);
  assert.deepEqual(snapshots(f.db),before);assert.deepEqual(readSettings(f.db),f.settings);
  const entry=f.entries()[0];assert.equal(entry.status,'active');assert.equal(entry.principle,HUMAN_LEARNING_BEHAVIORS['retain-known-context']);
  const advice=f.examples();assert.equal(advice.authoritative,false);assert.equal(advice.advisoryOnly,true);assert.equal(advice.items.length,1);
  assert.equal(advice.items[0].suggestion,undefined);assert.equal(advice.items[0].sources,undefined);assert.equal(advice.items[0].sourceIds,undefined);
});

test('only successful same-shop human deliveries enter learning; pre-install history, local samples, AI, cancelled or foreign outbox rows do not',async t=>{
  const f=fixture(t,{oldSource:true});
  f.source({role:'assistant',kind:'ai'});f.source({delivery:'cancelled',boxStatus:'cancelled'});f.source({box:false});f.source({boxAccountId:otherAid});
  const queued=f.source({delivery:'queued',boxStatus:'queued'});
  await f.learning.process();assert.equal(f.extracted.length,0);assert.equal(f.entries().length,0);
  f.db.prepare("UPDATE messages SET meta=json_set(meta,'$.delivery','sent') WHERE id=?").run(queued.id);
  f.db.prepare("UPDATE wechat_outbox SET status='sent' WHERE message_id=?").run(queued.id);
  await f.learning.process();assert.equal(f.extracted.length,1,'A queued reply must remain eligible after its later successful delivery');assert.equal(f.entries()[0].source.messageId,queued.id);
});

test('fact-bearing proposals remain pending and cannot be activated through an experience review',async t=>{
  const f=fixture(t,{extract:()=>({ok:true,proposals:[proposal({kind:'business-fact',title:'人工提到的发货承诺',intent:'买家询问发货',suggestion:'这款明天发货，赠送围巾。'})]})});
  f.source({body:'这款明天发货，赠送围巾。'});const before=snapshots(f.db);await f.learning.process();
  const entry=f.entries()[0];assert.equal(entry.status,'pending');assert.equal(entry.reviewRequired,true);assert.equal(entry.exampleReply,null);assert.deepEqual(f.examples().items,[]);
  assert.throws(()=>f.learning.review(entry.id,{status:'active'},owner),e=>e.status===409);assert.deepEqual(snapshots(f.db),before);
});

test('learning management rechecks the actual owner and current membership rather than trusting caller roles',async t=>{
  const f=fixture(t);f.source();await f.learning.process();const id=f.entries()[0].id;
  for(const operation of [()=>f.learning.configure({enabled:false},staff),()=>f.learning.review(id,{status:'paused'},{...staff,role:'owner'}),()=>f.learning.remove(id,staff)])assert.throws(operation,e=>e.status===403);
  f.revoke();assert.throws(()=>f.learning.list(owner),e=>e.status===403);assert.throws(()=>f.learning.configure({enabled:false},owner),e=>e.status===403);
});

test('experience retrieval is shop-scoped and immediately stops using changed, recalled, paused, deleted or disabled source material',async t=>{
  const f=fixture(t),source=f.source();await f.learning.process();const entry=f.entries()[0];
  assert.equal(f.examples().items.length,1);assert.deepEqual(f.examples(otherAid).items,[]);
  f.learning.review(entry.id,{status:'paused'},owner);assert.deepEqual(f.examples().items,[]);f.learning.review(entry.id,{status:'active'},owner);
  f.learning.configure({enabled:false},owner);assert.deepEqual(f.examples().items,[]);f.learning.configure({enabled:true},owner);
  f.db.prepare("UPDATE messages SET body='已经修改过的人工回复' WHERE id=?").run(source.id);assert.deepEqual(f.examples().items,[]);
  f.learning.remove(entry.id,owner);assert.deepEqual(f.examples().items,[]);assert.equal(f.entries().length,0);
});

test('pausing the service during extraction invalidates the pending result without applying a business rule',async t=>{
  let release,entered;const gate=new Promise(resolve=>{release=resolve;}),ready=new Promise(resolve=>{entered=resolve;});
  const f=fixture(t,{extract:async()=>{entered();await gate;return {ok:true,proposals:[proposal()]};}});f.source();const before=snapshots(f.db),work=f.learning.process();
  await ready;f.learning.configure({enabled:false},owner);release();await work;assert.equal(f.entries().length,0);assert.deepEqual(snapshots(f.db),before);
});

test('human factual assertions disguised by a conversational ending never become reusable reply wording',async t=>{
  const f=fixture(t);f.source({body:'您放心咱家面料绝不起球呢'});await f.learning.process();
  assert.equal(f.entries()[0].exampleReply,null);assert.ok(f.examples().items.every(entry=>entry.exampleReply===undefined));
});

test('explicitly foreign history cannot enter the extraction context or leak a different shop case',async t=>{
  const f=fixture(t),cid=f.conversation();f.message(cid,'buyer','PRIVATE-FOREIGN-BUYER-CONTEXT',{accountId:otherAid});
  f.source({cid,question:'米白这份，尺码照旧'});await f.learning.process();
  assert.equal(f.extracted.length,1);assert.doesNotMatch(JSON.stringify(f.extracted),/PRIVATE-FOREIGN/);
});

test('a failed learning call remains visible, retains actual usage and respects retry backoff without altering reception',async t=>{
  const f=fixture(t,{extract:()=>({ok:false,usage:{input:19,output:4}})});f.source();const before=snapshots(f.db);
  const first=await f.learning.process();assert.equal(first.sources.retry,1);assert.ok(first.lastError);assert.deepEqual(first.usage,{input:19,output:4});
  await f.learning.process();assert.equal(f.extracted.length,1);assert.deepEqual(snapshots(f.db),before);
});
