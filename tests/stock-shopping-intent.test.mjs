import test from 'node:test';
import assert from 'node:assert/strict';
import {stockShoppingIntent} from '../shared/stock-shopping-intent.mjs';
import {DEFAULT_RECOMMENDATION_LIMIT,MAX_RECOMMENDATION_LIMIT} from '../shared/recommendation-limits.mjs';

const buyer=(body,meta={})=>({role:'buyer',body,meta:JSON.stringify(meta)});
const clarify=(question,extra={})=>({role:'assistant',body:'您要冬季黑色5XL还是别的条件？',meta:JSON.stringify({mode:'stock-shopping',action:'clarify',clarification:{kind:'stock-shopping',question},...extra})});
const completed=(question,extra={})=>({role:'assistant',body:'这是三款本店现货。',meta:JSON.stringify({mode:'stock-shopping',action:'answer',remote:true,delivery:'sent',sentAt:new Date().toISOString(),stockShopping:{question},...extra})});

test('the reported catalog queries distinguish stock, fast dispatch and tomorrow without a product category requirement',()=>{
  const fast=stockShoppingIntent('有什么发货快的冬季款吗');
  assert.equal(fast.stockShopping,true);assert.equal(fast.season,'winter');assert.equal(fast.dispatch,'fast');assert.equal(fast.inStock,true);assert.equal(fast.maxResults,6);assert.equal(fast.category,null);
  const tomorrow=stockShoppingIntent('哪些款明天能发冬季的');assert.equal(tomorrow.dispatch,'tomorrow');assert.equal(tomorrow.season,'winter');
  for(const question of ['有哪些是现货','帮我找几款现货外套','有现货的裤子吗','有发货快的冬季款吗','有没有明天能发的冬季款'])assert.equal(stockShoppingIntent(question)?.stockShopping,true,question);
});

test('explicit temperature units are weather conditions, never 5XL or an ambiguous size',()=>{
  for(const unit of ['5°','5℃','5度','5°C','5°c']){
    const result=stockShoppingIntent('有哪些是现货要'+unit+'穿的');
    assert.equal(result.temperatureC,5,unit);assert.equal(result.size,null,unit);assert.equal(result.season,'winter',unit);assert.equal(result.ambiguousNumber,undefined,unit);
  }
  assert.equal(stockShoppingIntent('有哪些现货适合-5℃穿').temperatureC,-5);
  const mild=stockShoppingIntent('有哪些现货适合20度穿');assert.equal(mild.temperatureC,20);assert.equal(mild.season,null);assert.equal(mild.size,null);
});

test('5码 and a unitless 5 remain ambiguous rather than silently becoming five XL',()=>{
  for(const question of ['有哪些是现货要5码穿的','有哪些是现货要五码穿的'])assert.deepEqual(stockShoppingIntent(question).size,{value:'5码',ambiguous:true});
  const bare=stockShoppingIntent('有哪些现货要5穿的');assert.equal(bare.ambiguousNumber,5);assert.equal(bare.size,null);assert.equal(bare.temperatureC,undefined);
});

test('unambiguous XL and 个加 forms normalize while conflicting size alternatives remain ambiguous',()=>{
  for(const size of ['5XL','5 xl','五个加','5个加','XXXXX L'])assert.deepEqual(stockShoppingIntent('推荐几款现货外套，要'+size).size,{value:'5XL',ambiguous:false},size);
  assert.deepEqual(stockShoppingIntent('有哪些现货5XL或者6XL').size,{value:'5XL/6XL',ambiguous:true});
  assert.deepEqual(stockShoppingIntent('推荐几款现货，要5XL，不要6XL').size,{value:'5XL',ambiguous:false});
});

test('specific product stock questions never become a fresh multi-item catalog recommendation',()=>{
  const history=[completed('有哪些冬季现货外套5XL')];
  for(const question of ['这款现货吗','这件外套明天能发吗','这条裤子还有哪些码是现货','它发货快吗','商品ID：10001669089353是现货吗','款号49763现货吗','https://store.weixin.qq.com/shop/a/item 现货吗']){
    assert.equal(stockShoppingIntent(question),null,question);assert.equal(stockShoppingIntent(question,history),null,question);
  }
  assert.equal(stockShoppingIntent('这款没货，还有哪些款是现货')?.stockShopping,true);
});

test('an explicit ordinal follow-up to delivered cards stays outside fresh stock discovery',()=>{
  const original='推荐6款冬季现货外套',history=[buyer(original),completed(original,{productCards:Array.from({length:6},(_,index)=>({id:String(20001+index),accountId:'shop-stock',status:5}))})];
  for(const question of ['第一款还有现货吗','第四款还有现货吗','4号还有现货吗']){
    assert.equal(stockShoppingIntent(question,history),null,question+' must reach exact delivered-card resolution');
  }
});

test('order logistics and required human, invoice and after-sales operations remain separate',()=>{
  for(const question of ['我下单的明天能发吗','我已经买了哪些明天能发','我的订单有哪些是现货','订单号374000000000000，明天能发吗','有哪些冬季现货，帮我开发票','给我推荐现货，然后转人工客服','帮我找现货，我要退款','有哪些现货可以改收货地址','不要现货，推荐预售外套'])assert.equal(stockShoppingIntent(question),null,question);
});

test('stock-shopping clarifications carry only the buyer conditions and allow explicit size corrections',()=>{
  const original='哪些款明天能发冬季的，要5码',history=[buyer(original),clarify(original)];
  const explicit=stockShoppingIntent('五个加',history);assert.equal(explicit.dispatch,'tomorrow');assert.equal(explicit.season,'winter');assert.deepEqual(explicit.size,{value:'5XL',ambiguous:false});
  const style=stockShoppingIntent('裤子',history);assert.equal(style.key,'pants');assert.equal(style.season,'winter');assert.deepEqual(style.size,{value:'5码',ambiguous:true});
  const plain='有哪些是现货',noAssumptions=stockShoppingIntent('M',[buyer(plain),clarify(plain)]);assert.equal(noAssumptions.season,null);assert.equal(noAssumptions.color,undefined);assert.deepEqual(noAssumptions.size,{value:'M',ambiguous:false});
});

test('a temperature clarification clears an earlier ambiguous numeral without losing a real explicit size',()=>{
  const original='有哪些现货，要5码穿的',result=stockShoppingIntent('5度穿的',[buyer(original),clarify(original)]);
  assert.equal(result.temperatureC,5);assert.equal(result.size,null);assert.equal(result.season,'winter');
  const sized='有哪些现货5XL',sizedResult=stockShoppingIntent('5度穿的',[buyer(sized),clarify(sized)]);assert.deepEqual(sizedResult.size,{value:'5XL',ambiguous:false});assert.equal(sizedResult.temperatureC,5);
});

test('fully delivered dedicated recommendations support more requests with the original buyer criteria',()=>{
  const original='有什么发货快的冬季黑色5XL羽绒服';
  for(const question of ['还有吗','再推荐几款','还有别的吗','再来3款']){
    const result=stockShoppingIntent(question,[buyer(original),completed(original)]);assert.equal(result?.season,'winter',question);assert.equal(result.dispatch,'fast',question);assert.equal(result.color,'黑色',question);assert.equal(result.key,'down-jacket',question);assert.deepEqual(result.size,{value:'5XL',ambiguous:false});
  }
});

test('failed, queued, preview, partial and malformed completed responses cannot establish stock-shopping continuation',()=>{
  const original='有哪些现货冬季款';
  for(const extra of [{delivery:'queued',deliveredParts:1},{delivery:'failed',deliveredParts:1},{delivery:'cancelled'},{remote:false},{sentAt:undefined},{sentAt:'invalid'},{mode:'model'}, {stockShopping:{question:'请买家选冬季5XL'}}])assert.equal(stockShoppingIntent('还有吗',[completed(original,extra)]),null,JSON.stringify(extra));
  assert.equal(stockShoppingIntent('还有吗',[{role:'assistant',body:'有哪些现货冬季款',meta:JSON.stringify({action:'clarify',clarification:{kind:'shopping',question:original}})}]),null);
});

test('human, system, new cards, other media and actual orders bound the shopping task',()=>{
  const original='有哪些冬季现货',base=[buyer(original),clarify(original)];
  const boundaries=[{role:'human',body:'人工已处理',meta:'{}'},{role:'system',body:'已交回AI',meta:'{}'},buyer('[商品卡片] 10001669089353',{msgType:'product_share',productCard:{id:'10001669089353'}}),buyer('[订单卡片]',{msgType:'order_share'}),buyer('[图片]',{msgType:'image'}),buyer('我已经下单了，查下物流')];
  for(const boundary of boundaries)assert.equal(stockShoppingIntent('再推荐几款',[...base,boundary]),null,boundary.body);
});

test('category specificity, color and bounded counts are extracted without treating size five as five cards',()=>{
  const result=stockShoppingIntent('推荐2款现货黑色牛仔阔腿裤5XL');assert.equal(result.key,'jeans');assert.equal(result.category,'牛仔裤');assert.equal(result.color,'黑色');assert.equal(result.maxResults,2);
  assert.equal(stockShoppingIntent('推荐5款现货外套').maxResults,5);assert.equal(stockShoppingIntent('推荐现货，要5XL').maxResults,6);
});

test('requested counts above three are honored up to the shared cap without confusing size or temperature with count',()=>{
  assert.equal(DEFAULT_RECOMMENDATION_LIMIT,6);assert.equal(MAX_RECOMMENDATION_LIMIT,8);
  for(const [question,count]of [['推荐1款现货外套',1],['推荐两款现货外套',2],['推荐4款现货外套',4],
    ['随机推荐6款冬季现货外套',6],['推荐八款现货外套',8],['推荐十款现货外套',8],['推荐12款现货外套',8]]){
    assert.equal(stockShoppingIntent(question)?.maxResults,count,question);
  }
  for(const question of ['有哪些现货要5XL','有哪些现货要五个加','有哪些现货要5℃穿的','有哪些现货要5码穿的']){
    assert.equal(stockShoppingIntent(question)?.maxResults,6,question);
  }
});

test('an explicit larger follow-up keeps the buyer stock, season, size and color criteria',()=>{
  const original='推荐4款冬季黑色5XL现货外套',result=stockShoppingIntent('再推荐6款',[buyer(original),completed(original)]);
  assert.equal(result.maxResults,6);assert.equal(result.season,'winter');assert.equal(result.color,'黑色');assert.equal(result.category,'外套');
  assert.deepEqual(result.size,{value:'5XL',ambiguous:false});assert.equal(result.inStock,true);
});
