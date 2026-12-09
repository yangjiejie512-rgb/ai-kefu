import test from'node:test';
import assert from'node:assert/strict';
import {openStore,now}from'../server/store.mjs';
import {productShoppingIntent}from'../shared/product-shopping-intent.mjs';
import {sentRecommendationShoppingContext}from'../shared/product-recommendation-context.mjs';
import {createProductRecommendations}from'../server/product-recommendations.mjs';

const accountId='more-shop',otherAccount='other-shop',stamp='2026-11-30T12:00:00Z',at=Date.parse(stamp);
const preferences={season:'winter',warmth:'high',region:'东北',climate:'very-cold'};
const first='我在东北，想买冬天穿特别保暖的棉服，帮我推荐一下';
const oldId='10001761738601';
function card(id=oldId,sku='49997',{thin=false}={}){
  const attrs=(thin?[['适用季节','春秋'],['厚薄','薄款'],['填充物','聚酯纤维']]:[['适用季节','冬季'],['厚薄','加厚'],['填充物','聚酯纤维']]).map(([name,value],index)=>({name,value,sourcePath:'product.attrs['+index+']'}));
  return {id,sku,title:sku+' 冬季加厚保暖棉服',accountId,status:5,checkedAt:stamp,officialProduct:{accountId,nativeProductId:id,status:5,dataType:1,fetchedAt:stamp},officialProductEvidence:[{id:'official:'+id,source:'wechat-official-online-product',accountId,nativeProductId:id,status:5,dataType:1,fetchedAt:stamp,attrs,description:''}]};
}
const buyer=body=>({role:'buyer',body,meta:{msgType:'text'}});
function delivered(value=card(),change={}){return {role:'assistant',body:'正文里的款号不能替代真实回执',meta:{mode:'product-recommendation',action:'answer',officialRecommendation:true,remote:true,delivery:'sent',sentAt:stamp,productCard:{id:value.id,sku:value.sku,title:value.title,accountId,status:5},recommendation:{category:'棉服',key:'padded-jacket',preferences,verified:true,accountId,nativeProductId:value.id,styleCode:value.sku},...change}};}
function fixture(t,values=[card()],{sync={complete:true,stale:false,needsRefresh:false},catalogError=false,errors=[]}={}){
  const db=openStore(':memory:',false);t.after(()=>db.close());for(const id of [accountId,otherAccount])db.prepare('INSERT INTO channel_accounts VALUES(?,?,?,?,?,?,?)').run(id,'wechat',id,'','',now(),now());
  const reads=[],waits=[],cards=new Map(values.map(value=>[value.id,value])),api=createProductRecommendations({db,clock:()=>at,readCatalog:async()=>{if(catalogError)throw Error('synthetic failure');return {items:values.map(({id,sku,title,status})=>({id,sku,title,status,accountId})),sync};},verifyProduct:async(aid,id)=>{assert.equal(aid,accountId);reads.push(id);if(errors.includes(id))throw Error('synthetic failure');return cards.get(id);},handoff:()=>{waits.push('handoff');return {action:'handoff',reply:'人工核实'};}});
  const history=[buyer(first),delivered()];
  return {reads,waits,cards,history,prepare:(question='就一款吗？还有吗？',extra={})=>api.prepare({accountId,question,history,intent:productShoppingIntent(question,history,{accountId}),...extra})};
}

test('one-style and more followups inherit structured same-shop delivered requirements without assistant body facts',()=>{
  for(const question of ['就一款吗？还有吗？','就一款吗','只有这一款吗','还有吗','还有别的吗']){
    const result=productShoppingIntent(question,[delivered()],{accountId});assert.equal(result.category,'棉服',question);assert.deepEqual(result.preferences,preferences);assert.equal(result.alternativeRequest,true);assert.ok(result.excludeProductIds.includes(oldId));
    if(question!=='还有别的吗')assert.equal(result.continuationRequest,true);
  }
  assert.deepEqual(sentRecommendationShoppingContext(delivered(),accountId).preferences,preferences);
  const legacy=delivered();delete legacy.meta.recommendation;const unknown=productShoppingIntent('就一款吗',[legacy],{accountId});assert.equal(unknown.category,null);assert.equal(unknown.preferences,undefined);
});

test('short more does not cross human, new-product, foreign-shop or incomplete delivery boundaries',()=>{
  for(const patch of [{delivery:'queued'},{delivery:'failed'},{delivery:'partial'},{remote:false},{officialRecommendation:false},{productCard:{id:oldId,accountId:otherAccount,status:5}}])assert.equal(productShoppingIntent('就一款吗？还有吗？',[buyer(first),delivered(card(),patch)],{accountId}),null);
  for(const boundary of [{role:'human',body:'人工接手'},{role:'system',body:'交回AI'},{role:'buyer',body:'new product',meta:{msgType:'product_share'}}])assert.equal(productShoppingIntent('就一款吗',[buyer(first),delivered(),boundary],{accountId}),null);
  for(const question of ['这款还有吗','这款还有M码吗','第一款还有现货吗','这款保暖吗','把刚才那款链接发我'])assert.equal(productShoppingIntent(question,[buyer(first),delivered()],{accountId}),null,question);
  assert.equal(productShoppingIntent('就一款吗？还有吗？',[],{accountId}),null);
});

test('asking for more selects a newly verified qualifying style and skips both delivered ID and same-style aliases',async t=>{
  const next=card('10001761738603','49998'),f=fixture(t,[card(),card('10001761738602','49997'),card('10001761738604','49999',{thin:true}),next]);
  const result=await f.prepare();assert.equal(result.action,'answer');assert.equal(result.productCard.id,next.id);assert.equal(result.recommendation.preferences.warmth,'high');assert.equal(f.reads.includes(oldId),false);assert.equal(f.reads.includes('10001761738602'),false);assert.deepEqual(f.waits,[]);
});

test('only a fresh complete search and fresh prior-match check may report that just the earlier style was found',async t=>{
  const f=fixture(t,[card(),card('10001761738602','49997')]),result=await f.prepare();assert.equal(result.action,'answer');assert.equal(result.recommendation.accountId,accountId);assert.match(result.reply,/目前店铺暂时只找到刚才那款符合您说的要求/);assert.equal(result.productCard,undefined);assert.equal(result.productCards,undefined);assert.equal(result.officialRecommendation,undefined);assert.equal(result.recommendation.searchComplete,true);assert.equal(result.recommendation.priorMatchVerified,true);assert.deepEqual(f.reads,[oldId]);assert.deepEqual(f.waits,[]);assert.ok(result.sources.length);
});

test('stale or partial catalog never becomes a one-style claim or a manual transfer',async t=>{
  for(const sync of [{complete:false,stale:true},{complete:true,stale:true},{complete:true,stale:false,needsRefresh:true}]){const f=fixture(t,[card()],{sync}),result=await f.prepare();assert.equal(result.action,'answer');assert.equal(result.productCard,undefined);assert.equal(result.recommendation.searchComplete,false);assert.doesNotMatch(result.reply,/暂时只找到刚才那款|人工|全店只有|核验|不能确定|候选|预算/);assert.equal(result.reply,'目前暂时还没找到其他符合您要求的款，先不给您重复发同款了。');assert.deepEqual(f.reads,[]);assert.deepEqual(f.waits,[]);}
});

test('an exhausted candidate budget stays incomplete and never repeats the prior card',async t=>{
  const values=[card(),...Array.from({length:40},(_,index)=>card(String(200000+index),'THIN-'+index,{thin:true}))],f=fixture(t,values),result=await f.prepare();assert.equal(result.action,'answer');assert.equal(result.productCard,undefined);assert.equal(result.recommendation.candidatesTruncated,true);assert.equal(result.recommendation.searchComplete,false);assert.equal(f.reads.length,32);assert.doesNotMatch(result.reply,/暂时只找到刚才那款|人工/);assert.deepEqual(f.waits,[]);
});

test('catalog and fresh product API failures remain honest non-handoff more-results answers',async t=>{
  for(const options of [{catalogError:true},{errors:['10001761738602']},{errors:[oldId]}]){const values=options.errors?.[0]==='10001761738602'?[card(),card('10001761738602','49998')]:[card()],f=fixture(t,values,options),result=await f.prepare();assert.equal(result.action,'answer');assert.equal(result.recommendation.accountId,accountId);assert.equal(result.productCard,undefined);assert.equal(result.recommendation.searchComplete,false);assert.equal(result.recommendation.queryUnavailable,true);assert.match(result.reply,/暂时查不了/);assert.doesNotMatch(result.reply,/暂时只找到刚才那款|人工/);assert.deepEqual(f.waits,[]);}
});

test('a previously delivered item that no longer meets high-warmth facts is not called the only current matching style',async t=>{
  const f=fixture(t,[card(oldId,'49997',{thin:true})]),result=await f.prepare();assert.equal(result.action,'answer');assert.equal(result.productCard,undefined);assert.equal(result.recommendation.priorMatchVerified,false);assert.doesNotMatch(result.reply,/暂时只找到刚才那款|人工/);assert.deepEqual(f.waits,[]);
});
