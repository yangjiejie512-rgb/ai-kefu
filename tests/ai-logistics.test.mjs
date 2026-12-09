import test from 'node:test';
import assert from 'node:assert/strict';
import {createAILogistics,formatLogisticsReply} from '../server/ai-logistics.mjs';

const oid='3700000000000000001',other='3700000000000000002';
const result=(extra={})=>({order:{id:oid,status:20,statusLabel:'待发货',shippingState:'unshipped',createdAt:'2026-11-17T03:00:00.000Z'},packages:[],checkedAt:'2026-11-27T07:30:00.000Z',warnings:[],...extra});
const parcel=(extra={})=>({deliveryName:'顺丰速运',waybillId:'SF111',shippedAt:'2026-11-27T06:00:00.000Z',trace:{available:false,status:null,events:[],source:'none',message:'当前无可核实轨迹'},...extra});
const buyerMessage=(id,body,meta={})=>({id,role:'buyer',body,meta:JSON.stringify(meta)});
const card=(id=oid)=>buyerMessage('card-'+id,'[买家发送了订单卡片]',{remote:true,msgType:'order_share',orderCard:{id}});
const clarification=()=>({id:'ask',role:'assistant',body:'请发订单卡片',meta:JSON.stringify({action:'clarify',clarification:{kind:'logistics',question:'我买了十天了还没发货，帮我查查。'}})});
function fixture(){
  const state={buyer:{account_id:'shop',open_id:'buyer'},found:{candidates:[{id:oid}],searchComplete:true,truncated:false},result:result(),error:null,onFind:null,onLookup:null},calls=[];
  const service=createAILogistics({getBuyer:()=>state.buyer?structuredClone(state.buyer):null,logistics:{
    listForBuyer:()=>assert.fail('a local card alone must not bypass automatic discovery'),
    findOrdersForBuyer:async(cid,input)=>{calls.push({op:'find',cid,input});if(state.onFind)await state.onFind();return structuredClone(state.found);},
    lookupForBuyer:async(cid,input)=>{calls.push({op:'lookup',cid,input});if(state.onLookup)await state.onLookup();if(state.error)throw state.error;return {...structuredClone(state.result),order:{...structuredClone(state.result.order),id:input.orderId}};},
  }});
  return {state,calls,prepare:extra=>service.prepare({question:'我买了十天了还没发货，帮我查一下。',history:[],currentMessages:[],conversationId:'chat',accountId:'shop',...extra})};
}

test('a ten-day shipping inquiry finds one verified recent candidate then looks up its real order',async()=>{
  const f=fixture(),output=await f.prepare();assert.equal(output.action,'answer');assert.equal(output.mode,'ai-logistics');assert.equal(output.logistics.orderId,oid);assert.match(output.reply,/尚未发货/);assert.doesNotMatch(output.reply,/人工|预计明天|保证/);
  assert.deepEqual(f.calls,[{op:'find',cid:'chat',input:{lookbackDays:28,maxCandidates:5}},{op:'lookup',cid:'chat',input:{orderId:oid}}]);assert.equal(output.sources[0].source,'wechat-order-logistics');
});

test('old local card candidates cannot become the only recent order when the official recent search is empty',async()=>{
  const f=fixture();f.state.found={candidates:[{id:other}],recentCandidates:[],searchComplete:true,truncated:false};
  const output=await f.prepare();assert.equal(output.action,'clarify');assert.deepEqual(f.calls.map(call=>call.op),['find']);assert.equal(output.logistics,undefined);
});

test('a new order mentioned today cannot inherit the previous completed logistics order',async()=>{
  const f=fixture();f.state.found={candidates:[{id:other},{id:oid}],recentCandidates:[{id:other}],searchComplete:true,truncated:false};
  const previous={role:'assistant',body:'上一单查询结果',meta:JSON.stringify({mode:'ai-logistics',action:'answer',logistics:{accountId:'shop',orderId:oid}})};
  const output=await f.prepare({question:'今天新下的订单怎么还没发货？',history:[previous]});
  assert.equal(output.logistics.orderId,other);assert.deepEqual(f.calls.map(call=>call.op),['find','lookup']);assert.equal(f.calls.at(-1).input.orderId,other);
});

test('an incomplete automatic search does not claim the buyer has no recent orders',async()=>{
  const f=fixture();f.state.found={candidates:[],recentCandidates:[],searchComplete:false,truncated:true};
  const output=await f.prepare();assert.equal(output.action,'clarify');assert.match(output.reason,/查询暂未完成/);assert.doesNotMatch(output.reason,/没有找到/);assert.equal(f.calls.length,1);
});

test('multiple, truncated or incomplete discoveries clarify the intended order without looking one up',async()=>{
  for(const found of [{candidates:[{id:oid},{id:other}],searchComplete:true,truncated:false},{candidates:[{id:oid}],searchComplete:false,truncated:true},{candidates:[{id:oid}],searchComplete:false,truncated:false},{candidates:[],searchComplete:true,truncated:false}]){
    const f=fixture();f.state.found=found;const output=await f.prepare();assert.equal(output.action,'clarify');assert.equal(output.clarification.kind,'logistics');assert.match(output.reply,/订单卡片|订单号/);assert.equal(f.calls.filter(call=>call.op==='lookup').length,0);assert.deepEqual(output.sources,[]);
    if(!found.candidates.length)assert.match(output.reason,/近28天/);
  }
});

test('a supplied order card or bare full order number continues the unresolved logistics question',async()=>{
  for(const current of [card(),buyerMessage('number',oid)]){
    const f=fixture(),output=await f.prepare({question:current.body,history:[clarification()],currentMessages:[current]});assert.equal(output.action,'answer');assert.equal(output.logistics.orderId,oid);assert.equal(f.calls.filter(call=>call.op==='find').length,0);assert.equal(f.calls[0].input.orderId,oid);
  }
});

test('the current explicit card takes priority over old answer metadata or a locally unique old candidate',async()=>{
  const f=fixture(),previous={id:'old-answer',role:'assistant',body:'已查旧订单',meta:JSON.stringify({mode:'ai-logistics',action:'answer',logistics:{accountId:'shop',orderId:oid}})};
  const current=card(other),output=await f.prepare({question:'查一下这笔订单物流',history:[card(),previous],currentMessages:[current]});
  assert.equal(output.logistics.orderId,other);assert.deepEqual(f.calls,[{op:'lookup',cid:'chat',input:{orderId:other}}]);
});

test('two current order IDs require confirmation and are never reduced to the first one',async()=>{
  const f=fixture(),output=await f.prepare({question:'查一下订单物流',currentMessages:[card(),card(other)]});assert.equal(output.action,'clarify');assert.equal(f.calls.length,0);
});

test('wrong-buyer lookup rejection and asynchronous buyer changes cannot expose order details',async()=>{
  for(const changed of [false,true]){
    const f=fixture();f.state.result=result({order:{id:oid,statusLabel:'PRIVATE-ORDER-DETAIL',shippingState:'shipped'},packages:[parcel({trace:{status:2,events:[{description:'PRIVATE-TRACE'}]}})]});
    if(changed)f.state.onLookup=()=>{f.state.buyer.open_id='other-buyer';};else f.state.error=Object.assign(new Error('PRIVATE-WRONG-BUYER'),{status:403});
    const output=await f.prepare({question:'查物流，订单号：'+oid});assert.equal(output.action,'clarify');assert.deepEqual(output.sources,[]);assert.equal(JSON.stringify(output).includes('PRIVATE-'),false);
  }
});

test('official lookup unavailability stays honest and never invents a parcel location or arrival date',async()=>{
  const f=fixture();f.state.error=new Error('PRIVATE-UPSTREAM-FAILURE');const output=await f.prepare();
  assert.equal(output.action,'answer');assert.equal(output.logistics.unavailable,true);assert.deepEqual(output.sources,[]);assert.match(output.reply,/暂未能|不能确认/);assert.doesNotMatch(output.reply,/已经发货|已经揽收|已经签收|预计|明天到|PRIVATE/);
});

test('refund, invoice and courier-operation requests return null to preserve existing human routing',async()=>{
  for(const question of ['我要退款','物流太慢了帮我退款','我要开发票','帮我联系快递员','帮我改一下收货地址','我要人工客服']){
    const f=fixture();assert.equal(await f.prepare({question}),null,question);assert.equal(f.calls.length,0);
  }
});

test('a human or system boundary does not resurrect an old pending logistics question from a bare ID',async()=>{
  for(const role of ['human','system']){
    const f=fixture(),output=await f.prepare({question:oid,history:[clarification(),{id:'boundary',role,body:'已处理',meta:'{}'}],currentMessages:[buyerMessage('number',oid)]});assert.equal(output,null);assert.equal(f.calls.length,0);
  }
});

test('unshipped format reports platform status without inventing a delay reason or promised dispatch date',()=>{
  const output=formatLogisticsReply(result());assert.match(output,/待发货|尚未发货/);assert.match(output,/没有提供可核实的延迟原因/);assert.match(output,/不能据此承诺/);assert.match(output,/11\/27.*15:30/);assert.match(output,/北京时间/);
});

test('a merchant dispatch without verified courier nodes is not described as collection, transit or receipt',()=>{
  const output=formatLogisticsReply(result({order:{id:oid,statusLabel:'待收货',shippingState:'shipped'},packages:[parcel()]}));
  assert.match(output,/商家已发货/);assert.match(output,/暂未取得可核实.*轨迹/);assert.match(output,/不能仅凭.*判断已揽收、在途或已签收/);assert.doesNotMatch(output,/目前在途|已经揽收|已经签收|预计送达/);
});

test('merchant order completion is explicitly distinguished from the buyer personally receiving the parcel',()=>{
  const output=formatLogisticsReply(result({order:{id:oid,statusLabel:'订单完成',shippingState:'completed'}}));assert.match(output,/订单完成状态本身不能证明您本人已经收到/);assert.doesNotMatch(output,/您已收到|您已经签收/);
});

test('split-package latest tracking nodes retain their verified timestamps in Beijing time',()=>{
  const output=formatLogisticsReply(result({order:{id:oid,statusLabel:'部分发货',shippingState:'partial'},packages:[parcel({trace:{status:2,statusLabel:'运输中',source:'callback',events:[{time:'2026-11-27T07:30:00.000Z',description:'已到广州转运中心'},{time:'2026-11-27T06:10:00.000Z',description:'快递员已揽收'}]}}),parcel({waybillId:'SF222'})]}));
  assert.match(output,/共2个包裹/);assert.match(output,/包裹1/);assert.match(output,/包裹2/);assert.match(output,/11\/27.*15:30.*广州/);assert.match(output,/可能不是完整历史/);assert.match(output,/SF222/);
});

test('a signed-but-not-received query never treats carrier status as proof of personal receipt',async()=>{
  const f=fixture();f.state.result=result({order:{id:oid,statusLabel:'订单完成',shippingState:'completed'},packages:[parcel({trace:{status:5,statusLabel:'已签收',source:'api',events:[{time:'2026-11-27T06:00:00.000Z',description:'快递记录为代收点签收'}]}})]});
  const output=await f.prepare({question:'物流显示签收了但我还没有收到，帮我查查'});assert.equal(output.action,'answer');assert.equal(output.logistics.queryType,'signed-not-received');assert.match(output.reply,/不能据此证明您本人已经拿到/);assert.doesNotMatch(output.reply,/您已签收|您已收到/);
});
