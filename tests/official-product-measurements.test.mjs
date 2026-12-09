import test from 'node:test';
import assert from 'node:assert/strict';
import {officialProductMeasurementReference} from '../server/official-product-measurements.mjs';
import {formatOfficialProductEvidence} from '../server/wechat/product-evidence.mjs';

const now=Date.parse('2026-11-29T12:00:00Z');
const chart=()=>({enabled:true,available:true,specifications:[{name:'衣长',unit:'cm',values:[{size:'M',value:'60'},{size:'L',value:'62'}]}],rows:[]});
const source=(extra={})=>({id:'official',source:'wechat-official-online-product',accountId:'shop',nativeProductId:'100001',status:5,dataType:1,fetchedAt:new Date(now-1000).toISOString(),sizeChart:chart(),...extra});
const buyer=(body,meta={})=>({role:'buyer',body,meta});
const card=(id='100001')=>buyer('[商品卡片] '+id,{msgType:'product_share',productCard:{id,accountId:'shop'}});
const ref=(question,history=[],sources=[source()],extra={})=>officialProductMeasurementReference({question,history,sources,accountId:'shop',clock:()=>now,...extra});

test('a delivered same-shop recommendation resets old product and size before a measurement lookup',()=>{
  const recommendation={role:'assistant',body:'您可以看看这款。',meta:{mode:'product-recommendation',officialRecommendation:true,action:'answer',remote:true,delivery:'sent',sentAt:new Date(now).toISOString(),productCard:{id:'100001',accountId:'shop',status:5}}};
  const history=[card('999999'),buyer('之前看L码'),recommendation];
  assert.match(ref('衣长多少',history).reply,/M码衣长60cm，L码衣长62cm/);
  for(const delivery of ['queued','failed','cancelled']){
    const invalid=structuredClone(recommendation);invalid.meta.delivery=delivery;
    assert.equal(ref('衣长多少',[...history.slice(0,-1),invalid]),null);
    assert.match(ref('衣长多少',[invalid,card()]).reply,/M码衣长60cm/);
  }
  const wrongShop=structuredClone(recommendation);wrongShop.meta.productCard.accountId='other';
  assert.equal(ref('衣长多少',[wrongShop]),null);
  assert.equal(ref('衣长多少',[{role:'assistant',body:'待人工',meta:{action:'handoff',handoffBlocking:true}},recommendation]),null);
});

test('衣长多少 uses the known card and lists explicit rows without asking which product or fit',()=>{
  const result=ref('衣长多少',[card()]);
  assert.equal(result.action,'answer');assert.equal(result.answerScope,'knowledge');assert.equal(result.knowledgeCoverage,'complete');
  assert.match(result.reply,/M码衣长60cm，L码衣长62cm/);assert.doesNotMatch(result.reply,/哪款|链接|合身|适合|人工|推荐/);
  assert.deepEqual(result.sourceIds,['official']);assert.equal(result.actionSourceId,null);assert.equal(result.officialProductMeasurementReference,true);
});

test('an explicit size chooses only its exact row and preserves original units and decimals',()=>{
  assert.equal(ref('L衣长多少').reply,'这款尺码表标注：L码衣长62cm。');
  const unitSource=source({sizeChart:{enabled:true,available:true,rows:[{size:'2XL',measurements:[{name:'袖长',unit:'公分',value:'62.50'}]}]}});
  const result=ref('XXL袖长多少',[],[unitSource]);assert.match(result.reply,/2XL码袖长62\.50公分/);assert.doesNotMatch(result.reply,/cm|厘米/);
});

test('actual official structured product projection supports duplicate specs and measurements safely',()=>{
  const product={product_id:'100001',title:'04391外套',status:5,size_chart:{enable:true,specification_list:[{name:'衣长',unit:'cm',is_range:false,value_list:[{key:'M',value:'60'},{key:'L',value:'62'}]},{name:'胸围',unit:'厘米',is_range:true,value_list:[{key:'M',left:'100',right:'105'},{key:'L',left:'106',right:'110'}]}]}};
  const evidence=formatOfficialProductEvidence({accountId:'shop',verifiedAccountId:'shop',nativeProductId:'100001',product,fetchedAt:new Date(now).toISOString()});
  const result=ref('L的衣长和胸围多少',[],[evidence]);assert.match(result.reply,/L码衣长62cm、胸围106–110厘米/);assert.deepEqual(result.sourceIds,['wechat-online:shop:100001']);
});

test('clear official image tables without enabled field work, including all table entries',()=>{
  const image=source({id:'image',source:'official-size-chart-image',sizeChart:{available:true,tables:[{columns:[{name:'胸围',unit:'cm'}],rows:[{label:'M',values:{胸围:'100'}}]},{columns:[{name:'衣长',unit:'厘米'}],rows:[{label:'M',values:{衣长:'60'}}]}]}});
  const result=ref('M衣长和胸围多少',[],[image]);assert.match(result.reply,/M码胸围100cm、衣长60厘米/);assert.deepEqual(result.sourceIds,['image']);
  const legacy=structuredClone(image);legacy.sizeChart={available:true,columns:[{name:'衣长',unit:'cm'}],rows:[{label:'M',values:{衣长:'60'}}]};assert.match(ref('M衣长多少',[],[legacy]).reply,/M码衣长60cm/);
});

test('size from active buyer context works but never crosses a human, system, or new product boundary',()=>{
  assert.match(ref('衣长多少',[card(),buyer('我想看看L码')]).reply,/L码衣长62cm/);
  for(const boundary of [{role:'human',body:'已处理'},{role:'system',body:'已交回AI'}]){
    const result=ref('衣长多少',[buyer('L码'),boundary]);assert.match(result.reply,/M码衣长60cm，L码衣长62cm/);
  }
  assert.match(ref('衣长多少',[buyer('L码'),card()]).reply,/M码衣长60cm，L码衣长62cm/);
  assert.match(ref('衣长多少',[{role:'assistant',body:'建议L码',meta:{action:'answer'}}]).reply,/M码衣长60cm，L码衣长62cm/);
});

test('multiple sizes can be listed but missing size or an overly long list asks only for size',()=>{
  assert.match(ref('M和L衣长多少').reply,/M码衣长60cm，L码衣长62cm/);
  const unknown=ref('XL衣长多少');assert.equal(unknown.action,'clarify');assert.doesNotMatch(unknown.reply,/哪款|链接|人工/);assert.deepEqual(unknown.sourceIds,[]);
  const many=source({sizeChart:{enabled:true,available:true,specifications:[{name:'衣长',unit:'cm',values:['XS','S','M','L','XL','2XL','3XL'].map((size,index)=>({size,value:String(60+index)}))}]}});
  assert.equal(ref('衣长多少',[],[many]).action,'clarify');assert.match(ref('3XL衣长多少',[],[many]).reply,/3XL码衣长66cm/);
});

test('missing or unknown measurement units, malformed values, and disabled charts never yield numbers',()=>{
  for(const unit of ['',null,undefined,'未知','斤','kg','CM?'])assert.equal(ref('衣长多少',[],[source({sizeChart:{enabled:true,available:true,specifications:[{name:'衣长',unit,values:[{size:'M',value:'60'}]}]}})]),null,String(unit));
  for(const value of ['?','60cm','六十','60或70','70-60','0','999999'])assert.equal(ref('衣长多少',[],[source({sizeChart:{enabled:true,available:true,specifications:[{name:'衣长',unit:'cm',values:[{size:'M',value}]}]}})]),null,value);
  for(const extra of [{enabled:false},{enabled:undefined},{available:false}])assert.equal(ref('衣长多少',[],[source({sizeChart:{...chart(),...extra}})]),null);
  assert.equal(ref('袖长多少'),null);assert.equal(ref('衣长和袖长多少'),null);
});

test('row or source numeric conflicts and uncertain image tables fail instead of choosing a value',()=>{
  const second=source({id:'image',source:'official-size-chart-image',sizeChart:{available:true,columns:[{name:'衣长',unit:'cm'}],rows:[{label:'M',values:{衣长:'61'}}]}});
  assert.equal(ref('M衣长多少',[],[source(),second]),null);
  for(const measurement of [{name:'衣长',unit:'cm',value:'61'},{name:'衣长',unit:'寸',value:'60'}])assert.equal(ref('衣长多少',[],[source({sizeChart:{...chart(),rows:[{size:'M',measurements:[measurement]}]}})]),null);
  assert.equal(ref('衣长多少',[],[source({warnings:['相同尺码数字存在冲突']})]),null);
  assert.equal(ref('衣长多少',[],[source({source:'official-size-chart-image',sizeChart:{available:true,clear:false,columns:[{name:'衣长',unit:'cm'}],rows:[{label:'M',values:{衣长:'60'}}]}})]),null);
});

test('no body-text, SKU weight range, arbitrary attachment, or title can invent garment measurements',()=>{
  assert.equal(ref('衣长多少',[],[source({sizeChart:undefined,body:'M衣长60cm',skuAttributes:[{name:'尺码',value:'M(90-110斤)'}]})]),null);
  assert.equal(ref('衣长多少',[],[source({source:'buyer-image'})]),null);
  assert.equal(ref('衣长多少',[],[source({sizeChart:undefined,title:'衣长60cm'})]),null);
  const bodyChart=source({sizeChart:{enabled:true,available:true,specifications:[{name:'建议人体胸围',unit:'cm',values:[{size:'M',value:'90'}]}]}});
  assert.equal(ref('胸围多少',[],[bodyChart]),null);
  assert.equal(ref('inseam length?'),null);
});

test('source freshness and mandatory complete official identity are required',()=>{
  for(const field of ['id','accountId','nativeProductId','status','dataType','fetchedAt']){const item=source();delete item[field];assert.equal(ref('衣长多少',[],[item]),null,field);}
  for(const extra of [{status:11},{dataType:2},{nativeProductId:100001},{nativeProductId:'bad'},{fetchedAt:new Date(now-300000).toISOString()},{fetchedAt:new Date(now+5001).toISOString()},{fetchedAt:'bad'}])assert.equal(ref('衣长多少',[],[source(extra)]),null,JSON.stringify(extra));
  assert.equal(ref('衣长多少',[],[source()],{accountId:undefined}),null);
  assert.equal(ref('衣长多少',[],[source()],{accountId:'other'}),null);
  assert.equal(ref('衣长多少',[],[source({fetchedAt:new Date(now-299999).toISOString()})]).action,'answer');
});

test('cross-shop and cross-product conflicts and newly sent different products cannot reuse old chart',()=>{
  assert.equal(ref('衣长多少',[],[source(),source({id:'other',accountId:'other'})]),null);
  assert.equal(ref('衣长多少',[],[source(),source({id:'other',nativeProductId:'200002'})]),null);
  assert.equal(ref('衣长多少',[card('200002')]),null);
  for(const question of ['另一款衣长多少','这个新款衣长多少','04392衣长多少','https://example.com/other 衣长多少'])assert.equal(ref(question),null,question);
  assert.equal(ref('衣长多少',[card(),buyer('换另一款看看')]),null);
  assert.equal(ref('04391衣长多少',[],[source({sku:'04391'})]).action,'answer');
});

test('after-sales, invoice, order edits, and explicit human requests retain their own route',()=>{
  for(const question of ['衣长多少，给我人工','衣长多少，我要退货','衣长多少，帮我开发票','L衣长多少，帮我改地址','衣长多少，把M改为L'])assert.equal(ref(question),null,question);
  assert.equal(ref('衣长多少',[buyer('我要退款')]),null);
  assert.equal(ref('衣长多少',[buyer('我要人工'),{role:'assistant',meta:{action:'handoff',handoffCategory:'manual',handoffBlocking:true}}]),null);
  assert.equal(ref('衣长多少',[buyer('我要开发票'),{role:'system',body:'人工已处理完，交回AI'}]).action,'answer');
});

test('mixed fit or other factual questions are not silently replaced by just garment length',()=>{
  for(const question of ['衣长多少，多少钱','衣长多少，什么面料','衣长多少，90斤穿多大','衣长多少适合我吗','衣长多少，多久发货'])assert.equal(ref(question),null,question);
  assert.equal(ref('你好，L衣长多少？谢谢').action,'answer');
});

test('pure size-chart requests list short explicit measurements and cite their actual source',()=>{
  for(const question of ['发尺码表','给我看看尺码表','尺寸表','请给我发一下这款的尺码表，谢谢','尺码表发一下']){
    const result=ref(question,[card()]);assert.equal(result.action,'answer',question);assert.match(result.reply,/M码衣长60cm，L码衣长62cm/,question);assert.deepEqual(result.sourceIds,['official']);assert.doesNotMatch(result.reply,/已发|发给|发图|人工|链接/);
  }
  assert.equal(ref('[商品卡片] 100001\n发尺码表').action,'answer');
  for(const question of ['发尺码表还要改地址','发尺码表我要退货','发尺码表和价格','尺码表，人工来一下','另一款的尺码表'])assert.equal(ref(question),null,question);
});

test('large size charts only promise known table facts when the clear source image belongs to the current official gallery',()=>{
  const url='https://mmbiz.qpic.cn/test/measurement-chart/0',rows=Array.from({length:7},(_,index)=>({label:['XS','S','M','L','XL','2XL','3XL'][index],values:{衣长:String(60+index)}}));
  const table={imageUrl:url,columns:[{name:'衣长',unit:'cm'}],rows};
  const image=source({id:'image',source:'official-size-chart-image',sizeChart:{available:true,imageUrls:[url],tables:[table]}});
  const online=source({detailImages:[url],sizeChart:{enabled:false,available:false}});
  const result=ref('给我看看尺码表',[],[online,image]);assert.equal(result.action,'answer');assert.equal(result.answerScope,'knowledge');assert.deepEqual(result.sourceIds,['image']);assert.match(result.reply,/这款有尺码表/);assert.doesNotMatch(result.reply,/已发送|已经发|给您发|保证合身/);
  for(const supplied of [[image],[source({...online,detailImages:[]}),image],[online,source({...image,sizeChart:{...image.sizeChart,imageUrls:[]}})]]){
    const fallback=ref('发尺码表',[],supplied);assert.equal(fallback.action,'clarify');assert.deepEqual(fallback.sourceIds,[]);assert.doesNotMatch(fallback.reply,/发图|发送|已发/);
  }
});
