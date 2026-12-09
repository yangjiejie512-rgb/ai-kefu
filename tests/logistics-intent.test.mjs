import test from 'node:test';
import assert from 'node:assert/strict';
import {classifyLogisticsIntent as classify,logisticsInquiry,isLogisticsInquiry} from '../shared/logistics-intent.mjs';
import {requiredHandoffCategory as required,immediateHandoffCategory as immediate,isBlockingHandoff} from '../shared/reception-policy.mjs';
import {pendingHandoffs} from '../src/handoff-state.mjs';

const buyer=(body,extra={})=>({role:'buyer',body,meta:{},...extra});
const clarify=()=>({role:'assistant',body:'请提供对应订单。',meta:{action:'clarify'}});
const order=(id='100001')=>buyer('[买家发送了订单卡片]',{meta:{msgType:'order_share',orderCard:{id}}});

test('actual tracking, dispatch and transport exceptions are read-only queries',()=>{
  for(const q of ['我的快递怎么还没有到，下单好几天了','发货了吗','订单一直没有发货','物流到哪了','帮我查一下物流','快递怎么不动了','快递是不是丢了','物流停滞三天了','签收了但是我没收到','显示签收了但我没拿到','包裹放在哪里了','where is my order','my package is delayed']){
    assert.equal(classify(q).kind,'query',q);assert.equal(logisticsInquiry(q),true,q);assert.equal(isLogisticsInquiry(q),true,q);assert.equal(required(q),null,q);assert.equal(immediate(q),null,q);
  }
  assert.equal(classify('还没发货').queryType,'dispatch');assert.equal(classify('签收了但没有收到').queryType,'signed-not-received');assert.equal(classify('快递丢失了').queryType,'missing');
});

test('general presale shipping policies stay on the approved-knowledge path',()=>{
  for(const q of ['现在下单多久发货','一般几天发货','多久能到','什么时候发货','通常快递时效','我还没买，你们一般几天到','如果今天下单什么时候发货']){
    assert.equal(classify(q).kind,'none',q);
    if(!['多久能到','什么时候发货'].includes(q))assert.equal(classify(q,[order(),{role:'assistant',body:'旧问题已答复。',meta:{action:'answer'}}]).kind,'none',q);
  }
  assert.equal(classify('什么时候发货',[order()]).kind,'query');
  assert.equal(classify('什么时候发货',[buyer('我已经付款了'),clarify()]).kind,'query');
  assert.equal(classify('现在下单已经十天了还没收到').kind,'query');
});

test('actual fulfillment operations, invoices and human requests override tracking',()=>{
  const cases=[['快递怎么还没到，我要退款','after-sales'],['物流没更新，帮我换货','after-sales'],['帮我改地址，查下快递','after-sales'],['物流到哪了，把M改成L','after-sales'],['快递没到，帮我添加备注','after-sales'],['帮我联系快递员放门口','after-sales'],['帮我催一下物流','after-sales'],['物流到哪了，我要人工客服','manual'],['where is my order, I need a human agent','manual'],['where is my order, please cancel it','after-sales'],['物流到哪了，我要开发票','invoice'],['快递没到，开一张电子票','invoice']];
  for(const [q,category] of cases){assert.equal(classify(q).kind,'human',q);assert.equal(classify(q).handoffCategory,category,q);assert.equal(required(q),category,q);assert.equal(immediate(q),category,q);}
  for(const q of ['帮我催一下','麻烦处理一下']){assert.equal(classify(q,[order(),clarify()]).reason,'logistics-operation',q);assert.equal(required(q,[order(),clarify()]),'after-sales',q);assert.equal(immediate(q,[order(),clarify()]),'after-sales',q);}
  assert.equal(classify('快递丢了我要投诉赔偿').kind,'human');assert.equal(required('快递丢了我要投诉赔偿'),'after-sales');
});

test('split messages and later order cards preserve the pending inquiry',()=>{
  const history=[buyer('我的快递'),clarify(),buyer('怎么还没到'),clarify()];
  const result=classify('[买家发送了订单卡片]',history,{currentMessages:[order()]});assert.equal(result.kind,'query');assert.match(result.question,/我的快递[\s\S]*怎么还没到/);assert.deepEqual(result.orderCardIds,['100001']);
  assert.equal(classify('快递',[buyer('帮我联系'),clarify()]).kind,'human');assert.equal(immediate('快递',[buyer('帮我联系'),clarify()]),'after-sales');
  assert.equal(immediate('物流',[buyer('帮我催'),clarify()]),'after-sales');
});

test('legacy logistics waits are recoverable even when previously marked blocking',()=>{
  const q=buyer('快递怎么还没到',{id:'query'}),wait={role:'assistant',body:'人工核实。',meta:{action:'handoff',handoffCategory:'after-sales',handoffBlocking:true,replyTo:'query'}};
  assert.equal(isBlockingHandoff(wait.meta,q.body),false);assert.equal(isBlockingHandoff({...wait.meta,handoffCategory:'manual'},q.body),false);
  const result=classify('[买家发送了订单卡片]',[q,wait],{currentMessages:[order()]});assert.equal(result.kind,'query');assert.deepEqual(result.orderCardIds,['100001']);
});

test('a genuine unresolved refund, invoice or human request stays blocking',()=>{
  for(const [q,category] of [['我要退款','after-sales'],['我要开发票','invoice'],['我要人工客服','manual']]){assert.equal(isBlockingHandoff({handoffCategory:category,handoffBlocking:true},q),true,q);assert.equal(isBlockingHandoff({handoffCategory:category,handoffBlocking:true},'发货了吗',[buyer(q),clarify()]),true,q);}
  assert.equal(isBlockingHandoff({handoffCategory:'invoice',handoffBlocking:true},'快递没到'),true);
  const cid='test',messages=[{...buyer('我要退款'),id:'refund',conversation_id:cid},{id:'refund-wait',role:'assistant',body:'等候人工。',conversation_id:cid,meta:{action:'handoff',handoffCategory:'after-sales',handoffBlocking:true,replyTo:'refund'}},{...buyer('快递没到'),id:'tracking',conversation_id:cid},{id:'tracking-wait',role:'assistant',body:'人工核实。',conversation_id:cid,meta:{action:'handoff',handoffCategory:'after-sales',handoffBlocking:true,replyTo:'tracking'}}];
  const pending=pendingHandoffs({conversations:[{id:cid,mode:'ai'}],messages});assert.equal(pending.length,1);assert.equal(pending[0].messageId,'refund-wait');assert.equal(pending[0].handoffBlocking,true);
});

test('completed topics, mixed business questions and true after-sales keep their own route',()=>{
  assert.equal(classify('你好',[buyer('物流到哪了'),{role:'assistant',body:'已回答。',meta:{action:'answer'}}]).kind,'none');
  assert.equal(classify('这件衣服穿多大',[buyer('物流到哪了'),clarify()]).kind,'none');assert.equal(classify('物流到哪了，这件穿多大码').kind,'none');
  assert.equal(classify('拉链坏了，物流到哪了').kind,'human');assert.equal(required('收到衣服后拉链坏了'),'after-sales');
  assert.equal(required('有七天无理由退货吗'),'after-sales');assert.equal(immediate('有七天无理由退货吗'),null);
  for(const question of ['我想了解一下退货政策','我想退货流程是什么','如何申请退款']){assert.equal(classify(question).kind,'human',question);assert.equal(immediate(question),null,question);}
});

test('order hints use bounded native card IDs instead of arbitrary numbers or malformed metadata',()=>{
  assert.deepEqual(classify('查物流',[buyer('电话13800000000'),buyer('身高170体重136'),order('../wrong'),{role:'assistant',body:'订单',meta:{msgType:'order_share',orderCard:{id:'900001'}}}]).orderCardIds,[]);
  assert.deepEqual(classify('查物流',[{role:'buyer',body:'订单',meta:'not-json'}]).orderCardIds,[]);assert.deepEqual(classify('查物流',[order('100001'),order('200002'),order('100001')]).orderCardIds,['100001','200002']);
});
