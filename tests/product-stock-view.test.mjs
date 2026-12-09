import test from'node:test';
import assert from'node:assert/strict';
import {readFile}from'node:fs/promises';
import React from'react';
import {renderToStaticMarkup}from'react-dom/server';
import {transformWithOxc}from'vite';
import {createProductStockReader,productStockView}from'../src/product-stock-view.mjs';

const scope={accountId:'synthetic-shop-a',productId:'100000000083'};
const response=(overrides={})=>({
  ...scope,checkedAt:'2026-12-05T04:00:00.000Z',warehouse:{id:'synthetic-warehouse',name:'合成仓'},status:'verified',complete:true,
  summary:{code:'mixed',label:'分规格查看'},warnings:[],rows:[
    {skuId:'a-m',color:'浅灰色',size:'M（90–110斤）',availableStock:6,lockedStock:1,totalStock:7,status:{code:'in-stock',label:'现货'},salesType:{code:'spot',label:'普通销售（微信设置）',source:'wechat-fulfilment'}},
    {skuId:'a-l',color:'浅灰色',size:'L（110–130斤）',availableStock:0,lockedStock:0,totalStock:0,status:{code:'out-of-stock',label:'暂无现货'},salesType:{code:'presale',label:'预售（微信设置）',source:'wechat-fulfilment'}},
    {skuId:'b-xl',color:'深灰色',size:'XL（130–150斤）',availableStock:-2,lockedStock:2,totalStock:0,status:{code:'oversold',label:'超卖'},salesType:{code:'unverified',label:'销售类型未提供',source:'wechat-fulfilment'}},
  ],...overrides,
});
const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return{promise,resolve,reject};};

test('stock rows preserve each color and full size independently, including zero and oversold negatives',()=>{
  const value=productStockView(response(),scope);
  assert.equal(value.warehouse.name,'合成仓');assert.equal(value.summary.code,'mixed');
  assert.deepEqual(value.rows.map(row=>[row.color,row.size,row.availableStock,row.status.label]),[
    ['浅灰色','M（90–110斤）',6,'现货'],['浅灰色','L（110–130斤）',0,'暂无现货'],['深灰色','XL（130–150斤）',-2,'超卖'],
  ]);
  assert.equal(value.rows[1].salesType.label,'预售（微信设置）');
});
test('unknown inventory is not turned into zero or a sale setting into a physical-stock claim',()=>{
  const value=productStockView(response({complete:false,status:'unavailable',summary:{code:'unverified'},rows:[
    {skuId:'x',color:'米白',size:'2XL',availableStock:null,lockedStock:'0',totalStock:undefined,status:{code:'unverified',label:'现货'},salesType:{code:'presale',label:'预售（微信设置）',source:'wechat-fulfilment'}},
  ]}),scope);
  assert.equal(value.rows[0].availableStock,null);assert.equal(value.rows[0].lockedStock,null);assert.equal(value.rows[0].totalStock,null);
  assert.equal(value.rows[0].status.label,'库存未核实');assert.equal(value.rows[0].salesType.label,'预售（微信设置）');
});
test('unverified warehouse snapshots and rows cannot retain numeric counts, while verified incomplete rows remain usable',()=>{
  const unknownRow=productStockView(response({complete:false,status:'verified',rows:[{...response().rows[0],status:{code:'unverified'}}]}),scope);
  assert.equal(unknownRow.rows[0].availableStock,null);assert.equal(unknownRow.rows[0].totalStock,null);
  for(const overrides of [{status:'unavailable'},{status:'partial'},{warehouse:null}]){
    const value=productStockView(response(overrides),scope);
    assert.equal(value.rows[0].availableStock,null);assert.equal(value.rows[0].status.code,'unverified');assert.equal(value.summary.code,'unverified');
  }
  const verifiedIncomplete=productStockView(response({status:'verified',complete:false,summary:{code:'unverified'}}),scope);
  assert.equal(verifiedIncomplete.rows[0].availableStock,6);assert.equal(verifiedIncomplete.summary.label,'部分规格资料未完整核实');
  const wrongPhysicalLabel=productStockView(response({rows:[{...response().rows[0],status:{code:'presale',label:'预售'}}]}),scope);
  assert.equal(wrongPhysicalLabel.rows[0].status.code,'unverified');assert.equal(wrongPhysicalLabel.rows[0].availableStock,null);
});
test('foreign product, foreign shop and malformed response timestamps are rejected',()=>{
  for(const overrides of [{accountId:'synthetic-shop-b'},{productId:'100000000084'},{checkedAt:'bad'},{rows:null}]){
    assert.throws(()=>productStockView(response(overrides),scope),/当前店铺或商品/);
  }
});
test('read is explicitly account scoped and repeated in-flight refreshes coalesce',async()=>{
  const pending=deferred(),calls=[],states=[],reader=createProductStockReader({api:(...args)=>{calls.push(args);return pending.promise;},onChange:value=>states.push(value)});
  reader.setScope(scope);assert.equal(calls.length,0);
  const a=reader.read(),b=reader.read();assert.equal(a,b);await Promise.resolve();assert.equal(calls.length,1);
  assert.deepEqual(calls[0],[`/wechat/${scope.accountId}/product-stock-status/${scope.productId}`,'GET',undefined,{timeoutMs:45000}]);
  pending.resolve(response());await a;assert.equal(reader.snapshot().phase,'ready');assert.equal(states.at(-1).data.rows.length,3);
});
test('every completed refresh performs a new read and clears previous values before failure',async()=>{
  let calls=0;const pending=deferred(),reader=createProductStockReader({api:()=>++calls===1?response():pending.promise});
  reader.setScope(scope);await reader.read();assert.equal(reader.snapshot().data.rows[0].availableStock,6);
  const refresh=reader.read();assert.equal(reader.snapshot().phase,'loading');assert.equal(reader.snapshot().data,null);
  pending.reject(Error('合成读取失败'));await refresh;
  assert.equal(calls,2);assert.equal(reader.snapshot().phase,'error');assert.equal(reader.snapshot().data,null);
});
test('a late response from a previous account cannot overwrite the selected account',async()=>{
  const first=deferred(),second=deferred();let calls=0;
  const reader=createProductStockReader({api:()=>++calls===1?first.promise:second.promise});
  reader.setScope(scope);const a=reader.read();await Promise.resolve();
  reader.setScope({...scope,accountId:'synthetic-shop-b'});const b=reader.read();await Promise.resolve();
  second.resolve(response({accountId:'synthetic-shop-b'}));await b;
  first.resolve(response());await a;
  assert.equal(reader.snapshot().data.accountId,'synthetic-shop-b');assert.equal(reader.snapshot().phase,'ready');
});
test('late failures and reads after disposal cannot revive or clear another product result',async()=>{
  const first=deferred();let calls=0;
  const reader=createProductStockReader({api:()=>++calls===1?first.promise:response({productId:'100000000084'})});
  reader.setScope(scope);const a=reader.read();await Promise.resolve();
  reader.setScope({...scope,productId:'100000000084'});await reader.read();
  first.reject(Error('old request'));await a;assert.equal(reader.snapshot().data.productId,'100000000084');
  reader.dispose();await reader.read();assert.equal(calls,2);assert.equal(reader.snapshot().data,null);
});
test('disposing a current lookup before refreshing the same details prevents its late counts from resurfacing',async()=>{
  const pending=deferred(),states=[];
  const oldReader=createProductStockReader({api:()=>pending.promise,onChange:value=>states.push(value)});
  oldReader.setScope(scope);const oldRead=oldReader.read();await Promise.resolve();oldReader.dispose();
  const reader=createProductStockReader({api:()=>response({rows:[{...response().rows[0],availableStock:22,totalStock:23}]}),onChange:value=>states.push(value)});
  reader.setScope(scope);await reader.read();const count=states.length;
  pending.resolve(response());await oldRead;
  assert.equal(states.length,count);assert.equal(states.at(-1).data.rows[0].availableStock,22);assert.equal(oldReader.snapshot().data,null);
});
test('a wrong-scope successful HTTP response becomes unverified instead of displaying another shop stock',async()=>{
  const reader=createProductStockReader({api:()=>response({accountId:'synthetic-shop-b'})});reader.setScope(scope);await reader.read();
  assert.equal(reader.snapshot().phase,'error');assert.equal(reader.snapshot().data,null);
});

async function componentModule(name,replacements={}){
  const source=await readFile(new URL('../src/'+name,import.meta.url),'utf8');
  let code=(await transformWithOxc(source,name,{jsx:{runtime:'classic'}})).code.replace(/^import\s*['"][^'"]+\.css['"];?\s*$/gm,'');
  const imports=[...code.matchAll(/from\s*(['"])([^'"]+)\1/g)].map(match=>match[2]);
  for(const specifier of new Set(imports)){
    const url=replacements[specifier]|| (specifier.startsWith('.')?new URL('../src/'+specifier,import.meta.url).href:import.meta.resolve(specifier));
    code=code.replaceAll(JSON.stringify(specifier),JSON.stringify(url)).replaceAll("'"+specifier+"'",JSON.stringify(url));
  }
  return import('data:text/javascript;base64,'+Buffer.from(code).toString('base64'));
}
const stub=source=>'data:text/javascript;base64,'+Buffer.from(source).toString('base64');
const {ProductWarehouseStock}=await componentModule('ProductDetails.jsx',{'./ImageViewer.jsx':stub('export default function ImageViewer(){return null;}')});
const {ProductCatalogCard}=await componentModule('ChatMedia.jsx',{
  './BuyerMedia.jsx':stub('export function ZoomableImage(){return null;}'),
  './ProductDetails.jsx':stub('export default function ProductDetails(){return null;}'),
  './EmojiPalette.jsx':stub('export default function EmojiPalette(){return null;}'),
});

test('warehouse UI shows size beside color and separates WeChat presale setting from warehouse stock',()=>{
  const html=renderToStaticMarkup(React.createElement(ProductWarehouseStock,{view:productStockView(response(),scope),phase:'ready'}));
  for(const phrase of ['颜色','尺码','仓库状态','实际可用','M（90–110斤）','L（110–130斤）','XL（130–150斤）','现货','超卖','预售（微信设置）','合成仓','查询时间'])assert.ok(html.includes(phrase),phrase);
  assert.match(html,/>-2<\/td>/);assert.match(html,/每30秒更新/);
});
test('loading and error UI remove old numbers, while unknown quantities render explicit unverified text',()=>{
  const loading=renderToStaticMarkup(React.createElement(ProductWarehouseStock,{phase:'loading'}));
  const error=renderToStaticMarkup(React.createElement(ProductWarehouseStock,{phase:'error',error:'合成读取失败'}));
  assert.match(loading,/正在读取各颜色、尺码/);assert.match(error,/当前库存未核实/);
  assert.doesNotMatch(loading+error,/<table/);
  const unknown=productStockView(response({rows:[{skuId:'u',color:'米白',size:'L',status:{code:'unverified'}}]}),scope);
  const html=renderToStaticMarkup(React.createElement(ProductWarehouseStock,{phase:'ready',view:unknown}));
  assert.match(html,/>未核实<\/td>/);assert.doesNotMatch(html,/>0<\/td>/);
});
test('same-color same-size variants keep full specification and merchant-code identity visible',()=>{
  const value=productStockView(response({rows:[
    {...response().rows[0],label:'浅灰色 / M / 常规裤长',merchantCode:'synthetic-gray-m-regular'},
    {...response().rows[0],skuId:'a-m-long',label:'浅灰色 / M / 加长裤长',merchantCode:'synthetic-gray-m-long',availableStock:2},
  ]}),scope);
  const html=renderToStaticMarkup(React.createElement(ProductWarehouseStock,{view:value,phase:'ready'}));
  for(const phrase of ['常规裤长','加长裤长','synthetic-gray-m-regular','synthetic-gray-m-long','M（90–110斤）'])assert.ok(html.includes(phrase),phrase);
});
test('picker detail action is separate from selection and can retain an enclosing native dialog',()=>{
  let selected=0,details=0,shown;const container={synthetic:true},product={id:scope.productId,title:'合成裤子',sku:'00083',hasThumbnail:false};
  const element=ProductCatalogCard({api:()=>{},accountId:scope.accountId,product,onSelect:()=>selected++,onDetails:value=>{details++;shown=value;}});
  const [select,view]=element.props.children;
  view.props.onClick({currentTarget:{closest:selector=>{assert.equal(selector,'dialog[open]');return container;}}});
  assert.equal(selected,0);assert.equal(details,1);assert.equal(shown.productId,product.id);assert.equal(shown.portalContainer,container);
  select.props.onClick();assert.equal(selected,1);assert.equal(details,1);
  const html=renderToStaticMarkup(element);assert.equal((html.match(/<button\b/g)||[]).length,2);
  assert.doesNotMatch(html,/<button[^>]*>(?:(?!<\/button>).)*<button/s);assert.match(html,/查看详情/);
});
