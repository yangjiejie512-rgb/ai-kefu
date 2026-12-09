import test from 'node:test';
import assert from 'node:assert/strict';
import {currentReceptionTopic,receptionTopicHistory} from '../shared/reception-topic.mjs';
import {requiredHandoffCategory,isBlockingHandoff} from '../shared/reception-policy.mjs';
import {shoppingTaskRisk,shoppingTask} from '../shared/shopping-task.mjs';

const accountId='topic-shop',buyer=(id,body,meta={})=>({id,role:'buyer',body,meta:{msgType:'text',...meta}});
const wait=(id,replyTo,extra={})=>({id,role:'assistant',body:'需要人工处理',meta:{mode:'rule',action:'handoff',handoffCategory:'after-sales',handoffBlocking:true,delivery:'sent',replyTo,...extra}});
const original=buyer('refund','我需要退款'),originalWait=wait('wait','refund'),pending=[original,originalWait];

test('greetings, identity, new shopping and sizing can answer while the original refund remains pending',()=>{
  for(const question of ['你好','你是谁','你是机器人吗','给我推荐几个款','推荐一条厚裤子','我100斤','穿什么码数']){
    const topic=currentReceptionTopic(question,pending,{accountId});assert.equal(topic.independent,true,question);
    assert.equal(topic.preservesPending,true);assert.deepEqual(receptionTopicHistory(question,pending,{accountId}),[],question);
    assert.equal(requiredHandoffCategory(question,pending),null,question);
    assert.equal(isBlockingHandoff(originalWait.meta,original.body,[],{question,currentHistory:pending,accountId}),false,question);
    assert.equal(originalWait.meta.handoffBlocking,true);assert.equal(originalWait.meta.action,'handoff');
  }
  assert.equal(isBlockingHandoff(originalWait.meta,original.body),true,'Historical pending status is unchanged without a current-topic request');
});

test('a new product card establishes only the topic and retains subsequent body measurements and questions',()=>{
  const card=buyer('card','买家发送的商品',{msgType:'product_share',productCard:{id:'100004391',accountId}});
  assert.equal(currentReceptionTopic(card.body,pending,{accountId,currentMessages:[card]}).kind,'product');
  const prompt={id:'ask-size',role:'assistant',body:'请问身高体重？',meta:{mode:'product-stock',action:'clarify'}};
  const history=[...pending,card,prompt,buyer('weight','我100斤')];
  const topic=currentReceptionTopic('穿什么码数',history,{accountId});assert.equal(topic.independent,true);assert.equal(topic.boundaryMessageId,card.id);
  assert.deepEqual(receptionTopicHistory('穿什么码数',history,{accountId}),[card,prompt,history.at(-1)]);
});

test('false repeated after-sales waits cannot re-lock a proven new topic',()=>{
  const hello=buyer('hello','你好'),shop=buyer('shop','给我推荐几个款'),card=buyer('card','商品卡片',{msgType:'product_share',productCard:{id:'100004391',accountId}});
  const history=[...pending,hello,wait('wrong-hello',hello.id),shop,wait('wrong-shop',shop.id),card,wait('wrong-card',card.id),buyer('weight','我100斤'),wait('wrong-weight','weight')];
  const topic=currentReceptionTopic('穿什么码数',history,{accountId});assert.equal(topic.independent,true);assert.equal(topic.boundaryMessageId,hello.id);
  assert.equal(shoppingTaskRisk('给我推荐几款裤子',history,{accountId}).pendingProtectedTask,false);
  assert.equal(shoppingTask('给我推荐几款裤子',history,{accountId}).kind,'new-shopping');
  assert.equal(history.filter(row=>row.meta.action==='handoff').every(row=>row.meta.handoffBlocking),true);
});

test('new or returning refund, invoice and real store-defect work is never erased by a recommendation or greeting',()=>{
  const active=[...pending,buyer('new','给我推荐几个款'),{role:'assistant',body:'您喜欢什么款式？',meta:{action:'clarify',clarification:{kind:'shopping'}}}];
  for(const question of ['退款好了吗','你好，我需要退款','推荐一条裤子，顺便帮我退款','我需要开发票','你们寄来的裤子破了，推荐条新的','这单帮我换L码','钱什么时候退到我账户','那怎么处理','处理了吗']){
    assert.equal(currentReceptionTopic(question,active,{accountId}).independent,false,question);
    assert.deepEqual(receptionTopicHistory(question,active,{accountId}),active,question);
    assert.equal(isBlockingHandoff(originalWait.meta,original.body,[],{question,currentHistory:active,accountId}),true,question);
  }
  assert.equal(requiredHandoffCategory('退款好了吗',active),'after-sales');
  assert.equal(shoppingTaskRisk('退款好了吗',active,{accountId}).pendingProtectedTask,true);
});

test('manual mode, reviewed handoffs, foreign cards and unresolved fragments cannot release a human task',()=>{
  assert.equal(currentReceptionTopic('你好',pending,{accountId,mode:'human'}).independent,false);
  for(const patch of [{trainingRuleId:'reviewed'},{requiredTrainingRuleId:'required'},{fixedReplyId:'fixed'},{mode:'training-rule'},{handoffCategory:'manual'}]){
    const history=[original,wait('protected','refund',patch)];assert.equal(currentReceptionTopic('推荐一条裤子',history,{accountId}).independent,false,JSON.stringify(patch));
    assert.equal(isBlockingHandoff(history[1].meta,original.body,[],{question:'你好',currentHistory:history,accountId}),true,JSON.stringify(patch));
  }
  const foreign=buyer('foreign','商品卡片',{msgType:'product_share',productCard:{id:'100004391',accountId:'other-shop'}});
  assert.equal(currentReceptionTopic(foreign.body,pending,{accountId,currentMessages:[foreign]}).independent,false);
  assert.equal(currentReceptionTopic('那怎么办',pending,{accountId}).independent,false);
  assert.equal(currentReceptionTopic('100',pending,{accountId}).independent,false);
  assert.equal(currentReceptionTopic('L码',pending,{accountId}).independent,false);
});

test('a pending quality report without an acknowledged wait still requires verification, and human/system boundaries do not invent a new-topic proof',()=>{
  assert.equal(currentReceptionTopic('有其它裤子推荐吗',[buyer('defect','你家裤子刚收到就破了')],{accountId}).independent,false);
  for(const role of ['human','system'])assert.equal(currentReceptionTopic('给我推荐几个款',[...pending,{role,body:'人工处理'}],{accountId}).independent,false);
});

test('including current messages in history does not duplicate their buyer text in the interpretation view',()=>{
  const current=buyer('new','给我推荐几个款'),history=[...pending,current];
  assert.equal(currentReceptionTopic(current.body,history,{accountId,currentMessages:[current]}).independent,true);
  assert.deepEqual(receptionTopicHistory(current.body,history,{accountId,currentMessages:[current]}),[]);
});

test('a direct fit question is independent after a refund, while a received-fit complaint or return request resumes protected work',()=>{
  for(const question of ['衣服遮肉吗','这款藏肉不','小肚子穿会不会显','腰腹有肉能穿吗']){
    const topic=currentReceptionTopic(question,pending,{accountId});assert.equal(topic.independent,true,question);assert.equal(topic.kind,'product');
    assert.deepEqual(receptionTopicHistory(question,pending,{accountId}),[]);assert.equal(originalWait.meta.handoffBlocking,true);
  }
  for(const question of ['收到你们衣服不遮肉','收到的这款遮不住肚子','遮不住肚子想退','衣服遮肉吗，我需要退款']){
    assert.equal(currentReceptionTopic(question,pending,{accountId}).independent,false,question);
    assert.equal(isBlockingHandoff(originalWait.meta,original.body,[],{question,currentHistory:pending,accountId}),true,question);
  }
});

test('a direct cotton composition question can be a new product topic without cancelling an old refund',()=>{
  for(const question of ['纯棉的吗','是不是全棉','我问的是纯棉的吗，麻烦列一下成分表']){
    assert.equal(currentReceptionTopic(question,pending,{accountId}).independent,true,question);
    assert.equal(isBlockingHandoff(originalWait.meta,original.body,[],{question,currentHistory:pending,accountId}),false,question);
    assert.equal(originalWait.meta.handoffBlocking,true);
  }
  assert.equal(currentReceptionTopic('纯棉的吗，我要退款',pending,{accountId}).independent,false);
});

test('a technical soft manual wait does not re-lock a proven product topic or clear the original queued refund task',()=>{
  const queued=wait('queued-refund','refund',{delivery:'queued'}),card=buyer('current-product','商品卡片',{msgType:'product_share',productCard:{id:'810001',accountId}});
  const fact=buyer('thickness','厚吗'),soft=wait('technical-wait',fact.id,{handoffCategory:'manual',handoffBlocking:false,reason:'商品接口暂时不可用'});
  const history=[original,queued,card,fact,soft],before=structuredClone(history),options={question:'多少度穿',currentHistory:history,accountId};
  const topic=currentReceptionTopic(options.question,history,options);assert.equal(topic.independent,true);assert.equal(topic.boundaryMessageId,card.id);
  assert.deepEqual(receptionTopicHistory(options.question,history,options),[card,fact,soft]);
  assert.equal(isBlockingHandoff(queued.meta,original.body,[],options),false);assert.equal(isBlockingHandoff(queued.meta,original.body),true);
  assert.equal(queued.meta.delivery,'queued');assert.equal(queued.meta.handoffBlocking,true);assert.deepEqual(history,before);
});

test('an actual explicit human request stays a barrier even when an imported manual wait was incorrectly marked non-blocking',()=>{
  const request=buyer('real-human-request','我要人工客服'),manualWait=wait('incorrect-soft-manual',request.id,{handoffCategory:'manual',handoffBlocking:false});
  const history=[...pending,request,manualWait],options={question:'推荐一条裤子',currentHistory:history,accountId};
  assert.equal(currentReceptionTopic(options.question,history,options).independent,false);
  assert.equal(isBlockingHandoff(originalWait.meta,original.body,[],options),true);
  assert.equal(requiredHandoffCategory('我要人工客服',pending),'manual');
});
