import test from 'node:test';
import assert from 'node:assert/strict';
import {createAILogistics} from '../server/ai-logistics.mjs';
import {createAIOrderPrice} from '../server/ai-order-price.mjs';

const now=Date.parse('2026-12-02T04:00:00Z'),oid='374000000000000001',other='374000000000000002';
const product=(id,title,color,size)=>({productId:id,skuId:'sku-'+id,title,sku:'颜色分类：'+color+'；尺码：'+size,attrs:[{name:'颜色分类',value:color},{name:'尺码',value:size}]});
const orders=[{id:oid,createdAt:'2026-12-01T01:00:00Z',status:20,statusLabel:'待发货',products:[product('100001','49921冬季外套','黑色','M')]},{id:other,createdAt:'2026-11-30T01:00:00Z',status:30,statusLabel:'待收货',products:[product('100002','04391测试外套','白色','L')]}];
const q='我买的订单还没发货，帮我查查';
function fixture(mode='ai-logistics'){
  const calls=[],state={buyer:{account_id:'shop',open_id:'buyer'},orders:structuredClone(orders),complete:true,truncated:false,checkedAt:new Date(now).toISOString(),onDiscover:null,onLookup:null};
  const getBuyer=()=>structuredClone(state.buyer);
  const logistics={discoverForBuyer:async(cid,input)=>{calls.push({op:'discover',cid,input});state.onDiscover?.();return {accountId:'shop',checkedAt:state.checkedAt,lookbackDays:input.lookbackDays,orders:structuredClone(state.orders),searchComplete:state.complete,truncated:state.truncated};},
    lookupForBuyer:async(cid,input)=>{calls.push({op:'lookup',cid,input});state.onLookup?.();return {accountId:'shop',checkedAt:state.checkedAt,order:{id:input.orderId,status:30,statusLabel:'待收货',shippingState:'shipped'},packages:[],warnings:[]};},
    lookupPriceForBuyer:async(cid,input)=>{calls.push({op:'price',cid,input});state.onLookup?.();return {accountId:'shop',checkedAt:state.checkedAt,order:{id:input.orderId,status:20,statusLabel:'待发货',paidCents:19900,products:[{productId:'100001',skuId:'201',title:'49921冬季外套',sku:'黑色M',count:1,paidCents:19900}]}};}};
  const platformCall=async(aid,path,input)=>{calls.push({op:'product',aid,path,input});return {errcode:0,product:{product_id:'100001',status:5,skus:[{sku_id:'201',sale_price:17900}]}};};
  const service=mode==='ai-logistics'?createAILogistics({logistics,getBuyer,clock:()=>now}):createAIOrderPrice({logistics,getBuyer,clock:()=>now,platformCall});
  const prepare=extra=>service.prepare({question:mode==='ai-logistics'?q:'我昨天买贵了，现在便宜了',history:[],currentMessages:[],conversationId:'chat',accountId:'shop',...extra});
  return {state,calls,prepare};
}
const historyOf=result=>[{role:'assistant',body:result.reply,meta:result}];

for(const mode of ['ai-logistics','ai-order-price']){
  test(mode+' discovers without a buyer card and automatically reads the only complete matching order',async()=>{
    const f=fixture(mode);f.state.orders=[orders[0]];const result=await f.prepare();assert.equal(result.action,'answer');assert.equal(result.mode,mode);
    assert.equal(f.calls[0].op,'discover');assert.equal(f.calls[0].input.lookbackDays,28);assert.equal(f.calls[1].input.orderId,oid);assert.doesNotMatch(result.reply,/发一下.*订单|提供.*订单卡片/);
  });
  test(mode+' lists several verified orders and re-reads the buyer-selected second order before replying',async()=>{
    const f=fixture(mode),list=await f.prepare();assert.equal(list.action,'clarify');assert.equal(list.clarification.stage,'order');assert.match(list.reply,/49921/);assert.match(list.reply,/04391/);
    assert.equal(f.calls.length,1);const result=await f.prepare({question:'第2单',history:historyOf(list)});assert.equal(result.action,'answer',result.reply);
    const read=f.calls.find(call=>call.op===(mode==='ai-logistics'?'lookup':'price'));assert.equal(read.input.orderId,other);
  });
  test(mode+' accepts a bare number only immediately after its displayed order options',async()=>{
    const f=fixture(mode),list=await f.prepare(),result=await f.prepare({question:'2',history:historyOf(list)});
    assert.equal(result.action,'answer');assert.equal(f.calls[1].input.orderId,other);
    const fresh=fixture(mode);assert.equal(await fresh.prepare({question:'2'}),null);assert.equal(fresh.calls.length,0);
  });
  test(mode+' matches a specific style and SKU only when discovery is complete',async()=>{
    const f=fixture(mode),question=(mode==='ai-logistics'?'我买的04391白色L码还没发货':'我买的04391白色L码现在便宜了');
    const result=await f.prepare({question});assert.equal(result.action,'answer');assert.equal(f.calls[1].input.orderId,other);
    const partial=fixture(mode);partial.state.complete=false;partial.state.truncated=true;const output=await partial.prepare({question});assert.equal(output.action,'clarify');assert.equal(partial.calls.length,1);
  });
  test(mode+' matches the real light-gray SKU label with an insulated-variant annotation',async()=>{
    const f=fixture(mode);f.state.orders[0].products=[product('100001','49921冬季外套','浅灰色【加绒加厚】','XL')];
    const question=mode==='ai-logistics'?'我买的浅灰色XL还没发货，查一下':'我买的浅灰色XL现在便宜了';
    const output=await f.prepare({question});assert.equal(output.action,'answer');assert.equal(f.calls[1].input.orderId,oid);
  });
  test(mode+' never arbitrarily picks the first order or the only partial result',async()=>{
    for(const rows of [orders,[orders[0]]]){const f=fixture(mode);f.state.orders=rows;f.state.complete=false;f.state.truncated=true;const result=await f.prepare();assert.equal(result.action,'clarify');assert.equal(result.buyerOrderSelection.truncated,true);assert.equal(f.calls.length,1);}
  });
  test(mode+' does not discard an unknown requested SKU or select a negated item',async()=>{
    const f=fixture(mode),list=await f.prepare();
    for(const question of ['白色M码','黑色均码','黑色XXS','不是04391那单','不要黑色那单']){
      const check=fixture(mode),output=await check.prepare({question,history:historyOf(list)});assert.equal(output.action,'clarify',question);assert.equal(check.calls.length,1,question);assert.equal(check.calls[0].op,'discover',question);
    }
  });
  test(mode+' widens an empty complete 28-day search to 90 days and stays honest when no order is found',async()=>{
    const f=fixture(mode);f.state.orders=[];const output=await f.prepare();assert.equal(output.action,'clarify');assert.deepEqual(f.calls.map(call=>call.input.lookbackDays),[28,90]);assert.match(output.reply,/大概哪天|哪款/);assert.doesNotMatch(output.reply,/您没有订单|没有下单|已经发货/);
  });
  test(mode+' does not display any discovery details if the buyer changes during the request',async()=>{
    const f=fixture(mode);f.state.orders[0].products[0].title='PRIVATE foreign order';f.state.onDiscover=()=>{f.state.buyer.open_id='changed';};const output=await f.prepare();assert.equal(output.action,'clarify');assert.equal(JSON.stringify(output).includes('PRIVATE'),false);assert.deepEqual(output.sources,[]);
  });
  test(mode+' preserves an explicit order card and actual human/invoice/after-sales boundaries',async()=>{
    const f=fixture(mode),card={role:'buyer',body:'[买家发送了订单卡片]',meta:{remote:true,msgType:'order_share',orderCard:{id:other}}};
    const result=await f.prepare({question:mode==='ai-logistics'?'查这笔订单物流':'这笔订单现在便宜了',currentMessages:[card]});assert.equal(result.action,'answer');assert.equal(f.calls[0].input.orderId,other);assert.equal(f.calls.some(call=>call.op==='discover'),false);
    const list=await fixture(mode).prepare();
    for(const body of ['我要退款','帮我开发票','我要人工','推荐羽绒服']){const check=fixture(mode);assert.equal(await check.prepare({question:body,history:historyOf(list)}),null,body);assert.equal(check.calls.length,0);}
  });
  test(mode+' does not repeat discovery when the buyer switches to prospective SKU questions or closes the chat',async()=>{
    const list=await fixture(mode).prepare();
    for(const question of ['白色L码下单后什么时候能发货','白色L码有现货吗','白色L码什么时候补货','你可以退下了','不用回复了']){
      const check=fixture(mode);assert.equal(await check.prepare({question,history:historyOf(list)}),null,question);assert.equal(check.calls.length,0,question);
    }
    const check=fixture(mode),card={id:'new-product',role:'buyer',body:'白色L码',meta:{productCard:{id:'100002'}}};
    assert.equal(await check.prepare({question:'白色L码',history:historyOf(list),currentMessages:[card]}),null);
    assert.equal(check.calls.length,0);
  });
  test(mode+' never uses an older buyer order question for a new native card and a short this-item message',async()=>{
    const question=mode==='ai-logistics'?q:'我昨天买贵了，现在便宜了',list=await fixture(mode).prepare();
    const history=[{id:'old-order-question',role:'buyer',body:question},...historyOf(list)];
    for(const meta of [{productCard:{id:'100002'}},{msgType:'product_share',productCard:{id:'100002'}}]){
      const check=fixture(mode),card={id:'new-product',role:'buyer',body:'[商品卡片] 100002',meta};
      assert.equal(await check.prepare({question:card.body+'\n这款',history,currentMessages:[card,{id:'this-item',role:'buyer',body:'这款'}]}),null);
      assert.equal(check.calls.length,0);
    }
    const closing=fixture(mode);assert.equal(await closing.prepare({question:'你可以退下了',history}),null);assert.equal(closing.calls.length,0);
    const actual=fixture(mode),card={id:'current-product',role:'buyer',body:'[商品卡片] 100001',meta:{productCard:{id:'100001'}}};
    const output=await actual.prepare({question:mode==='ai-logistics'?'我买的这款订单还没发货，查一下':'我买的这款现在便宜了',history,currentMessages:[card]});
    assert.equal(output.action,'answer');assert.equal(actual.calls.some(call=>call.op===(mode==='ai-logistics'?'lookup':'price')),true);
  });
}
