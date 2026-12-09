import test from 'node:test';
import assert from 'node:assert/strict';
import {createAILogistics} from '../server/ai-logistics.mjs';
import {createAIOrderPrice} from '../server/ai-order-price.mjs';
import {officialProductStockReply} from '../server/product-stock.mjs';
import {createReceptionAction} from '../server/reception-action.mjs';
import {formatOfficialProductEvidence} from '../server/wechat/product-evidence.mjs';
import {classifyLogisticsIntent} from '../shared/logistics-intent.mjs';
import {orderPriceInquiry} from '../shared/order-price-intent.mjs';

const accountId='guard-shop',conversationId='guard-chat',pid='12345',oid='3700000000000000001';
const at='2026-12-03T03:00:00.000Z',clock=()=>Date.parse(at);
const modes={
  'order-logistics':['query_buyer_orders','check-order-logistics'],
  'order-price':['query_order_price','check-order-price'],
  'product-stock':['query_current_stock','check-availability'],
  'product-dispatch':['query_current_stock','check-dispatch-time'],
  'product-options':['read_current_product','list-product-options'],
};
function semantic(task,question,{slots={},confirmedSpecifications={}}={}){
  const [action,meaning]=modes[task];
  const value=createReceptionAction({ok:true,source:'reception-planner',protocol:'function-calling',task,action,meaning,slots},
    {question,accountId,conversationId,state:{accountId,conversationId,product:{nativeProductId:pid,identityVerified:true,confirmedSpecifications}}});
  assert.ok(value);return value;
}
function orderFixture(){
  const calls=[],buyer={account_id:accountId,open_id:'synthetic-guard-buyer'};
  const getBuyer=()=>{calls.push('buyer');return {...buyer};};
  const discoverForBuyer=async()=>{calls.push('discover');return {accountId,lookbackDays:28,orders:[{id:oid,status:20,statusLabel:'待发货',products:[]}],searchComplete:true,truncated:false};};
  const logistics=createAILogistics({getBuyer,clock,logistics:{discoverForBuyer,lookupForBuyer:async()=>{calls.push('logistics-read');return {order:{id:oid,status:20,statusLabel:'待发货',shippingState:'unshipped'},packages:[],checkedAt:at,warnings:[]};}}});
  const price=createAIOrderPrice({getBuyer,clock,logistics:{discoverForBuyer,lookupPriceForBuyer:async()=>{calls.push('price-read');return {accountId,checkedAt:at,order:{id:oid,paidCents:19900,products:[{productId:pid,skuId:'10',title:'合成边界测试裤子',sku:'黑色M',count:1,paidCents:19900}]}};}},
    platformCall:async()=>{calls.push('product-price-read');return {errcode:0,product:{product_id:pid,status:5,skus:[{sku_id:'10',status:5,sale_price:17900}]}};}});
  const prepare=(task,question,extra={})=>(task==='order-logistics'?logistics:price).prepare({question,accountId,conversationId,history:[],currentMessages:[],semanticAction:semantic(task,question),...extra});
  return {calls,prepare};
}
function stockFixture(){
  const evidence=formatOfficialProductEvidence({accountId,verifiedAccountId:accountId,nativeProductId:pid,fetchedAt:at,
    product:{product_id:pid,title:'合成当前商品',status:5,spu_deliver_info:{is_spu_range:0},skus:[{sku_id:'10',status:5,stock_num:900,sku_attrs:[{attr_key:'颜色分类',attr_value:'黑色'},{attr_key:'尺码',attr_value:'M'}],sku_deliver_info:{stock_type:0}}]},
    stockResponse:{errcode:0,data:{spu_stock_list:[{product_id:pid,sku_stock:[{sku_id:'10',normal_stock_num:3}]}]}}});
  return {accountId,clock,officialProduct:{accountId,nativeProductId:pid,status:5},officialProductEvidence:[evidence]};
}
const priorLogistics={role:'assistant',body:'旧订单查询结果',meta:{mode:'ai-logistics',action:'answer',logistics:{accountId,orderId:oid}}};
const priorPrice={role:'assistant',body:'旧订单价格查询结果',meta:{mode:'ai-order-price',action:'answer',orderPrice:{accountId,orderId:oid,verified:true,checkedAt:at},clarification:{kind:'order-price',question:'为什么比昨天买的便宜',orderId:oid}}};

test('explicit no-purchase corrections reject misplanned order queries before buyer, discovery, prior-order or platform reads',async()=>{
  for(const [task,question,history]of [
    ['order-logistics','我还没下单，只想知道这件最早什么时候能寄出',[priorLogistics]],
    ['order-price','我还没下单，先问这件多少钱',[priorPrice]],
    ['order-logistics','其实我没有买，先了解一下这件',[priorLogistics]],
    ['order-price','其实我还没有付款，想先了解价钱',[priorPrice]],
  ]){
    const f=orderFixture();assert.equal(await f.prepare(task,question,{history}),null,task+': '+question);assert.deepEqual(f.calls,[]);
  }
});

test('prospective dispatch remains outside order discovery even when the semantic task requests logistics or paid price',async()=>{
  for(const task of ['order-logistics','order-price']){
    const f=orderFixture(),question='如果今天拍下，这件最早什么时候寄出？';
    assert.equal(await f.prepare(task,question),null,task);assert.deepEqual(f.calls,[]);
  }
});

test('a short specification continuing a prospective dispatch question cannot revive an old order query',async()=>{
  const original='我没下单，想买这款大概多久寄出？',history=[{role:'buyer',body:original},{role:'assistant',body:'您要哪个尺码？',meta:{mode:'product-stock',action:'clarify',clarification:{kind:'product-stock',question:original,inquiry:'dispatch',accountId,nativeProductId:pid}}}];
  for(const task of ['order-logistics','order-price']){
    const f=orderFixture();assert.equal(await f.prepare(task,'M码',{history}),null,task);assert.deepEqual(f.calls,[]);
  }
});

test('a new product card without a current order request keeps the existing product topic boundary even with a mistaken semantic order task',async()=>{
  const currentMessages=[{role:'buyer',body:'这款',meta:{msgType:'product_share',productCard:{id:pid}}}];
  for(const [task,history]of [['order-logistics',[priorLogistics]],['order-price',[priorPrice]]]){
    const f=orderFixture();assert.equal(await f.prepare(task,'这款',{history,currentMessages}),null);assert.deepEqual(f.calls,[]);
  }
});

test('current conversation product stock cannot stand in for an explicitly purchased unshipped order',()=>{
  const question='已经下单一个星期了还没发货，黑色M码到底有货吗？';
  for(const task of ['product-stock','product-dispatch','product-options']){
    const result=officialProductStockReply({...stockFixture(),question,semanticAction:semantic(task,question)});assert.equal(result,null,task);
  }
});

test('novel legitimate order wording still reaches buyer-scoped discovery and ownership-verified logistics lookup',async()=>{
  const f=orderFixture(),question='付款记录里那笔一直卡在商家处理中，怎么一点动静都没有？';
  assert.equal(classifyLogisticsIntent(question).kind,'none');
  const result=await f.prepare('order-logistics',question);assert.equal(result.action,'answer');assert.equal(result.logistics.orderId,oid);assert.ok(f.calls.includes('discover'));assert.ok(f.calls.includes('logistics-read'));assert.equal(result.sources[0].source,'wechat-order-logistics');
});

test('novel paid-price wording still freshly verifies the buyer order and the exact current SKU price',async()=>{
  const f=orderFixture(),question='核对一下付款账单，刚才那笔最终扣款是多少钱？';assert.equal(orderPriceInquiry(question),null);
  const result=await f.prepare('order-price',question);assert.equal(result.action,'answer');assert.equal(result.orderPrice.verified,true);assert.equal(result.orderPrice.orderId,oid);assert.equal(result.orderPrice.products[0].paidCents,19900);assert.equal(result.orderPrice.products[0].currentSalePriceCents,17900);assert.ok(f.calls.includes('discover'));assert.ok(f.calls.includes('price-read'));assert.ok(f.calls.includes('product-price-read'));
});

test('a new prospective product inquiry still reads current stock while an independent already purchased order assertion remains eligible',async()=>{
  const question='我还没下单，这款黑色M今天能发吗？';
  const stock=officialProductStockReply({...stockFixture(),question,semanticAction:semantic('product-dispatch',question)});assert.ok(stock);assert.equal(stock.mode,'product-stock');
  const f=orderFixture(),actual='新款还没下单，我昨天买的那笔一直没消息';
  const logistics=await f.prepare('order-logistics',actual);assert.ok(logistics);assert.ok(f.calls.includes('logistics-read'));
});

test('grounded semantic color corrections resolve negated old mentions and preserve the confirmed other dimension',()=>{
  const stock=stockFixture(),skus=stock.officialProductEvidence[0].inventory.skus;
  const white=structuredClone(skus[0]);white.id='11';white.attrs[0].value='米白色';white.stock=7;skus.push(white);
  const question='不看黑的了，要米白的，号码照旧';
  const semanticAction=semantic('product-stock',question,{slots:{color:'米白',size:'M'},confirmedSpecifications:{color:'黑色',size:'M'}});
  const reply=officialProductStockReply({...stock,question,semanticAction});
  assert.equal(reply.action,'answer');assert.deepEqual(reply.productStock.matchingSkuIds,['11']);assert.deepEqual(reply.productStock.selectionContext.confirmedSpecifications,{color:'米白',size:'M'});assert.match(reply.reply,/米白色/);
  // A serialized or spread lookalike has no capability and cannot select the
  // other SKU over an ordinary, explicit raw stock question.
  const raw='黑色M码有货吗？',forged={...semanticAction};
  const original=officialProductStockReply({...stock,question:raw,semanticAction:forged});assert.equal(original.action,'answer');assert.deepEqual(original.productStock.matchingSkuIds,['10']);
});
