import test from 'node:test';
import assert from 'node:assert/strict';
import {classifyLogisticsIntent} from '../shared/logistics-intent.mjs';
import {isProductDispatchQuestion,isPurchasedOrderStockQuestion,isDispatchTimingSupplement,prospectiveDispatchContext} from '../shared/product-stock-context.mjs';
import {createAILogistics} from '../server/ai-logistics.mjs';
import {officialProductStockReply} from '../server/product-stock.mjs';
import {formatOfficialProductEvidence} from '../server/wechat/product-evidence.mjs';
import {applyMerchantDispatchPolicy,approvedDispatchPolicy} from '../server/product-dispatch-policy.mjs';

const aid='fragment-shop',pid='10001835614389',oid='3740655117607284736',now=Date.parse('2026-12-02T03:00:00Z'),stamp=new Date(now).toISOString();
const buyer=(body,meta={})=>({role:'buyer',body,meta:{msgType:'text',...meta}});
const card=()=>buyer('[买家发送了订单卡片]',{remote:true,msgType:'order_share',orderCard:{id:oid}});
const legacy=()=>({role:'assistant',body:'请人工核实',meta:{action:'handoff',handoffCategory:'after-sales',handoffBlocking:true}});
function productFixture({stock=0,greenDays=15,blackDays=15}={}){
  const rows=[['61001','绿色','M',greenDays],['61002','绿色','L',greenDays],['61003','黑色','M',blackDays],['61004','黑色','L',blackDays]];
  const product={product_id:pid,status:5,title:'49967 合成弯刀裤',spu_deliver_info:{is_spu_range:0},skus:rows.map(([id,color,size,days])=>({sku_id:id,status:5,sku_attrs:[{attr_key:'颜色分类',attr_value:color},{attr_key:'尺码',attr_value:size}],sku_deliver_info:{stock_type:1,full_payment_presale_delivery_type:0,full_payment_presale_delivery_time:days}}))};
  const evidence=formatOfficialProductEvidence({product,accountId:aid,verifiedAccountId:aid,nativeProductId:pid,fetchedAt:stamp,stockResponse:{errcode:0,data:{spu_stock_list:[{product_id:pid,sku_stock:rows.map(([id])=>({sku_id:id,normal_stock_num:stock}))}]}}});
  const officialProduct={accountId:aid,nativeProductId:pid,status:5},policy=approvedDispatchPolicy([aid],new Date(now-86400000).toISOString());
  const args={accountId:aid,officialProduct,officialProductEvidence:[evidence],clock:()=>now};
  const reply=question=>officialProductStockReply({...args,question});
  const apply=(result,patch={})=>applyMerchantDispatchPolicy({...args,result,policy,...patch});
  return {evidence,officialProduct,policy,reply,apply};
}

test('earlier/morning shipping questions are timing inquiries and keep screenshot date/complaint fragments in the same prospective topic',()=>{
  for(const question of ['可以早上发货吗','可以早点发货吗','能早一点发吗','可以上午发货吗','好久发货哦']){assert.equal(isProductDispatchQuestion(question),true,question);assert.equal(classifyLogisticsIntent(question).kind,'none',question);}
  const history=[buyer('可以早上发货吗'),buyer('[买家发送了图片]',{msgType:'image'}),buyer('可以早点发货吗'),buyer('显示12月15号发货')];
  assert.equal(isDispatchTimingSupplement('显示12月15号发货'),true);const restored=prospectiveDispatchContext('好久',history);assert.ok(restored);assert.match(restored.question,/可以早点发货吗/);assert.match(restored.question,/好久/);
  const imageContinuation=prospectiveDispatchContext('好久',[buyer('可以早上发货吗'),buyer('[买家发送了图片]',{msgType:'image'}),buyer('显示12月15号发货')]);assert.match(imageContinuation.question,/可以早上发货吗/);
  for(const question of ['十天啦','好久'])assert.equal(classifyLogisticsIntent(question).kind,'none','A duration alone must not pick an order');
});

test('the actual order-card + 好久发货 + 11月下的单 + 十天 sequence stays an owned-order query across an erroneous old wait',async()=>{
  for(const question of ['11月下的单了','11.11号下的单，快十天啦！','我下单快一个多周啦']){assert.equal(isPurchasedOrderStockQuestion(question),true,question);assert.equal(classifyLogisticsIntent(question).kind,'query',question);}
  const history=[card(),{role:'assistant',body:'您想咨询订单什么问题',meta:{action:'clarify',clarification:{kind:'order-question'}}},buyer('好久发货'),buyer('11月下的单了'),buyer('十天啦！'),legacy()],calls=[];
  for(const question of ['好久发货哦','可以早点发货吗','十天啦！']){assert.equal(prospectiveDispatchContext(question,history),null);assert.equal(classifyLogisticsIntent(question,history).queryType,'dispatch');}
  const service=createAILogistics({getBuyer:()=>({account_id:aid,open_id:'owned-buyer'}),logistics:{findOrdersForBuyer:async()=>assert.fail('A current-topic order card is already available'),lookupForBuyer:async(cid,input)=>{calls.push(input);return {accountId:aid,order:{id:oid,status:20,statusLabel:'待发货',shippingState:'unshipped'},packages:[],checkedAt:stamp,warnings:[]};}}});
  const result=await service.prepare({question:'好久发货哦',history,conversationId:'chat',accountId:aid});assert.equal(result.mode,'ai-logistics');assert.equal(result.action,'answer');assert.deepEqual(calls,[{orderId:oid}]);assert.match(result.reply,/尚未发货/);assert.doesNotMatch(result.reply,/已催|已加急|原料不足|工厂|12月15/);
});

test('after a verified order answer a short timing complaint re-queries, while human/topic and real-operation boundaries remain',()=>{
  const previous={role:'assistant',body:'尚未发货',meta:{mode:'ai-logistics',action:'answer',logistics:{accountId:aid,orderId:oid,checkedAt:stamp}}};
  assert.equal(classifyLogisticsIntent('好久',[previous]).kind,'query');assert.equal(classifyLogisticsIntent('十天啦',[previous]).queryType,'dispatch');
  for(const role of ['human','system'])assert.equal(classifyLogisticsIntent('十天啦',[previous,{role,body:'新的话题',meta:{}}]).kind,'none');
  for(const question of ['好久发货，我要退款','好久发货，帮我改地址','可以早点发货吗，我要开票','好久发货我要人工','帮我催一下仓库发货'])assert.equal(classifyLogisticsIntent(question).kind,'human',question);
  for(const question of ['我要退款，可以早点发货吗','刚收到的衣服破了，可以早点发货吗','我要开票，可以早点发货吗','我要人工，可以早点发货吗'])assert.equal(classifyLogisticsIntent(question,[card(),legacy()]).kind,'human',question);
});

test('uniform fresh presale rules answer the common paid-after window without selecting a SKU or claiming ready stock at online zero',()=>{
  for(const [days,pattern]of [[15,/10天左右/],[10,/5—7天左右/],[7,/3—5天左右/]]){
    const f=productFixture({greenDays:days,blackDays:days}),original=f.reply('可以早点发货吗'),result=f.apply(original);
    assert.equal(original.productStock.needsSpecification,true);assert.equal(original.productStock.selectionAmbiguous,false);assert.equal(result.action,'answer');assert.match(result.reply,pattern);assert.match(result.reply,/付款后/);assert.doesNotMatch(result.reply,/有现货|库存|可用|明天|12月15|已催|已加急/);assert.equal(result.productStock.needsSpecification,true);assert.deepEqual(result.productStock.matchingSkuIds,[]);assert.equal(result.merchantDispatchPolicy.specificationSelected,false);assert.equal(result.merchantDispatchPolicy.scope,'matching-specifications-common-rule');assert.equal(result.merchantDispatchPolicy.matchingSkuIds.length,4);
  }
  const dated=productFixture(),question='可以早点发货吗，显示12月15号发货，好久',result=dated.apply(dated.reply(question));assert.equal(result.productStock.selectionAmbiguous,false);assert.match(result.reply,/10天左右/);assert.doesNotMatch(result.reply,/12月15|15号/);
});

test('common windows respect a confirmed color, and mixed, stale, missing, unknown-option or foreign rules retain clarification',()=>{
  const f=productFixture({blackDays:7}),unknown=f.reply('可以早点发货吗');assert.equal(f.apply(unknown),unknown);
  const green=f.apply(f.reply('绿色的可以早点发货吗'));assert.match(green.reply,/10天左右/);assert.deepEqual(green.merchantDispatchPolicy.matchingSkuIds,['61001','61002']);
  const invalid=f.reply('绿色5XL可以早点发货吗');assert.equal(invalid.productStock.selectionAmbiguous,true);assert.equal(f.apply(invalid),invalid);
  const uniform=productFixture(),base=uniform.reply('可以早点发货吗');
  uniform.evidence.inventory.complete=false;assert.equal(uniform.apply(base),base);uniform.evidence.inventory.complete=true;
  const old=uniform.evidence.fetchedAt;uniform.evidence.fetchedAt=new Date(now-600001).toISOString();assert.equal(uniform.apply(base),base);uniform.evidence.fetchedAt=old;
  assert.equal(uniform.apply(base,{policy:approvedDispatchPolicy(['foreign'],new Date(now-1).toISOString())}),base);
  uniform.evidence.inventory.skus[1].dispatchRule=null;assert.equal(uniform.apply(base),base);
});

test('an exact selected presale SKU can quote its approved policy at zero stock without borrowing a spot promise',()=>{
  const f=productFixture(),original=f.reply('绿色M现在下单好久发货'),result=f.apply(original);assert.equal(original.productStock.needsSpecification,false);assert.match(result.reply,/10天左右/);assert.deepEqual(result.merchantDispatchPolicy.matchingSkuIds,['61001']);assert.doesNotMatch(result.reply,/现货|明天/);
  const row=f.evidence.inventory.skus.find(row=>row.id==='61001');row.stockType=0;row.dispatchRule=null;assert.equal(f.apply(original),original);
});
