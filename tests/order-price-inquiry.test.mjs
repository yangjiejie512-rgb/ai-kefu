import test from 'node:test';
import assert from 'node:assert/strict';
import {openStore,now} from '../server/store.mjs';
import {makePreview} from '../server/assistant.mjs';
import {orderPriceInquiry} from '../shared/order-price-intent.mjs';

const screenshot='为什么现在便宜了呢/:,@@';
const bargain='亲，这是最优惠的价格了，薄利多销，建议您先拍一件哦。';
const noModel=()=>assert.fail('An unverified order-price comparison must not be delegated to a fixed-reply/model guess');
const pendingQuestion='我昨天买贵了，现在比我买的便宜';
const pending=[{role:'buyer',body:pendingQuestion},{role:'assistant',body:'请发这笔订单的订单卡片或完整订单号。',
  meta:{mode:'ai-order-price',action:'clarify',clarification:{kind:'order-price',question:pendingQuestion}}}];
function dbFixture(t){const db=openStore(':memory:',false);t.after(()=>db.close());return db;}
function addBargain(db,question=screenshot,mode='exact'){
  db.prepare('INSERT INTO fixed_replies VALUES (?,?,?,?,?,?,?)').run('bargain-must-not-win',JSON.stringify([question]),bargain,mode,1,now(),now());
}
function assertOrderClarification(result){
  assert.equal(result.action,'clarify',result.reply);assert.match(result.reply,/订单卡片|完整订单号/);assert.doesNotMatch(result.reply,/薄利多销|最优惠|先拍一件|建议.{0,4}拍|补差.{0,3}(?:成功|完成)|已退款/);
  assert.notEqual(result.fixedReplyId,'bargain-must-not-win');assert.deepEqual(result.sources,[]);
}

for(const question of [screenshot,'为什么现在便宜了','我昨天买贵了','现在比我买的便宜'])test('price-change intent requires order verification: '+question,()=>{
  assert.ok(orderPriceInquiry(question),question);
});

test('ordinary bargaining and general sale-price questions remain their own shopping topics',()=>{
  for(const question of ['能便宜点吗','能比上次便宜一点吗','直播多少钱','这件多少钱','现在买多少钱','为什么你们家那么便宜'])assert.equal(Boolean(orderPriceInquiry(question)),false,question);
});

test('a reminder retains only an active order-price clarification and stops at a human or unrelated-topic boundary',()=>{
  assert.ok(orderPriceInquiry('不是发你订单了吗',pending));
  assert.equal(Boolean(orderPriceInquiry('不是发你订单了吗',[])),false);
  assert.equal(Boolean(orderPriceInquiry('不是发你订单了吗',[...pending,{role:'human',body:'上一个问题已处理。'}])),false);
  assert.equal(Boolean(orderPriceInquiry('不是发你订单了吗',[...pending,{role:'system',body:'已切换客服接待。'}])),false);
  assert.equal(Boolean(orderPriceInquiry('不是发你订单了吗',[...pending,{role:'assistant',body:'您要什么颜色？',meta:{action:'clarify',clarification:{kind:'product'}}}])),false);
});

test('an actual order-card supplement restores the pending comparison while an unrelated product card cannot',()=>{
  const card={id:'price-order-card',role:'buyer',body:'[买家发送了订单卡片]',meta:{msgType:'order_share',orderCard:{id:'374000000000046001'}}};
  const intent=orderPriceInquiry(card.body,[...pending,card],{currentMessages:[card]});assert.ok(intent);assert.match(intent.question,/昨天买贵|现在比我买的便宜/);
  assert.equal(orderPriceInquiry(card.body,[card],{currentMessages:[card]}),null);
  const product={id:'price-product-card',role:'buyer',body:'[商品卡片] 100019597046',meta:{msgType:'product_share',productCard:{id:'100019597046'}}};
  assert.equal(orderPriceInquiry(product.body,[...pending,product],{currentMessages:[product]}),null);
});

test('a verified multi-product clarification accepts a short selection but rejects unverified or conflicting order context',()=>{
  const orderId='374000000000046001';
  const last={role:'assistant',body:'这笔订单有多件商品，您想核对哪一件？',meta:{mode:'ai-order-price',action:'clarify',
    clarification:{kind:'order-price',stage:'product',question:pendingQuestion,orderId},orderPrice:{verified:true,accountId:'shop-a',orderId}}};
  for(const question of ['第一个','第二件','04391','黑色M码','裤子'])assert.ok(orderPriceInquiry(question,[{role:'buyer',body:pendingQuestion},last]),question);
  for(const change of [{verified:false},{orderId:'374000000000046002'}]){
    const invalid=structuredClone(last);Object.assign(invalid.meta.orderPrice,change);assert.equal(orderPriceInquiry('第二件',[invalid]),null);
  }
  assert.equal(orderPriceInquiry('这款衣长多少',[last]),null);
  assert.equal(orderPriceInquiry('第二件',[last,{role:'human',body:'人工已处理。'}]),null);
});

test('a completed verified comparison accepts specific order recalls while generic chat and conflicting ownership context cannot revive it',()=>{
  const orderId='374000000000046001',last={role:'assistant',body:'已核对这笔订单与当前同规格标价。',meta:{mode:'ai-order-price',action:'answer',
    clarification:{kind:'order-price',question:pendingQuestion,orderId},orderPrice:{verified:true,accountId:'shop-a',orderId}}};
  for(const question of ['这单','便宜多少','再查','这单现在便宜多少'])assert.ok(orderPriceInquiry(question,[last]),question);
  for(const question of ['好的','你好','发了','看看','帮我开发票','给我退差价','帮我补差价'])assert.equal(orderPriceInquiry(question,[last]),null,question);
  for(const change of [{orderId:'374000000000046002'},{verified:false},{accountId:''}]){
    const invalid=structuredClone(last);Object.assign(invalid.meta.orderPrice,change);assert.equal(orderPriceInquiry('这单',[invalid]),null);
  }
  assert.equal(orderPriceInquiry('这单',[last,{role:'human',body:'人工已处理这个问题。'}]),null);
  assert.equal(orderPriceInquiry('这单',[last,{role:'assistant',body:'您喜欢什么款式？',meta:{mode:'product-shopping',action:'clarify',clarification:{kind:'shopping'}}}]),null);
});

for(const matchMode of ['exact','inquiry'])test('an unverified price change cannot be answered by a '+matchMode+' bargaining fixed reply',async t=>{
  const db=dbFixture(t);addBargain(db,matchMode==='exact'?screenshot:'便宜',matchMode);
  const result=await makePreview({db,question:screenshot,apiKey:'synthetic-order-price-test-key',fetchImpl:noModel});assertOrderClarification(result);
});

test('semantic bargaining candidates and global price knowledge cannot replace the missing order comparison',async t=>{
  const db=dbFixture(t);addBargain(db,'价格优惠');
  db.prepare('INSERT INTO knowledge VALUES (?,?,?,?,?,?,?,?)').run('price-knowledge',null,'优惠价格说明','薄利多销，商品都非常优惠。','商品知识','approved',now(),now());
  const result=await makePreview({db,question:'我昨天买贵了，现在比我买的便宜',apiKey:'synthetic-order-price-test-key',fetchImpl:noModel});assertOrderClarification(result);
});

test('a native product card alone cannot establish what this buyer actually paid',async t=>{
  const db=dbFixture(t);addBargain(db);
  const result=await makePreview({db,question:screenshot,accountId:'synthetic-price-shop',apiKey:'synthetic-order-price-test-key',fetchImpl:noModel,
    buyerLinkEvidence:[{source:'official-product-card',productId:'100019597046'}],officialProduct:{accountId:'synthetic-price-shop',nativeProductId:'100019597046',status:5}});
  assertOrderClarification(result);
});

test('human, invoice and money-changing execution requests retain priority over price clarification and saved bargaining text',async t=>{
  for(const [question,category] of [['现在便宜了，转人工客服','manual'],['我昨天买贵了，帮我开发票','invoice'],['现在比我买的便宜，帮我退款补差价','after-sales'],['给我退差价','after-sales'],['帮我补差价','after-sales']]){
    const db=dbFixture(t);addBargain(db,question);const result=await makePreview({db,question,apiKey:'synthetic-order-price-test-key',fetchImpl:noModel});
    assert.equal(result.action,'handoff',question);assert.equal(result.handoffCategory,category,question);assert.equal(result.handoffBlocking,true);assert.notEqual(result.reply,bargain);
  }
});

test('ordinary bargaining keeps an applicable exact fixed reply',async t=>{
  const db=dbFixture(t);addBargain(db,'能便宜点吗');const result=await makePreview({db,question:'能便宜点吗',fetchImpl:noModel});
  assert.equal(result.mode,'fixed');assert.equal(result.reply,bargain);assert.equal(result.fixedReplyId,'bargain-must-not-win');
});
