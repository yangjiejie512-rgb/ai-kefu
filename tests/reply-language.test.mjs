import test from 'node:test';import assert from 'node:assert/strict';
import {openStore} from '../server/store.mjs';import {makePreview} from '../server/assistant.mjs';
import {replyLanguage,socialReply} from '../shared/reply-language.mjs';
import {requiredHandoffCategory} from '../shared/reception-policy.mjs';
test('greetings and AI identity answer without product knowledge or paid model calls',async t=>{
  const db=openStore(':memory:');t.after(()=>db.close());
  for(const question of ['你好','在吗？','你是谁','你是AI还是人工呢','Hello!','Are you there?','こんにちは','안녕하세요','Hola']){
    const result=await makePreview({db,question,apiKey:'test',fetchImpl:()=>assert.fail('greetings need no model')});assert.notEqual(result.action,'handoff');assert.ok(result.reply);assert.deepEqual(result.sources,[]);
  }
  assert.equal(replyLanguage('Can you help me?'),'en');assert.equal(replyLanguage('こんにちは'),'ja');assert.match(socialReply('你好').reply,/您好/);
});
test('complete capability and consultation questions receive a bounded AI introduction',()=>{
  for(const question of ['你能做啥','你能做什么？','你都能做些什么呢','你会啥','你能干嘛','你可以帮什么','能帮我做啥呀','你能帮我什么忙','你能帮忙吗','你有哪些功能','客服能提供哪些服务','你能回答哪些问题','你能帮我解决什么问题','您好，请问你能做什么？','怎么咨询','我该怎么咨询','我想咨询一下','我可以问你问题吗','請問你可以幫我做什麼？']){
    const result=socialReply(question);
    assert.ok(result,question);assert.equal(result.language,'zh');assert.equal(result.mode,'rule');assert.equal(result.action,'clarify');assert.equal(result.answerScope,'general');
    assert.match(result.reply,/AI客服/);assert.match(result.reply,/已核实的商品资料/);assert.match(result.reply,/需要人工处理的事项.*人工客服/);
    assert.deepEqual(result.sources,[]);assert.equal(result.usage,null);assert.equal(result.model,null);
  }
  for(const question of ['What can you do?','What can you do for me?','How can you help?','How can you help me?','Hello, what can you help me with?','Can you help me, please?','What questions can you answer?','What kind of questions can you answer?','What services do you provide?','What are your capabilities?','I need help']){
    const result=socialReply(question);assert.ok(result,question);assert.equal(result.language,'en');assert.match(result.reply,/verified information/);assert.match(result.reply,/human support/);
  }
});
test('capability questions bypass missing or unmatched product facts without calling a model',async t=>{
  const db=openStore(':memory:');t.after(()=>db.close());
  for(const question of ['你能做啥','你可以帮什么','怎么咨询','What can you do?','How can you help me?']){
    const result=await makePreview({db,question,productMatch:{status:'unmatched'},apiKey:'test',fetchImpl:()=>assert.fail('capability questions need no model')});
    assert.equal(result.mode,'rule');assert.equal(result.action,'clarify');assert.equal(result.answerScope,'general');assert.deepEqual(result.sources,[]);assert.equal(result.usage,null);assert.equal(result.model,null);
  }
});
test('concrete business tasks and mixed requests are not swallowed as capability questions',async t=>{
  const db=openStore(':memory:');t.after(()=>db.close());
  for(const [question,category] of [
    ['你能帮我退款吗','after-sales'],['你能改地址吗','after-sales'],['你能查订单吗','manual'],['你能回答这件衣服的面料问题吗','manual'],
    ['你能做啥？帮我改一下地址','after-sales'],['你能做啥？这款有几个码','manual'],['我想咨询一下退款','after-sales'],['怎么咨询订单物流','manual'],
    ['Can you help me get a refund?','after-sales'],['What can you do about my order?','manual'],['How can you help me change my address?','after-sales'],['What can you do? I need an invoice.','invoice'],
  ]){
    assert.equal(socialReply(question),null,question);
    const result=await makePreview({db,question,apiKey:'test',fetchImpl:()=>assert.fail('business routing needs no model without facts')});
    const needsProduct=/面料|这款有几个码/.test(question);
    assert.equal(result.action,needsProduct?'clarify':'handoff',question);if(!needsProduct)assert.equal(result.handoffCategory,category,question);
  }
  assert.equal((await makePreview({db,question:'你能做啥',requiredCategory:'invoice'})).handoffCategory,'invoice');
  assert.equal((await makePreview({db,question:'How can you help?',history:[{role:'buyer',body:'I need a refund'}]})).handoffCategory,'after-sales');
});
test('mandatory handoffs win over greetings in several languages and over earlier conversation fragments',async t=>{
  const db=openStore(':memory:');t.after(()=>db.close());
  for(const [question,category] of [['Hi I need an invoice','invoice'],['Hello I want a refund','after-sales'],['返品したいです','after-sales'],['환불해주세요','after-sales'],['Bonjour une facture','invoice']]){
    const result=await makePreview({db,question,apiKey:'test',fetchImpl:()=>assert.fail('mandatory rules must win')});assert.equal(result.action,'handoff');assert.equal(result.handoffCategory,category);assert.ok(result.reply);
  }
  assert.equal(requiredHandoffCategory('refund',[{role:'buyer',body:'I need a'}]),'after-sales');
  assert.equal((await makePreview({db,question:'Hello',requiredCategory:'invoice'})).action,'handoff');
});
test('pure profanity remains unchanged in input and does not force human takeover; missing product facts still do',async t=>{
  const db=openStore(':memory:');t.after(()=>db.close());const question='你个傻逼，我让你全网都卖不了货';
  const result=await makePreview({db,question});assert.notEqual(result.action,'handoff');assert.equal(question,'你个傻逼，我让你全网都卖不了货');
  assert.equal((await makePreview({db,question:'这款有几个码'})).action,'clarify');
  assert.equal((await makePreview({db,question:'这款有几个码',productId:'sample-cardigan'})).action,'handoff');assert.notEqual((await makePreview({db,question:'*******'})).action,'handoff');
});
