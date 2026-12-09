import test from 'node:test';
import assert from 'node:assert/strict';
import {openStore,now} from '../server/store.mjs';
import {makePreview} from '../server/assistant.mjs';
import {importTraining,trainingList,updateTraining} from '../server/training.mjs';

function fixture(t){const db=openStore(':memory:',false);t.after(()=>db.close());return db;}
function knowledge(db,status='approved'){db.prepare('INSERT INTO knowledge VALUES (?,?,?,?,?,?,?,?)').run('return-policy',null,'七天无理由退换政策','未穿洗、吊牌完整、不影响二次销售的商品，支持七天无理由退换。','店铺政策',status,now(),now());}
const response=content=>new Response(JSON.stringify({choices:[{message:{content:JSON.stringify(content)},finish_reason:'stop'}]}));
const night=()=>Date.parse('2026-11-26T15:10:00Z');

test('approved after-sales knowledge can answer at night without a fixed reply or off-hours substitution',async t=>{
  const db=fixture(t);knowledge(db);const reply='未穿洗、吊牌完整且不影响二次销售的商品，支持七天无理由退换。';
  const result=await makePreview({db,question:'有七天无理由退换货吗',clock:night,apiKey:'synthetic',fetchImpl:async(_url,options)=>{const input=JSON.parse(JSON.parse(options.body).messages[1].content);assert.equal(input.knowledge[0].id,'return-policy');return response({action:'answer',answerScope:'knowledge',knowledgeCoverage:'complete',handoffCategory:'after-sales',reply,sourceIds:['return-policy']});}});
  assert.equal(result.action,'answer');assert.equal(result.reply,reply);assert.equal(result.sources[0].id,'return-policy');assert.doesNotMatch(result.reply,/下班/);
});
test('unreviewed, paused and foreign-scope policies cannot answer an after-sales question',async t=>{
  for(const status of ['draft','archived']){const db=fixture(t);knowledge(db,status);const result=await makePreview({db,question:'有七天无理由退换货吗',clock:night,apiKey:'synthetic',fetchImpl:()=>assert.fail('no approved knowledge')});assert.equal(result.action,'handoff');assert.match(result.reply,/人工客服已经下班.*明天早上8点/);}
  const db=fixture(t);knowledge(db);db.prepare('INSERT INTO channel_accounts VALUES (?,?,?,?,?,?,?)').run('other-shop','wechat','其他店','','',now(),now());db.prepare('INSERT INTO knowledge_accounts VALUES (?,?)').run('return-policy','other-shop');
  const result=await makePreview({db,question:'有七天无理由退换货吗',accountId:'current-shop',clock:night,apiKey:'synthetic',fetchImpl:()=>assert.fail('other shop knowledge must not leak')});assert.equal(result.action,'handoff');assert.match(result.reply,/下班/);
});
test('a model cannot replace missing policy with unsupported general advice even when some knowledge exists',async t=>{
  const db=fixture(t);knowledge(db);const result=await makePreview({db,question:'退货运费是谁出的',clock:night,apiKey:'synthetic',fetchImpl:async()=>response({action:'answer',answerScope:'general',knowledgeCoverage:'missing',reply:'运费都由商家承担。',sourceIds:[]})});assert.equal(result.action,'handoff');assert.equal(result.handoffCategory,'after-sales');assert.match(result.reply,/下班/);assert.doesNotMatch(result.reply,/商家承担/);
});
test('fixed policy text stays exact while invoice, explicit human and order execution remain manual',async t=>{
  const db=fixture(t);knowledge(db);db.prepare('INSERT INTO fixed_replies VALUES (?,?,?,?,?,?,?)').run('fixed','["退货政策"]','店主已确认的固定原文','exact',1,now(),now());
  assert.equal((await makePreview({db,question:'退货政策',clock:night})).reply,'店主已确认的固定原文');
  for(const question of ['你们能开发票吗','我要人工客服','帮我退款','把M改成L']){const result=await makePreview({db,question,clock:night,apiKey:'synthetic',fetchImpl:()=>assert.fail('hard request')});assert.equal(result.action,'handoff',question);assert.equal(result.handoffBlocking,true);}
});
test('approved after-sales Q&A training becomes knowledge while invoice samples remain manual',async t=>{
  const db=fixture(t);importTraining(db,{filename:'policy.json',platform:'other',text:JSON.stringify([{question:'有七天无理由退换货吗',answer:'未穿洗且吊牌完整、不影响二次销售，支持七天无理由。'},{question:'可以开发票吗',answer:'错误示例不要自动发送'}])});
  const samples=trainingList(db,new URLSearchParams()).samples;updateTraining(db,samples.map(sample=>({id:sample.id,status:'approved'})));
  const policy=db.prepare("SELECT * FROM training_samples WHERE question LIKE '有七天%'").get();const invoice=db.prepare("SELECT * FROM training_samples WHERE question='可以开发票吗'").get();assert.equal(policy.route,null);assert.ok(policy.knowledge_id);assert.equal(db.prepare('SELECT status FROM knowledge WHERE id=?').get(policy.knowledge_id).status,'approved');assert.equal(invoice.route,'invoice');assert.equal(invoice.knowledge_id,null);
});
