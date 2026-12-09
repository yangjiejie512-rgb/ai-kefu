import test from 'node:test';
import assert from 'node:assert/strict';
import {formatOfficialProductEvidence} from '../server/wechat/product-evidence.mjs';
import {officialProductStockReply,productStockQuestion,productDispatchQuestion} from '../server/product-stock.mjs';

const aid='dispatch-shop',pid='100019597001',at=Date.parse('2026-11-30T05:00:00.000Z'),stamp=new Date(at).toISOString();
const sku=(id='32001',size='M',patch={})=>({sku_id:id,status:5,stock_num:999,
  sku_attrs:[{attr_key:'颜色分类',attr_value:'米灰'},{attr_key:'尺码',attr_value:size}],
  sku_deliver_info:{stock_type:0,full_payment_presale_delivery_type:0,full_payment_presale_delivery_time:0,presale_end_time:0,...patch}});
function fixture({skus=[sku()],stock=8,snapshot=false,attrs=[],title='09597 冬季休闲外套'}={}){
  const product={product_id:pid,status:5,title,spu_code:'09597',attrs,spu_deliver_info:{is_spu_range:0},skus};
  const stockResponse={errcode:0,data:{spu_stock_list:[{product_id:pid,sku_stock:skus.map(row=>({sku_id:row.sku_id,normal_stock_num:stock,total_stock_num:999}))}]}};
  const evidence=formatOfficialProductEvidence({product,accountId:aid,verifiedAccountId:aid,nativeProductId:pid,fetchedAt:stamp,...(!snapshot?{stockResponse}:{})});
  const args={question:'米灰M码，我现在下单什么时候能发货？',accountId:aid,officialProduct:{accountId:aid,nativeProductId:pid,status:5},officialProductEvidence:[evidence],clock:()=>at};
  return {product,evidence,args,reply:patch=>officialProductStockReply({...args,...patch})};
}
function assertUnknownDate(result){
  assert.ok(['answer','clarify'].includes(result.action),result.reply);assert.equal(result.productStock.inquiry,'dispatch');
  assert.equal(result.productStock.dispatchDateVerified,false);
  assert.match(result.reply,/尚未|未确认|未核实|无法确认|不能保证|还没|不代表|以.{0,15}(?:订单|页面)/);
  assert.doesNotMatch(result.reply,/(?:今天|明天)(?:一定|肯定|保证|会|可以).{0,8}(?:发|寄)|第一时间发出|下单就发/);
}

for(const question of ['我现在下单什么时候能发货','现在买多久能发','这款明天能发吗','下单多久发货','现在拍今天可以发吗']){
  test('prospective dispatch wording enters the live product-stock path: '+question,()=>{
    assert.equal(productDispatchQuestion(question),true);assert.equal(productStockQuestion(question),true);
  });
}

test('ordinary product facts and already-purchased order questions are not prospective dispatch inquiries',()=>{
  for(const question of ['这款衣长多少','这个面料是什么','我昨天已经下单了，什么时候发货','我的订单怎么还没发','订单号374000000000000什么时候发货']){
    assert.equal(productDispatchQuestion(question),false,question);
  }
});

test('positive ordinary spot stock answers availability without inventing a dispatch date from all-zero presale fields',()=>{
  const f=fixture(),result=f.reply();assertUnknownDate(result);
  assert.equal(result.productStock.stockVerified,true);assert.equal(result.productStock.dispatchRuleVerified,false);
  assert.deepEqual(result.productStock.matchingSkuIds,['32001']);assert.match(result.reply,/米灰.*M/);
  assert.ok(result.sources.some(source=>source.countsSource==='batchgetstock'));
});

test('inactive presale timing left on a spot SKU cannot establish a dispatch rule',()=>{
  const result=fixture({skus:[sku('32001','M',{stock_type:0,full_payment_presale_delivery_type:0,full_payment_presale_delivery_time:7})]}).reply();
  assertUnknownDate(result);assert.equal(result.productStock.dispatchRuleVerified,false);assert.doesNotMatch(result.reply,/7.{0,2}天/);
});

test('a single known color with four sizes asks only for the missing size',()=>{
  const f=fixture({skus:['M','L','XL','2XL'].map((size,index)=>sku(String(32001+index),size))}),result=f.reply({question:'我现在下单什么时候能发货'});
  assert.equal(result.productStock.needsSpecification,true);assert.equal(result.productStock.stockVerified,false);assert.deepEqual(result.productStock.matchingSkuIds,[]);
  assert.equal(result.action,'clarify');assert.deepEqual(result.productStock.missingDimensions,['size']);assert.doesNotMatch(result.reply,/现货|库存为|今天|明天|天内发/);
  assert.match(result.reply,/尺码|多大码/);assert.doesNotMatch(result.reply,/什么颜色|哪个颜色|颜色和尺码|颜色或尺码/);
});

test('presale after-payment N-day policy is quoted as a platform rule, not as a guaranteed actual ship date',()=>{
  const f=fixture({skus:[sku('32001','M',{stock_type:1,full_payment_presale_delivery_type:0,full_payment_presale_delivery_time:7})]}),result=f.reply();
  assert.equal(result.productStock.dispatchRuleVerified,true);assert.equal(result.productStock.dispatchDateVerified,false);
  assert.match(result.reply,/预售/);assert.match(result.reply,/(?:付款|支付).{0,8}7.{0,2}天.{0,4}内/);assert.doesNotMatch(result.reply,/标为现货|保证.{0,8}发货/);
  assert.ok(result.sources.some(source=>source.sourcePaths.some(path=>path.endsWith('full_payment_presale_delivery_time'))));
});

test('presale-end-relative rules require a real end timestamp before they can be cited',()=>{
  const rule={stock_type:1,full_payment_presale_delivery_type:1,full_payment_presale_delivery_time:3};
  const known=fixture({skus:[sku('32001','M',{...rule,presale_end_time:Math.floor(Date.parse('2026-12-10T16:00:00.000Z')/1000)})]}).reply();
  assert.equal(known.productStock.dispatchRuleVerified,true);assert.match(known.reply,/预售结束.{0,8}3.{0,2}天.{0,4}内/);assert.equal(known.productStock.dispatchDateVerified,false);
  const unknown=fixture({skus:[sku('32001','M',{...rule,presale_end_time:0})]}).reply();
  assert.equal(unknown.productStock.dispatchRuleVerified,false);assertUnknownDate(unknown);
});

test('malformed presale values cannot manufacture a dispatch rule',()=>{
  for(const patch of [{full_payment_presale_delivery_time:0},{full_payment_presale_delivery_time:-1},{full_payment_presale_delivery_time:1.5},
    {full_payment_presale_delivery_type:99},{full_payment_presale_delivery_time:undefined}]){
    const result=fixture({skus:[sku('32001','M',{stock_type:1,full_payment_presale_delivery_type:0,full_payment_presale_delivery_time:7,...patch})]}).reply();
    assert.equal(result.productStock.dispatchRuleVerified,false);assertUnknownDate(result);
  }
});

test('a title or arbitrary attribute promising tomorrow cannot substitute for supported fulfilment fields',()=>{
  const result=fixture({title:'09597 拍下明天发货冬季外套',attrs:[{attr_key:'发货时效',attr_value:'付款后48小时内发货'}]}).reply();
  assertUnknownDate(result);assert.equal(result.productStock.dispatchRuleVerified,false);assert.doesNotMatch(result.reply,/48小时内发货/);
});

test('current SKU selection excludes a different size presale policy and quantity',()=>{
  const f=fixture({skus:[sku('32001','M'),sku('32002','L',{stock_type:1,full_payment_presale_delivery_time:7})]}),result=f.reply();
  assertUnknownDate(result);assert.deepEqual(result.productStock.matchingSkuIds,['32001']);assert.equal(result.productStock.dispatchRuleVerified,false);
  assert.doesNotMatch(result.reply,/7.{0,2}天|米灰.*L/);
});

test('an unsupported size or color asks for clarification instead of returning another option policy',()=>{
  const f=fixture();for(const question of ['杏色XL现在下单什么时候能发货','米灰42码现在买明天能发吗']){
    const result=f.reply({question});assert.equal(result.action,'clarify');assert.equal(result.productStock.needsSpecification,true);assert.doesNotMatch(result.reply,/今天|明天|天内发/);
    assert.equal(result.productStock.stockVerified,false);assert.deepEqual(result.productStock.matchingSkuIds,[]);
    assert.doesNotMatch(result.reply,/标为现货|有可售库存/);
  }
});

test('product snapshot quantities cannot masquerade as a fresh dispatch inventory check',()=>{
  const result=fixture({snapshot:true}).reply();assertUnknownDate(result);assert.equal(result.productStock.stockVerified,false);
  assert.doesNotMatch(result.reply,/标为现货|有可售库存|999/);
});

test('stale, foreign, changed-product or ambiguous evidence never supplies dispatch facts',()=>{
  const f=fixture();for(const patch of [{accountId:'another-shop'},{officialProduct:{accountId:aid,nativeProductId:'999',status:5}},
    {clock:()=>at+300001},{productMatch:{status:'ambiguous'}},{officialProductEvidence:[{...f.evidence,dataType:2}]}])assert.equal(f.reply(patch),null);
});
