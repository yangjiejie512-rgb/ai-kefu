import test from 'node:test';
import assert from 'node:assert/strict';
import {isProductDispatchQuestion,prospectiveDispatchContext,stockFollowupContext} from '../shared/product-stock-context.mjs';
import {classifyLogisticsIntent} from '../shared/logistics-intent.mjs';

const buyer=(body,meta={})=>({role:'buyer',body,meta:{msgType:'text',...meta}});
const answer=(body,meta={})=>({role:'assistant',body,meta});
const question='49921这款今天拍下什么时候发货';
const generic='亲，这款目前是预售，15天左右，咱家定制品质很好，还赠送运费险。';

test('prospective presale time and duration questions are dispatch inquiries even without 发货',()=>{
  for(const text of ['预售时间是什么时候','预售时间呢','预售要等多久','那预售需要几天','預售的時間是什麼時候','预售周期大概多久']){
    assert.equal(isProductDispatchQuestion(text),true,text);
    assert.equal(classifyLogisticsIntent(text).kind,'none',text);
    assert.equal(prospectiveDispatchContext(text)?.inquiry,'dispatch',text);
  }
});

test('presale classification does not borrow sale launch, payment, receipt or protected order tasks',()=>{
  for(const text of ['什么时候开始预售','预售几点开售','预售截止日期','预售什么时候结束','预售尾款什么时候支付','已经下单了，预售时间是什么时候','订单的预售时间是什么时候','退款的预售时间是什么时候','预售面料是什么','预售价格是多少','预售时间是什么意思','这个预售几天能收到','现货还是预售']){
    assert.equal(isProductDispatchQuestion(text),false,text);
  }
});

test('legacy fixed replies preserve only a real buyer dispatch inquiry for short timing followups',()=>{
  for(const meta of [{},{action:'answer'},{mode:'fixed-answer',action:'answer'},{mode:'fixed-ai',action:'answer',fixedReplyId:'synthetic-rule'}]){
    const history=[buyer(question),answer(generic,meta)];
    const result=prospectiveDispatchContext('那要等多久呢',history);
    assert.equal(result?.inquiry,'dispatch');assert.deepEqual(result.references,['49921']);
    assert.match(result.question,/今天拍下什么时候发货/);assert.match(result.question,/那要等多久呢/);
    assert.doesNotMatch(result.question,/15天|定制|品质|运费险/);
  }
  assert.equal(prospectiveDispatchContext('那要等多久呢',[answer(generic)]),null);
  assert.equal(prospectiveDispatchContext('那要等多久呢',[]),null);
});

test('order, handoff, owner-rule, topic-switch and new-product barriers still end legacy dispatch intent',()=>{
  const barriers=[
    {role:'human',body:'人工已接管',meta:{}},
    answer(generic,{action:'handoff',handoffBlocking:true,handoffCategory:'invoice'}),
    answer(generic,{action:'answer',trainingRuleId:'synthetic-owner-rule'}),
    answer(generic,{action:'answer',endsPreviousTopic:true}),
    answer(generic,{action:'answer',productCard:{id:'synthetic-new-card'}}),
    answer('给您推荐另一款预售外套。'),
    buyer('我要退款'),
    buyer('[买家发送订单]',{msgType:'order_share',orderCard:{id:'synthetic-order'}}),
    buyer('[买家发送商品]',{msgType:'product_share',productCard:{id:'synthetic-new-card'}}),
    buyer('面料是什么'),
  ];
  for(const barrier of barriers)assert.equal(prospectiveDispatchContext('那要等多久呢',[buyer(question),barrier]),null,JSON.stringify(barrier));
  assert.equal(prospectiveDispatchContext('预售时间是什么时候',[buyer('我已经下单了，什么时候发货'),answer(generic,{action:'answer'})]),null);
});

test('legacy prose never supplies a scoped SKU selection context or changes semantic-only fragments',()=>{
  const history=[buyer(question),answer('绿色M码有现货，明天就发。',{mode:'fixed-answer',action:'answer'})];
  assert.equal(stockFollowupContext('黑色L码',history,{accountId:'shop-a',nativeProductId:'synthetic-current-product'}),null);
  assert.equal(isProductDispatchQuestion('那要等多久呢'),false);
  assert.equal(prospectiveDispatchContext('那要等多久呢',[buyer('我喜欢宽松款'),answer(generic)]),null);
});
