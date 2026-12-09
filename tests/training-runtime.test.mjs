import test from 'node:test';
import assert from 'node:assert/strict';
import {openStore,now,readSettings} from '../server/store.mjs';
import {createAccessControl} from '../server/access.mjs';
import {createTrainingCoach} from '../server/training-coach.mjs';
import {approvedTrainingRules,matchTrainingHandoff,trainingGuidance} from '../server/training-runtime.mjs';
import {makePreview} from '../server/assistant.mjs';

function fixture(t){
  const db=openStore(':memory:');createAccessControl(db);t.after(()=>db.close());
  db.prepare('INSERT INTO access_users VALUES (?,?,?,?,?,?,?,?)').run('trainer','trainer','店主','owner','synthetic-unused-hash',0,now(),now());
  for(const aid of ['shop-a','shop-b'])db.prepare('INSERT INTO channel_accounts VALUES (?,?,?,?,?,?,?)').run(aid,'wechat',aid,'','',now(),now());
  const coach=createTrainingCoach({db,isMember:()=>true,consult:async()=>({reply:'请确认后启用。',proposals:[]})}),actor={id:'trainer'};
  const add=input=>coach.createRule(input,actor),preview=(question,extra={})=>makePreview({db,question,...extra});
  const qa=(extra={})=>add({type:'qa',title:'收纳说明',question:'这件衣服如何收纳？',answer:'请平铺折叠保存在干燥处。',status:'approved',...extra});
  return {db,coach,actor,add,preview,qa};
}

test('approved training QA answers locally, survives model changes, and respects linked pause',async t=>{
  const f=fixture(t),rule=f.qa();
  const first=await f.preview('这件衣服如何收纳？');assert.equal(first.mode,'training-qa');assert.equal(first.reply,rule.answer);
  const settings={...readSettings(f.db),model:'kimi-k3',provider:'kimi'};f.db.prepare('UPDATE settings SET value=? WHERE id=1').run(JSON.stringify(settings));
  assert.equal((await f.preview('这件衣服如何收纳？')).reply,rule.answer);
  f.coach.saveRule(rule.id,{expectedVersion:rule.version,status:'paused'},f.actor);
  assert.notEqual((await f.preview('这件衣服如何收纳？')).mode,'training-qa');
  const enabled=f.coach.saveRule(rule.id,{expectedVersion:rule.version+1,status:'approved'},f.actor);
  f.db.prepare("UPDATE knowledge SET status='draft' WHERE id=?").run(enabled.knowledgeId);
  assert.equal(approvedTrainingRules(f.db).length,0);
});

test('draft, account-specific, product-specific and archived rules cannot escape their scope',async t=>{
  const f=fixture(t);f.qa({accountId:'shop-a',productId:'sample-cardigan'});
  f.add({type:'guidance',title:'待确认',content:'草案不应发送给买家。'});
  for(const scope of [{},{accountId:'shop-b',productId:'sample-cardigan'},{accountId:'shop-a'},{accountId:'shop-a',productId:'sample-jeans'}])assert.equal(approvedTrainingRules(f.db,scope).length,0);
  assert.equal(approvedTrainingRules(f.db,{accountId:'shop-a',productId:'sample-cardigan'}).length,1);
  f.db.prepare("UPDATE products SET status='archived' WHERE id='sample-cardigan'").run();
  assert.equal(approvedTrainingRules(f.db,{accountId:'shop-a',productId:'sample-cardigan'}).length,0);
});

test('custom human rules combine unanswered buyer fragments but stop at handled-topic boundaries',async t=>{
  const f=fixture(t),rule=f.add({type:'handoff',title:'批发定制人工核实',content:'批发定制先转人工。',keywords:['批发定制'],status:'approved'}),rules=approvedTrainingRules(f.db);
  assert.equal(matchTrainingHandoff(rules,'定制',[{role:'buyer',body:'我要批发'}]).id,rule.id);
  assert.equal(matchTrainingHandoff(rules,'定制',[{role:'buyer',body:'我要批发'},{role:'assistant',body:'您需要哪款？',meta:{action:'clarify'}}]).id,rule.id);
  for(const role of ['assistant','human','system'])assert.equal(matchTrainingHandoff(rules,'你好',[{role:'buyer',body:'批发定制'},{role,body:'已处理'}]),null);
  const result=await f.preview('想做批发定制');assert.equal(result.action,'handoff');assert.equal(result.handoffBlocking,true);assert.equal(result.trainingRuleId,rule.id);
  f.coach.saveRule(rule.id,{expectedVersion:rule.version,status:'paused'},f.actor);assert.notEqual((await f.preview('想做批发定制')).mode,'training-rule');
});

test('mandatory invoice, actual order changes and explicit human requests still outrank training QA',async t=>{
  const f=fixture(t);
  for(const question of ['我要开发票','我要转人工','我刚下单，请把M码改成L码']){
    // Simulate old/corrupt imported data to verify the runtime boundary independently.
    const rule=f.qa({question:'合法问法'+question,title:'边界'+question});
    f.db.prepare('UPDATE training_coach_rules SET question=? WHERE id=?').run(question,rule.id);
    const result=await f.preview(question);assert.equal(result.action,'handoff');assert.notEqual(result.mode,'training-qa');
  }
});

test('fixed replies retain priority; conflicting approved training answers hand off',async t=>{
  const f=fixture(t),qa=f.qa();
  f.db.prepare('INSERT INTO fixed_replies VALUES (?,?,?,?,?,?,?)').run('training-priority',JSON.stringify([qa.question]),'店主优先固定回答。','exact',1,now(),now());
  assert.equal((await f.preview(qa.question)).reply,'店主优先固定回答。');
  f.db.prepare('DELETE FROM fixed_replies WHERE id=?').run('training-priority');
  const different=f.qa({title:'第二条收纳说明',question:'另一个收纳问法',answer:'放在柜子上层。'});
  f.db.prepare('UPDATE training_coach_rules SET question=? WHERE id=?').run(qa.question,different.id);
  assert.equal((await f.preview(qa.question)).action,'handoff');
});

test('only approved in-scope guidance reaches model prompts and never becomes factual evidence',async t=>{
  const f=fixture(t),qa=f.qa();f.add({type:'guidance',title:'本店表达',content:'不要称呼亲，称呼您。',accountId:'shop-a',status:'approved'});
  f.add({type:'guidance',title:'其他店',content:'别店保密约定',accountId:'shop-b',status:'approved'});
  f.add({type:'guidance',title:'草案',content:'待确认保密约定'});
  let request;
  const result=await f.preview('请再讲讲这件衣服的收纳方式',{accountId:'shop-a',apiKey:'synthetic-test-key',fetchImpl:async(url,options)=>{
    request=JSON.parse(options.body);return new Response(JSON.stringify({choices:[{message:{content:JSON.stringify({action:'answer',answerScope:'knowledge',knowledgeCoverage:'complete',reply:qa.answer,sourceIds:[qa.knowledgeId]})}}]}));
  }});
  assert.equal(result.action,'answer');const input=JSON.parse(request.messages[1].content);
  assert.deepEqual(input.approvedTrainingGuidance.rules.map(r=>r.title),['本店表达']);assert.equal(input.approvedTrainingGuidance.complete,true);
  assert.ok(input.knowledge.every(k=>k.id!==input.approvedTrainingGuidance.rules[0].id));
  assert.doesNotMatch(JSON.stringify(request),/别店保密约定|待确认保密约定/);
  assert.equal(trainingGuidance(Array.from({length:5},(_,id)=>({id,type:'guidance',content:'字'.repeat(4000)}))).complete,false);
});
