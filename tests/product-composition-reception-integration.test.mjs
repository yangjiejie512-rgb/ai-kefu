import test from 'node:test';
import assert from 'node:assert/strict';
import {now}from'../server/store.mjs';
import {productFactItem,productFactReception}from'./fixtures/product-fact-reception.mjs';

const blendId='820001',pureId='820002',unknownId='820003';
const items=()=>[
  productFactItem(blendId,{title:'04391 棉服外套',attrs:[['品类','棉服'],['面料成分','棉40% 聚酯纤维55% 氨纶5%'],['里料成分','100%聚酯纤维'],['填充物','100%聚酯纤维']]}),
  productFactItem(pureId,{title:'04392 合成棉质衬衫',attrs:[['面料成分','100%棉'],['里料成分','100%聚酯纤维']]}),
  productFactItem(unknownId,{title:'04393 纯棉加厚棉服',attrs:[['品类','棉服'],['填充物','100%棉']]}),
];
function assertIdentity(f,result,id,reads){
  assert.equal(result.meta.mode,'product-composition',JSON.stringify({reply:result.body,reason:result.meta.reason,modelQuestion:f.models.at(-1)?.question,composition:result.meta.productComposition}));assert.equal(result.meta.action,'answer');assert.equal(result.meta.productComposition.accountId,f.aid);assert.equal(result.meta.productComposition.nativeProductId,id);
  assert.ok(f.reads.slice(reads).some(row=>row.id===id&&row.shop==='main'),'The composition must come from a new same-shop official read');
  assert.ok(result.meta.sources.some(source=>source.accountId===f.aid&&source.nativeProductId===id));assert.doesNotMatch(result.body,/购物问题吗|这段内容|哪一款|人工客服|主播讲错/);
}

test('the cotton-meaning and pure-cotton correction fragments retain the card and answer with its actual mixed shell percentages',async t=>{
  const f=await productFactReception(t,items());f.card(blendId);
  for(const question of ['棉质的意思','我问的是纯棉的吗','全棉吗']){
    const before=f.sent.length,reads=f.reads.length,models=f.models.length,result=await f.generate(question);f.assertSent(result,before);assertIdentity(f,result,blendId,reads);
    assert.equal(result.meta.productComposition.pureCotton,false);assert.deepEqual(result.meta.productComposition.targets,['shell']);
    assert.match(result.body,/不是纯棉|不是全棉|混纺/);assert.match(result.body,/棉\s*40\s*%|40\s*%\s*棉/);assert.match(result.body,/聚酯纤维\s*55\s*%|55\s*%\s*聚酯纤维/);assert.match(result.body,/氨纶\s*5\s*%|5\s*%\s*氨纶/);
    assert.ok(result.meta.productComposition.facts.some(fact=>fact.layer==='shell'&&fact.path==='product.attrs[1]'));
    assert.equal(f.models.length,models,'A verified component table should not require a model to guess whether it is pure cotton');
  }
});

test('a fresh 100-percent cotton shell may be confirmed without treating a polyester lining as a different shell',async t=>{
  const f=await productFactReception(t,items());f.card(pureId);const before=f.sent.length,reads=f.reads.length,result=await f.generate('这款是纯棉的吗');
  f.assertSent(result,before);assertIdentity(f,result,pureId,reads);assert.equal(result.meta.productComposition.pureCotton,true);assert.match(result.body,/100\s*%\s*棉|棉\s*100\s*%/);
  assert.ok(result.meta.productComposition.facts.some(fact=>fact.layer==='shell'));assert.equal(f.models.length,0);
});

test('the exact pure-cotton question plus composition-table request keeps shell purity false while listing the actual 40/55/5 table',async t=>{
  const f=await productFactReception(t,items());f.card(blendId);const before=f.sent.length,reads=f.reads.length,models=f.models.length;
  const result=await f.generate('我问的是纯棉的吗，麻烦列一下成分表');f.assertSent(result,before);assertIdentity(f,result,blendId,reads);
  assert.equal(result.meta.productComposition.pureCotton,false);assert.deepEqual(result.meta.productComposition.targets,['shell']);
  assert.match(result.body,/^.{0,12}(?:不是|非)纯棉/u);assert.match(result.body,/棉\s*40\s*%|40\s*%\s*棉/);assert.match(result.body,/聚酯纤维\s*55\s*%|55\s*%\s*聚酯纤维/);assert.match(result.body,/氨纶\s*5\s*%|5\s*%\s*氨纶/);
  assert.doesNotMatch(result.body,/还不能确认|尚不能确认|暂时无法确认/);assert.ok(result.meta.productComposition.facts.some(fact=>fact.layer==='shell'&&fact.path==='product.attrs[1]'));
  assert.equal(f.models.length,models);
});

test('a cotton-filled jacket and pure-cotton marketing title do not establish a cotton shell',async t=>{
  const f=await productFactReception(t,items());f.card(unknownId);const before=f.sent.length,result=await f.generate('我问的是纯棉的吗');f.assertSent(result,before);
  assert.equal(result.meta.productComposition.pureCotton,null);assert.match(result.body,/不能确认|未(?:标明|核实|确认|查到)|还没有|暂时无法/);
  assert.equal(result.meta.productComposition.facts.some(fact=>fact.layer==='shell'),false);assert.doesNotMatch(result.body,/所以.{0,4}纯棉|棉服就是纯棉/);
});

test('a new product card and then a changed official table replace old blend facts rather than repeating them',async t=>{
  const f=await productFactReception(t,items());f.card(blendId);assert.equal((await f.generate('纯棉的吗')).meta.productComposition.pureCotton,false);
  f.card(pureId);let result=await f.generate('纯棉的吗');assert.equal(result.meta.productComposition.nativeProductId,pureId);assert.equal(result.meta.productComposition.pureCotton,true);
  f.products.get(pureId).attrs=[{attr_key:'面料成分',attr_value:'棉40% 聚酯纤维55% 氨纶5%'}];
  const reads=f.reads.length,before=f.sent.length;result=await f.generate('我问的是全棉的吗');f.assertSent(result,before);assertIdentity(f,result,pureId,reads);assert.equal(result.meta.productComposition.pureCotton,false);assert.match(result.body,/不是纯棉|不是全棉|混纺/);
});

test('pure-cotton wording cannot override actual refund, invoice or human requests',async t=>{
  for(const [question,category]of [['纯棉的吗，帮我退款','after-sales'],['全棉吗，帮我开票','invoice'],['我问的是纯棉的吗，找人工客服','manual']]){
    const f=await productFactReception(t,items());f.card(blendId);const before=f.sent.length,result=await f.generate(question);f.assertSent(result,before);assert.equal(result.meta.action,'handoff');assert.equal(result.meta.handoffCategory,category);assert.equal(result.meta.handoffBlocking,true);assert.notEqual(result.meta.mode,'product-composition');assert.equal(f.models.length,0);
  }
});

async function approvedFallback(t,{foreign=false}={}){
  const nativeId='820004',localId='synthetic-approved-composition-product',knowledgeId='synthetic-approved-composition',style='APPROVED-COMP-001';
  let ownerAid;
  const f=await productFactReception(t,[productFactItem(nativeId,{title:'合成已审核资料外套',style})],{modelAnswer:context=>{
    const source=context.knowledge.find(row=>row.id===knowledgeId);
    if(foreign){assert.equal(source,undefined,'Another shop must not receive the owner-specific approved material source');return null;}
    assert.ok(source,'The matching owner-approved material source must reach the existing knowledge answer path');
    assert.match(source.body,/棉混纺/);assert.equal(context.productAvailability.accountId,ownerAid);
    return {action:'answer',answerScope:'knowledge',knowledgeCoverage:'complete',conversationIntent:'shopping',fixedReplyId:null,actionSourceId:null,
      sourceIds:[source.id],reply:'这款为棉混纺面料，完整成分比例尚未提供。'};
  }});ownerAid=f.aid;
  const stamp=now();f.db.prepare('INSERT INTO products(id,title,category,sku,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?)').run(localId,'合成已审核资料外套','外套',style,'active',stamp,stamp);
  f.db.prepare('INSERT INTO knowledge VALUES (?,?,?,?,?,?,?,?)').run(knowledgeId,localId,'同款已审核面料说明','本款为棉混纺面料，完整成分比例尚未提供。','面料洗护','approved',stamp,stamp);
  f.db.prepare('INSERT INTO knowledge_accounts VALUES (?,?)').run(knowledgeId,f.aid);
  return {...f,nativeId,localId,knowledgeId};
}

test('missing online composition does not hide matching same-shop owner-reviewed material knowledge',async t=>{
  const f=await approvedFallback(t);f.card(f.nativeId);const before=f.sent.length,reads=f.reads.length,result=await f.generate('这款是什么面料？');f.assertSent(result,before);
  assert.equal(result.meta.action,'answer',result.body);assert.match(result.body,/棉混纺/);assert.doesNotMatch(result.body,/100\s*%|面料成分和比例目前还没写清|购物问题吗|人工客服/);
  assert.ok(result.meta.sources.some(source=>source.id===f.knowledgeId));assert.equal(f.models.length,1);
  assert.ok(f.reads.slice(reads).some(row=>row.id===f.nativeId&&row.shop==='main'));assert.equal(f.db.prepare('SELECT product_id FROM conversations WHERE id=?').get(f.cid()).product_id,f.localId);
});

test('a same-style product in another shop cannot use the owner-reviewed composition fallback',async t=>{
  const f=await approvedFallback(t,{foreign:true});f.card(f.nativeId,f.otherAid);const before=f.sent.length,reads=f.reads.length,result=await f.generate('这款是什么面料？',f.otherAid);f.assertSent(result,before);
  assert.equal((result.meta.sources||[]).some(source=>source.id===f.knowledgeId),false);assert.doesNotMatch(result.body,/棉混纺|100\s*%\s*棉|是纯棉/);
  assert.ok(f.reads.slice(reads).some(row=>row.id===f.nativeId&&row.shop==='other'));
});
