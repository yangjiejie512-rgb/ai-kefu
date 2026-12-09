import test from 'node:test';
import assert from 'node:assert/strict';
import {openStore,now} from '../server/store.mjs';
import {makePreview} from '../server/assistant.mjs';

const wrongReply='亲这款是棉服来的哦,主播可能讲解的时候把款式对接错误了十分抱歉呢';
const first='我想买羽绒服帮我推荐一下';
const second='我让你推荐一下羽绒服一下链接啊';
function fixture(t){
  const db=openStore(':memory:',false),time=now();t.after(()=>db.close());
  db.prepare('INSERT INTO fixed_replies VALUES (?,?,?,?,?,?,?)').run('cotton-correction',JSON.stringify(['直播间说是羽绒服']),wrongReply,'exact',1,time,time);
  const preview=options=>makePreview({db,apiKey:'synthetic-shopping-key',fetchImpl:async()=>assert.fail('New product recommendations must not ask the model to choose a fabric correction'),...options});
  return {db,preview};
}
for(const question of [first,second])test('explicit shopping request uses the product lookup instead of a material correction: '+question,async t=>{
  const f=fixture(t);let lookups=0;
  const result=await f.preview({question,history:[{role:'buyer',body:first},{role:'assistant',body:wrongReply,meta:{mode:'fixed-ai',action:'answer',fixedReplyId:'cotton-correction'}}],recommendProduct:async intent=>{
    lookups++;assert.equal(intent.category,'羽绒服');
    return {mode:'product-recommendation',officialRecommendation:true,action:'answer',reply:'这款的官方填充物标注为白鸭绒，您可以点商品卡查看。',sources:[],productCard:{id:'1234',accountId:'shop',status:5}};
  }});
  assert.equal(lookups,1);assert.equal(result.mode,'product-recommendation');assert.equal(result.productCard.id,'1234');
  assert.doesNotMatch(result.reply,/主播|对接错误|棉服来的/);assert.equal(result.fixedReplyId,undefined);
});
test('no connector asks for shopping preferences without requesting a product link from the buyer',async t=>{
  const f=fixture(t),result=await f.preview({question:first});
  assert.equal(result.action,'clarify');assert.equal(result.mode,'product-shopping');assert.match(result.reply,/羽绒服/);
  assert.doesNotMatch(result.reply,/人工|主播|棉服|哪一款|发一下.*链接/);
});
test('a general recommendation asks the category once and does not invent a product',async t=>{
  const f=fixture(t),result=await f.preview({question:'帮我推荐一下'});
  assert.equal(result.action,'clarify');assert.match(result.reply,/哪一类|款式|预算/);assert.equal(result.productCard,undefined);
});
test('the buyer asking whether the current item is down still receives the matching approved correction',async t=>{
  const f=fixture(t),result=await f.preview({question:'直播间说是羽绒服',recommendProduct:async()=>assert.fail('A material question must not select another product')});
  assert.equal(result.mode,'fixed');assert.equal(result.reply,wrongReply);
});
test('a relevant exact approved shopping answer keeps its priority',async t=>{
  const f=fixture(t),time=now(),reply='您更喜欢长款还是短款的羽绒服呢？';
  f.db.prepare('INSERT INTO fixed_replies VALUES (?,?,?,?,?,?,?)').run('shopping-clarify',JSON.stringify([first]),reply,'exact',1,time,time);
  const result=await f.preview({question:first,recommendProduct:async()=>assert.fail('Exact applicable owner answers retain priority')});
  assert.equal(result.mode,'fixed');assert.equal(result.reply,reply);
});
for(const [text,category] of [['我要找人工客服','manual'],['我要开发票','invoice'],['帮我把订单的M改成L','after-sales'],['帮我执行退款','after-sales']])test('a required operation in the purchase request keeps its human route: '+text,async t=>{
  const f=fixture(t),result=await f.preview({question:first+'，'+text,recommendProduct:async()=>assert.fail('A required operation cannot be bypassed by shopping')});
  assert.equal(result.action,'handoff');assert.equal(result.handoffCategory,category);
});
