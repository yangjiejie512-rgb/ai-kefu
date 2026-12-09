import test from 'node:test';
import assert from 'node:assert/strict';
import {inventoryTestProductId,inventoryTestStyleQuery,inventoryTestReadiness,inventorySetupStatus,inventoryTestFeedback} from '../src/kuaimai-inventory-test.mjs';
import {messageCopyText} from '../src/message-actions.mjs';

const pid='10001797963132123456789012345678';
const setup={configured:true,enabled:true,accountId:'current-shop',warehouse:{id:'10',name:'合成仓库'},inventoryConnected:false,lastSuccessAt:null,error:''};
const ready=overrides=>inventoryTestReadiness({setup,accountId:'current-shop',warehouseId:'10',input:pid,...overrides});

test('inventory inputs preserve native identifiers as strings and accept actual copied product-card text',()=>{
  assert.equal(inventoryTestProductId('  '+pid+'  '),pid);
  assert.equal(inventoryTestProductId('１０００１７９７９６３１３２'), '10001797963132');
  const copied=messageCopyText({meta:{msgType:'product_share',productCard:{id:pid,title:'04325 合成休闲裤',url:'https://store.weixin.qq.com/shop/a/opaque-link'}}});
  assert.equal(inventoryTestProductId(copied),pid);
  assert.equal(inventoryTestProductId('商品 ID：'+pid+'\n商家编码：04325\n价格：139.90'),pid);
  assert.throws(()=>inventoryTestProductId(Number(pid)),/完整商品/);
  assert.throws(()=>inventoryTestProductId('1'.repeat(33)),/完整商品/);
  assert.throws(()=>inventoryTestProductId('商品 ID：12345abc'),/完整商品/);
  assert.throws(()=>inventoryTestProductId('商品卡片 · ID 12345_extra'),/完整商品/);
});

test('official direct links resolve only one native ID and never turn a URL or order number into an API destination',()=>{
  assert.equal(inventoryTestProductId('https://store.weixin.qq.com/product?product_id='+pid),pid);
  assert.equal(inventoryTestProductId('https://shop.weixin.qq.com/product?id='+pid),pid);
  for(const value of ['https://evil.example/product?product_id='+pid,'https://user:password@store.weixin.qq.com/product?product_id='+pid,'https://store.weixin.qq.com/product?product_id='+pid+'&productId=99999','订单卡片 · ID 3700000000000000001','商品ID：'+pid+'\n商品ID：99999','商品卡片 · ID '+pid+' · https://store.weixin.qq.com/product?product_id=99999'])assert.throws(()=>inventoryTestProductId(value),/商品|链接|网址/);
});

test('empty, malformed and unsaved inventory test states explain exactly what the user must complete',()=>{
  assert.equal(ready().canTest,true);assert.equal(ready().productId,pid);
  const empty=ready({input:''});assert.equal(empty.canTest,false);assert.match(empty.reason,/选择本店商品|粘贴完整商品/);
  assert.match(ready({input:'款号04325'}).reason,/五位款号|按名称或款号/);
  assert.match(ready({accountId:'another-shop'}).reason,/尚未保存/);
  assert.match(ready({warehouseId:'11'}).reason,/尚未保存/);
  assert.match(ready({setup:null}).reason,/正在读取/);
  assert.match(ready({setup:{...setup,configured:false}}).reason,/员工授权/);
  assert.match(ready({setup:{...setup,enabled:false}}).reason,/绑定并启用/);
  assert.equal(ready({busy:true}).canTest,false);
});

test('five-digit style inputs open product search without becoming native product IDs or losing leading zeros',()=>{
  for(const input of ['02502',' ０２５０２ ','款号：02502','款号 02502','49921']){
    const query=input.includes('49921')?'49921':'02502';
    assert.equal(inventoryTestStyleQuery(input),query);
    assert.throws(()=>inventoryTestProductId(input),/款号.*选择本店商品/);
    const state=ready({input});
    assert.equal(state.productId,'');assert.equal(state.canTest,false);
    assert.equal(state.styleQuery,query);assert.equal(state.canSearch,true);
  }
  for(const overrides of [{busy:true},{accountId:'other-shop'},{warehouseId:'other-warehouse'},{setup:null},{setup:{...setup,configured:false}},{setup:{...setup,enabled:false}}]){
    const state=ready({input:'02502',...overrides});assert.equal(state.canSearch,false);assert.equal(state.canTest,false);
  }
  for(const input of [pid,'商品 ID：'+pid+'\n商家编码：02502','https://store.weixin.qq.com/product?product_id='+pid,'订单卡片 · ID 3700000000000000001','02502,49921'])assert.equal(inventoryTestStyleQuery(input),'');
  assert.equal(ready({input:'商品 ID：'+pid+'\n商家编码：02502'}).productId,pid);
  const selected=ready({input:'12345',verifiedProductId:'12345'});
  assert.equal(selected.canTest,true);assert.equal(selected.canSearch,false);assert.equal(selected.productId,'12345');
  assert.equal(ready({input:'02502',verifiedProductId:'12345'}).canTest,false);
  assert.equal(ready({input:'12345',verifiedProductId:'12345',accountId:'other-shop'}).canTest,false);
});

test('a saved or stale warehouse binding is not represented as an authorization disconnect',()=>{
  assert.match(inventorySetupStatus(setup).label,/已启用/);
  assert.match(inventorySetupStatus(setup).description,/不等于授权断开/);
  const stale=inventorySetupStatus({...setup,lastSuccessAt:'2026-12-03T03:00:00.000Z'});assert.match(stale.label,/重新核实/);assert.equal(stale.tone,'amber');
  const current=inventorySetupStatus({...setup,inventoryConnected:true});assert.match(current.label,/已核实/);assert.equal(current.tone,'green');
  assert.match(inventorySetupStatus({...setup,error:'本次返回不完整'}).description,/不代表没有库存/);
  assert.match(inventorySetupStatus({...setup,configured:false}).label,/授权未配置/);
});

test('inventory feedback distinguishes actual zero stock from authorization, mapping and incomplete-query failures',()=>{
  assert.equal(inventoryTestFeedback({status:'verified',complete:true,items:[{availableStock:0}]}).ok,true);
  assert.match(inventoryTestFeedback({status:'verified',complete:true}).text,/0 表示/);
  for(const [status,pattern]of [['authorization-unavailable',/重新验证员工授权/],['warehouse-unavailable',/员工当前可用范围/],['unmapped',/商家规格编码/],['incomplete',/部分或不完整/],['configuration-changed',/本次旧结果未采用/],['unavailable',/不能据此判断无货/]]){
    const feedback=inventoryTestFeedback({status,complete:false});assert.equal(feedback.ok,false);assert.match(feedback.text,pattern);
  }
  assert.equal(inventoryTestFeedback({status:'verified',complete:false}).ok,false);
});
