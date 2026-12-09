import test from 'node:test';
import assert from 'node:assert/strict';
import {openStore,now} from '../server/store.mjs';
import {productShoppingIntent} from '../shared/product-shopping-intent.mjs';
import {createProductRecommendations,verifiedProductRecommendation} from '../server/product-recommendations.mjs';

const accountId='cold-shop-a',otherAccount='cold-shop-b',stamp='2026-11-30T08:00:00.000Z',at=Date.parse(stamp);
const firstQuestion='我想冬天买件外套，帮我推荐一下，我这边是东北，嘎嘎冷';
const cold={season:'winter',warmth:'high',region:'东北',climate:'very-cold'};
const intent=extra=>({category:'外套',key:'outerwear',recommendation:true,requestLink:false,preferences:{...cold},...extra});
const buyer=body=>({role:'buyer',body,meta:{msgType:'text'}});
function card(id='100001',style='02294',attrs){
  const title=style+' 冬季加厚保暖羽绒外套';
  const evidence={id:'cold-official:'+accountId+':'+id,source:'wechat-official-online-product',accountId,nativeProductId:id,status:5,dataType:1,fetchedAt:stamp,
    attrs:(attrs??[['适用季节','冬季'],['厚薄','加厚'],['填充物','白鸭绒'],['含绒量','90%'],['充绒量','220g']]).map(([name,value],index)=>({name,value,sourcePath:'product.attrs['+index+']'})),description:''};
  return {id,title,sku:style,status:5,accountId,checkedAt:stamp,officialProduct:{accountId,nativeProductId:id,status:5,dataType:1,fetchedAt:stamp},officialProductEvidence:[evidence]};
}
function delivered(value=card(),patch={}){
  return {role:'assistant',body:'我给您发这款外套。',meta:{mode:'product-recommendation',officialRecommendation:true,action:'answer',remote:true,delivery:'sent',sentAt:stamp,
    productCard:{id:value.id,accountId,status:5,title:value.title},recommendation:{category:'外套',key:'outerwear',preferences:cold,verified:true,accountId,nativeProductId:value.id},...patch}};
}
function service(t,values){
  const db=openStore(':memory:',false);t.after(()=>db.close());for(const aid of [accountId,otherAccount])db.prepare('INSERT INTO channel_accounts VALUES (?,?,?,?,?,?,?)').run(aid,'wechat',aid,'','',now(),now());
  const reads=[],cards=new Map(values.map(c=>[c.id,c]));
  const api=createProductRecommendations({db,clock:()=>at,readCatalog:()=>({items:values.map(c=>({id:c.id,title:c.title,sku:c.sku,status:5,accountId})),sync:{complete:true,stale:false}}),
    verifyProduct:async(aid,id)=>{assert.equal(aid,accountId);reads.push(id);return cards.get(id);},handoff:()=>({action:'handoff',reply:'人工核实',sources:[]})});
  return {reads,prepare:extra=>api.prepare({accountId,intent:intent(),question:firstQuestion,history:[],...extra})};
}

test('the exact winter/Northeast request and both warmth refinements preserve the buyer topic and ask for new matching goods',()=>{
  let history=[buyer(firstQuestion),delivered()];
  const start=productShoppingIntent(firstQuestion,[],{accountId});assert.equal(start.category,'外套');assert.deepEqual(start.preferences,cold);
  for(const question of ['有没有特别保暖的啊？？','有没有特别保暖的款啊']){
    const result=productShoppingIntent(question,history,{accountId});assert.equal(result.category,'外套');assert.deepEqual(result.preferences,cold);assert.equal(result.refinement,true);
    assert.ok(result.excludeProductIds.includes('100001'));history=[...history,buyer(question),delivered(card('100002','03395'))];
  }
});

test('explicit rejection and another-style requests exclude only genuinely delivered current-topic cards',()=>{
  const history=[buyer(firstQuestion),delivered()];
  for(const question of ['我不想要这款，有没有其它的款推荐一下？','我不要02294，换其它款','还有别的吗']){
    const result=productShoppingIntent(question,history,{accountId});assert.equal(result.category,'外套');assert.equal(result.alternativeRequest,true);assert.ok(result.excludeProductIds.includes('100001'));
  }
  for(const patch of [{delivery:'queued'},{delivery:'failed'},{delivery:'cancelled'},{remote:false},{delivery:'partial'},
    {productCard:{id:'100001',accountId:otherAccount,status:5,title:'02294 冬季外套'}}]){
    const result=productShoppingIntent('有没有特别保暖的款啊',[buyer(firstQuestion),delivered(card(),patch)],{accountId});
    assert.ok(!result?.excludeProductIds?.includes('100001'),JSON.stringify(patch));
  }
});

test('current-product warmth, filling or fabric questions remain product questions instead of starting another catalog recommendation',()=>{
  const history=[buyer(firstQuestion),delivered()];
  for(const question of ['这款保暖吗','你推荐的这款保暖吗','这款填充物是什么','面料95%棉吗'])assert.equal(productShoppingIntent(question,history,{accountId}),null,question);
});

test('human, new-product and other-shop boundaries do not borrow the previous category, climate or rejected goods',()=>{
  const base=[buyer(firstQuestion),delivered()];
  for(const boundary of [{role:'human',body:'已人工处理',meta:{}},{role:'system',body:'已交回AI',meta:{}},
    {role:'buyer',body:'新商品',meta:{msgType:'product_share',productCard:{id:'200002'}}}]){
    const result=productShoppingIntent('有没有特别保暖的款啊',[...base,boundary],{accountId});
    assert.equal(result?.preferences?.region,undefined);assert.equal(result?.preferences?.climate,undefined);assert.ok(!result?.excludeProductIds?.includes('100001'));
  }
  const foreign=productShoppingIntent('有没有特别保暖的款啊',base,{accountId:otherAccount});
  assert.equal(foreign?.preferences?.region,undefined);assert.ok(!foreign?.excludeProductIds?.includes('100001'));
});

test('current structured winter, thickness and filling facts support a relative warmth choice without certifying a Northeast temperature',()=>{
  const verified=verifiedProductRecommendation(card(),accountId,'100001',at,at,intent());assert.ok(verified.facts?.length);
  assert.ok(verified.facts.some(fact=>/厚薄|填充|充绒|冬季/.test(fact.text)));assert.doesNotMatch(verified.facts.map(f=>f.text).join(' '),/东北一定够暖|零下\d+.*保证|绝对抗寒/);
});

test('a winter marketing title, a cotton shell or explicit thin spring facts cannot establish a high-warmth recommendation',()=>{
  for(const attrs of [[],[['面料','95%棉']], [['适用季节','春秋'],['厚薄','薄款'],['面料','95%棉']]]){
    const value=card('100001','02294',attrs);value.title='02294 冬天嘎嘎暖御寒外套';
    const result=verifiedProductRecommendation(value,accountId,value.id,at,at,intent());assert.equal(Boolean(result.facts?.length),false,JSON.stringify(attrs));
  }
});

test('current off-sale, cross-shop or stale warmth facts cannot authorize a product card',()=>{
  for(const mutate of [value=>{value.status=11;},value=>{value.accountId=otherAccount;},value=>{value.officialProductEvidence[0].accountId=otherAccount;},
    value=>{value.officialProductEvidence[0].fetchedAt='2026-11-30T07:58:00.000Z';}]){
    const value=card();mutate(value);assert.equal(Boolean(verifiedProductRecommendation(value,accountId,value.id,at,at,intent()).facts?.length),false);
  }
});

test('rejecting a delivered native product excludes its alternate listing with the same merchant style before choosing a new verified winter option',async t=>{
  const old=card('100001','02294'),alias=card('100002','02294'),next=card('100003','03395'),f=service(t,[old,alias,next]);
  const history=[buyer(firstQuestion),delivered(old)],request=productShoppingIntent('我不想要这款，有没有其它的款推荐一下？',history,{accountId});
  const result=await f.prepare({intent:request,question:'我不想要这款，有没有其它的款推荐一下？',history});
  assert.equal(result.action,'answer');assert.equal(result.productCard.id,next.id);assert.ok(f.reads.includes(next.id));assert.notEqual(result.productCard.id,alias.id);
});

test('a rejected style is not recycled through another listing when it is the only remaining style',async t=>{
  const old=card('100001','02294'),alias=card('100002','02294'),f=service(t,[old,alias]),history=[buyer(firstQuestion),delivered(old)];
  const question='我不想要这款，有没有其它的款推荐一下？',request=productShoppingIntent(question,history,{accountId});
  const result=await f.prepare({intent:request,question,history});assert.equal(result.action,'clarify');assert.equal(result.productCard,undefined);
  assert.doesNotMatch(result.reply,/全店没有|本店没有|您(?:之前|上次)买/);
});

test('high-warmth discovery can verify a qualified product beyond the old first-eight title candidates',async t=>{
  const misleading=Array.from({length:12},(_,index)=>card(String(110000+index),'MARKETING-'+index,[['面料','95%棉']]));
  const qualified=card('120001','03999'),f=service(t,[...misleading,qualified]),result=await f.prepare();
  assert.equal(result.action,'answer');assert.equal(result.productCard.id,qualified.id);assert.ok(f.reads.includes(qualified.id));assert.ok(f.reads.length>8);
});
