import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {openStore,now} from '../server/store.mjs';
import {makePreview} from '../server/assistant.mjs';
import {createApp} from '../server/app.mjs';
import {createAccessControl} from '../server/access.mjs';
import {createTrainingCoach} from '../server/training-coach.mjs';
import {pendingHandoffs} from '../src/handoff-state.mjs';

const screenshot='我昨天按体重拍的XL，已经到货了，挺喜欢的，但是感觉有点大了';
const noFetch=()=>assert.fail('Descriptive fit clarification and required handoff must not call any external service');
const fit=result=>{
  assert.equal(result.action,'clarify');assert.equal(result.clarification.kind,'post-purchase-sizing');
  assert.equal(result.clarification.purchasedSize,'XL');assert.match(result.reply,/XL/);assert.match(result.reply,/哪个位置/);
  assert.doesNotMatch(result.reply,/人工|稍等|推荐.{0,5}L|换成|退款|有货|库存|商品卡片|身高体重/);
  assert.deepEqual(result.sources,[]);assert.equal(result.model,null);
};

test('assistant clarifies arrived fit with or without an already selected product',async t=>{
  const db=openStore(':memory:');t.after(()=>db.close());
  for(const extra of [{},{productId:'sample-cardigan',productMatch:{status:'matched',productId:'sample-cardigan'}}]){
    fit(await makePreview({db,question:screenshot,apiKey:'synthetic-unused-key',fetchImpl:noFetch,...extra}));
  }
  const required=await makePreview({db,question:screenshot,requiredCategory:'manual',fetchImpl:noFetch});
  assert.equal(required.action,'handoff');assert.equal(required.handoffBlocking,true);
  const simple=await makePreview({db,question:'衣服收到了太大了',apiKey:'synthetic-unused-key',fetchImpl:noFetch});
  assert.equal(simple.action,'clarify');assert.equal(simple.clarification.kind,'post-purchase-sizing');assert.match(simple.reply,/哪个位置/);
  assert.equal(simple.clarification.purchasedSize,null);assert.doesNotMatch(simple.reply,/人工|稍等|[SML]/);
});

test('an approved merchant handoff rule still overrides a descriptive fit report',async t=>{
  const db=openStore(':memory:');createAccessControl(db);t.after(()=>db.close());
  db.prepare('INSERT INTO access_users VALUES (?,?,?,?,?,?,?,?)').run('fit-trainer','fit-trainer','合成店主','owner','synthetic-unused-hash',0,now(),now());
  const coach=createTrainingCoach({db,isMember:()=>true,consult:async()=>assert.fail('No training consultation is needed')});
  const rule=coach.createRule({type:'handoff',title:'到货试穿指定人工核实',content:'此关键词由人工核实。',keywords:['已经到货'],status:'approved'},{id:'fit-trainer'});
  const result=await makePreview({db,question:screenshot,apiKey:'synthetic-unused-key',fetchImpl:noFetch});
  assert.equal(result.action,'handoff');assert.equal(result.handoffBlocking,true);assert.equal(result.trainingRuleId,rule.id);
});

test('actual money, exchange, invoice and person operations retain priority beside the arrived fit report',async t=>{
  const db=openStore(':memory:');t.after(()=>db.close());
  for(const [suffix,category]of [['帮我退款','after-sales'],['帮我换成L码','after-sales'],['把钱退给我好吗','after-sales'],['开发票','invoice'],['转人工','manual']]){
    const result=await makePreview({db,question:screenshot+'，'+suffix,apiKey:'synthetic-unused-key',fetchImpl:noFetch});
    assert.equal(result.action,'handoff',suffix);assert.equal(result.handoffCategory,category,suffix);assert.equal(result.handoffBlocking,true,suffix);
    assert.doesNotMatch(result.reply,/已经退款|已换好|同意换|哪个位置|建议.{0,5}L/,suffix);
  }
});

// Real intake and preview endpoints with an in-memory database. No customer,
// model, order, stock, refund or exchange endpoint is reachable in this test.
test('conversation intake keeps explicit human requests pending until human handling and return to AI',async t=>{
  const app=createApp({dbPath:':memory:',apiKey:'',fetchImpl:noFetch});
  app.server.listen(0,'127.0.0.1');await once(app.server,'listening');t.after(()=>app.close());
  const origin='http://127.0.0.1:'+app.server.address().port;
  const call=async(path,method='GET',body)=>{
    const response=await fetch(origin+'/api'+path,{method,headers:{'X-Local-Token':app.token,'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})});
    const value=await response.json();assert.ok(response.ok,JSON.stringify(value));return value;
  };
  app.db.prepare("UPDATE knowledge SET status='draft'").run();app.db.prepare('UPDATE fixed_replies SET enabled=0').run();
  const generic=await call('/conversations','POST',{buyer:'合成简单尺码描述买家',seatId:'seat-presale'});
  const genericMessage=await call('/conversations/'+generic.id+'/messages','POST',{role:'buyer',body:'衣服收到了太大了'});
  assert.equal(genericMessage.waitingReplySent,false,'A descriptive fit report cannot become a required human operation merely because knowledge is empty');
  const genericReply=await call('/conversations/'+generic.id+'/preview','POST',{});
  assert.equal(genericReply.action,'clarify');assert.equal(genericReply.clarification.kind,'post-purchase-sizing');
  const {id:cid}=await call('/conversations','POST',{buyer:'合成到货尺码买家',seatId:'seat-presale'});
  const base='/conversations/'+cid;
  const first=await call(base+'/messages','POST',{role:'buyer',body:screenshot});assert.equal(first.waitingReplySent,false);
  fit(await call(base+'/preview','POST',{}));
  await call(base+'/messages','POST',{role:'buyer',body:'转人工'});
  const pending=await call(base+'/messages','POST',{role:'buyer',body:screenshot});assert.equal(pending.waitingReplySent,true);
  const state=await call('/bootstrap');
  const reminder=pendingHandoffs(state).find(row=>row.id===cid);assert.ok(reminder);assert.equal(reminder.handoffBlocking,true);
  const latest=state.messages.filter(row=>row.conversation_id===cid&&row.role==='assistant').at(-1);
  assert.equal(latest.meta.action,'handoff');assert.equal(latest.meta.handoffBlocking,true);assert.equal(latest.meta.clarification,undefined);
  await call(base+'/takeover','POST',{mode:'human'});await call(base+'/messages','POST',{role:'human',body:'人工已核实尺码问题。'});
  await call(base+'/takeover','POST',{mode:'ai'});
  const returned=await call(base+'/messages','POST',{role:'buyer',body:screenshot});assert.equal(returned.waitingReplySent,false);
  fit(await call(base+'/preview','POST',{}));
  assert.equal(pendingHandoffs(await call('/bootstrap')).some(row=>row.id===cid),false);
});
