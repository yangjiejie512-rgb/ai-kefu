import test from 'node:test';
import assert from 'node:assert/strict';
import {productFitQuestion,isProductFitQuestion} from '../shared/product-fit-question.mjs';
import {isProductQuestion,conversationHints,productClarification} from '../server/conversation-routing.mjs';
import {classifyOrdinaryConversation,ordinaryConversationReply} from '../shared/ordinary-conversation.mjs';
import {requiredHandoffCategory} from '../shared/reception-policy.mjs';

test('concealment and body-effect paraphrases stay product questions without asserting a result',()=>{
  for(const question of ['衣服遮肉吗','这款藏肉不','这款遮不遮肉','能遮住小肚子吗','肚子上的肉能盖住吗','小肚子穿会不会显','腰腹有肉能穿吗',
    '有肚腩穿这件合适吗','胳膊肉多穿起来会显粗吗','微胖穿这款会不会显胖','这条裤子穿起来胖不胖','这个上身会显臃肿吗','穿着显不显瘦',
    '你推荐给我的这款遮肉吗','這款能藏住小肚子嗎','Does this jacket hide my tummy?','Does this look slimmer?']){
    const inquiry=productFitQuestion(question);assert.ok(inquiry,question);assert.equal(inquiry.kind,'body-fit');assert.equal(inquiry.exclusive,true,question);
    assert.equal(isProductQuestion(question),true,question);assert.equal(conversationHints(question).canHandleOffTopic,false,question);
    assert.equal(classifyOrdinaryConversation(question).canHandle,false,question);assert.equal(ordinaryConversationReply(question),null,question);
    assert.equal(requiredHandoffCategory(question),null,question);
    assert.equal(Object.hasOwn(inquiry,'included'),false);assert.equal(Object.hasOwn(inquiry,'reply'),false,'Detection is not evidence of concealment or slimming');
  }
});

test('concealment and visual slimming are separate meanings and a quantified effect is never authorized',()=>{
  assert.equal(productFitQuestion('衣服遮肉吗').concealment,true);assert.equal(productFitQuestion('衣服遮肉吗').visualSlimness,false);
  const slim=productFitQuestion('这款能显瘦十斤吗');assert.equal(slim.visualSlimness,true);assert.equal(slim.concealment,false);assert.equal(slim.quantifiedEffect,true);
  const quantified=productFitQuestion('这款看起来能瘦多少斤');assert.equal(quantified.quantifiedEffect,true);
  assert.equal(productFitQuestion('能保证完全遮住肚子吗').absoluteEffect,true);assert.equal(productFitQuestion('衣服遮肉吗').absoluteEffect,false);
  assert.ok(productFitQuestion('小肚子穿会不会显').bodyAreas.includes('belly'));
});

test('bargaining and price paraphrases remain a separate business request beside a fit question',()=>{
  for(const question of ['遮肉吗，可以便宜点吗','这款藏肉吗，最低什么价','遮肚子吗，能讲价吗','这件显瘦吗，我还个价','这款遮肉吗，能砍价吗','遮肉吗，打折不','这款藏肉吗，能让价吗']){
    const inquiry=productFitQuestion(question);assert.ok(inquiry,question);assert.equal(inquiry.exclusive,false,question);assert.ok(inquiry.mixedTopics.includes('price'),question);
  }
});

test('new-item searches are genuine shopping rather than a guarantee about the current garment',()=>{
  for(const question of ['推荐几款遮肉外套','有没有显瘦的裤子','我想买藏肉的裙子','帮我找一件适合微胖遮肉的衣服'])assert.equal(productFitQuestion(question),null,question);
  const mixed=productFitQuestion('这款遮肉吗，再给我推荐一件别的');assert.equal(mixed.exclusive,false);assert.ok(mixed.mixedTopics.includes('shopping'));
});

test('mixed sizes, stock, materials, dispatch, price and accessories cannot be answered by concealment alone',()=>{
  for(const [question,topic]of [['这款遮肉吗，穿什么码','sizing'],['这款藏肉吗，我穿L码合适吗','sizing'],['这款藏肉吗，XL有现货吗','stock'],['遮肚子吗，面料是什么','material'],
    ['这件显瘦吗，多久发货','dispatch'],['遮肉吗，多少钱','price'],['衣服遮肉吗，腰带送不送','accessory']]){
    const inquiry=productFitQuestion(question);assert.ok(inquiry,question);assert.equal(inquiry.exclusive,false,question);assert.ok(inquiry.mixedTopics.includes(topic),question);
    assert.equal(classifyOrdinaryConversation(question).canHandle,false,question);
  }
});

test('fit questions never swallow warmth, thickness, temperature, performance or care facts',()=>{
  for(const [question,topic]of [['遮肉吗，厚吗','warmth'],['这款藏肉吗，暖和吗','warmth'],['遮肉吗，10度能穿吗','warmth'],
    ['遮肉吗，弹性好吗','material'],['遮肚子吗，透气吗','material'],['这款遮肉防水吗','material'],
    ['遮肉吗，怎么洗','care'],['这件藏肉吗，能机洗不','care'],['穿着显瘦吗，需要干洗吗','care']]){
    const inquiry=productFitQuestion(question);assert.ok(inquiry,question);assert.equal(inquiry.exclusive,false,question);assert.ok(inquiry.mixedTopics.includes(topic),question);
  }
});

test('a chosen stock or dispatch SKU is distinct from an independent sizing question',()=>{
  for(const [question,topics]of [['遮肉吗，米灰M码有现货吗',['stock']],['遮肉吗M码有货吗',['stock']],
    ['这款藏肉吗，尺码M现在有货吗',['stock']],['遮肉吗，米灰M码什么时候发货',['dispatch']]]){
    const inquiry=productFitQuestion(question);assert.equal(inquiry.exclusive,false,question);assert.deepEqual(inquiry.mixedTopics,topics,question);
  }
  for(const question of ['M码遮肉吗','我穿M码合适吗，显胖吗','遮肉吗，M码有货吗，腰围多少','这件藏肉吗，M码现在有货吗，穿这个码偏小吗']){
    const inquiry=productFitQuestion(question);assert.ok(inquiry,question);assert.equal(inquiry.exclusive,false,question);assert.ok(inquiry.mixedTopics.includes('sizing'),question);
  }
  const measurements=productFitQuestion('遮肉吗，M码有货吗，腰围多少');assert.ok(measurements.mixedTopics.includes('stock'));
});

test('real after-sales, invoice and human requests keep their route despite a fit question',()=>{
  for(const [question,category]of [['衣服遮肉吗，我要退款','after-sales'],['买的这款不遮肉，给我退货','after-sales'],['遮不住肚子想退','after-sales'],
    ['这款显瘦吗，帮我开发票','invoice'],['遮肚子吗，找人工客服','manual']]){
    const inquiry=productFitQuestion(question);assert.ok(inquiry,question);assert.equal(inquiry.exclusive,false,question);
    assert.equal(requiredHandoffCategory(question),category,question);assert.equal(classifyOrdinaryConversation(question).canHandle,false,question);
  }
  for(const question of ['收到你们衣服不遮肉','收到的这款遮不住肚子','这款遮肉吗，帮我把M改成L']){
    const inquiry=productFitQuestion(question);assert.equal(inquiry.exclusive,false,question);assert.ok(inquiry.mixedTopics.includes('after-sales'),question);
    assert.equal(requiredHandoffCategory(question),'after-sales',question);
  }
  assert.equal(requiredHandoffCategory('我的旧衣服穿了几年磨破了，想买一件新的遮肉衣服'),null,'The existing personal-wear buying task remains independent');
});

test('unanswered fit facts are not swallowed by later ordinary style feedback or greeting',()=>{
  const history=[{role:'buyer',body:'衣服遮肉吗'},{role:'assistant',body:'请问哪一款？',meta:{action:'clarify'}}];
  for(const question of ['你好','我随便看看','款式挺好看的'])assert.equal(classifyOrdinaryConversation(question,{history}).canHandle,false,question);
  assert.equal(productClarification({question:'衣服遮肉吗'}).clarification.question,'衣服遮肉吗');
});

test('professional body issues, food storage, unrelated chat and malformed input are not garment-fit promises',()=>{
  for(const question of ['肚子大是什么病','小肚子怎么瘦','吃什么能减肥显瘦','怎么通过吸脂遮肉','冰箱里怎么藏肉馅','我的藏獒胖不胖',
    '你好','我喜欢简约风','这款什么面料','我100斤穿什么码',null,undefined,{},'', '遮肉吗'+'.'.repeat(12001)])assert.equal(isProductFitQuestion(question),false,String(question).slice(0,80));
});
