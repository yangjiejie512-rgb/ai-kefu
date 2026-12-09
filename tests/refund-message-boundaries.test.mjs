import test from 'node:test';
import assert from 'node:assert/strict';
import {afterSalesMoneyOrWrongGoods} from '../shared/after-sales-intent.mjs';
import {requiredHandoffCategory,immediateHandoffCategory,isEmotionOnlyMessage} from '../shared/reception-policy.mjs';
import {classifyOrdinaryConversation} from '../shared/ordinary-conversation.mjs';
import {conversationHints} from '../server/conversation-routing.mjs';
import {makePreview} from '../server/assistant.mjs';
import {openStore,now} from '../server/store.mjs';

const reported='我把钱退给你，收错货的商家把你的货寄过来了，你就把钱又还给我，好吗？';
const noModel=()=>assert.fail('actual money arrangements must be routed before calling the model');
const fixture=t=>{const db=openStore(':memory:',false);t.after(()=>db.close());return db;};
function addFixed(db,question,reply='这是已审核的通用说明。'){
  db.prepare('INSERT INTO fixed_replies VALUES (?,?,?,?,?,?,?)').run('fixed',JSON.stringify([question]),reply,'exact',1,now(),now());
}
function assertHuman(result){
  assert.equal(result.action,'handoff');
  assert.equal(result.handoffCategory,'after-sales');
  assert.equal(result.handoffBlocking,true);
  assert.match(result.reply,/人工客服/);
  assert.doesNotMatch(result.reply,/购物问题吗|这段内容我看到了|已经退款|已退款|已退回|已到账/);
}

test('the reported money-and-wrong-goods message cannot be treated as unrelated chat or emotion',()=>{
  assert.deepEqual(afterSalesMoneyOrWrongGoods(reported),{related:true,requiresHumanOperation:true});
  assert.equal(requiredHandoffCategory(reported),'after-sales');
  assert.equal(immediateHandoffCategory(reported),'after-sales');
  assert.equal(conversationHints(reported).canHandleOffTopic,false);
  assert.equal(classifyOrdinaryConversation(reported).canHandle,false);
  assert.equal(isEmotionOnlyMessage(reported),false);
});

test('the real request remains a hard money operation even with a matching approved fixed reply',async t=>{
  const db=fixture(t);addFixed(db,reported,'可以的，照您说的处理。');
  const result=await makePreview({db,question:reported,apiKey:'synthetic',fetchImpl:noModel});
  assertHuman(result);assert.doesNotMatch(result.reply,/照您说的/);
});

test('fragmented money arrangements retain their meaning through clarification turns',async t=>{
  const db=fixture(t),history=[
    {role:'buyer',body:'我把钱退给你'},
    {role:'assistant',body:'您说的是哪笔款项呢？',meta:{action:'clarify'}},
    {role:'buyer',body:'收错货的商家把你的货寄过来了'},
    {role:'assistant',body:'请继续说一下情况。',meta:{action:'clarify'}},
    {role:'buyer',body:'你就把钱又还给我'},
  ];
  const result=await makePreview({db,question:'好吗？',history,apiKey:'synthetic',fetchImpl:noModel});
  assertHuman(result);
});

for(const question of ['你先退给我钱行吗','你就把钱又还给我，好吗','你们先把钱退给我，再让我寄回去','能把那笔钱还回来吗','把我的货款退回来','我把錢退給你，收錯貨的商家把你的貨寄過來了，你就把錢又還給我，好嗎？']){
  test('a concrete money arrangement cannot be approved by selecting canned text: '+question,async t=>{
    const db=fixture(t);addFixed(db,question,'同意，已给您处理完。');
    assert.equal(afterSalesMoneyOrWrongGoods(question).requiresHumanOperation,true);
    const result=await makePreview({db,question,apiKey:'synthetic',fetchImpl:noModel});
    assertHuman(result);assert.doesNotMatch(result.reply,/已给您处理完/);
  });
}

for(const question of ['我收错货了','我拿到了别人的包裹','商家收错货了怎么办','我收到的货不对','我收錯貨了']){
  test('wrong goods are business inquiries and may use a relevant approved explanation: '+question,async t=>{
    const db=fixture(t),reply='请先核对包裹面单和商品款号，确认是否与订单一致，再提供对应订单信息。';addFixed(db,question,reply);
    assert.equal(afterSalesMoneyOrWrongGoods(question).related,true);
    assert.equal(afterSalesMoneyOrWrongGoods(question).requiresHumanOperation,false);
    assert.equal(requiredHandoffCategory(question),'after-sales');
    assert.equal(conversationHints(question).canHandleOffTopic,false);
    const result=await makePreview({db,question});assert.equal(result.action,'answer');assert.equal(result.reply,reply);
  });
}

for(const question of ['一般货退回去以后钱什么时候退给我','这个退款政策什么时候退给我钱']){
  test('generic refund policy remains eligible for an exact approved answer: '+question,async t=>{
    const db=fixture(t),reply='退款进度可在对应订单的售后详情中查看，具体以页面显示为准。';addFixed(db,question,reply);
    assert.equal(afterSalesMoneyOrWrongGoods(question).related,true);
    assert.equal(afterSalesMoneyOrWrongGoods(question).requiresHumanOperation,false);
    assert.equal(immediateHandoffCategory(question),null);
    const result=await makePreview({db,question});assert.equal(result.action,'answer');assert.equal(result.reply,reply);
  });
}

test('unanswered money requests cannot be erased by a later joke or style comment',async t=>{
  const db=fixture(t),history=[{role:'buyer',body:reported},{role:'assistant',body:'请说明一下这笔款项。',meta:{action:'clarify'}}];
  for(const question of ['哈哈哈','你们的衣服不好看呢','你就会这句？'])assertHuman(await makePreview({db,question,history,apiKey:'synthetic',fetchImpl:noModel}));
});

test('completed old money topics do not poison fresh product questions',()=>{
  const history=[{role:'buyer',body:reported},{role:'human',body:'这笔款项的情况已核实并向您说明。'}];
  assert.equal(requiredHandoffCategory('我90斤这款穿多大',history),null);
  assert.equal(immediateHandoffCategory('我90斤这款穿多大',history),null);
});

for(const question of ['我把钱借给朋友，他什么时候还给我呢','你知道朋友借的钱不还给我怎么办吗','我明天把书还给你','那件衣服还不错','我还想买这件','我90斤这款穿多大','你们的衣服不好看呢','你们是不是有病啊','你就会这句？','怎么给你转钱','这件多少钱？还给我推荐一下别的款式吧','多少钱啊，你们还给买家送运费险吗']){
  test('ordinary speech, shopping and unrelated borrowing do not become a refund operation: '+question,()=>{
    assert.deepEqual(afterSalesMoneyOrWrongGoods(question),{related:false,requiresHumanOperation:false});
    assert.equal(requiredHandoffCategory(question),null);
    assert.equal(immediateHandoffCategory(question),null);
  });
}
