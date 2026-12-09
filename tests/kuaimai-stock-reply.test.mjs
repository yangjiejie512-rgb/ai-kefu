import test from 'node:test';
import assert from 'node:assert/strict';
import {attachKuaimaiStockResult,applyKuaimaiStockReply} from '../server/erp/kuaimai-stock-reply.mjs';

const at='2026-11-30T08:00:00.000Z',clock=()=>Date.parse(at),accountId='shop-a',nativeProductId='10001669089353';
const row=(nativeSkuId='101',extra={})=>({nativeSkuId,merchantCode:'04391-咖啡-M',sysItemId:'201',sysSkuId:'301',label:'咖啡色／M码',availableStock:4,totalStock:7,lockedStock:3,purchaseInTransit:20,presaleStock:30,virtualStock:999,...extra});
function fixture(extra={}){
  return {accountId,nativeProductId,clock,warehouse:{id:'50',companyId:'60',name:'一号仓库'},inventory:{status:'verified',accountId,nativeProductId,checkedAt:at,companyId:'60',warehouseId:'50',items:[row()],complete:true},result:{mode:'product-stock',action:'answer',answerScope:'knowledge',knowledgeCoverage:'complete',reply:'您问的咖啡色M码当前标为现货，并且有线上通用可售库存。',sources:[{source:'wechat-product-stock',accountId,nativeProductId,body:'颜色：咖啡色；尺码：M；线上通用可售库存：9；库存类型：现货'}],productStock:{stockVerified:true,matchingSkuIds:['101'],missingDimensions:[]},clarification:{kind:'product-stock',question:'有现货吗',nativeProductId}},...extra};
}
function plainReply(result){assert.doesNotMatch(result.reply,/快麦|仓库|仙桃|一号仓库|微信|ERP|实际可用|线上|后台|锁定/i);}

test('not configured and unrelated results remain unchanged',()=>{
  const f=fixture();assert.equal(attachKuaimaiStockResult({...f,inventory:{status:'not-configured'}}),f.result);
  for(const result of [null,{mode:'fixed',reply:'您好'}, {...f.result,action:'handoff'}])assert.equal(attachKuaimaiStockResult({...f,result}),result);
  assert.equal(applyKuaimaiStockReply,attachKuaimaiStockResult);
});
test('positive stock reports exact scoped warehouse facts without a dispatch promise',()=>{
  const f=fixture(),before=structuredClone(f.result),result=attachKuaimaiStockResult(f);
  assert.match(result.reply,/咖啡色.*M码.*有现货/);assert.doesNotMatch(result.reply,/总库存|采购|虚拟|4件|7件|3件|发货时间|发出时间/);plainReply(result);
  assert.doesNotMatch(result.reply,/明天发|今天发|第一时间|已经配货|已经出库|现货充足/);
  assert.equal(result.kuaimaiInventory.status,'verified');assert.equal(result.sources.length,2);
  const source=result.sources[1];assert.equal(source.source,'kuaimai-warehouse-stock');assert.equal(source.accountId,accountId);assert.equal(source.nativeProductId,nativeProductId);assert.equal(source.companyId,'60');assert.equal(source.warehouseId,'50');assert.equal(source.checkedAt,at);assert.equal(source.items[0].virtualStock,999);
  assert.deepEqual(f.result,before);
});
test('zero actual availability replaces a ready-stock impression despite large virtual or transit amounts',()=>{
  const f=fixture();f.inventory.items=[row('101',{availableStock:0,totalStock:12,lockedStock:12})];
  f.result.productStock.inquiry='dispatch';f.result.clarification.question='咖啡色M码有现货吗？今天下单什么时候发？';
  const result=attachKuaimaiStockResult(f);assert.match(result.reply,/咖啡色.*M码.*(?:没有现货|暂无现货)/);assert.match(result.reply,/具体发货时间还没确认/);assert.doesNotMatch(result.reply,/0件|999|20件|目前有现货|当前有现货/);plainReply(result);
  assert.equal(result.kuaimaiInventory.items[0].availableStock,0);assert.equal(result.kuaimaiInventory.items[0].virtualStock,999);
});

test('ordinary zero availability answers without an unrelated dispatch-time sentence',()=>{
  const f=fixture();f.inventory.items=[row('101',{availableStock:0})];const result=attachKuaimaiStockResult(f);
  assert.match(result.reply,/没有现货|暂无现货/);assert.doesNotMatch(result.reply,/发货时间|发出时间|0件/);plainReply(result);
  assert.equal(result.kuaimaiInventory.items[0].availableStock,0);assert.equal(result.sources[1].items[0].availableStock,0);
});
test('negative available stock is reported honestly and cannot become a positive promise',()=>{
  const f=fixture();f.inventory.items=[row('101',{availableStock:-2})];const result=attachKuaimaiStockResult(f);
  assert.match(result.reply,/没有现货|暂无现货/);assert.doesNotMatch(result.reply,/-2|目前有现货|当前有现货/);plainReply(result);assert.equal(result.kuaimaiInventory.items[0].availableStock,-2);
});
test('mixed SKU availability retains each option and a missing size question',()=>{
  const f=fixture();f.result.action='clarify';f.result.productStock.matchingSkuIds=['101','102'];f.result.productStock.missingDimensions=['size'];
  f.result.clarification.question='咖啡色哪个码有现货';f.inventory.items=[row('101',{availableStock:0}),row('102',{sysSkuId:'302',merchantCode:'04391-咖啡-L',label:'咖啡色／L码',availableStock:5})];
  const result=attachKuaimaiStockResult(f);assert.equal(result.action,'clarify');assert.match(result.reply,/M码.*(?:没有现货|暂无现货)/);assert.match(result.reply,/L码.*有现货/);assert.match(result.reply,/您想要哪个尺码？/);assert.doesNotMatch(result.reply,/哪个颜色|发一下.*商品/);assert.deepEqual(result.clarification,f.result.clarification);plainReply(result);
  assert.deepEqual(result.kuaimaiInventory.items.map(item=>item.availableStock),[0,5]);
});
test('only the explicitly selected SKU mapping enters the reply and evidence',()=>{
  const f=fixture();f.inventory.items=[row(),row('999',{sysSkuId:'399',label:'不相关的尺码',availableStock:999})];
  const result=attachKuaimaiStockResult(f);assert.doesNotMatch(result.reply,/不相关|999件/);assert.deepEqual(result.kuaimaiInventory.matchingSkuIds,['101']);assert.equal(result.sources[1].items.length,1);
});
test('stale, future, incomplete or wrong-company/warehouse results cannot support a warehouse claim',()=>{
  for(const change of [{checkedAt:new Date(clock()-60001).toISOString()},{checkedAt:new Date(clock()+1).toISOString()},{checkedAt:'invalid'},{complete:false},{companyId:'foreign-company'},{warehouseId:'foreign-warehouse'}]){
    const f=fixture();Object.assign(f.inventory,change);const result=attachKuaimaiStockResult(f);
    assert.equal(result.kuaimaiInventory.status,'unavailable',JSON.stringify(change));assert.match(result.reply,/暂时还不能确认.*有没有现货/);assert.doesNotMatch(result.reply,/库存0|0件|4件|目前有现货|明天发/);assert.equal(result.sources.length,1);assert.deepEqual(result.kuaimaiInventory.items,[]);plainReply(result);
  }
  const f=fixture();f.inventory.checkedAt=new Date(clock()-60000).toISOString();assert.equal(attachKuaimaiStockResult(f).kuaimaiInventory.status,'verified');
});
test('missing, duplicate or ambiguous mappings never borrow another SKU inventory',()=>{
  for(const items of [[],[row('102')],[row(),row()],[row('101',{sysSkuId:null})],[row('101',{merchantCode:''})],[row('101',{availableStock:null})],[row('101',{availableStock:1.5})]]){
    const f=fixture();f.inventory.items=items;const result=attachKuaimaiStockResult(f);assert.equal(result.kuaimaiInventory.status,'unmapped');assert.match(result.reply,/暂时还不能确认.*有没有现货/);assert.equal(result.sources.length,1);plainReply(result);
  }
  const f=fixture();f.result.productStock.matchingSkuIds=['101','102'];f.inventory.items=[row(),row('102')];assert.equal(attachKuaimaiStockResult(f).kuaimaiInventory.status,'unmapped');
});
test('configured failures qualify the WeChat facts and preserve unresolved dimensions',()=>{
  for(const status of ['unavailable','unmapped','unknown']){
    const f=fixture();f.inventory={status};f.result.productStock.missingDimensions=['color','size'];
    const result=attachKuaimaiStockResult(f);assert.match(result.reply,/暂时还不能确认.*有没有现货/);assert.match(result.reply,/哪个颜色和尺码/);assert.doesNotMatch(result.reply,/目前有现货|库存0|0件/);plainReply(result);
  }
});
test('foreign WeChat stock sources and unsafe identifiers cannot attach ERP facts',()=>{
  for(const change of [{accountId:'other-shop'},{nativeProductId:'another-product'}]){
    const f=fixture();Object.assign(f.result.sources[0],change);assert.equal(attachKuaimaiStockResult(f),f.result);
  }
  const f=fixture();f.inventory.warehouseId=Number.MAX_SAFE_INTEGER+1;assert.equal(attachKuaimaiStockResult(f).kuaimaiInventory.status,'unavailable');
});
test('optional missing quantities remain unknown and secret-shaped extra properties are not copied',()=>{
  const f=fixture();f.inventory.items=[row('101',{totalStock:null,lockedStock:undefined,presaleStock:null,accessToken:'never-copy-me'})];f.inventory.accessToken='never-copy-me';
  const result=attachKuaimaiStockResult(f);assert.equal(result.kuaimaiInventory.status,'verified');assert.equal(result.kuaimaiInventory.items[0].totalStock,null);assert.doesNotMatch(result.reply,/总库存0|锁定0/);assert.doesNotMatch(JSON.stringify(result),/never-copy-me|accessToken/);
});

test('a verified presale window stays online configuration rather than warehouse dispatch',()=>{
  const f=fixture();f.result.productStock.inquiry='dispatch';f.result.productStock.dispatchRuleVerified=true;
  f.result.reply='所查规格有线上可售库存，但设置为预售。后台当前预售时效设置为“付款后15天内发货”。这是配置的发货时效，具体最早哪天发出仍未确认。';
  f.result.sources[0].body+='；后台预售时效：付款后15天内发货';
  f.result.sources[0].body=f.result.sources[0].body.replace('库存类型：现货','库存类型：预售');
  const result=attachKuaimaiStockResult(f);assert.match(result.reply,/这款是预售/);assert.match(result.reply,/付款后15天内发货/);assert.match(result.reply,/具体(?:发出|发货)时间还没确认/);assert.doesNotMatch(result.reply,/明天发|今天发|目前有现货/);plainReply(result);
  f.result.productStock.dispatchRuleVerified=false;assert.doesNotMatch(attachKuaimaiStockResult(f).reply,/15天/);
});

test('a positive warehouse count does not erase the selected WeChat preorder setting',()=>{
  const f=fixture();f.result.sources[0].body=f.result.sources[0].body.replace('库存类型：现货','库存类型：预售');
  f.result.reply='微信小店有可售库存的规格设置为预售，不能当作现货承诺。';
  const result=attachKuaimaiStockResult(f);assert.match(result.reply,/预售/);assert.doesNotMatch(result.reply,/目前有现货|可以直接下单|明天发|第一时间发/);plainReply(result);assert.equal(result.kuaimaiInventory.items[0].availableStock,4);
});

test('only an explicit stock quantity question prints a positive warehouse count',()=>{
  const f=fixture();f.result.clarification.question='咖啡M码库存有多少？';
  const result=attachKuaimaiStockResult(f);assert.match(result.reply,/可用库存4件/);assert.doesNotMatch(result.reply,/总库存|采购|虚拟/);plainReply(result);
  assert.equal(result.sources[1].items[0].totalStock,7);assert.equal(result.sources[1].items[0].lockedStock,3);
});

test('warehouse data from another account or product never enters the stock reply',()=>{
  for(const change of [{accountId:'foreign-shop'},{nativeProductId:'foreign-product'},{accountId:undefined},{nativeProductId:undefined}]){
    const f=fixture();Object.assign(f.inventory,change);const result=attachKuaimaiStockResult(f);
    assert.equal(result.kuaimaiInventory.status,'unavailable');assert.equal(result.sources.length,1);assert.deepEqual(result.kuaimaiInventory.items,[]);assert.match(result.reply,/暂时还不能确认.*有没有现货/);assert.doesNotMatch(result.reply,/4件|7件|目前有现货/);plainReply(result);
  }
});

test('a dispatch inquiry adds an honest timing answer while ordinary availability stays concise',()=>{
  const f=fixture();f.result.productStock.inquiry='dispatch';f.result.clarification.question='这个规格现在下单什么时候发货？';
  const result=attachKuaimaiStockResult(f);assert.match(result.reply,/咖啡色.*M码.*有现货/);assert.match(result.reply,/具体(?:发货|发出)时间还没确认/);plainReply(result);
  assert.equal(result.kuaimaiInventory.status,'verified');assert.equal(result.sources[1].items[0].availableStock,4);
});

test('a direct quantity question can report zero without changing the stored availability evidence',()=>{
  const f=fixture();f.inventory.items=[row('101',{availableStock:0})];f.result.clarification.question='咖啡M码库存多少件？';
  const result=attachKuaimaiStockResult(f);assert.match(result.reply,/0件/);assert.match(result.reply,/没有现货|暂无现货/);plainReply(result);
  assert.equal(result.kuaimaiInventory.items[0].availableStock,0);assert.equal(result.sources[1].items[0].availableStock,0);
});
