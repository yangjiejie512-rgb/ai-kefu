import test from 'node:test';
import assert from 'node:assert/strict';
import {formatOfficialProductEvidence} from '../server/wechat/product-evidence.mjs';
import {createStockShoppingRecommendations,verifyStockShoppingCard} from '../server/stock-shopping-recommendations.mjs';
import {DEFAULT_RECOMMENDATION_LIMIT,MAX_RECOMMENDATION_LIMIT} from '../shared/recommendation-limits.mjs';

const at=Date.parse('2026-11-30T05:00:00.000Z'),stamp=new Date(at).toISOString(),aid='shop-stock';
const intent=(patch={})=>({stockShopping:true,inStock:true,key:null,category:null,season:'winter',size:null,dispatch:null,maxResults:DEFAULT_RECOMMENDATION_LIMIT,question:'推荐几款冬季现货',...patch});
const seeded=initial=>{let state=initial>>>0;return()=>{state=(Math.imul(state,1664525)+1013904223)>>>0;return state/0x100000000;};};
const ids=result=>result.productCards.map(value=>value.id);
const delivered=result=>({role:'assistant',body:result.reply,meta:{...result,remote:true,delivery:'sent',sentAt:stamp}});
function card(pid='10001',options={}){
  const title=options.title||'冬季加厚休闲外套',sku=options.sku||'STYLE-'+pid;
  const variants=options.variants||[{id:pid+'1',color:'黑色',size:'5XL',stock:3,type:0},{id:pid+'2',color:'白色',size:'XL',stock:4,type:0}];
  const product={product_id:pid,title,status:5,attrs:options.attrs||[],spu_deliver_info:{is_spu_range:0},skus:variants.map(row=>({sku_id:row.id,status:5,stock_num:999,sku_attrs:[{attr_key:'颜色分类',attr_value:row.color},{attr_key:'尺码',attr_value:row.size}],sku_deliver_info:{stock_type:row.type}}))};
  const stockResponse={errcode:0,data:{spu_stock_list:[{product_id:pid,sku_stock:variants.map(row=>({sku_id:row.id,normal_stock_num:row.stock}))}]}};
  const evidence=formatOfficialProductEvidence({accountId:aid,verifiedAccountId:aid,nativeProductId:pid,product,fetchedAt:stamp,...(options.snapshotOnly?{}:{stockResponse})});
  return {id:pid,title,sku,accountId:aid,status:5,checkedAt:stamp,officialProduct:{accountId:aid,nativeProductId:pid,title,sku,status:5,dataType:1,fetchedAt:stamp},officialProductEvidence:[evidence]};
}
const verify=(value,request=intent(),patch={})=>verifyStockShoppingCard({card:value,accountId:aid,nativeProductId:value.id,intent:request,clock:()=>at,startedAt:at,...patch});
function fixture(values,options={}){
  const cards=new Map(values.map(value=>[value.id,value])),reads=[],catalog=options.catalog||values.map(value=>({id:value.id,title:value.title,sku:value.sku,status:5,accountId:aid}));
  const service=createStockShoppingRecommendations({clock:options.clock||(()=>at),random:options.random||(()=>0.999999),readCatalog:async accountId=>{assert.equal(accountId,aid);if(options.catalogError)throw Error('offline');return {items:catalog};},readProduct:async(accountId,pid,readOptions)=>{assert.equal(accountId,aid);assert.deepEqual(readOptions,{inventory:true});reads.push(pid);if(options.readProduct)return options.readProduct(pid,cards);const value=cards.get(pid);if(!value)throw Error('unavailable');return value;}});
  return {cards,reads,prepare:(request=intent(),args={})=>service.prepare({accountId:aid,intent:request,question:request.question,history:[],...args})};
}

test('the default six distinct current products return real cards and dedicated ordinary inventory proof',async()=>{
  const f=fixture(Array.from({length:8},(_,index)=>card(String(10001+index)))),result=await f.prepare();
  assert.equal(DEFAULT_RECOMMENDATION_LIMIT,6);assert.equal(MAX_RECOMMENDATION_LIMIT,8);
  assert.equal(result.mode,'stock-shopping');assert.equal(result.action,'answer');assert.equal(result.productCards.length,6);assert.equal(result.productCard,undefined);assert.ok(f.reads.length>=6);
  assert.equal(new Set(ids(result)).size,6);assert.equal(result.stockRecommendation.verified,true);assert.equal(result.stockRecommendation.items.length,6);
  for(const item of result.stockRecommendation.items){assert.equal(item.proof.countsSource,'batchgetstock');assert.equal(item.proof.quantityScope,'normal');assert.equal(item.proof.stockType,0);assert.ok(item.matchingSkuIds.length);assert.equal(item.dispatchVerified,false);}
  assert.ok(result.sources.every(source=>source.body.includes('线上普通可售库存')&&source.sourcePaths.some(path=>path.endsWith('normal_stock_num'))));assert.doesNotMatch(result.reply,/仓库有货|明天发出/);
});

for(const count of [1,4,6,8])test('a request for '+count+' qualified distinct products returns that count rather than a fixed first three',async()=>{
  const values=Array.from({length:10},(_,index)=>card(String(11001+index))),result=await fixture(values).prepare(intent({maxResults:count}));
  assert.equal(result.action,'answer');assert.equal(ids(result).length,count);assert.equal(new Set(ids(result)).size,count);
  assert.ok(ids(result).every(id=>values.some(value=>value.id===id)));
});

test('the hard cap and an injected channel cap never expand a smaller buyer request',async()=>{
  const values=Array.from({length:12},(_,index)=>card(String(12001+index)));
  assert.equal(ids(await fixture(values).prepare(intent({maxResults:99}))).length,8);
  assert.equal(ids(await fixture(values).prepare(intent({maxResults:6}),{maxResults:4})).length,4);
  assert.equal(ids(await fixture(values).prepare(intent({maxResults:1}),{maxResults:4})).length,1);
});

test('one actual match is returned once without padding with zero, presale, wrong-size or other invalid goods',async()=>{
  const variant=(id,patch={})=>({id,color:'黑色',size:'5XL',stock:3,type:0,...patch});
  const values=[card('13001',{variants:[variant('130011')]}),
    card('13002',{variants:[variant('130021',{stock:0})]}),card('13003',{variants:[variant('130031',{type:1})]}),
    card('13004',{variants:[variant('130041',{type:null})]}),card('13005',{variants:[variant('130051',{size:'XL'})]}),
    card('13006',{variants:[variant('130061',{color:'白色'})]}),card('13007',{title:'夏季轻薄休闲外套',variants:[variant('130071')]}),
    card('13008'),card('13009'),card('13010'),card('13011',{snapshotOnly:true})];
  values[7].status=11;values[8].accountId='foreign';values[9].checkedAt=new Date(at-60001).toISOString();
  const result=await fixture(values,{random:seeded(9)}).prepare(intent({size:{value:'5XL',ambiguous:false},color:'黑色'}));
  assert.equal(result.action,'answer');assert.deepEqual(ids(result),['13001']);assert.equal(result.stockRecommendation.items.length,1);
  assert.deepEqual(result.stockRecommendation.items[0].matchingSkuIds,['130011']);
});

test('zero qualifying products produce no invented or duplicate cards to meet the requested count',async()=>{
  const values=Array.from({length:9},(_,index)=>card(String(14001+index)));
  for(const value of values)for(const row of value.officialProductEvidence[0].inventory.skus)row.stock=0;
  const result=await fixture(values,{random:seeded(4)}).prepare(intent({maxResults:8}));
  assert.equal(result.action,'clarify');assert.deepEqual(result.productCards,[]);assert.deepEqual(result.stockRecommendation.items,[]);assert.equal(result.stockRecommendation.verified,false);
});

test('seeded selection is repeatable while different seeds rotate beyond the catalog first three',async()=>{
  const values=Array.from({length:12},(_,index)=>card(String(15001+index))),request=intent({maxResults:4});
  const a=await fixture(values,{random:seeded(1)}).prepare(request),repeat=await fixture(values,{random:seeded(1)}).prepare(request);
  assert.deepEqual(ids(a),ids(repeat));const sets=[],observed=new Set();
  for(const seed of [1,2,3,4,5]){
    const result=await fixture(values,{random:seeded(seed)}).prepare(request);assert.equal(ids(result).length,4);assert.equal(new Set(ids(result)).size,4);
    sets.push(ids(result).slice().sort().join(','));for(const id of ids(result))observed.add(id);
  }
  assert.ok(new Set(sets).size>1,'A random source must affect selected identities, not only the prose');
  assert.ok(observed.size>6,'Rotation must reach qualified goods beyond a fixed first pool');
});

test('the same discovery query avoids recently delivered own-shop cards and returns only the unseen matches',async()=>{
  const values=Array.from({length:6},(_,index)=>card(String(16001+index))),request=intent({maxResults:5}),first=await fixture(values).prepare(request);
  assert.equal(ids(first).length,5);
  const second=await fixture(values).prepare(request,{question:request.question,history:[delivered(first)]});
  assert.equal(second.action,'answer');assert.equal(ids(second).length,1,'Seen goods must not pad a partially filled unseen result');
  assert.ok(ids(second).every(id=>!ids(first).includes(id)));
});

test('multiple delivered batches are aggregated so a repeat does not rotate back to the batch before last',async()=>{
  const values=Array.from({length:10},(_,index)=>card(String(17001+index))),request=intent({maxResults:3});
  const first=await fixture(values).prepare(request),second=await fixture(values).prepare(request,{history:[delivered(first)]});
  const third=await fixture(values).prepare(intent({maxResults:4}),{history:[delivered(first),delivered(second)]});
  const seen=new Set([...ids(first),...ids(second)]);assert.equal(seen.size,6);assert.equal(ids(third).length,4);
  assert.ok(ids(third).every(id=>!seen.has(id)));
});

test('a different native ID of an already delivered merchant style waits until no new qualifying style remains',async()=>{
  const first=await fixture([card('10001',{sku:'styleA'})]).prepare(),history=[delivered(first)];
  const values=[card('10001',{sku:'styleA'}),card('10002',{sku:'styleA'}),card('10003',{sku:'styleB'})];
  const next=await fixture(values).prepare(intent(),{history});
  assert.equal(next.action,'answer');assert.deepEqual(ids(next),['10003'],'A second link to styleA must not masquerade as a new style');
  const old=card('10001',{sku:'styleA'}),alias=card('10002',{sku:'styleA'});
  for(const row of old.officialProductEvidence[0].inventory.skus)row.stock=0;
  const fallback=fixture([old,alias]),repeated=await fallback.prepare(intent(),{history});
  assert.equal(repeated.action,'answer');assert.deepEqual(ids(repeated),['10002']);
  assert.ok(fallback.reads.includes('10001')&&fallback.reads.includes('10002'),'Fallback must query current stock instead of replaying the old card');
  assert.ok(repeated.stockRecommendation.items.every(item=>item.matchingSkus.every(row=>row.stock>0&&row.stockType===0)));
  assert.match(repeated.reply,/暂无新|没有新|没有更多|之前.{0,12}(?:推荐|发|看)|已.{0,8}(?:推荐|发|看)|重复/);
});

test('when no unseen match exists, known matches may repeat only with an explicit no-new-items disclosure',async()=>{
  const values=[card('18001'),card('18002')],first=await fixture(values).prepare();
  const repeated=await fixture(values).prepare(intent(),{history:[delivered(first)]});
  assert.equal(repeated.action,'answer');assert.deepEqual(ids(repeated).slice().sort(),['18001','18002']);
  assert.match(repeated.reply,/暂无新|没有新|没有更多|之前.{0,12}(?:推荐|发|看)|已.{0,8}(?:推荐|发|看)|重复/);
});

test('foreign, unconfirmed and expired history cannot suppress valid current matches',async()=>{
  const values=Array.from({length:8},(_,index)=>card(String(19001+index))),request=intent({maxResults:4}),first=await fixture(values).prepare(request);
  const foreign=structuredClone(delivered(first));foreign.meta.productCards.forEach(value=>{value.accountId='foreign';});foreign.meta.stockRecommendation.items.forEach(value=>{value.proof.accountId='foreign';});
  const histories=[[foreign],...[{delivery:'queued'},{delivery:'failed'},{delivery:'partial'},{remote:false},{sentAt:'invalid'},
    {sentAt:new Date(at-49*3600000).toISOString()}].map(patch=>[{...delivered(first),meta:{...delivered(first).meta,...patch}}])];
  for(const history of histories){const result=await fixture(values).prepare(request,{history});assert.deepEqual(ids(result),ids(first));}
});

test('an unrelated assistant answer ends the earlier stock recommendation rotation topic',async()=>{
  const values=Array.from({length:6},(_,index)=>card(String(19501+index))),request=intent({maxResults:3}),first=await fixture(values).prepare(request);
  const history=[delivered(first),{role:'assistant',body:'其他普通说明。',meta:{action:'answer'}}],next=await fixture(values).prepare(request,{history});
  assert.deepEqual(ids(next),ids(first));
});

test('a truncated search cannot recycle previously delivered goods before all unseen candidates were checked',async()=>{
  const previous=[card('19601'),card('19602')],first=await fixture(previous).prepare();
  const unseen=Array.from({length:60},(_,index)=>card(String(19701+index)));
  for(const value of unseen)for(const row of value.officialProductEvidence[0].inventory.skus)row.stock=0;
  const f=fixture([...previous,...unseen]),result=await f.prepare(intent(),{history:[delivered(first)]});
  assert.equal(result.action,'clarify');assert.deepEqual(result.productCards,[]);assert.equal(result.stockRecommendation.candidatesTruncated,true);
  assert.equal(f.reads.length,48);assert.ok(f.reads.every(id=>!ids(first).includes(id)));
});

test('five XL aliases select exactly the live requested size and color, never another positive variant',()=>{
  for(const published of ['5XL(180-200斤)','XXXXXL（180-200斤）']){
    const value=card('10001',{variants:[{id:'11',color:'黑色',size:published,stock:2,type:0},{id:'12',color:'深黑色',size:'5XL',stock:9,type:0},{id:'13',color:'黑色',size:'XL',stock:20,type:0}]});
    const result=verify(value,intent({size:{value:'5XL',ambiguous:false},color:'黑'}));assert.equal(result.valid,true);assert.deepEqual(result.matchingSkuIds,['11']);assert.equal(result.matchingSkus[0].stock,2);
  }
});

test('zero stock, presale or unknown matching size never inherits another stocked size',()=>{
  for(const patch of [{stock:0,type:0},{stock:5,type:1},{stock:5,type:null}]){
    const value=card('10001',{variants:[{id:'11',color:'黑色',size:'5XL',...patch},{id:'12',color:'黑色',size:'XL',stock:999,type:0}]});
    assert.equal(verify(value,intent({size:{value:'5XL',ambiguous:false}})).valid,false);
  }
  assert.equal(verify(card(),intent({size:{value:'6XL',ambiguous:false}})).valid,false);
  assert.equal(verify(card(),intent({color:'紫色'})).valid,false);
});

test('product snapshot stock_num, regional quantities and failed stock reads cannot prove spot inventory',()=>{
  assert.equal(verify(card('10001',{snapshotOnly:true})).valid,false);
  for(const patch of [{stockRead:false},{countsSource:'product-get'},{countsSource:'unavailable'},{quantityScope:'regional'},{quantityScope:'unknown'}]){
    const value=card();Object.assign(value.officialProductEvidence[0].inventory,patch);assert.equal(verify(value).valid,false);
  }
  const value=card();for(const row of value.officialProductEvidence[0].inventory.skus)row.stockSourcePath='product.skus[0].stock_num';assert.equal(verify(value).valid,false);
});

test('the guard checks current shop, native ID, on-sale status, source type and timestamps',()=>{
  const mutations=[value=>{value.accountId='foreign';},value=>{value.id='999';},value=>{value.status=11;},value=>{value.officialProduct.accountId='foreign';},value=>{value.officialProduct.nativeProductId='999';},value=>{value.officialProduct.dataType=2;},value=>{value.officialProductEvidence[0].source='wechat-product-view';},value=>{value.officialProductEvidence[0].nativeProductId='999';},value=>{value.checkedAt=new Date(at-60001).toISOString();},value=>{value.officialProductEvidence[0].fetchedAt=new Date(at-60001).toISOString();},value=>{value.isCurrent=()=>false;}];
  for(const mutate of mutations){const value=card();mutate(value);assert.equal(verify(value).valid,false);}
  assert.equal(verify(card(),intent(),{clock:()=>at+60001}).valid,false);
});

test('cache winter labels are only locators and cannot replace fresh winter or season evidence',async()=>{
  const f=fixture([card('10001',{title:'春夏薄款休闲外套'})],{catalog:[{id:'10001',title:'秋冬保暖外套',sku:'old',status:5}]}),result=await f.prepare();
  assert.equal(result.action,'clarify');assert.equal(result.productCards.length,0);assert.equal(result.stockRecommendation.checked,1);
  assert.equal(verify(card('10002',{title:'休闲外套',attrs:[{attr_key:'适用季节',attr_value:'秋冬'}]})).valid,true);
  assert.equal(verify(card('10003',{title:'休闲外套',attrs:[{attr_key:'风格',attr_value:'冬季风格'}]})).valid,false);
});

test('a cold temperature is kept separate from size and supports labeled warmth without a temperature guarantee',async()=>{
  const request=intent({temperatureC:5,question:'有哪些是现货要5°穿的'}),f=fixture([card('10001',{title:'加厚保暖休闲外套'})]),result=await f.prepare(request);
  assert.equal(result.action,'answer');assert.equal(result.stockRecommendation.intent.temperatureC,5);assert.equal(result.stockRecommendation.intent.size,null);assert.match(result.reply,/约5℃/);assert.doesNotMatch(result.reply,/5码|保证|一定暖|适合5℃|确认.*尺码/);
  assert.equal(result.stockRecommendation.items[0].proof.season.kind,'warmth-label');
  const value=card('10002',{title:'休闲外套',attrs:[{attr_key:'厚薄',attr_value:'加厚'}]});assert.equal(verify(value,request).valid,true);assert.equal(verify(value,intent()).valid,false);
});

test('bare numeric requests and ambiguous sizes clarify before any inventory read',async()=>{
  for(const request of [intent({ambiguousNumber:5,size:null}),intent({size:{value:'5码',ambiguous:true}}),intent({size:{value:'5',ambiguous:false}})]){
    const f=fixture([card()]),result=await f.prepare(request);assert.equal(result.action,'clarify');assert.equal(f.reads.length,0);assert.equal(result.productCards.length,0);
  }
});

test('fast or tomorrow dispatch requests never turn spot stock into a dispatch promise',async()=>{
  for(const dispatch of ['fast','tomorrow']){
    const f=fixture([card()]),result=await f.prepare(intent({dispatch}));assert.equal(result.action,'answer');assert.match(result.reply,dispatch==='tomorrow'?/明天能否发出尚未确认/:/发货时效还没有确认/);assert.ok(result.stockRecommendation.items.every(item=>item.dispatchVerified===false));assert.doesNotMatch(result.reply,/明天(?:一定|保证|可以|能)发|当天发出/);
  }
});

test('fresh category proof applies to stock recommendations, including real down filling',()=>{
  const request=intent({key:'pants',category:'裤子'});assert.equal(verify(card('10001',{title:'秋冬休闲外套'}),request).valid,false);assert.equal(verify(card('10002',{title:'秋冬加厚休闲裤子'}),request).valid,true);
  const downRequest=intent({key:'down-jacket',category:'羽绒服'});assert.equal(verify(card('10003',{title:'冬季羽绒服'}),downRequest).valid,false);
  assert.equal(verify(card('10004',{title:'冬季羽绒服',attrs:[{attr_key:'填充物',attr_value:'白鸭绒'}]}),downRequest).valid,true);
});

test('duplicate or invalid inventory attributes and counts do not create matching SKU proof',()=>{
  for(const mutate of [inventory=>inventory.skus.push({...inventory.skus[0]}),inventory=>inventory.skus.forEach(row=>row.attrs.push({...row.attrs[0]})),inventory=>inventory.skus.forEach(row=>row.stock=NaN),inventory=>inventory.skus.forEach(row=>row.stock=-1),inventory=>inventory.skus.forEach(row=>row.stock=1.2),inventory=>inventory.skus.forEach(row=>row.deliverySourcePath=null)]){
    const value=card();mutate(value.officialProductEvidence[0].inventory);assert.equal(verify(value).valid,false);
  }
});

test('search chooses distinct current merchant styles and honors fewer requested cards',async()=>{
  const values=[card('10001',{sku:'one'}),card('10002',{sku:'one'}),card('10003',{sku:'two'}),card('10004',{sku:'three'})],f=fixture(values),result=await f.prepare();
  assert.deepEqual(result.productCards.map(value=>value.id),['10001','10003','10004']);
  const second=fixture(values),short=await second.prepare(intent({maxResults:1}));assert.equal(short.productCards.length,1);assert.ok(second.reads.length<=3);
});

test('candidate exploration is capped at 48 reads and three concurrent calls',async()=>{
  const values=Array.from({length:60},(_,index)=>card(String(10001+index))),cards=new Map(values.map(value=>[value.id,value]));let active=0,peak=0;
  for(const value of cards.values())for(const sku of value.officialProductEvidence[0].inventory.skus)sku.stock=0;
  const f=fixture(values,{readProduct:async pid=>{active++;peak=Math.max(peak,active);await new Promise(resolve=>setImmediate(resolve));active--;return cards.get(pid);}}),result=await f.prepare();
  assert.equal(result.action,'clarify');assert.equal(f.reads.length,48);assert.equal(peak,3);assert.equal(result.stockRecommendation.searchBudget,48);assert.equal(result.stockRecommendation.candidatesTruncated,true);
});

test('foreign, cached off-sale and malformed catalog rows never trigger an inventory read',async()=>{
  const f=fixture([card()],{catalog:[{id:'foreign',title:'冬款外套',status:5},{id:'10002',title:'冬款外套',status:5,accountId:'foreign'},{id:'10003',title:'冬款外套',status:11},{id:'10004',title:'冬季围巾',status:5}]});
  const result=await f.prepare();assert.equal(result.action,'clarify');assert.equal(f.reads.length,0);
});

test('unavailable catalog or product reads produce an honest clarification without handoff',async()=>{
  for(const options of [{catalogError:true},{readProduct:async()=>{throw Error('offline');}}]){const f=fixture([card()],options),result=await f.prepare();assert.equal(result.action,'clarify');assert.notEqual(result.action,'handoff');assert.equal(result.productCards.length,0);}
});

test('a card superseded while later candidates load is excluded before preparation completes',async()=>{
  const values=[card('10001'),card('10002'),card('10003')];let current=true;values[0].isCurrent=()=>current;
  const f=fixture(values,{readProduct:async(pid,cards)=>{if(pid==='10003')current=false;return cards.get(pid);}}),result=await f.prepare();assert.equal(result.productCards.some(value=>value.id==='10001'),false);
});

test('more requests exclude only fully delivered same-shop recommendation identities',async()=>{
  const values=[card('10001'),card('10002'),card('10003'),card('10004')],first=await fixture(values).prepare(intent({maxResults:3}));
  const delivered={role:'assistant',body:first.reply,meta:{...first,remote:true,delivery:'sent',sentAt:stamp}};
  const f=fixture(values),result=await f.prepare(intent(),{question:'还有吗',history:[delivered]});assert.deepEqual(result.productCards.map(value=>value.id),['10004']);
  for(const patch of [{delivery:'failed'},{delivery:'partial'},{remote:false},{sentAt:'invalid'}]){const other=fixture(values),response=await other.prepare(intent(),{question:'还有吗',history:[{...delivered,meta:{...delivered.meta,...patch}}]});assert.ok(response.productCards.some(value=>value.id==='10001'));}
});

test('ordinary queries, invalid categories and invalid temperatures do not authorize stock cards',async()=>{
  const f=fixture([card()]);assert.equal(await f.prepare({...intent(),stockShopping:false}),null);
  for(const request of [intent({key:'pants',category:'外套'}),intent({temperatureC:999}),intent({size:{value:'5XL/6XL',ambiguous:false}})]){const result=await f.prepare(request);assert.equal(result.action,'clarify');assert.equal(result.productCards.length,0);}
  assert.equal(f.reads.length,0);
});

test('buyer text lists only verified variant labels and at most four variants per item',async()=>{
  const variants=Array.from({length:7},(_,index)=>({id:String(20+index),color:'黑色',size:['S','M','L','XL','2XL','3XL','4XL'][index],stock:index===6?0:2,type:index===5?1:0}));
  const f=fixture([card('10001',{variants})]),result=await f.prepare();
  assert.equal(result.officialRecommendation,true);assert.match(result.reply,/黑／S、黑／M、黑／L、黑／XL/);assert.match(result.reply,/先?4|4个|核实规格/);assert.doesNotMatch(result.reply,/黑／3XL|黑／4XL/);assert.ok(result.reply.length<1500);
  assert.equal(result.stockRecommendation.items[0].matchingSkuIds.includes('25'),false);
});

test('a different shop or human boundary cannot exclude a prior recommendation',async()=>{
  const values=[card('10001'),card('10002'),card('10003'),card('10004')],first=await fixture(values).prepare();
  const delivered={role:'assistant',body:first.reply,meta:{...first,remote:true,delivery:'sent',sentAt:stamp}};
  const foreign=structuredClone(delivered);foreign.meta.productCards.forEach(value=>value.accountId='foreign');
  for(const history of [[foreign],[delivered,{role:'human',body:'已处理'}]]){
    const result=await fixture(values).prepare(intent(),{question:'还有吗',history});assert.ok(result.productCards.some(value=>value.id==='10001'));
  }
});
