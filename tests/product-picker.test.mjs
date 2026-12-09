import test from 'node:test';
import assert from 'node:assert/strict';
import {filterCatalogProducts,productPickerEntry,verifyPickerProduct} from '../src/product-picker.mjs';

const items=[
  {id:'10011111586837',title:'19812 欧货短袖',sku:'19812'},
  {id:'1001111282206',title:'19813 假两件裙子女夏2026',sku:'19813'},
  {id:'1001111282207',title:'A款薄外套',sku:'ABC-XL'},
];

test('names and catalog SKUs entered in the native-ID field become product searches',()=>{
  assert.deepEqual(productPickerEntry('裙子',items),{kind:'search',query:'裙子'});
  assert.deepEqual(productPickerEntry('１９８１３',items),{kind:'search',query:'19813'});
  assert.deepEqual(productPickerEntry(' abc-xl ',items),{kind:'search',query:'abc-xl'});
  assert.equal(filterCatalogProducts(items,'裙子')[0].id,'1001111282206');
  assert.equal(filterCatalogProducts(items,'ａｂｃ－ｘｌ')[0].id,'1001111282207');
  assert.deepEqual(filterCatalogProducts(items,''),items);
  assert.equal(filterCatalogProducts(items,'不存在的商品').length,0);
});

test('native IDs preserve string precision, and a real ID takes priority over a coincident catalog SKU',()=>{
  const id='12345678901234567890123456789012';
  assert.deepEqual(productPickerEntry(id),{kind:'product',productId:id});
  assert.deepEqual(productPickerEntry(items[0].id,[...items,{id:'2',sku:items[0].id}]),{kind:'product',productId:items[0].id});
  assert.throws(()=>productPickerEntry(Number(id)),/填写/);
  assert.throws(()=>productPickerEntry('1'.repeat(33)),/格式/);
});

test('five-digit merchant codes search even before the catalog loads and exact native IDs retain priority',()=>{
  for(const input of ['02502','０２５０２','49921'])assert.deepEqual(productPickerEntry(input),{kind:'search',query:input==='49921'?'49921':'02502'});
  const catalog=[{id:'10000002502',title:'02502 加绒裤',sku:'02502'}];
  assert.deepEqual(productPickerEntry('02502',catalog),{kind:'search',query:'02502'});
  assert.deepEqual(filterCatalogProducts(catalog,'02502').map(item=>item.id),['10000002502']);
  assert.deepEqual(productPickerEntry('12345',[{id:'12345',title:'已核验商品',sku:'OTHER'}]),{kind:'product',productId:'12345'});
});

test('ordinary skirt and trousers names find catalog titles without broadening SKU or ID interpretation',()=>{
  const catalog=[
    {id:'1001',title:'春季连衣裙',sku:'DRESS'},
    {id:'1002',title:'气质半身裙',sku:'SKIRT'},
    {id:'1003',title:'直筒牛仔裤',sku:'JEANS'},
    {id:'1004',title:'纯色短袖',sku:'裙裤-内部编码'},
  ];
  assert.deepEqual(filterCatalogProducts(catalog,'裙子').map(row=>row.id),['1001','1002']);
  assert.deepEqual(filterCatalogProducts(catalog,'裤子').map(row=>row.id),['1003']);
  assert.deepEqual(filterCatalogProducts(catalog,'DRESS').map(row=>row.id),['1001']);
  assert.deepEqual(productPickerEntry('1004',catalog),{kind:'product',productId:'1004'});
  assert.deepEqual(filterCatalogProducts(catalog,'裙子2026'),[]);
});

test('direct product links require an exact official host and one unambiguous native ID',()=>{
  for(const url of [
    'https://store.weixin.qq.com/product?product_id=1001111282206',
    'https://shop.weixin.qq.com/product?id=1001111282206',
    'https://channels.weixin.qq.com/product?productId=1001111282206',
  ])assert.deepEqual(productPickerEntry(url),{kind:'product',productId:'1001111282206'});
  for(const url of [
    'https://evil.example.com/product?product_id=1001111282206',
    'https://store.weixin.qq.com.evil.example/product?product_id=1001111282206',
    'https://someone@store.weixin.qq.com/product?product_id=1001111282206',
    'http://store.weixin.qq.com/product?product_id=1001111282206',
    'https://store.weixin.qq.com:444/product?product_id=1001111282206',
    'https://store.weixin.qq.com/product?product_id=1001111282206&productId=10011111586837',
    'https://store.weixin.qq.com/opaque-short-link',
    'javascript:alert(1)',
  ])assert.throws(()=>productPickerEntry(url),/商品|链接|网址/);
});

test('choosing a card performs only a scoped product verification and returns the verified metadata',async()=>{
  const calls=[],card={id:'1001111282206',title:'微信核验过的裙子',sku:'19813',status:5,thumb:''};
  const result=await verifyPickerProduct(async(...args)=>{calls.push(args);return card;},'wechat-shop-A','1001111282206');
  assert.equal(result,card);
  assert.deepEqual(calls,[['/wechat/wechat-shop-A/product-check','POST',{productId:'1001111282206'}]]);
  assert.equal(calls.some(([path])=>path.includes('/messages')),false);
});

test('missing accounts, mismatched IDs, unavailable products and verification failures cannot be inserted as cards',async()=>{
  let calls=0;const api=async()=>{calls++;return {id:'1001111282206',title:'裙子',status:5};};
  await assert.rejects(verifyPickerProduct(api,'','1001111282206'),/选择店铺/);
  await assert.rejects(verifyPickerProduct(api,'shop','裙子'),/选择店铺/);assert.equal(calls,0);
  for(const card of [
    {id:'1001111282207',title:'另一款',status:5},
    {id:1001111282206,title:'数字形式的ID',status:5},
    {id:'1001111282206',title:'下架商品',status:11},
    {id:'1001111282206',title:'',status:5},
  ])await assert.rejects(verifyPickerProduct(async()=>card,'shop','1001111282206'),/无法核验/);
  await assert.rejects(verifyPickerProduct(async()=>{throw new Error('微信读取失败');},'shop','1001111282206'),/微信读取失败/);
});
