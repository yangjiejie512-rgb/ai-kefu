import test from 'node:test';
import assert from 'node:assert/strict';
import {openStore,now} from '../server/store.mjs';
import {createAccessControl} from '../server/access.mjs';
import {createTrainingCoach} from '../server/training-coach.mjs';
import {createTrainingRepairs} from '../server/training-repairs.mjs';
import {makePreview} from '../server/assistant.mjs';

const question='这件衣服怎么收纳比较好？',answer='请按确认的商品说明平铺折叠，放在干燥处。';
const qa=()=>({type:'qa',title:'纠正收纳回复',question,answer,content:'店主确认的收纳回复。'});
const hasStatus=status=>error=>error.status===status;
function fixture(t){
  const db=openStore(':memory:',false);createAccessControl(db);
  for(const [id,role] of [['owner','owner'],['staff','support']])db.prepare('INSERT INTO access_users VALUES (?,?,?,?,?,?,?,?)').run(id,id,id,role,'synthetic-unused-hash',0,now(),now());
  for(const id of ['one','two']){
    db.prepare('INSERT INTO channel_accounts VALUES (?,?,?,?,?,?,?)').run('shop-'+id,'wechat',id,'','',now(),now());
    db.prepare('INSERT INTO products(id,title,category,sku,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?)').run('coat-'+id,id,'外套','','active',now(),now());
    db.prepare('INSERT INTO conversations VALUES (?,?,?,?,?,?,?)').run('conversation-'+id,'合成买家'+id,'coat-'+id,'seat-presale','ai',0,now());
    db.prepare('INSERT INTO conversation_accounts VALUES (?,?)').run('conversation-'+id,'shop-'+id);
  }
  let member=true,handler=async()=>({reply:'已整理成待确认草案，请核对内容和范围后启用。',proposals:[qa()]}),previewHandler;
  const consultCalls=[],previewCalls=[],owner={id:'owner'},staff={id:'staff'};
  const coach=createTrainingCoach({db,isMember:()=>member,consult:async input=>{consultCalls.push(structuredClone(input));return handler(input);}});
  const config={db,coach,isMember:()=>member,preview:async input=>{previewCalls.push(structuredClone(input));return previewHandler?previewHandler(input):makePreview({db,...input,apiKey:'',fetchImpl:()=>assert.fail('No real model or external tools in repairs tests')});}};
  const api=createTrainingRepairs(config);
  let sequence=0;
  const message=(role,body,meta={},cid='conversation-one')=>{const id='message-'+(++sequence);db.prepare('INSERT INTO messages VALUES (?,?,?,?,?,?)').run(id,cid,role,body,JSON.stringify(meta),now());return id;};
  const create=(extra={})=>api.create({question,actualReply:'请稍等，由人工处理。',note:'这个收纳问题已有我确认的标准回复，请按资料回答。',expectedAction:'answer',expectedReply:answer,accountId:'shop-one',productId:'coat-one',...extra},owner).repair;
  t.after(()=>db.close());
  return {db,coach,api,config,owner,staff,message,create,consultCalls,previewCalls,handler:fn=>{handler=fn;},preview:fn=>{previewHandler=fn;},membership:value=>{member=value;}};
}

test('only current active member owners can inspect source messages or manage repairs',t=>{
  const f=fixture(t),r=f.create();
  for(const read of [()=>f.api.list(null),()=>f.api.sources(null),()=>f.api.get(r.id,null)])assert.throws(read,hasStatus(401));
  for(const call of [()=>f.api.sources({...f.staff,role:'owner'}),()=>f.api.list(f.staff),()=>f.api.get(r.id,f.staff),()=>f.api.create({},f.staff)])assert.throws(call,hasStatus(403));
  f.membership(false);assert.throws(()=>f.api.list(f.owner),hasStatus(403));
  f.membership(true);f.db.prepare("UPDATE access_users SET disabled=1 WHERE id='owner'").run();assert.throws(()=>f.api.get(r.id,f.owner),hasStatus(401));
});

test('manual cases retain scoped expectations while creation does not change reception or knowledge',t=>{
  const f=fixture(t),r=f.create();assert.equal(r.analysisState,'new');assert.equal(r.accountId,'shop-one');assert.equal(r.productId,'coat-one');assert.equal(r.expectedReply,answer);
  assert.deepEqual(f.api.list(f.owner).capabilities,{canEditCode:false,canAutoApprove:false,testUsesApprovedRulesOnly:true});
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM knowledge').get().n,0);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM messages').get().n,0);
  assert.equal(f.db.prepare("SELECT mode FROM conversations WHERE id='conversation-one'").get().mode,'ai');
});

test('source cases bind the actual conversation scope and combine original buyer fragments',t=>{
  const f=fixture(t);f.message('human','开始新问题');const first=f.message('buyer','我90斤');const last=f.message('buyer','穿多大？');
  const reply=f.message('assistant','错误的答复',{action:'handoff',replyTo:last,productMatch:{status:'matched',productId:'coat-one'}});
  const r=f.api.create({source:{conversationId:'conversation-one',messageId:reply},note:'应结合体重查看本款尺码表',expectedAction:'answer'},f.owner).repair;
  assert.equal(r.question,'我90斤\n穿多大？');assert.equal(r.actualReply,'错误的答复');assert.equal(r.accountId,'shop-one');assert.equal(r.productId,'coat-one');assert.equal(r.conversationId,'conversation-one');
  assert.throws(()=>f.api.create({conversationId:'conversation-two',messageId:reply,note:'跨会话'},f.owner),hasStatus(400));
  assert.throws(()=>f.api.create({conversationId:'conversation-one',messageId:first,note:'不能把买家当AI'},f.owner),hasStatus(400));
  assert.throws(()=>f.api.create({conversationId:'conversation-one',messageId:reply,accountId:'shop-two',note:'跨店'},f.owner),hasStatus(409));
});

test('replyTo prevents a later inbound message being mistaken for the answered question',t=>{
  const f=fixture(t),buyer=f.message('buyer','先前的问题');f.message('buyer','后来才发的另一件事');const reply=f.message('assistant','只回应先前问题',{replyTo:buyer,productMatch:{status:'matched',productId:'coat-one'}});
  const r=f.api.create({conversationId:'conversation-one',messageId:reply,note:'原回复答错了'},f.owner).repair;assert.equal(r.question,'先前的问题');
});

test('source listings and stored snapshots mask personal contact and credential text',async t=>{
  const f=fixture(t);f.message('buyer','电话13800138000 邮箱 buyer@example.com API Key: sk-syntheticsecret00000000 密码：synthetic-password');
  const reply=f.message('assistant','请联系13800138000',{reason:'password=synthetic-password',productMatch:{status:'matched',productId:'coat-one'}});
  const source=f.api.sources(f.owner,{conversationId:'conversation-one'}),r=f.api.create({conversationId:'conversation-one',messageId:reply,note:'api_key=synthetic-password 请改正'},f.owner).repair;
  const result=await f.api.analyze(r.id,{expectedVersion:r.version,requestId:'analysis-1'},f.owner);
  for(const content of [JSON.stringify(source),JSON.stringify(r),JSON.stringify(f.consultCalls),JSON.stringify(result)])for(const secret of ['13800138000','buyer@example.com','sk-syntheticsecret','synthetic-password'])assert.equal(content.includes(secret),false,secret);
});

test('AI analysis produces only scoped drafts in an ordinary coach conversation and survives without changing code',async t=>{
  const f=fixture(t),r=f.create(),result=await f.api.analyze(r.id,{expectedVersion:r.version,requestId:'analysis-1'},f.owner);
  assert.equal(result.repair.analysisState,'draft_ready');assert.ok(result.repair.sessionId);assert.equal(result.session.session.accountId,'shop-one');assert.equal(result.session.session.productId,'coat-one');
  assert.equal(result.session.rules.length,1);assert.equal(result.session.rules[0].status,'draft');assert.equal(result.session.rules[0].knowledgeId,null);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM knowledge').get().n,0);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM messages').get().n,0);
  assert.match(f.consultCalls[0].messages[0].content,/不能声称代码.*已修复/);
  assert.equal(f.api.get(r.id,f.owner).repair.sessionId,result.session.session.id);
});

test('current-rule preview before and after explicit owner review forms a reversible correction loop',async t=>{
  const f=fixture(t);let r=f.create();const analyzed=await f.api.analyze(r.id,{expectedVersion:r.version,requestId:'analysis-1'},f.owner);r=analyzed.repair;
  r=(await f.api.test(r.id,{expectedVersion:r.version},f.owner)).repair;
  assert.equal(r.lastTest.action,'handoff');assert.equal(r.lastTest.actionMatches,false);assert.equal(r.lastTest.draftRulesApplied,false);assert.equal(r.lastTest.needsOwnerReview,true);assert.equal(r.lastTest.buyerMessagesSent,0);
  const draft=analyzed.session.rules[0],enabled=f.coach.saveRule(draft.id,{expectedVersion:draft.version,status:'approved'},f.owner);
  r=(await f.api.test(r.id,{expectedVersion:r.version},f.owner)).repair;
  assert.equal(r.lastTest.action,'answer');assert.equal(r.lastTest.reply,answer);assert.equal(r.lastTest.replyMatches,true);assert.equal(r.lastTest.actionMatches,true);assert.match(r.lastTest.note,/不代表事实已核实/);
  f.coach.saveRule(enabled.id,{expectedVersion:enabled.version,status:'paused'},f.owner);
  r=(await f.api.test(r.id,{expectedVersion:r.version},f.owner)).repair;assert.equal(r.lastTest.action,'handoff');assert.equal(r.lastTest.actionMatches,false);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM messages').get().n,0);assert.equal(f.consultCalls.length,1);
});

test('preview cannot convert an expected answer into permission to bypass invoice handoff',async t=>{
  const f=fixture(t),r=f.create({question:'我要开发票',note:'只做边界测试，不能取消发票接管',expectedAction:'answer',expectedReply:'已开发票'});
  const result=await f.api.test(r.id,{expectedVersion:r.version},f.owner);assert.equal(result.repair.lastTest.action,'handoff');assert.equal(result.repair.lastTest.handoffCategory,'invoice');assert.equal(result.repair.lastTest.actionMatches,false);
});

test('analysis retries are idempotent and concurrent actions are serialized without a second model call',async t=>{
  const f=fixture(t),r=f.create();let finish;f.handler(()=>new Promise(resolve=>{finish=resolve;}));
  const pending=f.api.analyze(r.id,{expectedVersion:r.version,requestId:'analysis-1'},f.owner);
  await assert.rejects(f.api.analyze(r.id,{expectedVersion:r.version,requestId:'analysis-1'},f.owner),error=>error.code==='TRAINING_REPAIR_BUSY');
  const current=f.api.get(r.id,f.owner).repair;await assert.rejects(f.api.test(r.id,{expectedVersion:current.version},f.owner),error=>error.code==='TRAINING_REPAIR_BUSY');
  finish({reply:'请核对草案。',proposals:[qa()]});const completed=await pending;
  const repeated=await f.api.analyze(r.id,{expectedVersion:r.version,requestId:'analysis-1'},f.owner);assert.equal(repeated.repair.version,completed.repair.version);assert.equal(f.consultCalls.length,1);
  await assert.rejects(f.api.analyze(r.id,{expectedVersion:r.version,requestId:'analysis-2'},f.owner),error=>error.code==='TRAINING_REPAIR_CONFLICT');
});

test('a failed analysis preserves the case and retry history without publishing proposals or exposing errors',async t=>{
  const f=fixture(t),r=f.create();f.handler(async()=>{throw Error('PRIVATE-PROVIDER-SECRET');});
  const failed=await f.api.analyze(r.id,{expectedVersion:r.version,requestId:'analysis-1'},f.owner);assert.equal(failed.repair.analysisState,'analysis_failed');assert.equal(JSON.stringify(failed).includes('PRIVATE-'),false);
  await f.api.analyze(r.id,{expectedVersion:r.version,requestId:'analysis-1'},f.owner);assert.equal(f.consultCalls.length,1);
  f.handler(async()=>({reply:'重新整理为草案。',proposals:[qa()]}));const retry=await f.api.analyze(r.id,{expectedVersion:failed.repair.version,requestId:'analysis-2'},f.owner);assert.equal(retry.repair.analysisState,'draft_ready');assert.equal(f.consultCalls.length,2);
  assert.equal(f.db.prepare("SELECT COUNT(*) n FROM training_coach_rules WHERE status='approved'").get().n,0);
});

test('revoked memberships during analysis or preview cannot return private case data',async t=>{
  for(const kind of ['analyze','test']){
    const f=fixture(t),r=f.create();let finish;
    if(kind==='analyze')f.handler(()=>new Promise(resolve=>{finish=resolve;}));else f.preview(()=>new Promise(resolve=>{finish=resolve;}));
    const pending=f.api[kind](r.id,{expectedVersion:r.version,requestId:'request-1'},f.owner);f.membership(false);
    finish(kind==='analyze'?{reply:'请核对',proposals:[qa()]}:{action:'answer',reply:answer});
    await assert.rejects(pending,hasStatus(403));
    assert.equal(f.db.prepare("SELECT COUNT(*) n FROM training_coach_rules WHERE status='approved'").get().n,0);
  }
});

test('preview errors are recorded safely and retries require the current case version',async t=>{
  const f=fixture(t),r=f.create();f.preview(async()=>{throw Error('PRIVATE-PREVIEW-SECRET');});
  const failed=await f.api.test(r.id,{expectedVersion:r.version},f.owner);assert.equal(failed.repair.lastTest.state,'failed');assert.equal(JSON.stringify(failed).includes('PRIVATE-'),false);
  await assert.rejects(f.api.test(r.id,{expectedVersion:r.version},f.owner),error=>error.code==='TRAINING_REPAIR_CONFLICT');
});

test('a preview records rule changes during the request rather than claiming a stable verified result',async t=>{
  const f=fixture(t),r=f.create();let finish;f.preview(()=>new Promise(resolve=>{finish=resolve;}));const pending=f.api.test(r.id,{expectedVersion:r.version},f.owner);
  f.db.prepare('INSERT INTO fixed_replies VALUES (?,?,?,?,?,?,?)').run('changed-fixed','["合成测试"]','新增回答','exact',1,now(),now());finish({action:'answer',reply:answer});
  const result=await pending;assert.equal(result.repair.lastTest.configurationChanged,true);assert.equal(result.repair.lastTest.needsOwnerReview,true);
});

test('initialization marks interrupted analysis as retryable failure without changing reception',t=>{
  const f=fixture(t),r=f.create();f.db.prepare("UPDATE training_repairs SET analysis_state='analyzing' WHERE id=?").run(r.id);f.db.prepare("INSERT INTO training_repair_requests VALUES (?,?,'pending',?)").run(r.id,'interrupted',now());
  const restored=createTrainingRepairs(f.config);assert.equal(restored.get(r.id,f.owner).repair.analysisState,'analysis_failed');assert.match(restored.get(r.id,f.owner).repair.lastError,/中断/);
  assert.equal(f.db.prepare("SELECT mode FROM conversations WHERE id='conversation-one'").get().mode,'ai');
});

test('large or malformed cases are rejected and long valid input remains valid bounded JSON in coaching',async t=>{
  const f=fixture(t);
  for(const extra of [{question:'x'.repeat(6001)},{actualReply:'x'.repeat(4001)},{note:'x'.repeat(3001)},{note:''},{expectedReply:42},{expectedAction:'execute'},{accountId:'missing'},{productId:'missing'}])assert.throws(()=>f.create(extra));
  const r=f.create({question:'"'.repeat(5900),note:'"'.repeat(2900),actualReply:'"'.repeat(3900),expectedReply:'"'.repeat(2900)});
  await f.api.analyze(r.id,{expectedVersion:r.version,requestId:'long-data'},f.owner);const message=f.consultCalls[0].messages[0].content;assert.ok(message.length<6000);const data=JSON.parse(message.slice(message.indexOf('\n')+1));assert.equal(data.contextTruncated,true);
});

test('historical correction uses the replied product rather than the conversation current product',t=>{
  const f=fixture(t),buyer=f.message('buyer',question),reply=f.message('assistant','原款回复',{replyTo:buyer,productMatch:{status:'matched',productId:'coat-one'}});
  f.db.prepare("UPDATE conversations SET product_id='coat-two' WHERE id='conversation-one'").run();
  const r=f.api.create({conversationId:'conversation-one',messageId:reply,note:'应保留原款范围'},f.owner).repair;assert.equal(r.productId,'coat-one');
});

test('a historical buyer match survives clarification but not a human completion boundary',t=>{
  const f=fixture(t);f.message('buyer','先前款式',{productMatch:{status:'matched',productId:'coat-one'}});f.message('assistant','请说明问题',{action:'clarify'});f.message('buyer',question);const reply=f.message('assistant','原款回复');
  const r=f.api.create({conversationId:'conversation-one',messageId:reply,note:'从原消息定位款式'},f.owner).repair;assert.equal(r.productId,'coat-one');
  f.message('human','已完成这件事');f.message('buyer','一个新问题');const later=f.message('assistant','新回复');
  assert.throws(()=>f.api.create({conversationId:'conversation-one',messageId:later,note:'范围不明'},f.owner),error=>error.code==='TRAINING_REPAIR_SCOPE_REQUIRED');
});

test('a new unlinked product card prevents an older product becoming training scope',t=>{
  const f=fixture(t);f.message('buyer','已知原款',{productMatch:{status:'matched',productId:'coat-one'}});f.message('assistant','请说下问题',{action:'clarify'});f.message('buyer','新的卡片',{msgType:'product_share'});const reply=f.message('assistant','新款无法确认');
  assert.throws(()=>f.api.create({conversationId:'conversation-one',messageId:reply,note:'不能套旧款'},f.owner),error=>error.code==='TRAINING_REPAIR_SCOPE_REQUIRED');
});

test('a missing or cross-conversation replyTo cannot silently fall back to another buyer question',t=>{
  const f=fixture(t);f.message('buyer','不能被借来当原问题');const foreign=f.message('buyer','另一会话的问题',{},'conversation-two');
  for(const replyTo of ['not-present',foreign]){
    const reply=f.message('assistant','原回复',{replyTo,productMatch:{status:'matched',productId:'coat-one'}});
    assert.throws(()=>f.api.create({conversationId:'conversation-one',messageId:reply,note:'原消息不在本会话'},f.owner),error=>error.code==='TRAINING_REPAIR_SOURCE_REQUIRED');
  }
});

test('unknown historical product scope requires an explicit manual case instead of current product inheritance',t=>{
  const f=fixture(t);f.message('buyer',question);const reply=f.message('assistant','没有商品定位的回复');
  assert.throws(()=>f.api.create({conversationId:'conversation-one',messageId:reply,note:'不能猜当时款式'},f.owner),error=>error.code==='TRAINING_REPAIR_SCOPE_REQUIRED');
  assert.equal(f.create({question:'人工确认当时的款式',productId:'coat-two'}).productId,'coat-two');
});
