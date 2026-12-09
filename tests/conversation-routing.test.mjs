import test from 'node:test';
import assert from 'node:assert/strict';
import {openStore,now} from '../server/store.mjs';
import {makePreview} from '../server/assistant.mjs';

function fixture(t){
  const db=openStore(':memory:',false);
  t.after(()=>db.close());
  return db;
}
const response=content=>new Response(JSON.stringify({choices:[{message:{content:JSON.stringify(content)},finish_reason:'stop'}]}));
const offTopic=reply=>({action:'answer',answerScope:'general',conversationIntent:'off-topic',knowledgeCoverage:'not-needed',reply,sourceIds:[]});
const noModel=()=>assert.fail('this route must be decided before calling the model');
function addProduct(db){
  db.prepare('INSERT INTO products (id,title,category,sku,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?)')
    .run('coat','测试棉服','女装','49763','active',now(),now());
  return 'coat';
}
function addFixed(db,questions){
  db.prepare('INSERT INTO fixed_replies VALUES (?,?,?,?,?,?,?)')
    .run('must-not-send',JSON.stringify(questions),'错误示例：不应绕过人工规则发送。','exact',1,now(),now());
}

test('the screenshot sizing question asks for the product and preserves the buyer facts',async t=>{
  const db=fixture(t),question='身高170体重136有肚子中年妇女穿多大';
  const result=await makePreview({db,question,apiKey:'synthetic',fetchImpl:noModel});
  assert.equal(result.action,'clarify');
  assert.equal(result.answerScope,'general');
  assert.equal(result.knowledgeCoverage,'needs-buyer-info');
  assert.deepEqual(result.clarification,{kind:'product',question});
  assert.match(result.reply,/哪一款|哪款/);
  assert.match(result.reply,/商品卡片|链接|款号/);
  assert.doesNotMatch(result.reply,/人工|稍等|推荐.{0,5}(?:XL|L|M)|选.{0,5}(?:XL|L|M)/i);
  assert.deepEqual(result.sources,[]);
});

test('identifying a product does not authorize a sizing recommendation without approved evidence',async t=>{
  const db=fixture(t),productId=addProduct(db);
  db.prepare('INSERT INTO knowledge VALUES (?,?,?,?,?,?,?,?)')
    .run('draft-chart',productId,'尺码表','XL建议130至150斤。','尺码版型','draft',now(),now());
  const result=await makePreview({db,question:'身高170体重136有肚子中年妇女穿多大',productId,productMatch:{status:'matched',productId},apiKey:'synthetic',fetchImpl:noModel});
  assert.equal(result.action,'handoff');
  assert.equal(result.handoffCategory,'manual');
  assert.match(result.reply,/稍等/);
  assert.doesNotMatch(result.reply,/XL|130|150|哪一款/);
  assert.equal(result.clarification,undefined);
});

test('a verified native card with no approved association is not repeatedly requested',async t=>{
  const db=fixture(t);
  const result=await makePreview({db,question:'身高170体重136穿多大\n[商品卡片] 10001827983826',productMatch:{status:'unmatched'},buyerLinkEvidence:[{source:'official-product-card',productId:'10001827983826'}],apiKey:'synthetic',fetchImpl:noModel});
  assert.equal(result.action,'handoff');
  assert.equal(result.handoffCategory,'manual');
  assert.doesNotMatch(result.reply,/发一下.*(?:商品|链接)|哪一款/);
});

test('long unrelated food chat stays with AI even when the model proposes a handoff',async t=>{
  const db=fixture(t);
  const question='今天早饭吃了鸡蛋，中午吃了一碗面条，晚上想和朋友一起吃火锅。饭后又聊了很久各自喜欢的家常菜。'.repeat(12);
  let calls=0;
  const result=await makePreview({db,question,apiKey:'synthetic',fetchImpl:async(_url,options)=>{
    calls++;
    assert.equal(JSON.parse(JSON.parse(options.body).messages[1].content).question,question);
    return response({action:'handoff',answerScope:'general',conversationIntent:'off-topic',knowledgeCoverage:'missing',reply:'这个问题需要人工处理。',sourceIds:[]});
  }});
  assert.equal(calls,1);
  assert.equal(result.action,'clarify');
  assert.equal(result.conversationIntent,'off-topic');
  assert.match(result.reply,/店铺商品|购物问题/);
  assert.doesNotMatch(result.reply,/人工|稍等|找茬/);
});

test('body facts in an explicit diet question do not force a product clarification',async t=>{
  const db=fixture(t);let calls=0;
  const result=await makePreview({db,question:'身高170体重136，有肚子，中年妇女怎么吃才能减肥？',apiKey:'synthetic',fetchImpl:async()=>{
    calls++;
    return response({action:'handoff',reply:'请找人工提供饮食建议。',sourceIds:[]});
  }});
  assert.equal(calls,1);
  assert.equal(result.action,'clarify');
  assert.equal(result.conversationIntent,'off-topic');
  assert.equal(result.clarification,undefined);
  assert.doesNotMatch(result.reply,/尺码表|哪一款|人工|减肥建议/);
});

test('harmless acknowledgement and a shopping follow-up can be sent for unrelated chat',async t=>{
  const db=fixture(t),reply='这段内容我看到了。您这边有想了解的店铺商品或购物问题吗？';
  const result=await makePreview({db,question:'今天的晚霞很好看，我拍了很久，想和你分享一下。',apiKey:'synthetic',fetchImpl:async()=>response(offTopic(reply))});
  assert.equal(result.action,'answer');
  assert.equal(result.reply,reply);
  assert.equal(result.conversationIntent,'off-topic');
  assert.deepEqual(result.sources,[]);
});

test('an off-topic label cannot authorize fabricated store facts or professional advice',async t=>{
  const db=fixture(t);
  const claims=[
    '我们每天上午9点到晚上10点营业。',
    '本店支持花呗分期付款。',
    '这款很保暖，冬天穿没有问题。',
    '建议您选XL码。',
    '您每天只吃一顿就能快速减肥。',
    '你好。我们每天上午9点到晚上10点营业。您想咨询哪一款呢？',
    '您想了解哪款，顺便说一下咱家支持花呗付款，告诉我',
    'Hi. Our shop accepts installments. Which product would you like help with?',
  ];
  for(const claim of claims){
    const result=await makePreview({db,question:'今天聊点别的吧，我刚刚看了一场电影。',apiKey:'synthetic',fetchImpl:async()=>response(offTopic(claim))});
    assert.equal(result.action,'clarify',claim);
    assert.equal(result.conversationIntent,'off-topic',claim);
    assert.notEqual(result.reply,claim,claim);
    assert.match(result.reply,/店铺商品|购物问题/,claim);
    assert.doesNotMatch(result.reply,/人工|稍等|营业|花呗|保暖|XL|只吃一顿|installments/i,claim);
  }
});

test('store hours, payment and garment properties are business questions rather than free-form chat',async t=>{
  const db=fixture(t),productId=addProduct(db);
  for(const question of ['你们几点关门？','支持花呗分期吗？','这件保暖吗？','会不会透啊？','会扎皮肤吗？','这个产地在哪里？']){
    const result=await makePreview({db,question,productId,apiKey:'synthetic',fetchImpl:noModel});
    assert.equal(result.action,'handoff',question);
    assert.equal(result.handoffCategory,'manual',question);
    assert.equal(result.conversationIntent,undefined,question);
    assert.match(result.reply,/稍等/,question);
  }
});

test('emotion and provocation alone do not cause human handoff',async t=>{
  const db=fixture(t);
  for(const question of ['我让你全网都卖不了货','你个傻逼','你这个机器人答非所问，我就是逗你玩']){
    const result=await makePreview({db,question,apiKey:'synthetic',fetchImpl:async()=>response({action:'handoff',reply:'请转人工处理。',sourceIds:[]})});
    assert.equal(result.action,'clarify',question);
    assert.doesNotMatch(result.reply,/人工|稍等|找茬/,question);
  }
});

test('explicit human, invoices and actual order operations still override approved fixed text',async t=>{
  const db=fixture(t);
  const cases=[
    ['我要人工客服','manual'],['可以开发票吗','invoice'],['帮我改地址','after-sales'],
    ['把M改成L','after-sales'],['帮我改款式','after-sales'],['帮我添加备注','after-sales'],
    ['帮我退款','after-sales'],['帮我换货','after-sales'],['帮我通知快递员把包裹放楼下','after-sales'],
  ];
  addFixed(db,cases.map(([question])=>question));
  for(const [question,category] of cases){
    const result=await makePreview({db,question,apiKey:'synthetic',fetchImpl:noModel});
    assert.equal(result.action,'handoff',question);
    assert.equal(result.handoffCategory,category,question);
    assert.equal(result.handoffBlocking,true,question);
    assert.match(result.reply,/稍等/,question);
    assert.doesNotMatch(result.reply,/错误示例/,question);
  }
});

test('split mandatory handoff requests survive an intervening AI clarification',async t=>{
  const db=fixture(t);
  const cases=[
    {before:'请帮我改',question:'地址',category:'after-sales'},
    {before:'我已经下单了',question:'M改成L',category:'after-sales'},
    {before:'我要开',question:'发票',category:'invoice'},
    {before:'帮我转',question:'人工',category:'manual'},
  ];
  for(const {before,question,category} of cases){
    const history=[{role:'buyer',body:before},{role:'assistant',body:'请问您需要什么？',meta:{action:'clarify'}}];
    const result=await makePreview({db,question,history,apiKey:'synthetic',fetchImpl:noModel});
    assert.equal(result.action,'handoff',question);
    assert.equal(result.handoffCategory,category,question);
    assert.equal(result.handoffBlocking,true,question);
  }
});

test('a later invoice request overrides a pending product clarification',async t=>{
  const db=fixture(t),original='身高170体重136有肚子中年妇女穿多大';
  const clarification=await makePreview({db,question:original,apiKey:'synthetic',fetchImpl:noModel});
  const result=await makePreview({db,question:'我要开发票',history:[{role:'buyer',body:original},{role:'assistant',body:clarification.reply,meta:clarification}],apiKey:'synthetic',fetchImpl:noModel});
  assert.equal(result.action,'handoff');
  assert.equal(result.handoffCategory,'invoice');
  assert.equal(result.handoffBlocking,true);
  assert.match(result.reply,/稍等/);
  assert.equal(result.clarification,undefined);
});
