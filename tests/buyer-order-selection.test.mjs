import test from 'node:test';
import assert from 'node:assert/strict';
import {buyerOrderOptions,buyerOrderOrdinal,matchBuyerOrderOptions,pendingBuyerOrderSelection,buyerOrderChoiceReply,buyerOrderLookbackDays} from '../shared/buyer-order-selection.mjs';
import {classifyLogisticsIntent} from '../shared/logistics-intent.mjs';
import {orderPriceInquiry} from '../shared/order-price-intent.mjs';

const now=Date.parse('2026-12-02T04:00:00Z'),oid='374000000000000001',other='374000000000000002';
const product=(code,color,size)=>({productId:code==='49921'?'100001':'100002',skuId:code==='49921'?'201':'202',title:code+'测试冬季外套',sku:'颜色分类：'+color+'；尺码：'+size+'(110-130斤)',attrs:[{name:'颜色分类',value:color},{name:'尺码',value:size+'(110-130斤)'}]});
const orders=[{id:oid,status:20,statusLabel:'待发货',createdAt:'2026-12-01T02:00:00Z',products:[product('49921','黑色','M')]},{id:other,status:30,statusLabel:'待收货',createdAt:'2026-11-30T02:00:00Z',products:[product('04391','白色','L')]}];
const discovery={accountId:'shop',lookbackDays:28,checkedAt:new Date(now).toISOString(),orders,searchComplete:true,truncated:false};
const pending=(mode='ai-logistics',changes={})=>({role:'assistant',body:'请选择',meta:{...buyerOrderChoiceReply({mode,question:mode==='ai-logistics'?'我的订单还没发货，查一下':'我昨天买贵了，现在便宜了',accountId:'shop',discovery}),...changes}});

test('buyer order summaries strip private/raw fields and retain only bounded item selection details',()=>{
  const input=structuredClone(discovery);input.orders[0].openid='PRIVATE';input.orders[0].address='PRIVATE';input.orders[0].products[0].phone='PRIVATE';
  const output=buyerOrderOptions(input);assert.equal(output.length,2);assert.equal(JSON.stringify(output).includes('PRIVATE'),false);assert.equal(output[0].products[0].title,orders[0].products[0].title);
});

test('order ordinals are a separate namespace from the existing item ordinals',()=>{
  for(const value of ['第2单','第二单','2','第二笔','选第2单'])assert.equal(buyerOrderOrdinal(value),2,value);
  for(const value of ['第2件','第2款','退款第二单','123456789012345678','0','21','2选1'])assert.equal(buyerOrderOrdinal(value),null,value);
});

test('exact style plus actual SKU constraints narrow the buyer orders without preferring the first/latest',()=>{
  for(const [q,id] of [['04391那单',other],['款号04391',other],['白色L码',other],['黑色M码',oid]]){
    const result=matchBuyerOrderOptions(buyerOrderOptions(discovery),q);assert.equal(result.hasConstraint,true,q);assert.deepEqual(result.orders.map(order=>order.id),[id],q);
  }
  assert.deepEqual(matchBuyerOrderOptions(orders,'查我的订单').orders.map(order=>order.id),[oid,other]);
  assert.equal(matchBuyerOrderOptions(orders,'蓝色M码').orders.length,0);
  assert.equal(matchBuyerOrderOptions(orders,'款号49999').orders.length,0);
  for(const question of ['白色M码','黑色均码','黑色XXS','杏色M码','颜色是烟墨色M码','不是04391那单','不要黑色那单']){
    const result=matchBuyerOrderOptions(orders,question);assert.equal(result.hasConstraint,true,question);assert.equal(result.orders.length,0,question);
  }
});

test('known product cards filter exact native IDs only and never fabricate a selected order',()=>{
  assert.deepEqual(matchBuyerOrderOptions(orders,'查这个商品的订单',[{role:'buyer',meta:{productCard:{id:'100002'}}}]).orders.map(order=>order.id),[other]);
  assert.equal(matchBuyerOrderOptions(orders,'查这个商品的订单',[{role:'buyer',meta:{productCard:{id:'99999'}}}]).orders.length,0);
});

test('color annotations in real order SKU labels do not hide the actual requested color',()=>{
  for(const label of ['浅灰色【加绒加厚】','浅灰色(加绒加厚)','浅灰色（加绒加厚）']){
    const found=structuredClone(discovery);found.orders[0].products=[product('49921',label,'XL')];
    const result=matchBuyerOrderOptions(buyerOrderOptions(found),'浅灰色XL');
    assert.equal(result.hasConstraint,true,label);assert.deepEqual(result.orders.map(order=>order.id),[oid],label);
  }
});

test('a direct second-order choice restores only the immediate scoped lookup question',()=>{
  const result=pendingBuyerOrderSelection('第2单',[pending()],{accountId:'shop',mode:'ai-logistics',now});assert.equal(result.selected,other);assert.match(result.question,/还没发货/);
  assert.equal(classifyLogisticsIntent('第2单',[pending()]).kind,'query');
  assert.ok(orderPriceInquiry('第2单',[pending('ai-order-price')]));
});

test('multiple same-style orders remain ambiguous until SKU or an explicit displayed ordinal distinguishes them',()=>{
  const same=structuredClone(discovery);same.orders[1].products=[product('49921','黑色','M')];
  const message={role:'assistant',meta:buyerOrderChoiceReply({mode:'ai-logistics',question:'还没发货',accountId:'shop',discovery:same})};
  const result=pendingBuyerOrderSelection('49921',[message],{accountId:'shop',now});assert.equal(result.selected,null);
  assert.equal(pendingBuyerOrderSelection('第2单',[message],{accountId:'shop',now}).selected,other);
});

test('an incomplete discovered list cannot silently make a matching item unique, while an explicit listed choice remains selectable',()=>{
  const partial=structuredClone(discovery);partial.orders=[orders[0]];partial.searchComplete=false;partial.truncated=true;
  const message={role:'assistant',meta:buyerOrderChoiceReply({mode:'ai-logistics',question:'订单还没发货',accountId:'shop',discovery:partial})};
  assert.equal(pendingBuyerOrderSelection('黑色M码',[message],{accountId:'shop',now}).selected,null);
  assert.equal(pendingBuyerOrderSelection('第1单',[message],{accountId:'shop',now}).selected,oid);
  assert.match(message.meta.reply,/还没查完整/);
});

test('a pending order list cannot override other shops, age limits, human/system boundaries or new business',()=>{
  const message=pending();
  assert.equal(pendingBuyerOrderSelection('第2单',[message],{accountId:'other',now}),null);
  assert.equal(pendingBuyerOrderSelection('第2单',[message],{accountId:'shop',now:now+31*60000}),null);
  for(const role of ['human','system'])assert.equal(pendingBuyerOrderSelection('第2单',[message,{role,body:'已处理'}],{accountId:'shop',now}),null);
  for(const q of ['我要退款','帮我开发票','我要人工','推荐羽绒服','我还没下单','这款什么面料','M码穿什么体重'])assert.equal(pendingBuyerOrderSelection(q,[message],{accountId:'shop',now}),null,q);
  for(const changes of [{trainingRuleId:'reviewed-handoff'},{handoffBlocking:true},{endsPreviousTopic:true}])assert.equal(pendingBuyerOrderSelection('第2单',[pending('ai-logistics',changes)],{accountId:'shop',now}),null);
});

test('old dated orders widen the bounded search while prospective order questions stay out of bought-order routing',()=>{
  for(const q of ['上个月那单','一个月前买的','11月1号下的单','60天前买的'])assert.equal(buyerOrderLookbackDays(q,now),90,q);
  assert.equal(buyerOrderLookbackDays('昨天买的',now),28);
  for(const q of ['查一下我的订单','帮我查订单','我买的那单呢'])assert.equal(classifyLogisticsIntent(q).kind,'query',q);
  assert.equal(classifyLogisticsIntent('我还没下单，今天拍多久发货').kind,'none');
});

test('new product cards and prospective SKU questions end a pending order choice',()=>{
  for(const mode of ['ai-logistics','ai-order-price']){
    const history=[pending(mode)];
    for(const question of ['白色L码下单后什么时候能发货','白色L码有现货吗','白色L码什么时候补货','这款白色L有什么颜色','你可以退下了','不用回复了']){
      assert.equal(pendingBuyerOrderSelection(question,history,{accountId:'shop',mode,now}),null,mode+' '+question);
    }
    // Some normalized messages have card metadata without msgType. They
    // still cannot turn a new item reference into an old order selection.
    const next={id:'new-product',role:'buyer',body:'白色L码',meta:{productCard:{id:'100002'}}};
    assert.equal(pendingBuyerOrderSelection('白色L码',history,{accountId:'shop',mode,now,currentMessages:[next]}),null);
    assert.equal(pendingBuyerOrderSelection('第2单',[...history,next],{accountId:'shop',mode,now}),null);
    assert.equal(pendingBuyerOrderSelection('第2单',[...history,{role:'buyer',body:'白色L码下单后什么时候能发货'}],{accountId:'shop',mode,now}),null);
    assert.equal(pendingBuyerOrderSelection('白色L码',history,{accountId:'shop',mode,now}).selected,other);
    const typed={id:'typed-choice',role:'buyer',body:'04391',meta:{msgType:'text',productMatch:{status:'matched',productId:'local-product'}}};
    assert.equal(pendingBuyerOrderSelection('04391',history,{accountId:'shop',mode,now,currentMessages:[typed]}).selected,other);
  }
});
