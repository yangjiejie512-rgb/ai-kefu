import test from 'node:test';
import assert from 'node:assert/strict';
import {productShoppingIntent} from '../shared/product-shopping-intent.mjs';

const request={role:'buyer',body:'我想买羽绒服帮我推荐一下'};
const ask={role:'assistant',body:'您喜欢短款还是中长款，大概预算多少？',meta:{mode:'product-recommendation',action:'clarify',clarification:{kind:'shopping',category:'羽绒服',stage:'preferences',missing:['style','budget']}}};

test('buying preferences continue the pending same-category search',()=>{
  for(const question of ['短款，300以内','中长款，预算500元','黑色的。','宽松一点，预算300左右','300','短的']){
    const intent=productShoppingIntent(question,[request,ask]);
    assert.equal(intent?.category,'羽绒服',question);assert.equal(intent.recommendation,true);
  }
  assert.equal(productShoppingIntent('短款，300以内'),null);
  assert.equal(productShoppingIntent('300以内',[request,{...ask,meta:JSON.stringify(ask.meta)}]).category,'羽绒服');
});

test('a buyer can change category or answer a general shopping category question',()=>{
  assert.equal(productShoppingIntent('不要羽绒服，棉服也行',[request,ask]).category,'棉服');
  const general={...ask,meta:{action:'clarify',clarification:{kind:'shopping',category:null}}};
  assert.equal(productShoppingIntent('羽绒服',[general]).category,'羽绒服');
  const alternative={...ask,meta:{...ask.meta,clarification:{kind:'shopping',category:'羽绒服',stage:'unverified-catalog',missing:[]}}};
  assert.equal(productShoppingIntent('可以',[request,alternative]).category,null,'accepting alternatives must not repeat the unavailable category');
});

test('normal questions, media, completed human reception and required requests do not resume old shopping',()=>{
  for(const question of ['你好','你是谁','这个怎么洗','什么面料','什么时候发货','订单号12345','我要退款','找人工','我要开票','https://example.com/300'])assert.equal(productShoppingIntent(question,[request,ask]),null,question);
  for(const boundary of [{role:'human',body:'已经处理'},{role:'system',body:'交回AI'},{role:'assistant',body:'已处理',meta:{action:'answer'}},{role:'assistant',body:'请等人工',meta:{action:'handoff',handoffBlocking:true}}])assert.equal(productShoppingIntent('短款，300以内',[request,ask,boundary]),null);
  assert.equal(productShoppingIntent('300以内',[request,ask,{role:'buyer',body:'[买家发送了图片]',meta:{msgType:'image'}}]),null);
  assert.equal(productShoppingIntent('300以内',[request,ask,{role:'buyer',body:'你们几点营业'}]),null);
});

test('the reported skirt dialogue remembers a delegated long-skirt preference through repetition and a soft wait',()=>{
  const history=[],add=(role,body,meta={})=>history.push({role,body,meta});
  const first=productShoppingIntent('我想买裙子帮我推荐一下',history);
  assert.equal(first.key,'skirt');assert.equal(first.category,'裙子');
  add('buyer','我想买裙子帮我推荐一下');
  add('assistant','您想找哪一类衣服，大概喜欢什么款式、预算多少呢？',{mode:'product-shopping',action:'clarify',clarification:{kind:'shopping',category:''}});
  const preference='我喜欢长裙你看着推荐就行';
  const second=productShoppingIntent(preference,history);
  assert.equal(second.key,'long-skirt');assert.equal(second.category,'长裙');assert.deepEqual(second.preferences,{length:'long',delegated:true});
  add('buyer',preference);
  add('assistant','您想找哪一类衣服，大概喜欢什么款式、预算多少呢？',{mode:'product-shopping',action:'clarify',clarification:{kind:'shopping',category:''}});
  const correction='我都说了我喜欢长裙啊，你听不懂吗';
  const third=productShoppingIntent(correction,history);
  assert.equal(third.key,'long-skirt');assert.deepEqual(third.preferences,{length:'long',delegated:true});
  add('buyer',correction);
  add('assistant','请您稍等，人工进一步核实。',{mode:'model',action:'handoff',handoffCategory:'manual',handoffBlocking:false});
  const link=productShoppingIntent('你弹链接啊',history);
  assert.equal(link.key,'long-skirt');assert.equal(link.requestLink,true);assert.deepEqual(link.preferences,{length:'long',delegated:true});
  const delegatedAgain=productShoppingIntent('随便，你看着推荐就行',history);
  assert.equal(delegatedAgain.key,'long-skirt');assert.equal(delegatedAgain.preferences.delegated,true);
});

test('specific skirt names and explicit length do not become competing garment categories',()=>{
  for(const [question,key,length]of [
    ['推荐一件连衣裙','dress',null],
    ['我喜欢连衣长裙，你看着推荐','dress','long'],
    ['我想买半身长裙','skirt-separate','long'],
    ['给我长款连衣裙链接','dress','long'],
    ['推荐裙子，我喜欢长裙','long-skirt','long'],
    ['不要短裙，给我长裙链接','long-skirt','long'],
    ['不要长裙，推荐短裙','skirt','short'],
  ]){
    const result=productShoppingIntent(question);
    assert.equal(result?.key,key,question);assert.equal(result.preferences?.length||null,length,question);
  }
  assert.equal(productShoppingIntent('推荐连衣裙或者半身裙').category,null);
  assert.equal(productShoppingIntent('我想买裙子，它是什么面料'),null);
});

test('common clothing categories keep their more specific names when generic garment words are redundant',()=>{
  for(const [question,key]of [
    ['帮我推荐裤子','pants'],['我想买阔腿裤','pants'],['我想买牛仔阔腿裤','jeans'],
    ['给我外套链接','outerwear'],['推荐羽绒服外套','down-jacket'],['推荐棉服外套','padded-jacket'],['推荐毛呢大衣外套','coat'],
    ['我想买上衣','top'],['推荐长袖衬衫上衣','shirt'],['我喜欢毛衣上衣','sweater'],['推荐一件卫衣上衣','hoodie'],
  ])assert.equal(productShoppingIntent(question)?.key,key,question);
});

test('known shopping preferences do not cross an ordinary new topic or mandatory reception boundary',()=>{
  const history=[{role:'buyer',body:'我喜欢长裙你看着推荐就行'},{role:'assistant',meta:{mode:'product-shopping',action:'clarify',clarification:{kind:'shopping',category:'长裙'}}}];
  const boundaries=[
    {role:'assistant',meta:{action:'handoff',handoffCategory:'invoice',handoffBlocking:true}},
    {role:'assistant',meta:{action:'handoff',handoffCategory:'after-sales',handoffBlocking:false}},
    {role:'assistant',meta:{action:'handoff',trainingRuleId:'owner-rule',handoffBlocking:false}},
    {role:'assistant',meta:{action:'answer',ordinaryConversation:{resetsOrderContext:true}}},
    {role:'human',body:'人工处理完毕'},
    {role:'system',body:'已交回AI'},
  ];
  for(const boundary of boundaries){
    const result=productShoppingIntent('你弹链接啊',[...history,boundary]);
    assert.equal(result?.category,null,JSON.stringify(boundary));assert.equal(result?.preferences,undefined);
  }
  const changed=productShoppingIntent('我现在喜欢牛仔裤，帮我推荐',[...history]);
  assert.equal(changed.key,'jeans');assert.equal(changed.preferences,undefined,'a new unrelated category cannot inherit skirt length or delegation');
});

test('a negative length correction clears older preferences and preserves only actual buyer exclusions',()=>{
  const history=[{role:'buyer',body:'我喜欢长裙'},{role:'assistant',meta:{action:'clarify',clarification:{kind:'shopping',category:'长裙'}}}];
  const changed=productShoppingIntent('不要长裙，我要半身裙',history);
  assert.equal(changed.key,'skirt-separate');assert.equal(changed.preferences?.length,undefined);
  assert.deepEqual(changed.preferences?.excludedLengths,['long']);
  const short=productShoppingIntent('短的',history);
  assert.equal(short.key,'skirt');assert.equal(short.preferences.length,'short');
  const noLong=productShoppingIntent('不要长的',history);
  assert.equal(noLong.key,'skirt');assert.equal(noLong.preferences.length,undefined);assert.deepEqual(noLong.preferences.excludedLengths,['long']);
  const positive=productShoppingIntent('不要短裙，喜欢长裙');
  assert.equal(positive.key,'long-skirt');assert.equal(positive.preferences.length,'long');assert.deepEqual(positive.preferences.excludedLengths,['short']);
  for(const question of ['不想要长裙，我要半身裙','不要给我长裙，推荐半身裙','别给我推荐长裙，半身裙也行']){
    const result=productShoppingIntent(question,history);
    assert.equal(result.key,'skirt-separate',question);assert.equal(result.preferences.length,undefined,question);assert.deepEqual(result.preferences.excludedLengths,['long'],question);
  }
});
