import test from 'node:test';
import assert from 'node:assert/strict';
import {openStore} from '../server/store.mjs';
import {composeMerchantFitReply} from '../server/product-fit-reply.mjs';
import {MERCHANT_FIT_KNOWLEDGE_TITLE,MERCHANT_FIT_KNOWLEDGE_BODY} from '../server/merchant-fit-policy.mjs';

const accountId='synthetic-fit-shop',nativeProductId='8104391',knowledgeId='synthetic-fit-knowledge';
const time='2026-12-02T03:00:00.000Z',clock=()=>Date.parse(time);
function fixture(t){
  const db=openStore(':memory:',false);t.after(()=>db.close());
  for(const id of [accountId,'other-shop'])db.prepare('INSERT INTO channel_accounts VALUES (?,?,?,?,?,?,?)').run(id,'wechat',id,'','',time,time);
  db.prepare('INSERT INTO knowledge VALUES (?,?,?,?,?,?,?,?)').run(knowledgeId,null,MERCHANT_FIT_KNOWLEDGE_TITLE,MERCHANT_FIT_KNOWLEDGE_BODY,'尺码版型','approved',time,time);
  db.prepare('INSERT INTO knowledge_accounts VALUES (?,?)').run(knowledgeId,accountId);
  const officialProduct={accountId,nativeProductId,status:5,dataType:1,fetchedAt:time};
  const productMatch={status:'matched',accountId,nativeProductId};
  const compose=(result,question,extra={})=>composeMerchantFitReply({result,question,db,accountId,officialProduct,productMatch,clock,...extra});
  return {db,compose};
}
function stock(action='answer'){
  return {mode:'product-stock',action,answerScope:'knowledge',knowledgeCoverage:action==='answer'?'complete':'needs-buyer-info',reply:action==='answer'?'黑色M码目前有现货，具体发货时间还未核实。':'您想要哪个颜色和尺码呢？',
    sources:[{id:'synthetic-stock-source',accountId,nativeProductId,source:'wechat-product-stock'}],model:null,usage:null,
    productStock:{needsSpecification:action==='clarify',matchingSkuIds:action==='answer'?['439101']:[],stockVerified:action==='answer',selectionContext:{accountId,nativeProductId}},
    clarification:{kind:'product-stock',question:'衣服遮肉吗，有现货吗',accountId,nativeProductId},
    kuaimaiInventory:{status:'verified',items:[{nativeSkuId:'439101',availableStock:9}]},merchantDispatchPolicy:{configuredDays:15,estimateDays:10}};
}

test('stock and dispatch mixed with fit preserve the complete checked result and add the current approved fact',t=>{
  const {compose}=fixture(t),original=stock(),snapshot=structuredClone(original);
  const result=compose(original,'衣服遮肉吗，有现货吗，多久发货？');
  assert.notEqual(result,original);assert.match(result.reply,/^遮肉的哦/);assert.ok(result.reply.endsWith(original.reply));
  for(const key of Object.keys(original).filter(key=>!['reply','sources'].includes(key)))assert.deepEqual(result[key],original[key],key);
  assert.deepEqual(original,snapshot,'The checked stock, ERP quantities and policy input must not be mutated');
  assert.deepEqual(result.sources.map(row=>row.id),['synthetic-stock-source',knowledgeId]);
  assert.deepEqual(result.sourceIds,['synthetic-stock-source',knowledgeId]);assert.equal(result.productFit.knowledgeId,knowledgeId);assert.equal(result.productFit.visualSlimnessGuaranteed,false);
});

test('missing specifications still ask exactly the same question after answering only the known fit facet',t=>{
  const {compose}=fixture(t),original=stock('clarify'),result=compose(original,'这款藏肉吗，有没有现货？');
  assert.equal(result.action,'clarify');assert.equal(result.mode,'product-stock');assert.ok(result.reply.endsWith(original.reply));
  assert.deepEqual(result.productStock,original.productStock);assert.deepEqual(result.clarification,original.clarification);assert.deepEqual(result.productStock.matchingSkuIds,[]);
  assert.doesNotMatch(result.reply,/保证|已经发货|已催|现货充足/);
});

test('verified sizing modes and warmth can combine only their own fully handled topic',t=>{
  const {compose}=fixture(t);
  for(const mode of ['official-size-reference','official-product-measurement']){
    const original={mode,action:'answer',reply:'M码衣长60厘米，请结合平时合身衣物对照。',sources:[{id:'synthetic-size-source',accountId,nativeProductId}],officialMeasurement:{dimension:'length',value:60},sizeReference:{size:'M'}};
    const result=compose(original,'这款遮肉吗，M码衣长多少？');assert.ok(result.reply.endsWith(original.reply));assert.ok(result.productFit);assert.deepEqual(result.officialMeasurement,original.officialMeasurement);assert.deepEqual(result.sizeReference,original.sizeReference);
    assert.equal(compose(original,'遮肉吗，衣长多少，有现货吗？'),original,'Sizing mode has not checked the added stock question');
  }
  const warmth={mode:'product-warmth',action:'answer',reply:'这款厚薄标为加厚，具体适合多少度尚未核实。',sources:[],productWarmth:{accountId,nativeProductId,verified:true,temperatureVerified:false}};
  const warmResult=compose(warmth,'衣服遮肉吗，厚不厚？');assert.ok(warmResult.reply.endsWith(warmth.reply));assert.deepEqual(warmResult.productWarmth,warmth.productWarmth);assert.ok(warmResult.productFit);
});

test('an unsupported task, original model/fixed/training response or a real protected operation is left untouched',t=>{
  const {compose}=fixture(t);
  for(const mode of ['model','fixed','fixed-ai','training-qa','merchant-fit-policy','product-recommendation','unknown']){
    const result={...stock(),mode};assert.equal(compose(result,'遮肉吗，有现货吗？'),result,mode);
  }
  for(const question of ['衣服遮肉吗','遮肉吗，有现货吗，面料是什么？','遮肉吗，可以便宜点吗？','遮肉吗，有现货吗，帮我退款','遮肉吗，有现货吗，帮我开票','遮肉吗，有现货吗，我要人工']){
    const result=stock();assert.equal(compose(result,question),result,question);
  }
  for(const partial of [{action:'handoff'},{handoffBlocking:true},{reply:''}]){const result={...stock(),...partial};assert.equal(compose(result,'遮肉吗，有现货吗？'),result);}
});

test('the editable approval and scope are reread rather than copied from a previous composed answer',t=>{
  const {db,compose}=fixture(t),question='遮肉吗，有现货吗？',original=stock();
  assert.ok(compose(original,question).productFit);
  db.prepare("UPDATE knowledge SET status='draft' WHERE id=?").run(knowledgeId);assert.equal(compose(original,question),original);
  db.prepare("UPDATE knowledge SET status='approved',body=? WHERE id=?").run('店主修改后的其它内容',knowledgeId);assert.equal(compose(original,question),original);
  db.prepare('UPDATE knowledge SET body=? WHERE id=?').run(MERCHANT_FIT_KNOWLEDGE_BODY,knowledgeId);
  db.prepare('UPDATE knowledge_accounts SET account_id=? WHERE knowledge_id=?').run('other-shop',knowledgeId);assert.equal(compose(original,question),original);
  db.prepare('UPDATE knowledge_accounts SET account_id=? WHERE knowledge_id=?').run(accountId,knowledgeId);
  for(const extra of [{accountId:'other-shop'},{productMatch:{status:'ambiguous'}},{productMatch:{status:'matched',accountId:'other-shop',nativeProductId}}])assert.equal(compose(original,question,extra),original);
  const foreign={...stock(),sources:[{id:'foreign-stock',accountId:'other-shop',nativeProductId}]};assert.equal(compose(foreign,question),foreign);
  const otherItem={...stock(),productStock:{selectionContext:{accountId,nativeProductId:'99999'}}};assert.equal(compose(otherItem,question),otherItem);
});

test('composition is repeatable without repeating a fit answer or duplicating its source',t=>{
  const {compose}=fixture(t),question='衣服遮肉吗，有现货吗？',first=compose(stock(),question),second=compose(first,question);
  assert.equal(second.reply,first.reply);assert.equal(second.sources.filter(row=>row.id===knowledgeId).length,1);assert.equal(second.sourceIds.filter(id=>id===knowledgeId).length,1);
  const already={...stock(),reply:'这款是遮肉版型。黑色M码有现货。'};
  const result=compose(already,question);assert.equal(result.reply,already.reply);assert.equal(result.productFit.knowledgeId,knowledgeId);
  const absolute=compose(stock(),'能保证完全遮住肚子吗，有现货吗？');assert.match(absolute.reply,/不能保证/);assert.ok(absolute.reply.endsWith(stock().reply));
});
