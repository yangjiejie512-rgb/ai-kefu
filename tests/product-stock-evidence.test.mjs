import test from 'node:test';
import assert from 'node:assert/strict';
import {formatProductInventory} from '../server/wechat/product-stock-evidence.mjs';

const sku=(id='101',extra={})=>({sku_id:id,status:5,stock_num:88,
  sku_attrs:[{attr_key:'颜色',attr_value:'黑色'},{attr_key:'尺码',attr_value:'M'}],
  sku_deliver_info:{stock_type:0},...extra});
const product=(extra={})=>({product_id:'1001',status:5,spu_deliver_info:{is_spu_range:0},skus:[sku()],...extra});
const batch=(rows=[{sku_id:'101',normal_stock_num:3}],extra={})=>({errcode:0,data:{spu_stock_list:[{product_id:'1001',sku_stock:rows}]},...extra});
const current=(p=product(),response=batch())=>formatProductInventory(p,{stockResponse:response});

test('current ordinary quantity replaces product snapshot and ignores marketing/regional total',()=>{
  const result=current(product(),batch([{sku_id:'101',normal_stock_num:3,total_stock_num:9000,exclusive_num:8000,warehouse_stocks:[{num:997}]}]));
  assert.equal(result.skus[0].stock,3);assert.equal(result.skus[0].stockType,0);
  assert.equal(result.countsSource,'batchgetstock');assert.equal(result.quantityScope,'normal');
  assert.equal(result.liveStockAvailable,true);assert.equal(result.stockRead,true);assert.equal(result.complete,true);
  assert.match(result.skus[0].stockSourcePath,/normal_stock_num$/);
});
test('zero ordinary stock stays zero despite positive total or presale inventory',()=>{
  const result=current(product(),batch([{sku_id:'101',normal_stock_num:0,total_stock_num:1000}]));
  assert.equal(result.skus[0].stock,0);assert.equal(result.complete,true);
});
test('explicit current read failure never falls back to product stock_num',()=>{
  for(const options of [{stockError:true},{stockResponse:null},{stockResponse:batch([], {errcode:48001})}]){
    const result=formatProductInventory(product(),options);
    assert.equal(result.skus[0].stock,null);assert.equal(result.complete,false);
    assert.equal(result.liveStockAvailable,false);assert.equal(result.countsSource,'unavailable');
  }
});
test('undefined options retain the documented product snapshot source',()=>{
  const result=formatProductInventory(product(),{stockResponse:undefined,stockError:undefined});
  assert.equal(result.stockRead,false);assert.equal(result.countsSource,'product-get');
  assert.equal(result.skus[0].stock,88);assert.equal(result.liveStockAvailable,false);
});
test('SPU configuration overrides conflicting SKU settings only when explicitly effective',()=>{
  const result=current(product({spu_deliver_info:{is_spu_range:1,sku_deliver_info:{stock_type:1}}}));
  assert.equal(result.skus[0].stockType,1);assert.equal(result.skus[0].deliverySourcePath,'product.spu_deliver_info.sku_deliver_info');
});
test('ineffective SPU configuration uses the SKU setting',()=>{
  const result=current(product({spu_deliver_info:{is_spu_range:0,sku_deliver_info:{stock_type:1}}}));
  assert.equal(result.skus[0].stockType,0);assert.match(result.skus[0].deliverySourcePath,/product.skus\[0\]/);
});
test('missing, string or malformed SPU applicability never becomes current stock',()=>{
  for(const info of [undefined,null,{},[],{is_spu_range:'0'},{is_spu_range:2}]){
    const result=current(product({spu_deliver_info:info}));
    assert.equal(result.skus[0].stockType,null);assert.equal(result.complete,false);
  }
});
test('effective SPU delivery information does not fall back to dormant SKU data',()=>{
  const result=current(product({spu_deliver_info:{is_spu_range:1}}));
  assert.equal(result.skus[0].stockType,null);assert.equal(result.complete,false);
});
test('missing or coerced delivery enums remain unknown',()=>{
  for(const info of [undefined,null,{},[],{stock_type:null},{stock_type:'0'},{stock_type:2}]){
    const result=current(product({skus:[sku('101',{sku_deliver_info:info})]}));
    assert.equal(result.skus[0].stockType,null);assert.equal(result.complete,false);
  }
});
test('batch product identity is mandatory and duplicate product entries are rejected',()=>{
  for(const response of [batch([],{data:{spu_stock_list:[{product_id:'9999',sku_stock:[{sku_id:'101',normal_stock_num:2}]}]}}),
    batch([],{data:{spu_stock_list:[{product_id:'1001',sku_stock:[]},{product_id:'1001',sku_stock:[]}]}}),
    batch([],{data:{spu_stock_list:[{sku_stock:[{sku_id:'101',normal_stock_num:2}]}]}})]){
    const result=current(product(),response);assert.equal(result.skus[0].stock,null);assert.equal(result.liveStockAvailable,false);
  }
});
test('unmatched SKU quantities never attach by list position',()=>{
  const result=current(product(),batch([{sku_id:'202',normal_stock_num:9}]));
  assert.equal(result.skus[0].stock,null);assert.equal(result.complete,false);
});
test('batch duplicate SKU quantities reject both copies',()=>{
  const result=current(product(),batch([{sku_id:'101',normal_stock_num:3},{sku_id:'101',normal_stock_num:4}]));
  assert.equal(result.skus[0].stock,null);assert.equal(result.complete,false);assert.equal(result.liveStockAvailable,false);
});
test('product duplicate SKU identities reject both copies',()=>{
  const result=current(product({skus:[sku('101'),sku('101',{sku_attrs:[{attr_key:'尺码',attr_value:'L'}]})]}));
  assert.deepEqual(result.skus,[]);assert.equal(result.complete,false);
});
test('only positively active SKUs can become availability evidence',()=>{
  const result=current(product({skus:[sku('101',{status:0}),sku('102',{status:11}),sku('103',{status:21}),sku('104')]}),batch([{sku_id:'104',normal_stock_num:2}]));
  assert.deepEqual(result.skus.map(x=>x.id),['104']);assert.equal(result.complete,false);
});
test('known inactive SKUs do not make the active SKU list incomplete',()=>{
  const result=current(product({skus:[sku('101'),sku('102',{status:11}),sku('103',{status:21})]}));
  assert.deepEqual(result.skus.map(x=>x.id),['101']);assert.equal(result.complete,true);
});
test('missing, negative, unsafe, fractional or coerced counts stay unknown',()=>{
  for(const value of [undefined,null,-1,1.5,'3',Number.MAX_SAFE_INTEGER+1]){
    const result=current(product(),batch([{sku_id:'101',normal_stock_num:value,total_stock_num:80}]));
    assert.equal(result.skus[0].stock,null);assert.equal(result.complete,false);
  }
});
test('malformed SKU records and unsafe numeric identities are not accepted',()=>{
  for(const record of [null,[],{},sku(Number.MAX_SAFE_INTEGER+1),sku('1e5'),sku('101',{status:'5'})]){
    const result=current(product({skus:[record]}));assert.deepEqual(result.skus,[]);assert.equal(result.complete,false);
  }
});
test('missing, duplicate or oversized attributes cannot supply a SKU label',()=>{
  for(const attrs of [undefined,[],[null],[{attr_key:'',attr_value:'M'}],
    [{attr_key:'尺码',attr_value:'M'},{attr_key:'尺码',attr_value:'L'}],
    Array.from({length:21},(_,i)=>({attr_key:String(i),attr_value:'x'}))]){
    const result=current(product({skus:[sku('101',{sku_attrs:attrs})]}));assert.deepEqual(result.skus,[]);assert.equal(result.complete,false);
  }
});
test('product SKU budget is bounded and cannot claim complete availability',()=>{
  const skus=Array.from({length:201},(_,i)=>sku(String(i+1)));
  const result=formatProductInventory(product({skus}));
  assert.equal(result.skus.length,200);assert.equal(result.complete,false);
});
test('batch SKU budget is bounded and cannot claim complete availability',()=>{
  const rows=Array.from({length:201},(_,i)=>({sku_id:String(i+1),normal_stock_num:3}));
  const result=current(product({skus:[sku('1')]}),batch(rows));
  assert.equal(result.skus[0].stock,3);assert.equal(result.complete,false);
});
test('empty or missing SKU collections provide no inventory report',()=>{
  for(const p of [null,{},product({skus:[]}),product({skus:null})])assert.equal(current(p),null);
});
