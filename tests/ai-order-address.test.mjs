import test from 'node:test';
import assert from 'node:assert/strict';
import {createAIOrderAddress,isAddressGuidanceEligible} from '../server/ai-order-address.mjs';

const now=Date.parse('2026-12-03T10:00:00.000Z'),checkedAt=new Date(now).toISOString();
const orderId='3700000000000000001',otherId='3700000000000000002';
const msg=(body,meta={},role='buyer')=>({id:'m-'+Math.random(),role,body,meta:JSON.stringify(meta)});
const card=id=>msg('[买家发送了订单卡片]',{remote:true,msgType:'order_share',orderCard:{id}});
const summary=id=>({id,status:20,statusLabel:'待发货',createdAt:checkedAt,products:[{title:id===orderId?'03498外套':'09597夹克',productId:'10001',sku:'米白色；L码'}]});
function fixture(){
  const state={buyer:{account_id:'shop',open_id:'buyer'},found:{accountId:'shop',orders:[summary(orderId)],checkedAt,lookbackDays:28,searchComplete:true,truncated:false},result:{accountId:'shop',order:{id:orderId,status:20,shippingState:'unshipped',deliveryMethod:0},packages:[],checkedAt,warnings:[]},error:null,onFind:null,onLookup:null},calls=[];
  const api=createAIOrderAddress({clock:()=>now,getBuyer:()=>state.buyer?structuredClone(state.buyer):null,logistics:{
    async discoverForBuyer(cid,input){calls.push({op:'discover',cid,input});if(state.onFind)state.onFind();return structuredClone(state.found);},
    async lookupForBuyer(cid,input){calls.push({op:'lookup',cid,input});if(state.onLookup)state.onLookup();if(state.error)throw state.error;return {...structuredClone(state.result),order:{...state.result.order,id:state.resultId||input.orderId}};},
    execute(){assert.fail('read-only address guidance must never execute an operation');},
  }});
  return {state,calls,prepare:input=>api.prepare({question:'帮我修改收货地址',history:[],currentMessages:[],accountId:'shop',conversationId:'chat',...input})};
}
const assistant=output=>msg(output.reply,output,'assistant');

test('unshipped guidance discovers and fresh-reads this buyer order without accepting a chat address',async()=>{
  const f=fixture(),output=await f.prepare({question:'帮我修改收货地址为广东省深圳市测试路10号，电话13812345678'});
  assert.deepEqual(f.calls.map(call=>call.op),['discover','lookup']);
  assert.equal(output.mode,'ai-order-address');assert.equal(output.action,'answer');assert.equal(output.orderAddress.state,'unshipped');assert.equal(output.orderAddress.writeEnabled,false);
  assert.match(output.reply,/正式申请/);assert.match(output.reply,/仓库已经处理/);assert.match(output.reply,/星号/);
  assert.doesNotMatch(JSON.stringify(output),/13812345678|测试路|已修改|修改成功了|已通知仓库/);
});

test('a supplied order card and full order number skip discovery but always verify the real order',async()=>{
  for(const input of [{currentMessages:[card(orderId)]},{question:'订单号'+orderId+'的地址填错了'}]){
    const f=fixture(),output=await f.prepare(input);
    assert.equal(output.orderAddress.orderId,orderId);assert.deepEqual(f.calls.map(call=>call.op),['lookup']);
  }
});

test('a fresh product card cannot supply the order for an address operation on a historical purchase',async()=>{
  const f=fixture(),output=await f.prepare({question:'这款想改一下地址',history:[card(orderId)],currentMessages:[msg('[商品卡片]',{msgType:'product_share',productCard:{id:'10001'}})]});
  assert.equal(output,null);assert.deepEqual(f.calls,[]);
});

test('ordinary shopping and explicit human or mixed protected operations preserve the original pipeline',async()=>{
  for(const question of ['推荐几款外套','帮我改地址并退款','修改地址，再开发票','帮我修改地址和取消订单','修改地址顺便换L码','帮我把L换M同时改地址','改下地址并给我催发货','改下地址并帮我联系仓库','我要人工帮我改地址','帮我改地址备注一下']){
    const f=fixture();assert.equal(await f.prepare({question}),null,question);assert.equal(f.calls.length,0);
  }
  const f=fixture();assert.equal(await f.prepare({eligible:false}),null);assert.equal(f.calls.length,0);
});

test('an unanswered earlier refund in the same buyer batch prevents an address exception',async()=>{
  for(const history of [[msg('我要退款')],[msg('上一句已处理',{},'assistant'),msg('顺便退差价')]]){
    const f=fixture();assert.equal(await f.prepare({history}),null);assert.equal(f.calls.length,0);
  }
  const f=fixture();assert.equal(await f.prepare({currentMessages:[msg('我要开发票'),msg('地址也改一下')]}),null);assert.equal(f.calls.length,0);
});

test('a completed prior refund does not forbid a separate new address question',async()=>{
  const f=fixture(),output=await f.prepare({history:[msg('我要退款'),msg('另一问题已处理',{},'human')]});
  assert.equal(output.mode,'ai-order-address');assert.equal(f.calls.length,2);
});

test('multiple orders ask for a choice and the numbered answer gets a fresh scoped read',async()=>{
  const f=fixture();f.state.found.orders=[summary(orderId),summary(otherId)];
  const first=await f.prepare();assert.equal(first.action,'clarify');assert.equal(first.orderAddressSelection.orders.length,2);assert.deepEqual(f.calls.map(call=>call.op),['discover']);
  const next=await f.prepare({question:'第2单',history:[assistant(first)]});
  assert.equal(next.orderAddress.orderId,otherId);assert.deepEqual(f.calls.map(call=>call.op),['discover','lookup']);
});

test('an incomplete discovery never selects a sole order automatically',async()=>{
  const f=fixture();f.state.found.searchComplete=false;f.state.found.truncated=true;
  const output=await f.prepare();assert.equal(output.action,'clarify');assert.match(output.reply,/还没查完整/);assert.equal(f.calls.length,1);
});

test('an empty complete discovery asks for the order instead of claiming an address has changed',async()=>{
  const f=fixture();f.state.found.orders=[];const output=await f.prepare();
  assert.equal(output.action,'clarify');assert.match(output.reply,/暂未找到对应订单/);assert.equal(output.orderAddress.writeEnabled,false);assert.equal(f.calls.length,1);
});

test('a freshly bound address order is re-read for a masked address follow-up',async()=>{
  const f=fixture(),first=await f.prepare();f.calls.length=0;
  const output=await f.prepare({question:'张** 138****5678，地址还是看不到吗',history:[assistant(first)]});
  assert.equal(output.orderAddress.orderId,orderId);assert.deepEqual(f.calls.map(call=>call.op),['lookup']);
  assert.doesNotMatch(JSON.stringify(output),/138\*\*\*\*5678|张\*\*/);
});

test('a new explicit order overrides the prior order while a human boundary ends the address continuation',async()=>{
  const f=fixture(),first=await f.prepare();f.calls.length=0;
  const output=await f.prepare({question:'帮我把这笔订单改地址',history:[assistant(first)],currentMessages:[card(otherId)]});
  assert.equal(output.orderAddress.orderId,otherId);assert.deepEqual(f.calls.map(call=>call.op),['lookup']);
  assert.equal(await f.prepare({question:otherId,history:[assistant(first),msg('人工处理',{},'human')]}),null);
});

test('a current two-order batch cannot arbitrarily select the first card',async()=>{
  const f=fixture(),output=await f.prepare({currentMessages:[card(orderId),card(otherId)]});
  assert.equal(output.action,'clarify');assert.equal(f.calls.length,0);
});

test('status20 with a parcel or ship timestamp requires fulfilment verification',async()=>{
  for(const extra of [{packages:[{waybillId:'SF001',trace:{available:false,events:[]}}]},{order:{status:20,shippingState:'unshipped',shipDoneAt:checkedAt}}]){
    const f=fixture();Object.assign(f.state.result,extra);const output=await f.prepare();
    assert.equal(output.action,'handoff');assert.equal(output.orderAddress.state,'fulfilment-unconfirmed');assert.match(output.reply,/仓库|处理/);assert.doesNotMatch(output.reply,/直接|已经揽收|已被快递接收|提交正式申请/);
  }
});

test('a waybill alone does not prove collection or authorize an address operation',async()=>{
  const f=fixture();f.state.result.order={status:30,shippingState:'shipped'};f.state.result.packages=[{deliveryName:'顺丰速运',waybillId:'SF001',trace:{available:false,status:null,events:[]}}];
  const output=await f.prepare();assert.equal(output.action,'handoff');assert.match(output.reply,/运单号不等于/);assert.doesNotMatch(output.reply,/已被快递接收|您可以联系快递/);
});

test('an actual collection trace provides the known courier and waybill as a conditional inquiry',async()=>{
  const f=fixture();f.state.result.order={status:30,shippingState:'shipped'};f.state.result.packages=[{deliveryName:'顺丰速运',waybillId:'SF001',trace:{available:true,status:2,events:[{status:2,time:checkedAt,description:'运输中'}]}}];
  const output=await f.prepare();assert.equal(output.action,'answer');assert.equal(output.orderAddress.state,'collected');assert.match(output.reply,/顺丰速运，SF001/);assert.match(output.reply,/是否可改、是否收费/);assert.match(output.reply,/不能保证/);assert.equal(output.orderAddress.writeEnabled,false);
});

test('partial shipment and multiple or signed parcels are not treated as an editable whole order',async()=>{
  for(const result of [{order:{status:21,shippingState:'partial'},packages:[]},{order:{status:30,shippingState:'shipped'},packages:[{},{}]},{order:{status:100,shippingState:'completed'},packages:[{trace:{available:true,status:5,events:[{status:5}]}}]}]){
    const f=fixture();Object.assign(f.state.result,result);const output=await f.prepare();assert.equal(output.action,'handoff');assert.doesNotMatch(output.reply,/提交正式申请|已修改|修改成功/);
  }
});

test('virtual, cancelled and unknown statuses never become unshipped approval advice',async()=>{
  for(const order of [{status:20,shippingState:'virtual',deliveryMethod:1},{status:250,shippingState:'cancelled'},{status:null,shippingState:'unknown'}]){
    const f=fixture();f.state.result.order=order;const output=await f.prepare();assert.equal(output.action,'handoff');assert.equal(output.orderAddress.state,'unknown');assert.doesNotMatch(output.reply,/目前显示还未发货/);
  }
});

test('stale or mismatched results and changed buyer scope cannot reveal order or trace details',async()=>{
  for(const variant of ['stale','shop','order','discovery-shop','changed-discovery','changed-lookup','wrong-owner']){
    const f=fixture();f.state.result.packages=[{waybillId:'PRIVATE-TRACE'}];
    if(variant==='stale')f.state.result.checkedAt=new Date(now-300001).toISOString();
    if(variant==='shop')f.state.result.accountId='other-shop';
    if(variant==='order')f.state.resultId=otherId;
    if(variant==='discovery-shop')f.state.found.accountId='other-shop';
    if(variant==='changed-discovery')f.state.onFind=()=>{f.state.buyer.open_id='another-buyer';};
    if(variant==='changed-lookup')f.state.onLookup=()=>{f.state.buyer.open_id='another-buyer';};
    if(variant==='wrong-owner')f.state.error=Object.assign(new Error('PRIVATE-ERROR'),{status:403});
    const output=await f.prepare();assert.equal(output.action,'clarify',variant);assert.equal(output.sources.length,0);assert.doesNotMatch(JSON.stringify(output),/PRIVATE/);
  }
});

test('API failure does not invent status or report a completed operation',async()=>{
  const f=fixture();f.state.error=new Error('PRIVATE-ERROR');const output=await f.prepare();
  assert.equal(output.action,'handoff');assert.equal(output.orderAddress.writeEnabled,false);assert.equal(output.orderAddress.unavailable,true);assert.doesNotMatch(JSON.stringify(output),/PRIVATE|已经发货|已修改|已通知/);
});

test('helper checks pending batch operations rather than only the final sentence',()=>{
  assert.equal(isAddressGuidanceEligible('改地址',[],[msg('发票怎么开'),msg('改地址')]),false);
  assert.equal(isAddressGuidanceEligible('改地址',[msg('退款'),msg('已结束',{},'assistant')]),true);
});

test('an ended or cancelled address flow never triggers an address read',async()=>{
  for(const question of ['不改地址了','地址不用改了','算了','不改了']){
    const f=fixture(),first=await f.prepare();f.calls.length=0;
    const output=await f.prepare({question,history:[assistant(first),msg('帮改地址')]});
    assert.equal(output,null,question);assert.equal(f.calls.length,0);
  }
});

test('a labelled or unlabelled replacement contact can continue the bound address flow without leaking it',async()=>{
  for(const question of ['贵州省*** 188****5678','13900001234','广东省深圳市合成测试路100号']){
    const f=fixture(),first=await f.prepare();f.calls.length=0;
    const output=await f.prepare({question,history:[assistant(first)]});
    assert.equal(output.mode,'ai-order-address');assert.deepEqual(f.calls.map(call=>call.op),['lookup']);assert.equal(JSON.stringify(output).includes(question),false);
  }
});

test('independent shopping answers and buyer-scope changes cannot reuse an older bound order',async()=>{
  const f=fixture(),first=await f.prepare();f.calls.length=0;f.state.found.orders=[];
  const output=await f.prepare({history:[assistant(first),msg('推荐裤子'),msg('给您推荐这条裤子',{mode:'product-recommendation',action:'answer'},'assistant')]});
  assert.equal(output.action,'clarify');assert.deepEqual(f.calls.map(call=>call.op),['discover']);
  f.calls.length=0;f.state.buyer.open_id='new-buyer';
  await f.prepare({question:'这单改地址',history:[assistant(first)]});assert.deepEqual(f.calls.map(call=>call.op),['discover']);
});

test('two cards in an unanswered historical batch cannot silently pick one order',async()=>{
  const f=fixture(),output=await f.prepare({history:[card(orderId),card(otherId)]});
  assert.equal(output.action,'clarify');assert.equal(f.calls.length,0);
});
