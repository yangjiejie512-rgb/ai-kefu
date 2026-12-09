import test from'node:test';
import assert from'node:assert/strict';
import {shoppingTask,shoppingTaskRisk}from'../shared/shopping-task.mjs';
import {requiredHandoffCategory,immediateHandoffCategory,isBlockingHandoff}from'../shared/reception-policy.mjs';
import {classifyLogisticsIntent}from'../shared/logistics-intent.mjs';

const exact='我是东北那嘎达的，那地嘎嘎冷，我的裤子摔了一跤卡秃鲁皮了，裤子都磨破了，你们家有几款好的裤子推荐一下吗?';
const buyer=body=>({role:'buyer',body,meta:{msgType:'text'}});

test('the actual Northeast fall-and-wear background asks to buy new pants and is not an order quality task',()=>{
  const task=shoppingTask(exact);assert.equal(task.kind,'new-shopping');assert.equal(task.ignoreWearDamage,true);assert.equal(task.oldWearBackground,true);assert.equal(task.protectedTask,false);assert.equal(requiredHandoffCategory(exact),null);assert.equal(immediateHandoffCategory(exact),null);assert.equal(classifyLogisticsIntent(exact).kind,'none');
  assert.equal(classifyLogisticsIntent(exact).question,exact,'The original buying requirements stay intact for the shopping router');
});

test('long usage and accidental wear support the same buying task across paraphrases rather than one sentence',()=>{
  for(const question of [
    '我的裤子穿了一段卡秃噜皮了，裤子磨破了，你们家有好的裤子推荐吗？',
    '我原来的裤子穿了好久，膝盖都磨穿了，帮我挑条厚实的新裤子',
    '旧外套穿了几年起球了，你们有哪几款加厚棉服推荐？',
    '我在路上刮蹭把裤子蹭破了，想买条新的，给我推荐保暖的裤子',
    '去年那条裤子磨坏了，我现在想买新裤子',
    '裤子穿久了有洞，帮我找几条新的裤子推荐一下',
    '我原来的旧裤子质量太差，穿了几年都磨破了，去你家买条新裤子，推荐下',
  ]){const task=shoppingTask(question);assert.equal(task.kind,'new-shopping',question);assert.equal(task.ignoreWearDamage,true,question);assert.equal(requiredHandoffCategory(question),null,question);assert.equal(classifyLogisticsIntent(question).kind,'none',question);}
});

test('fresh receipt damage, short-use quality, explicit store defects and order quality never become buying exemptions',()=>{
  for(const question of [
    '你家买的裤子刚收到就破了，有没有好裤子推荐？',
    '你们的裤子才穿了两天就开线了，给我推荐新的吧',
    '在你家买的裤子穿了一段就磨破了，再推荐款好的',
    '我的订单里这条裤子有洞，推荐条新的',
    '你们家裤子磨破了，给我推荐新裤子',
    '刚收到的裤子破了，你们再推荐一条',
  ]){const task=shoppingTask(question);assert.equal(task.ignoreWearDamage,false,question);assert.equal(shoppingTaskRisk(question).actualStoreProblem,true,question);assert.equal(requiredHandoffCategory(question),'after-sales',question);assert.equal(classifyLogisticsIntent(question).kind,'human',question);}
});

test('an unclear damaged delivery or damage report without a current buying task remains unresolved',()=>{
  for(const question of ['收到的裤子磨破了，有别的裤子推荐吗','我的裤子破了怎么办']){const task=shoppingTask(question);assert.equal(task.kind,'ambiguous',question);assert.equal(task.ignoreWearDamage,false);assert.equal(task.ambiguousDamage,true);assert.equal(requiredHandoffCategory(question),'after-sales');}
  assert.equal(shoppingTaskRisk('刚收到就破了，再推荐新的').protectedTask,true);
  const history=[{role:'buyer',body:'商品卡片',meta:{msgType:'product_share',productCard:{id:'100001'}}}];assert.equal(shoppingTaskRisk('这个破了，推荐新的',history).protectedTask,true);
});

test('an explicit personal replacement purchase does not need an invented old-age or accident story',()=>{
  for(const question of ['我的裤子破了，想买条新的，给推荐一下','我衣服坏了，想再买件新的，帮我挑一件衣服']){
    const task=shoppingTask(question),risk=shoppingTaskRisk(question);
    assert.equal(task.kind,'new-shopping',question);assert.equal(task.ignoreWearDamage,true,question);
    assert.equal(task.oldWearBackground,false,question);assert.equal(risk.protectedTask,false,question);
    assert.equal(requiredHandoffCategory(question),null,question);assert.equal(classifyLogisticsIntent(question).kind,'none',question);
  }
  const question='我的裤子破了，想买条新的，给推荐一下';
  for(const meta of [{msgType:'product_share',productCard:{id:'100001'}},{msgType:'order_share',orderCard:{id:'374000000000056001'}}]){
    assert.equal(shoppingTaskRisk(question,[{role:'buyer',body:'卡片',meta}]).protectedTask,true,'A current product/order reference still requires clarification');
  }
});

test('merchant-shipped damaged garments remain a protected store problem despite a request to buy new clothing',()=>{
  for(const question of [
    '你们寄来的裤子是磨破的，给我推荐条质量好的新裤子',
    '你们发来的衣服是磨破的，给我推荐件新的衣服',
    '你家给我寄的外套是磨破的，给我推荐件新外套',
    '你們寄來的褲子磨損了，推薦一條新的褲子',
  ]){
    const risk=shoppingTaskRisk(question),task=shoppingTask(question);
    assert.equal(risk.actualStoreProblem,true,question);assert.equal(risk.protectedTask,true,question);
    assert.equal(task.ignoreWearDamage,false,question);assert.equal(requiredHandoffCategory(question),'after-sales',question);
    assert.equal(classifyLogisticsIntent(question).kind,'human',question);
  }
  assert.equal(shoppingTask('你们寄来的裤子穿了几年磨破了，想买条新裤子').kind,'new-shopping');
});

test('refund, exchange, repair, invoice, explicit human and order operations keep their mandatory route despite a new purchase',()=>{
  for(const [suffix,category]of [['帮我退款','after-sales'],['我要换货','after-sales'],['需要维修','after-sales'],['这单帮我开发票','invoice'],['我要人工客服','manual'],['帮我改订单地址','after-sales']]){
    const question='旧裤子穿了几年磨破了，推荐条新裤子，'+suffix,task=shoppingTask(question);assert.equal(task.ignoreWearDamage,false,suffix);assert.equal(task.protectedTask,true,suffix);if(category==='manual'){assert.ok(['manual','after-sales'].includes(requiredHandoffCategory(question)),suffix);assert.equal(classifyLogisticsIntent(question).kind,'human');}else assert.equal(requiredHandoffCategory(question),category,suffix);
  }
});

test('an acknowledged quality task remains pending while a clear new purchase can be answered independently',()=>{
  const history=[buyer('你家买的裤子今天刚收到就破了'),{role:'assistant',body:'需要人工处理',meta:{action:'handoff',handoffCategory:'after-sales',handoffBlocking:true}}];
  for(const question of ['有其它裤子推荐吗','旧裤子磨破了，再推荐条新的']){const risk=shoppingTaskRisk(question,history),task=shoppingTask(question,history);assert.equal(risk.pendingProtectedTask,false);assert.equal(risk.protectedTask,false);assert.equal(task.kind,'new-shopping');assert.equal(history[1].meta.handoffBlocking,true);}
  for(const question of ['刚才破损这单怎么处理','我要退款']){assert.equal(shoppingTaskRisk(question,history).pendingProtectedTask,true);assert.equal(shoppingTaskRisk(question,history).protectedTask,true);}
  const ended=[...history,{role:'human',body:'已经处理完'},{role:'system',body:'交回AI，开始新话题'}];assert.equal(shoppingTask(exact,ended).kind,'new-shopping');
});

test('an earlier erroneous damage handoff alone does not invent a real protected order task',()=>{
  const history=[buyer(exact),{role:'assistant',body:'请等人工',meta:{action:'handoff',handoffCategory:'after-sales',handoffBlocking:true}}];assert.equal(shoppingTask(exact,history).ignoreWearDamage,true);assert.equal(shoppingTaskRisk(exact,history).pendingProtectedTask,false);
  const old={mode:'rule',action:'handoff',handoffCategory:'after-sales',handoffBlocking:true};assert.equal(isBlockingHandoff(old,exact,[]),false);
  for(const protectedMeta of [{...old,trainingRuleId:'owner-reviewed-rule'},{...old,fixedReplyId:'owner-fixed'},{...old,handoffCategory:'invoice'},{...old,handoffCategory:'manual'}])assert.equal(isBlockingHandoff(protectedMeta,exact,[]),true);
  assert.equal(isBlockingHandoff(old,'你家裤子刚收到就破了，给我推荐新的',[]),true);
  assert.equal(isBlockingHandoff(old,exact,[buyer('这单我申请退款，裤子刚收到就坏了')]),true);
});

test('a normal new purchase needs no damage exemption while a damage report without buying intent is unchanged',()=>{
  assert.equal(shoppingTask('东北很冷，推荐几条厚裤子').kind,'new-shopping');assert.equal(shoppingTask('东北很冷，推荐几条厚裤子').ignoreWearDamage,false);
  assert.equal(shoppingTask('旧裤子磨破了').ignoreWearDamage,false);assert.equal(requiredHandoffCategory('旧裤子磨破了'),'after-sales');
  assert.equal(shoppingTask('你推荐的裤子是什么面料').kind,'none');assert.equal(shoppingTask('你给我推荐的外套怎么洗').kind,'none');
});

test('a new catalog task does not inherit a past order card as an unrelated tracking request',()=>{
  const history=[{role:'buyer',body:'订单卡片',meta:{msgType:'order_share',remote:true,orderCard:{id:'374000000000056001'}}},{role:'assistant',body:'该订单已发货',meta:{mode:'ai-logistics',action:'answer',logistics:{accountId:'shop',orderId:'374000000000056001'}}}];
  for(const question of [exact,'你们有没有好一点的新裤子推荐？'])assert.equal(classifyLogisticsIntent(question,history).kind,'none',question);
  assert.equal(classifyLogisticsIntent('我已经买了裤子，帮我查订单快递',history).kind,'query');
});
