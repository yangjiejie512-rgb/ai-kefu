import test from 'node:test';
import assert from 'node:assert/strict';
import {now}from'../server/store.mjs';
import {MERCHANT_TEMPERATURE_KNOWLEDGE_TITLE,MERCHANT_TEMPERATURE_KNOWLEDGE_BODY}from'../server/merchant-temperature-policy.mjs';
import {productFactItem,productFactReception}from'./fixtures/product-fact-reception.mjs';

const paddedId='830001',downId='830002',coatId='830003',marketingId='830004',unknownId='830005',knowledgeId='synthetic-owner-temperature';
const items=()=>[
  productFactItem(paddedId,{title:'49980 合成棉服',attrs:[['品类','棉服'],['厚薄','常规'],['厚度','厚款'],['填充物','聚酯纤维']]}),
  productFactItem(downId,{title:'49981 合成羽绒服',attrs:[['品类','羽绒服'],['适用季节','冬季'],['厚薄','加厚'],['填充物','白鸭绒'],['含绒量','90%']]}),
  productFactItem(coatId,{title:'49982 合成常规外套',attrs:[['品类','外套'],['厚薄','常规']]}),
  productFactItem(marketingId,{title:'49983 特暖羽绒棉羽绒服',attrs:[['品类','棉服'],['厚薄','加厚'],['填充物','聚酯纤维']]}),
  productFactItem(unknownId,{title:'49984 零下超暖羽绒服',attrs:[['面料','95%棉']]}),
];
async function fixture(t,{approved=true}={}){
  const f=await productFactReception(t,items());f.seedKnowledge({id:knowledgeId,title:MERCHANT_TEMPERATURE_KNOWLEDGE_TITLE,body:MERCHANT_TEMPERATURE_KNOWLEDGE_BODY,kind:'店铺政策',status:approved?'approved':'draft'});return f;
}
function assertReference(f,result,{id,category,min,max,reads,before}){
  f.assertSent(result,before);assert.equal(result.meta.action,'answer',result.body);assert.equal(result.meta.mode,'product-warmth');
  const policy=result.meta.merchantTemperaturePolicy;assert.ok(policy,result.body);assert.equal(policy.accountId,f.aid);assert.equal(policy.nativeProductId,id);assert.equal(policy.knowledgeId,knowledgeId);
  assert.equal(policy.category,category);assert.deepEqual(policy.referenceC,{min,max});assert.equal(policy.referenceOnly,true);assert.equal(policy.temperatureGuarantee,false);
  assert.equal(result.meta.productWarmth.temperatureVerified,false);assert.equal(result.meta.productWarmth.temperatureReferenceVerified,true);
  assert.ok(result.meta.sources.some(source=>source.id===knowledgeId&&source.accountId===f.aid));assert.ok(f.reads.slice(reads).some(row=>row.id===id&&row.shop==='main'));
  assert.doesNotMatch(result.body,/(?:肯定|一定|绝对)(?:很|够)?(?:暖|不冷)|零下\s*(?:10|20|30)|人工客服|购物问题吗|哪一款/);
}

test('approved routine warmth and temperature answers follow the freshly verified padded/down/regular-coat category',async t=>{
  const f=await fixture(t);
  for(const [id,category,min,max,question]of [[paddedId,'padded-jacket',5,10,'这款保暖吗'],[downId,'down-jacket',0,0,'多少度穿'],[coatId,'outerwear',15,15,'这款多少度穿合适']]){
    f.card(id);const reads=f.reads.length,before=f.sent.length,models=f.models.length,result=await f.generate(question);assertReference(f,result,{id,category,min,max,reads,before});assert.equal(f.models.length,models);
    if(id===paddedId){
      assert.ok(result.meta.productWarmth.conflicts.includes('thickness'));
      assert.ok(result.meta.productWarmth.facts.some(fact=>fact.dimension==='filling'&&fact.value==='聚酯纤维'));
      assert.doesNotMatch(result.body,/厚薄.{0,5}(?:是|为|标注为)(?:加厚|厚款|常规)/u,'The category reference must not invent which conflicting thickness is correct');
    }
  }
});

test('a polyester padded jacket marketed as 羽绒棉 cannot borrow the down-jacket zero-degree reference',async t=>{
  const f=await fixture(t);f.card(marketingId);const reads=f.reads.length,before=f.sent.length,result=await f.generate('多少度穿');assertReference(f,result,{id:marketingId,category:'padded-jacket',min:5,max:10,reads,before});
  assert.doesNotMatch(result.body,/(?:^|[^\d])0\s*(?:度|℃|°C)/u);
});

test('a title-only down claim does not establish an actual category or authorize a temperature recommendation',async t=>{
  const f=await fixture(t);f.card(unknownId);const before=f.sent.length,result=await f.generate('多少度穿');f.assertSent(result,before);
  assert.equal(result.meta.merchantTemperaturePolicy,undefined);assert.equal(result.meta.productWarmth?.temperatureReferenceVerified===true,false);assert.equal((result.meta.sources||[]).some(source=>source.id===knowledgeId),false);
  assert.doesNotMatch(result.body,/(?:5\s*[—–~至到-]\s*10|0|15)\s*(?:度|℃|°C)/u);
});

test('another account and an unapproved or later-paused policy cannot use the owning shop temperature reference',async t=>{
  for(const scenario of ['other-account','draft','paused']){
    const f=await fixture(t,{approved:scenario!=='draft'}),accountId=scenario==='other-account'?f.otherAid:f.aid;
    if(scenario==='paused'){f.card(paddedId);assert.ok((await f.generate('多少度穿')).meta.merchantTemperaturePolicy);f.db.prepare("UPDATE knowledge SET status='draft',updated_at=? WHERE id=?").run(now(),knowledgeId);}
    f.card(paddedId,accountId);const before=f.sent.length,result=await f.generate('这款保暖吗，多少度穿',accountId);f.assertSent(result,before);
    assert.equal(result.meta.merchantTemperaturePolicy,undefined,scenario);assert.equal((result.meta.sources||[]).some(source=>source.id===knowledgeId),false,scenario);
    assert.doesNotMatch(result.body,/(?:5\s*[—–~至到-]\s*10|0|15)\s*(?:度|℃|°C)/u,scenario);
    assert.ok(f.reads.some(row=>row.id===paddedId&&row.shop===(scenario==='other-account'?'other':'main')));
  }
});

test('actual refund, invoice and human requests remain protected despite an approved temperature reference',async t=>{
  for(const [question,category]of [['多少度穿，帮我退款','after-sales'],['这款保暖吗，帮我开发票','invoice'],['多少度穿，我要人工客服','manual']]){
    const f=await fixture(t);f.card(paddedId);const before=f.sent.length,result=await f.generate(question);f.assertSent(result,before);assert.equal(result.meta.action,'handoff');assert.equal(result.meta.handoffCategory,category);assert.equal(result.meta.handoffBlocking,true);assert.equal(result.meta.merchantTemperaturePolicy,undefined);assert.equal(f.models.length,0);
  }
});
