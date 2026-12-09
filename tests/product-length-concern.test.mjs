import test from 'node:test';
import assert from 'node:assert/strict';
import {openStore,now} from '../server/store.mjs';
import {makePreview} from '../server/assistant.mjs';
import {isProductQuestion,conversationHints,productClarification} from '../server/conversation-routing.mjs';
import {isHeightFitQuestion,isGarmentLengthConcern,withGarmentLengthField} from '../shared/product-sizing-question.mjs';

const noModel=()=>assert.fail('missing item identity or an explicit measured length must not depend on model formatting');
const fixture=t=>{const db=openStore(':memory:',false);t.after(()=>db.close());return db;};

test('colloquial height and garment-length enquiries are product questions, never off-topic chat',()=>{
  assert.equal(isHeightFitQuestion('169高可以穿吗'),true);
  assert.equal(isHeightFitQuestion('你好!130穿多大码'),false,'an ambiguous number is not explicit buyer height');
  for(const question of ['169高可以穿吗','担心裤子短','这个裤子会不会短啊','裤长够不够','个高会短吗','我170cm穿着会短吗']){
    assert.equal(isProductQuestion(question),true,question);assert.equal(conversationHints(question).canHandleOffTopic,false,question);
    const result=productClarification({question});assert.equal(result.action,'clarify',question);assert.match(result.reply,/哪一款|哪款|商品卡片|款号/);
    assert.doesNotMatch(result.reply,/肯定|保证|一定|人工|很合适/);assert.equal(result.clarification.question,question);
  }
  for(const question of ['我的论文太短','这个视频太短了','个高的人怎么减肥'])assert.equal(isGarmentLengthConcern(question),false,question);
});

test('unrelated general size knowledge and fuzzy presets cannot replace a missing garment identity',async t=>{
  const db=fixture(t),stamp=now();
  db.prepare('INSERT INTO knowledge VALUES (?,?,?,?,?,?,?,?)').run('general-fit',null,'尺码与裤长参考','尺码与裤长需要按商品尺码表核实，体重仅作参考。','policy','approved',stamp,stamp);
  db.prepare('INSERT INTO fixed_replies VALUES (?,?,?,?,?,?,?)').run('fuzzy-fit',JSON.stringify(['尺码参考']),'选码请参考商品尺码表。','exact',1,stamp,stamp);
  for(const question of ['169高可以穿吗','138斤\n担心裤子短','裤长够不够','个高会短吗']){
    const result=await makePreview({db,question,apiKey:'synthetic',fetchImpl:noModel});
    assert.equal(result.action,'clarify',question);assert.equal(result.clarification.kind,'product');assert.deepEqual(result.sources,[]);
    assert.match(result.reply,/商品卡片|款号/);assert.doesNotMatch(result.reply,/人工|\d+cm|很合适|肯定够长/);
  }
});

test('a verified pants-length table answers the actual lookup rather than interpreting weight labels as length',async t=>{
  const db=fixture(t),stamp=now(),clock=()=>Date.parse(stamp),native='100001';
  const evidence={id:'official-length',source:'wechat-official-online-product',accountId:'wx-a',nativeProductId:native,status:5,dataType:1,fetchedAt:stamp,
    body:'尺码：M(90-110斤)、L(110-130斤)、XL(130-150斤)。裤长：M98cm、L99cm、XL100cm。',
    sizeChart:{enabled:true,available:true,specifications:[{name:'裤长',unit:'cm',values:[{size:'M',value:'98'},{size:'L',value:'99'},{size:'XL',value:'100'}]}]}};
  const question=withGarmentLengthField('169高可以穿吗\n138斤\n担心裤子短','本款宽松长裤');
  assert.match(question,/需要核实裤长/);
  const result=await makePreview({db,question,history:[],accountId:'wx-a',officialProduct:{accountId:'wx-a',nativeProductId:native,status:5,title:'本款宽松长裤'},officialProductEvidence:[evidence],apiKey:'synthetic',fetchImpl:noModel,clock});
  assert.equal(result.action,'answer');assert.equal(result.mode,'official-product-measurement');assert.match(result.reply,/M码裤长98cm，L码裤长99cm，XL码裤长100cm/);
  assert.doesNotMatch(result.reply,/肯定|保证|一定|很合适|不会短|不会短|尺码推荐/);assert.equal(result.sources[0].id,evidence.id);
  assert.equal(withGarmentLengthField('个高会短吗','没有明确衣物类型的商品'),'个高会短吗');
});

test('length concerns do not bypass actual after-sales, invoice, order-change or human requests',async t=>{
  const db=fixture(t);
  for(const question of ['担心裤子短，帮我开发票','裤长够不够，给我转人工','担心裤子短，帮我把M改成L','我收到裤子太短了，想退货']){
    const result=await makePreview({db,question,apiKey:'synthetic',fetchImpl:noModel});
    assert.equal(result.action,'handoff',question);assert.equal(result.handoffBlocking,true,question);
  }
});
