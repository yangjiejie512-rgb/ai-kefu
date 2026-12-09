import test from'node:test';
import assert from'node:assert/strict';
import {createScreenshotProductMatch}from'../server/screenshot-product-match.mjs';

const at=Date.parse('2026-11-29T10:00:00.000Z'),fullTitle='03657韩系宽松休闲连帽短款夹棉外套女冬季新款';
const card=(id,title=fullTitle,extra={})=>({id,accountId:'shop-a',status:5,title,thumb:'https://mmecimage.cn/'+id+'.jpg',checkedAt:new Date(at).toISOString(),
  officialProduct:{accountId:'shop-a',nativeProductId:id,status:5,dataType:1,fetchedAt:new Date(at).toISOString()},
  officialProductEvidence:{id:'official:'+id,source:'wechat-official-online-product',accountId:'shop-a',nativeProductId:id,status:5,dataType:1,fetchedAt:new Date(at).toISOString()},...extra});
function fixture(){
  const state={rows:[{id:'100',title:fullTitle,sku:'03657',status:5},{id:'200',title:'04999简约直筒蓝色长款牛仔裤女冬季',sku:'04999',status:5}],cards:new Map([['100',card('100')],['200',card('200','04999简约直筒蓝色长款牛仔裤女冬季')]]),time:at,ranked:{productId:'100',visual:true,model:'synthetic-vision',usage:{prompt_tokens:40}},onCompare:null,onRead:null};
  const reads=[],compares=[];
  const service=createScreenshotProductMatch({clock:()=>state.time,readCatalog:async()=>({items:state.rows}),
    readProduct:async(aid,pid)=>{reads.push({aid,pid});await state.onRead?.(pid);const value=state.cards.get(pid);if(!value)throw Error('not found');return structuredClone(value);},
    compare:async input=>{compares.push(input);await state.onCompare?.();return state.ranked;}});
  return {...service,state,reads,compares,run:changes=>service.match({accountId:'shop-a',conversationId:'conversation-a',descriptions:[{messageId:'screenshot-a',summary:'一件紫色短款连帽外套',text:'',productTitle:fullTitle,warnings:[]}],...changes})};
}

test('an exact complete uniquely listed title is freshly verified and can bind without visual guessing',async()=>{
  const f=fixture(),r=await f.run();assert.equal(r.matchKind,'title');assert.equal(r.card.id,'100');assert.equal(r.confirmationRequired,false);assert.equal(f.reads.length,1);assert.equal(f.compares.length,0);
});
test('harmless whitespace, title label and trailing price controls normalize to the full official title',async()=>{
  const f=fixture(),r=await f.run({descriptions:[{productTitle:'商品名称：'+fullTitle.replace('连帽','连 帽')+' ￥199.00 立即购买'}]});
  assert.equal(r.matchKind,'title');assert.equal(r.confirmationRequired,false);
});
test('an exact official title may identify the product even when no product photo was returned',async()=>{
  const f=fixture();f.state.cards.get('100').thumb='';const r=await f.run();assert.equal(r.matchKind,'title');assert.equal(f.compares.length,0);
});
test('short names, truncated titles and generic summaries never become automatic title identity',async()=>{
  for(const title of ['短款外套',fullTitle.slice(0,18)+'…',fullTitle.slice(0,18)]){
    const f=fixture(),r=await f.run({descriptions:[{productTitle:title,summary:'紫色短款连帽外套'}]});
    assert.equal(r.matchKind,'visual-candidate');assert.equal(r.confirmationRequired,true);assert.equal(f.compares.length,1);
  }
});
test('a product title explicitly marked unclear is only a candidate, not a verified title match',async()=>{
  const f=fixture(),r=await f.run({descriptions:[{productTitle:fullTitle,summary:'短款连帽外套',warnings:['商品标题末尾模糊不清']} ]});assert.equal(r.matchKind,'visual-candidate');assert.equal(r.confirmationRequired,true);
});
test('duplicate full titles and duplicated merchant SKUs require buyer confirmation',async()=>{
  for(const duplicate of [{id:'300',title:fullTitle,sku:'another',status:5},{id:'300',title:'03657紫色韩系短款连帽棉服外套女冬季',sku:'03657',status:5}]){
    const f=fixture();f.state.rows.push(duplicate);f.state.cards.set('300',card('300',duplicate.title));
    const r=await f.run();assert.equal(r.matchKind,'visual-candidate');assert.equal(r.confirmationRequired,true);assert.ok(f.compares.length);
  }
});
test('duplicate catalog native IDs do not satisfy unique-title automatic matching',async()=>{
  const f=fixture();f.state.rows.push({...f.state.rows[0]});const r=await f.run();assert.equal(r.matchKind,'visual-candidate');assert.equal(r.confirmationRequired,true);
});
test('multiple contradictory explicit product titles cannot be silently bound to a single current item',async()=>{
  const f=fixture(),r=await f.run({descriptions:[{productTitle:fullTitle},{productTitle:f.state.rows[1].title}]});assert.equal(r,null);assert.equal(f.compares.length,0);
});
test('a complete title found only in untrusted summary is not an explicit title binding',async()=>{
  const f=fixture(),r=await f.run({descriptions:[{summary:'看起来像'+fullTitle,text:'衣服的照片'}]});assert.equal(r.matchKind,'visual-candidate');assert.equal(r.confirmationRequired,true);
});
test('only a clear product-name text field may supply the title when productTitle is absent',async()=>{
  const f=fixture(),r=await f.run({descriptions:[{text:'商品名称：'+fullTitle+'\n售价：199元',summary:'短款外套'}]});assert.equal(r.matchKind,'title');assert.equal(f.compares.length,0);
});
test('coarse visual search filters wrong garment categories before comparing images',async()=>{
  const f=fixture(),r=await f.run({descriptions:[{summary:'紫色短款连帽外套',text:'买家说是羊毛材质'}]});
  assert.equal(r.matchKind,'visual-candidate');assert.deepEqual(f.compares[0].candidates.map(x=>x.id),['100']);assert.equal(f.compares[0].conversationId,'conversation-a');
});
test('a buyer material assertion is not required of the current official candidate',async()=>{
  const f=fixture();f.state.cards.get('100').officialProductEvidence.attrs=[{name:'面料材质',value:'聚酯纤维'}];
  const r=await f.run({descriptions:[{summary:'紫色短款连帽外套，买家认为是羊毛'}]});assert.equal(r.matchKind,'visual-candidate');assert.equal(r.card.id,'100');
});
test('foreign, off-sale, stale, invalid-provenance and unsafe-photo candidates never reach comparison',async()=>{
  for(const change of [{accountId:'other'},{status:11},{checkedAt:new Date(at-60001).toISOString()},{officialProduct:{accountId:'other',nativeProductId:'100',status:5,dataType:1,fetchedAt:new Date(at).toISOString()}},{thumb:'https://127.0.0.1/private'}]){
    const f=fixture();Object.assign(f.state.cards.get('100'),change);const r=await f.run({descriptions:[{summary:'紫色短款连帽外套'}]});assert.equal(r,null,JSON.stringify(change));assert.equal(f.compares.length,0);
  }
});
test('a cached exact title cannot bind a stale or mismatched live product',async()=>{
  for(const change of [{id:'999'},{accountId:'other'},{status:11},{checkedAt:new Date(at-60001).toISOString()}]){
    const f=fixture();Object.assign(f.state.cards.get('100'),change);assert.equal(await f.run(),null);
  }
});
test('a cached exact outerwear title that now reads as pants cannot be reused as a visual outerwear candidate',async()=>{
  const f=fixture();f.state.cards.get('100').title='04999韩系宽松高腰直筒牛仔裤女秋冬新款';
  assert.equal(await f.run(),null);assert.equal(f.compares.length,0);
});
test('visual results are always pending confirmation and must select a provided candidate',async()=>{
  for(const ranked of [null,{productId:'999',visual:true},{productId:'100',visual:false}]){
    const f=fixture();f.state.ranked=ranked;assert.equal(await f.run({descriptions:[{summary:'短款连帽外套'}]}),null);
  }
});
test('changed image, title, category or status after image comparison invalidates the candidate',async()=>{
  for(const change of [{thumb:'https://mmecimage.cn/changed.jpg'},{title:'已经变更的另一件冬季短款外套'},{title:'新款阔腿牛仔裤女冬季保暖款'},{status:11}]){
    const f=fixture();f.state.onCompare=()=>Object.assign(f.state.cards.get('100'),change);assert.equal(await f.run({descriptions:[{summary:'紫色短款连帽外套'}]}),null);
  }
});
test('matching is bounded to eight current candidate reads plus the selected reread',async()=>{
  const f=fixture();f.state.rows=[];f.state.cards.clear();
  for(let index=0;index<30;index++){const id=String(100+index),title='紫色短款连帽外套女冬季宽松款'+index;f.state.rows.push({id,title,status:5});f.state.cards.set(id,card(id,title));}
  const r=await f.run({descriptions:[{summary:'紫色短款连帽外套'}]});assert.equal(r.candidateCount,8);assert.equal(f.reads.length,9);
});
test('no catalog, no model result or a category conflict cannot invent a product identity',async()=>{
  const f=fixture();f.state.rows=[];assert.equal(await f.run(),null);
  const conflict=fixture();assert.equal(await conflict.run({descriptions:[{summary:'这张图同时有外套和牛仔裤，无法确定咨询哪件'}]}),null);
  const unavailable=createScreenshotProductMatch({readCatalog:async()=>{throw Error('offline');},readProduct:async()=>{throw Error('offline');}});assert.equal(await unavailable.match({accountId:'shop-a',descriptions:[{productTitle:fullTitle}]}),null);
});
