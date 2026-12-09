import test from 'node:test';
import assert from 'node:assert/strict';
import {createAILogistics,createOrderDispatchInspector} from '../server/ai-logistics.mjs';
import {classifyLogisticsIntent} from '../shared/logistics-intent.mjs';
import {productStockQuestion} from '../server/product-stock.mjs';
import {formatOfficialProductEvidence} from '../server/wechat/product-evidence.mjs';
import {approvedDispatchPolicy,verifiedPurchasedDispatchEstimate} from '../server/product-dispatch-policy.mjs';

const aid='purchased-shop',pid='10001790010',green='820001',black='820002',oid='374000000000055001',now=Date.parse('2026-11-30T04:00:00Z'),stamp=new Date(now).toISOString();
const card=(id=oid)=>({role:'buyer',body:'[买家发送了订单卡片]',meta:{remote:true,msgType:'order_share',orderCard:{id}}});
const query='咋没发货，直播不是说现货嘛';
function fixture({days=15,type=1,online=0,available=0,paidAt=new Date(now-2*86400000).toISOString()}={}){
  const raw={product_id:pid,status:5,title:'合成商品',spu_code:'synthetic',attrs:[],desc_info:{desc:'付款后48小时内发货'},spu_deliver_info:{is_spu_range:0},skus:[{sku_id:green,status:5,out_sku_id:'GREEN-L',sku_attrs:[{attr_key:'颜色分类',attr_value:'绿色'},{attr_key:'尺码',attr_value:'L'}],sku_deliver_info:{stock_type:type,full_payment_presale_delivery_type:0,full_payment_presale_delivery_time:days}},{sku_id:black,status:5,out_sku_id:'BLACK-M',sku_attrs:[{attr_key:'颜色分类',attr_value:'黑色'},{attr_key:'尺码',attr_value:'M'}],sku_deliver_info:{stock_type:0,full_payment_presale_delivery_type:0,full_payment_presale_delivery_time:0}}]};
  const evidence=()=>formatOfficialProductEvidence({accountId:aid,verifiedAccountId:aid,nativeProductId:pid,product:raw,dataType:1,fetchedAt:stamp,stockResponse:{errcode:0,data:{spu_stock_list:[{product_id:pid,sku_stock:[{sku_id:green,normal_stock_num:online},{sku_id:black,normal_stock_num:88}]}]}}});
  const officialProduct={accountId:aid,nativeProductId:pid,status:5};
  const state={card:null,inventory:null,policy:approvedDispatchPolicy([aid],new Date(now-86400000).toISOString())},calls=[];
  const order={id:oid,status:20,statusLabel:'待发货',shippingState:'unshipped',paidAt,products:[{productId:pid,skuId:green,title:'合成商品',sku:'颜色分类：绿色；尺码：L',attrs:[{name:'颜色分类',value:'绿色'},{name:'尺码',value:'L'}],count:1}]};
  const inspect=createOrderDispatchInspector({clock:()=>now,getPolicy:()=>state.policy,readProduct:async(accountId,id)=>{calls.push({op:'product',accountId,id});return state.card||{id:pid,accountId:aid,officialProduct,officialProductEvidence:evidence()};},readInventory:async input=>{calls.push({op:'inventory',...input});return state.inventory||{status:'verified',accountId:aid,nativeProductId:pid,companyId:'800001',warehouseId:'800002',warehouse:{id:'800002',companyId:'800001',name:'合成仓库'},complete:true,checkedAt:stamp,items:[{nativeSkuId:green,merchantCode:'GREEN-L',sysItemId:'5781',sysSkuId:'5782',availableStock:available,label:'绿色／L'}]};}});
  return {calls,state,order,raw,evidence,inspect,input:()=>({accountId:aid,order,checkedAt:stamp,question:query})};
}

test('the exact unshipped complaint and stock followup enter logistics rather than prospective stock or human routing',()=>{
  for(const question of [query,'怎么没发货，不是还有库存吗','咋没发货，不是有货吗']){const intent=classifyLogisticsIntent(question);assert.equal(intent.kind,'query',question);assert.equal(intent.queryType,'dispatch');assert.equal(productStockQuestion(question),false);}
  const history=[{role:'buyer',body:query,meta:{}},{role:'assistant',body:'请稍等人工',meta:{action:'handoff',handoffCategory:'manual'}},{role:'human',body:'发下订单',meta:{}},card(),{role:'human',body:'绿色的需要现做',meta:{}},{role:'system',body:'已交回 AI：从下一条买家消息开始自动接待。',meta:{}}];
  assert.equal(classifyLogisticsIntent('直播不是讲的现货嘛',history).queryType,'dispatch');
  for(const role of ['buyer','system']){const boundary={role,body:role==='buyer'?'我想买另一件外套':'已结束本次咨询',meta:role==='buyer'?{msgType:'product_share',productCard:{id:'10001999999'}}:{}};assert.equal(classifyLogisticsIntent('直播不是讲的现货嘛',[...history,boundary]).kind,'none');}
  for(const question of [query+'我要退款',query+'帮我改成黑色',query+'开票',query+'我要人工'])assert.equal(classifyLogisticsIntent(question).kind,'human');
});

test('purchased green L uses only its exact SKU; zero stock keeps an explicit presale window without borrowing black M stock',async()=>{
  const f=fixture(),result=await f.inspect(f.input());assert.equal(result.action,'answer');assert.match(result.reply,/绿色L码/);assert.match(result.reply,/没有现货/);assert.match(result.reply,/付款后10天左右/);assert.doesNotMatch(result.reply,/黑色|仓库|快麦|明天|直播.{0,5}(?:承诺|说的对)/);assert.equal(result.orderDispatch.products[0].warehouseAvailable,0);assert.deepEqual(f.calls.find(row=>row.op==='inventory').matchingSkuIds,[green]);assert.ok(result.sources.some(row=>row.source==='kuaimai-warehouse-stock'));assert.ok(result.sources.some(row=>row.source==='merchant-approved-dispatch-policy'));
});

test('10/7-day official templates retain approved paid-order estimates at zero online and warehouse stock',async()=>{
  for(const [days,pattern]of [[10,/5—7天/],[7,/3—5天/]]){const f=fixture({days}),result=await f.inspect(f.input());assert.match(result.reply,pattern);assert.match(result.reply,/付款后/);assert.equal(result.orderDispatch.products[0].merchantDispatchPolicy.configuredDays,days);}
  const f=fixture({type:0,days:15}),result=await f.inspect(f.input());assert.doesNotMatch(result.reply,/预售|10天|明天/);assert.match(result.reply,/未核实|还没核实/);
});

test('only today-paid exact ready-stock with explicit 48-hour details and verified positive ERP stock gets tomorrow as an estimate',async()=>{
  const f=fixture({type:0,days:0,online:8,available:8,paidAt:new Date(now-3600000).toISOString()}),result=await f.inspect(f.input());assert.match(result.reply,/今天付款/);assert.match(result.reply,/预计明天内/);assert.match(result.reply,/还没发出/);assert.doesNotMatch(result.reply,/一定|保证/);
  const old=fixture({type:0,days:0,online:8,available:8}),older=await old.inspect(old.input());assert.match(older.reply,/48小时/);assert.doesNotMatch(older.reply,/明天/);
  f.state.inventory={status:'unavailable'};const unknown=await f.inspect(f.input());assert.doesNotMatch(unknown.reply,/明天|目前有现货/);
});

test('a page-level 48-hour statement limited to another color or size never becomes the purchased green-L promise',async()=>{
  const f=fixture({type:0,days:0,online:10,available:10,paidAt:stamp}),warehouse={status:'verified',complete:true,accountId:aid,nativeProductId:pid,checkedAt:stamp,items:[{nativeSkuId:green,availableStock:10}]};
  const estimate=()=>verifiedPurchasedDispatchEstimate({officialProduct:{accountId:aid,nativeProductId:pid,status:5},officialProductEvidence:[f.evidence()],accountId:aid,matchingSkuIds:[green],policy:f.state.policy,warehouse,clock:()=>now});
  f.raw.desc_info.desc='本款48小时内发货。';assert.equal(estimate()?.kind,'spot-48-hours');assert.match((await f.inspect(f.input())).reply,/预计明天内/);
  for(const description of ['黑色款48小时内发货，绿色款发货时间未确认。','M码48小时内发货，L码发货时间未确认。','颜色黑色：48小时内发货。','尺码M：48小时内发货。']){
    f.raw.desc_info.desc=description;assert.equal(estimate(),null,description);const result=await f.inspect(f.input());assert.doesNotMatch(result.reply,/明天|48小时/,description);assert.equal(result.orderDispatch.products[0].nativeSkuId,green);assert.match(result.reply,/目前有现货/);
  }
});

test('stale, foreign product/ERP facts and unauthorized policy cannot manufacture stock or a dispatch date',async()=>{
  for(const variant of ['foreign-product','stale','foreign-erp','policy']){
    const f=fixture({available:8});if(variant==='foreign-product')f.state.card={id:pid,accountId:'other',officialProduct:{accountId:'other',nativeProductId:pid,status:5},officialProductEvidence:f.evidence()};
    if(variant==='stale'){const evidence=f.evidence();evidence.fetchedAt=new Date(now-600001).toISOString();f.state.card={id:pid,accountId:aid,officialProduct:{accountId:aid,nativeProductId:pid,status:5},officialProductEvidence:evidence};}
    if(variant==='foreign-erp')f.state.inventory={status:'verified',accountId:'other',nativeProductId:pid,complete:true,items:[{nativeSkuId:green,availableStock:100}]};
    if(variant==='policy')f.state.policy=approvedDispatchPolicy(['other'],new Date(now-1000).toISOString());
    const result=await f.inspect(f.input());assert.doesNotMatch(result.reply,/明天|目前有现货/,variant);if(['foreign-product','stale','policy'].includes(variant))assert.doesNotMatch(result.reply,/10天/,variant);
  }
});

test('already shipped, unpaid, ambiguous multi-line and expired paid-order windows do not turn into a new tomorrow promise',async()=>{
  const f=fixture();for(const status of [10,21,30,100,250])assert.equal(await f.inspect({...f.input(),order:{...f.order,status}}),null);
  const old=fixture({days:7,paidAt:new Date(now-10*86400000).toISOString()}),result=await old.inspect(old.input());assert.match(result.reply,/已超过这个参考时效/);assert.doesNotMatch(result.reply,/明天/);
  const many=await f.inspect({...f.input(),order:{...f.order,products:Array(4).fill(f.order.products[0])}});assert.equal(many.action,'clarify');assert.match(many.reply,/第几件/);assert.equal(f.calls.length,0);
});

test('a recent order card survives staff stock comments and returning to AI only as a candidate for a new ownership lookup',async()=>{
  const f=fixture(),calls=[],buyer={account_id:aid,open_id:'scoped-buyer'};
  const service=createAILogistics({getBuyer:()=>buyer,inspectDispatch:f.inspect,logistics:{findOrdersForBuyer:async()=>assert.fail('Do not search when this topic already contains one order card'),lookupForBuyer:async(cid,input)=>{calls.push(input);return {accountId:aid,order:f.order,checkedAt:stamp,packages:[],warnings:[]};}}});
  const history=[{role:'buyer',body:query,meta:{}},{role:'human',body:'把订单发过来',meta:{}},card(),{role:'human',body:'黑色现货，绿色现做',meta:{}},{role:'system',body:'已交回 AI：从下一条买家消息开始自动接待。',meta:{}}];
  const result=await service.prepare({accountId:aid,conversationId:'chat',question:'直播不是讲的现货嘛',history});assert.equal(result.mode,'ai-logistics');assert.equal(result.action,'answer');assert.deepEqual(calls,[{orderId:oid}]);assert.equal(result.orderDispatch.products[0].nativeSkuId,green);assert.match(result.reply,/没有现货/);
});

test('a four-item order clarification accepts only the latest same-shop 第N件 choice and re-reads its current live SKU',async()=>{
  const f=fixture(),lookupCalls=[],buyer={account_id:aid,open_id:'buyer'};
  f.order.products=[{...f.order.products[0],skuId:black},f.order.products[0],{...f.order.products[0],skuId:'820003'},{...f.order.products[0],skuId:'820004'}];
  const service=createAILogistics({getBuyer:()=>buyer,inspectDispatch:f.inspect,logistics:{findOrdersForBuyer:async()=>assert.fail('Current order card is available'),lookupForBuyer:async(cid,input)=>{lookupCalls.push(input);return {accountId:aid,order:structuredClone(f.order),checkedAt:stamp,packages:[],warnings:[]};}}});
  const base={accountId:aid,conversationId:'chat',history:[{role:'buyer',body:query,meta:{}},card()]},ask=await service.prepare({...base,question:query});
  assert.equal(ask.action,'clarify');assert.match(ask.reply,/第几件/);assert.equal(f.calls.length,0);
  const prompt={role:'assistant',body:ask.reply,meta:ask},history=[...base.history,prompt];assert.equal(classifyLogisticsIntent('第2件',history).kind,'query');
  const selected=await service.prepare({...base,history,question:'第2件'});assert.equal(selected.action,'answer');assert.equal(lookupCalls.length,2);assert.deepEqual(f.calls.filter(row=>row.op==='inventory').map(row=>row.matchingSkuIds),[[green]]);assert.equal(selected.orderDispatch.selectedProductIndex,1);assert.equal(selected.orderDispatch.products[0].nativeSkuId,green);
  f.order.products[1]={...f.order.products[1],skuId:black};f.calls.length=0;
  const fresh=await service.prepare({...base,history,question:'第二款'});assert.equal(lookupCalls.length,3);assert.deepEqual(f.calls.filter(row=>row.op==='inventory').map(row=>row.matchingSkuIds),[[black]]);assert.equal(fresh.orderDispatch.products[0].nativeSkuId,black);
  const foreign={...prompt,meta:{...ask,orderDispatch:{...ask.orderDispatch,accountId:'different-shop'}}};const before=lookupCalls.length;assert.equal(await service.prepare({...base,history:[...base.history,foreign],question:'第2件'}),null);assert.equal(lookupCalls.length,before);
  for(const role of ['human','system'])assert.equal(await service.prepare({...base,history:[...history,{role,body:'已处理',meta:{}}],question:'第2件'}),null);
});

test('an invalid ordinal rechecks the order and gives its exact valid range without reading or substituting any SKU',async()=>{
  const f=fixture(),buyer={account_id:aid,open_id:'buyer'},lookups=[];f.order.products=Array.from({length:4},(_,index)=>({...f.order.products[0],skuId:String(820001+index)}));
  const service=createAILogistics({getBuyer:()=>buyer,inspectDispatch:f.inspect,logistics:{findOrdersForBuyer:async()=>assert.fail('Order is already known'),lookupForBuyer:async(cid,input)=>{lookups.push(input);return {accountId:aid,order:structuredClone(f.order),checkedAt:stamp,packages:[],warnings:[]};}}});
  const base={accountId:aid,conversationId:'chat',history:[card()]},ask=await service.prepare({...base,question:query}),history=[card(),{role:'assistant',body:ask.reply,meta:ask}];
  for(const question of ['第9件','第0款']){const output=await service.prepare({...base,history,question});assert.equal(output.action,'clarify');assert.equal(output.orderDispatch.reason,'invalid-product-ordinal');assert.match(output.reply,/1—4/);assert.equal(f.calls.length,0);}
  assert.equal(lookups.length,3);
  for(const question of ['第2件，帮我退款','第2件，我要开票','第2件，我要人工'])assert.equal(await service.prepare({...base,history,question}),null);
});
