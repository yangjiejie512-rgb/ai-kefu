import test from 'node:test';
import assert from 'node:assert/strict';
import {openStore,now} from '../server/store.mjs';
import {createAccessControl} from '../server/access.mjs';
import {createTrainingCoach} from '../server/training-coach.mjs';

function fixture(t){
  const db=openStore(':memory:');createAccessControl(db);
  for(const [id,role] of [['owner','owner'],['support','support']])db.prepare('INSERT INTO access_users VALUES (?,?,?,?,?,?,?,?)').run(id,id,id,role,'synthetic-unused-hash',0,now(),now());
  for(const id of ['shop-one','shop-two'])db.prepare('INSERT INTO channel_accounts VALUES (?,?,?,?,?,?,?)').run(id,'wechat',id,'','',now(),now());
  for(const id of ['coat-one','coat-two'])db.prepare('INSERT INTO products(id,title,category,sku,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?)').run(id,id,'外套','','active',now(),now());
  let member=true,time=1_800_000_000_000,handler=async()=>({reply:'我已整理，确认后才会生效。',proposals:[]});const calls=[];
  const config={db,consult:async input=>{calls.push(structuredClone(input));return handler(input);},isMember:()=>member,clock:()=>time};
  const api=createTrainingCoach(config),owner={id:'owner'},support={id:'support'};
  const start=(input={})=>api.createSession(input,owner).session;
  const send=(session,content='见到问候自行回答',requestId='message-1')=>api.sendMessage(session.id,{content,requestId},owner);
  t.after(()=>db.close());return {db,api,config,owner,support,calls,start,send,handler:fn=>{handler=fn;},membership:value=>{member=value;},advance:ms=>{time+=ms;}};
}
const guidance=(extra={})=>({type:'guidance',title:'语气自然',content:'先简洁回答，再按买家需求补充。',...extra});
const qa=(extra={})=>({type:'qa',title:'外套洗涤',question:'这件外套怎么洗？',answer:'请按已审核洗涤标签轻柔手洗。',...extra});
function duplicate(fn){let result;assert.throws(fn,error=>{assert.equal(error.status,409);assert.equal(error.code,'DUPLICATE_CONTENT');result=error.details;return true;});return result;}
function statusError(status){return error=>error.status===status;}

test('only active member owners can read and write training data',t=>{
  const f=fixture(t);
  assert.throws(()=>f.api.listSessions(null),statusError(401));
  assert.throws(()=>f.api.createSession({},f.support),statusError(403));
  const session=f.start();assert.equal(f.api.readSession(session.id,f.owner).session.createdBy,'owner');
  f.membership(false);assert.throws(()=>f.api.listRules(f.owner),statusError(403));
  f.membership(true);f.db.prepare('UPDATE access_users SET disabled=1 WHERE id=?').run('owner');
  assert.throws(()=>f.api.readSession(session.id,f.owner),statusError(401));
});

test('sessions persist scope and reject missing or archived scope values',t=>{
  const f=fixture(t),session=f.start({title:'外套接待',accountId:'shop-one',productId:'coat-one'});
  assert.equal(session.accountId,'shop-one');assert.equal(session.productId,'coat-one');assert.equal(session.version,0);
  assert.equal(f.api.listSessions(f.owner).sessions[0].id,session.id);
  for(const input of [{accountId:'missing'},{productId:'missing'},{accountId:false},{productId:42}])assert.throws(()=>f.start(input));
  f.db.prepare("UPDATE products SET status='archived' WHERE id='coat-one'").run();
  assert.throws(()=>f.start({productId:'coat-one'}),statusError(409));
  assert.equal(f.api.readSession(session.id,f.owner).session.id,session.id);
});

test('consult receives only this training history, masked content and applicable approved rules',async t=>{
  const f=fixture(t),session=f.start({accountId:'shop-one',productId:'coat-one'});
  f.api.createRule(guidance({title:'通用语气',status:'approved'}),f.owner);
  f.api.createRule(guidance({title:'本店',content:'本店称呼买家为您',accountId:'shop-one',status:'approved'}),f.owner);
  f.api.createRule(guidance({title:'别店',content:'其他店铺约定',accountId:'shop-two',status:'approved'}),f.owner);
  f.api.createRule(guidance({title:'另一个商品',content:'其他商品约定',productId:'coat-two',status:'approved'}),f.owner);
  f.api.createRule(guidance({title:'尚未确认',content:'未审核内容'}),f.owner);
  await f.send(f.start(),'OTHER-SESSION-PRIVATE');
  await f.send(session,'电话13800138000 邮箱 test@example.com API Key: sk-syntheticsecret00000000 密码：synthetic-password');
  const input=f.calls.at(-1),serialized=JSON.stringify(input);
  assert.deepEqual(input.scope,{accountId:'shop-one',productId:'coat-one'});
  assert.deepEqual(new Set(input.approvedRules.map(r=>r.title)),new Set(['通用语气','本店']));
  for(const secret of ['13800138000','test@example.com','sk-syntheticsecret','synthetic-password','OTHER-SESSION-PRIVATE'])assert.equal(serialized.includes(secret),false);
  assert.equal(input.messages.length,1);assert.equal(input.messages[0].role,'user');
});

test('model proposals stay draft and cannot change the server-bound shop or product',async t=>{
  const f=fixture(t),session=f.start({accountId:'shop-one',productId:'coat-one'});
  f.handler(async()=>({reply:'请检查这些待确认规则。',proposals:[qa({status:'approved',accountId:'shop-two',productId:'coat-two'}),guidance()]}));
  const result=await f.send(session);
  assert.equal(result.messages.length,2);assert.equal(result.rules.length,2);
  for(const rule of result.rules){assert.equal(rule.status,'draft');assert.equal(rule.accountId,'shop-one');assert.equal(rule.productId,'coat-one');assert.equal(rule.knowledgeId,null);}
  assert.equal(f.db.prepare("SELECT count(*) n FROM knowledge WHERE kind='训练问答'").get().n,0);
});

test('request IDs are idempotent and each session serializes in-flight consults',async t=>{
  const f=fixture(t),session=f.start();let finish;
  f.handler(()=>new Promise(resolve=>{finish=resolve;}));const pending=f.send(session);
  await assert.rejects(f.send(session),error=>error.code==='TRAINING_CHAT_BUSY');
  await assert.rejects(f.send(session,'其他内容','message-2'),error=>error.code==='TRAINING_CHAT_BUSY');
  finish({reply:'整理完毕',proposals:[guidance()]});await pending;
  const repeated=await f.send(session);assert.equal(repeated.messages.length,2);assert.equal(repeated.rules.length,1);assert.equal(f.calls.length,1);
  await assert.rejects(f.send(session,'内容已改'),statusError(409));
});

test('provider failure preserves masked user history without enabling rules or leaking raw errors',async t=>{
  const f=fixture(t),session=f.start();f.handler(async()=>{throw new Error('PRIVATE-API-KEY-OR-RAW-PROVIDER-ERROR');});
  const result=await f.send(session);
  assert.equal(result.rules.length,0);assert.equal(result.messages[0].state,'failed');assert.equal(result.messages[1].state,'failed');assert.ok(result.lastError);
  assert.equal(JSON.stringify(result).includes('PRIVATE-'),false);
  await f.send(session);assert.equal(f.calls.length,1);
  assert.equal(f.db.prepare("SELECT count(*) n FROM training_coach_rules WHERE status='approved'").get().n,0);
});

test('malformed model output rolls back all generated rules',async t=>{
  const f=fixture(t),session=f.start();f.handler(async()=>({reply:'已整理',proposals:[guidance(),qa({answer:''})]}));
  const result=await f.send(session);assert.ok(result.lastError);assert.equal(result.rules.length,0);
  assert.equal(result.messages.length,2);assert.equal(result.messages[0].state,'failed');
});

test('revoking membership or disabling the owner during consult blocks returned content and proposals',async t=>{
  for(const revoke of [f=>f.membership(false),f=>f.db.prepare("UPDATE access_users SET disabled=1 WHERE id='owner'").run()]){
    const f=fixture(t),session=f.start();f.handler(async()=>{revoke(f);return {reply:'PRIVATE GENERATED RESPONSE',proposals:[guidance()]};});
    await assert.rejects(f.send(session),error=>[401,403].includes(error.status));
    assert.equal(f.db.prepare('SELECT count(*) n FROM training_coach_rules').get().n,0);
    assert.equal(f.db.prepare("SELECT count(*) n FROM training_coach_messages WHERE role='assistant'").get().n,0);
    assert.equal(f.db.prepare("SELECT state FROM training_coach_messages WHERE role='user'").get().state,'failed');
  }
});

test('an asynchronously changed session scope cannot receive proposals for the previous shop',async t=>{
  const f=fixture(t),session=f.start({accountId:'shop-one'});
  f.handler(async()=>{f.db.prepare('UPDATE training_coach_sessions SET account_id=? WHERE id=?').run('shop-two',session.id);return {reply:'不能应用到其他店',proposals:[guidance()]};});
  await assert.rejects(f.send(session),error=>error.code==='TRAINING_SCOPE_CHANGED');
  assert.equal(f.db.prepare('SELECT count(*) n FROM training_coach_rules').get().n,0);
});

test('QA approval, pause and type change keep the knowledge row and scope transactionally aligned',t=>{
  const f=fixture(t);let rule=f.api.createRule(qa({accountId:'shop-one',productId:'coat-one'}),f.owner);
  rule=f.api.saveRule(rule.id,{expectedVersion:1,status:'approved'},f.owner);assert.ok(rule.knowledgeId);
  const knowledgeId=rule.knowledgeId,k=f.db.prepare('SELECT * FROM knowledge WHERE id=?').get(knowledgeId);
  assert.equal(k.status,'approved');assert.equal(k.product_id,'coat-one');assert.match(k.body,/怎么洗/);assert.match(k.body,/轻柔手洗/);
  assert.equal(f.db.prepare('SELECT account_id FROM knowledge_accounts WHERE knowledge_id=?').get(knowledgeId).account_id,'shop-one');
  rule=f.api.saveRule(rule.id,{expectedVersion:2,status:'paused'},f.owner);assert.equal(f.db.prepare('SELECT status FROM knowledge WHERE id=?').get(knowledgeId).status,'draft');
  rule=f.api.saveRule(rule.id,{expectedVersion:3,status:'approved',accountId:null,productId:null},f.owner);
  assert.equal(rule.accountId,null);assert.equal(rule.productId,null);assert.equal(f.db.prepare('SELECT 1 FROM knowledge_accounts WHERE knowledge_id=?').get(knowledgeId),undefined);
  rule=f.api.saveRule(rule.id,{expectedVersion:4,type:'guidance',title:'回复约定',content:'不承诺未核实的信息'},f.owner);
  assert.equal(rule.knowledgeId,null);assert.equal(f.db.prepare('SELECT status FROM knowledge WHERE id=?').get(knowledgeId).status,'draft');
});

test('approval requires a current version and explicit literal handoff keywords',t=>{
  const f=fixture(t),rule=f.api.createRule({type:'handoff',title:'材质过敏',content:'明确过敏反馈转人工'},f.owner);
  assert.throws(()=>f.api.saveRule(rule.id,{status:'approved'},f.owner),error=>error.code==='TRAINING_RULE_CONFLICT');
  assert.throws(()=>f.api.saveRule(rule.id,{expectedVersion:1,status:'approved'},f.owner),statusError(400));
  const saved=f.api.saveRule(rule.id,{expectedVersion:1,status:'approved',keywords:['过敏',' 过敏 ','红疹']},f.owner);
  assert.deepEqual(saved.keywords,['过敏','红疹']);assert.equal(saved.knowledgeId,null);
  assert.throws(()=>f.api.saveRule(rule.id,{expectedVersion:1,status:'paused'},f.owner),error=>error.code==='TRAINING_RULE_CONFLICT');
  assert.equal(f.api.listRules(f.owner,{status:'approved'}).rules.length,1);
});

test('duplicate confirmation is signed, bound to exact contents, expiring and includes existing knowledge',t=>{
  const f=fixture(t);f.api.createRule(guidance(),f.owner);
  const details=duplicate(()=>f.api.createRule(guidance(),f.owner));assert.equal(details.duplicateCount,1);assert.ok(details.confirmationToken);
  duplicate(()=>f.api.createRule(guidance({duplicationConfirmation:true}),f.owner));
  duplicate(()=>f.api.createRule(guidance({content:'改动后的内容',duplicationConfirmation:details.confirmationToken}),f.owner));
  f.advance(600_001);duplicate(()=>f.api.createRule(guidance({duplicationConfirmation:details.confirmationToken}),f.owner));
  const fresh=duplicate(()=>f.api.createRule(guidance(),f.owner));
  assert.ok(f.api.createRule(guidance({duplicationConfirmation:fresh.confirmationToken}),f.owner).id);
  f.db.prepare('INSERT INTO knowledge VALUES (?,?,?,?,?,?,?,?)').run('existing-qa',null,'外套洗涤','请按已审核洗涤标签轻柔手洗。','店主资料','approved',now(),now());
  const qaDetails=duplicate(()=>f.api.createRule(qa({status:'approved'}),f.owner));assert.ok(qaDetails.duplicates.some(d=>d.id==='existing-qa'));
  const saved=f.api.createRule(qa({status:'approved',duplicationConfirmation:qaDetails.confirmationToken}),f.owner);assert.ok(saved.knowledgeId);
});

test('a duplicate token is invalidated when an existing duplicate changes',t=>{
  const f=fixture(t),first=f.api.createRule(guidance(),f.owner),details=duplicate(()=>f.api.createRule(guidance(),f.owner));
  f.api.saveRule(first.id,{expectedVersion:1,status:'paused'},f.owner);
  duplicate(()=>f.api.createRule(guidance({duplicationConfirmation:details.confirmationToken}),f.owner));
});

test('chat context is capped at 24 messages while persisted history remains visible',async t=>{
  const f=fixture(t),session=f.start();for(let index=0;index<15;index++)await f.send(session,'训练第'+index+'条','message-'+index);
  assert.equal(f.calls.at(-1).messages.length,24);assert.equal(f.calls.at(-1).messages.at(-1).content,'训练第14条');
  const result=f.api.readSession(session.id,f.owner);assert.equal(result.messages.length,30);assert.equal(result.messageCount,30);assert.equal(result.contextWindow,24);assert.equal(result.historyTruncated,false);
  await assert.rejects(f.send(session,'长'.repeat(6001),'too-long'),statusError(400));
});

test('mandatory handoff QA is labelled and training never mutates buyer conversations or settings',async t=>{
  const f=fixture(t),before=f.db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().filter(r=>['messages','conversations','settings','fixed_replies'].includes(r.name)).map(r=>[r.name,f.db.prepare('SELECT count(*) n FROM '+r.name).get().n]);
  const rule=f.api.createRule(qa({question:'我要开发票',answer:'请稍等，人工客服核实。',status:'approved'}),f.owner);
  assert.equal(rule.mandatoryHandoffCategory,'invoice');await f.send(f.start());
  for(const [name,count] of before)assert.equal(f.db.prepare('SELECT count(*) n FROM '+name).get().n,count);
});

test('initializing after an interrupted request keeps it failed and permits a new request',async t=>{
  const f=fixture(t),session=f.start();f.db.prepare('INSERT INTO training_coach_messages VALUES (?,?,?,?,?,?,?,?)').run('interrupted',session.id,'user','旧训练消息','pending','old-request','{}',now());
  const recovered=createTrainingCoach(f.config);assert.equal(recovered.readSession(session.id,f.owner).messages[0].state,'failed');
  const result=await recovered.sendMessage(session.id,{content:'新的训练消息',requestId:'new-request'},f.owner);assert.equal(result.messages.at(-1).state,'completed');
});
