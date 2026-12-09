import test from 'node:test';
import assert from 'node:assert/strict';
import {openStore,now} from '../server/store.mjs';
import {makePreview} from '../server/assistant.mjs';
import {conversationHints,isProductQuestion,isLivePriceQuestion,productClarification} from '../server/conversation-routing.mjs';

const noModel=()=>assert.fail('this case must be routed without a model call');
const fixture=t=>{const db=openStore(':memory:',false);t.after(()=>db.close());return db;};

test('reported garment attributes and colloquial follow-ups cannot become unrelated chat',()=>{
  for(const question of [
    '这款版型正吗','112斤，个高157多大合适','直播多少价格？',
    '秋冬加厚？你们是加绒还是厚度？','厚度呢','薄一点的吗','正码还是偏小',
    '内里有绒吗','腰头是松紧的吗','冬天穿合适吗','Is it fleece lined?',
  ]){
    assert.equal(isProductQuestion(question),true,question);
    assert.equal(conversationHints(question).productQuestion,true,question);
    assert.equal(conversationHints(question).needsProduct,true,question);
    assert.equal(conversationHints(question).canHandleOffTopic,false,question);
    assert.equal(conversationHints(question,{productId:'known-item'}).needsProduct,false,question);
  }
});

test('a bare garment name is shopping context but does not prove a historical item identity',()=>{
  for(const question of ['弯刀牛仔裤','半身裙','衬衫','阔腿裤']){
    assert.equal(isProductQuestion(question),false,question);
    assert.equal(conversationHints(question).canHandleOffTopic,false,question);
    assert.equal(productClarification({question}),null,question);
  }
});

test('buyer corrections about supplied context are not dismissed as unrelated chat',()=>{
  for(const question of ['不是发了吗','我上面已经发了','刚才不是发过了吗','看看上面','看一下前面那个']){
    assert.equal(conversationHints(question).canHandleOffTopic,false,question);
    assert.equal(isProductQuestion(question),false,question);
  }
});

test('body measurements in an explicit personal diet question retain the non-shopping boundary',()=>{
  for(const question of ['身高170体重136，怎么吃才能减肥？','我体重112斤，能不能通过饮食减重？']){
    assert.equal(isProductQuestion(question),false,question);
    assert.equal(conversationHints(question).canHandleOffTopic,true,question);
  }
});

test('live price intent is distinct from a live-stream sizing or after-sales question',()=>{
  for(const question of ['直播多少价格？','直播间多少钱','主播说这件什么价','之前直播价是多少','价格和直播间一样吗'])assert.equal(isLivePriceQuestion(question),true,question);
  for(const question of ['直播穿什么尺码','我在直播间买的想退货','这款加绒吗','普通价格是多少'])assert.equal(isLivePriceQuestion(question),false,question);
});

test('general delivery and payment amounts do not demand an item, mixed garment attributes can',()=>{
  for(const question of ['运费多少钱','付款可以分期吗','快递几天到货'])assert.equal(productClarification({question}),null,question);
  const result=productClarification({question:'运费多少钱，这款加绒吗？'});
  assert.equal(result.action,'clarify');
  assert.equal(result.clarification.kind,'product');
  assert.doesNotMatch(result.reply,/购物问题吗/);
});

test('a missing garment identity asks a relevant product question without fabricating thickness or price',async t=>{
  const db=fixture(t);
  for(const question of ['秋冬加厚？你们是加绒还是厚度？','直播多少价格？']){
    const result=await makePreview({db,question,apiKey:'synthetic',fetchImpl:noModel});
    assert.equal(result.action,'clarify',question);
    assert.equal(result.clarification.kind,'product',question);
    assert.doesNotMatch(result.reply,/购物问题吗|这段内容我看到了|\d+\s*元|本款.*(?:加绒|加厚)/,question);
  }
});

test('known garment attributes use approved facts and still require evidence',async t=>{
  const db=fixture(t),stamp=now();
  db.prepare('INSERT INTO products (id,title,category,sku,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?)').run('p-one','测试弯刀牛仔裤','女装','TEST-49257','active',stamp,stamp);
  const missing=await makePreview({db,question:'你们是加绒还是厚度？',productId:'p-one',apiKey:'synthetic',fetchImpl:noModel});
  assert.equal(missing.action,'handoff');assert.doesNotMatch(missing.reply,/购物问题吗|这段内容我看到了|我们.*(?:加绒|加厚)/);
  db.prepare('INSERT INTO knowledge VALUES (?,?,?,?,?,?,?,?)').run('approved-thickness','p-one','测试加绒与厚度信息','这款为加厚牛仔面料，不加绒。','面料洗护','approved',stamp,stamp);
  const reply='这款为加厚牛仔面料，不加绒。';
  const result=await makePreview({db,question:'秋冬加厚？你们是加绒还是厚度？',productId:'p-one',apiKey:'synthetic',fetchImpl:async()=>Response.json({choices:[{message:{content:JSON.stringify({action:'answer',answerScope:'knowledge',conversationIntent:'shopping',knowledgeCoverage:'complete',reply,sourceIds:['approved-thickness']})},finish_reason:'stop'}]})});
  assert.equal(result.action,'answer');assert.equal(result.reply,reply);assert.equal(result.sources[0].id,'approved-thickness');
});

test('product language cannot override explicit invoice, human or order-change requests',async t=>{
  const db=fixture(t);
  for(const question of ['这款加绒吗，帮我开发票','这款版型正吗，转人工','我买了这款，帮我把M改成L']){
    const result=await makePreview({db,question,apiKey:'synthetic',fetchImpl:noModel});
    assert.equal(result.action,'handoff',question);assert.equal(result.handoffBlocking,true,question);
  }
});
