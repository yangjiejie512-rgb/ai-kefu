import test from 'node:test';
import assert from 'node:assert/strict';
import {openStore,now} from '../server/store.mjs';
import {makePreview} from '../server/assistant.mjs';
import {conversationHints} from '../server/conversation-routing.mjs';

// Public article text copied verbatim from the reported buyer message. All
// identifiers and the surrounding conversation below are synthetic fixtures.
const article=`[睡/吃]说完了该吃的，再说说该躲的。光吃对还不够，吃的时间同样关键。咱们的消化系统是有生物钟的，白天它火力全开，到了晚上它就想下班。如果你在临睡前搞了一顿丰盛的夜宵，相当于强迫肠胃连夜加班。这时候会发生两件事:1血糖飙升一-身体忙着处理糖分，没法安心休息;2核心体温升高一一咱们想要进入深度睡眠，身体的核心温度得
先降下来。
10:41:15
所以记住:吃饭时间越晚，睡眠质量越差;越靠近入睡时间吃，半夜越容易醒。如果实在饿得睡不着。别碰烧烤、泡面，可以选择低糖酸奶加一点坚果或麦片，或者一个青菜包，垫垫肚子。至于下面这些”饮食刺客\"，下午以后能避则避。`;

const response=content=>Response.json({choices:[{message:{content:JSON.stringify(content)},finish_reason:'stop'}]});
const general=(action='clarify',extra={})=>({action,answerScope:'general',knowledgeCoverage:'missing',reply:'这段内容我看到了。您这边有想了解的店铺商品或购物问题吗？',sourceIds:[],...extra});

function fixture(t){
  const db=openStore(':memory:',false);t.after(()=>db.close());
  db.prepare('INSERT INTO products (id,title,category,sku,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?)')
    .run('test-coat','测试棉服','女装','TEST-COAT','active',now(),now());
  db.prepare('INSERT INTO knowledge VALUES (?,?,?,?,?,?,?,?)')
    .run('test-chart','test-coat','测试棉服尺码表','规格原文：XL建议130至150斤，其他测量数据未提供。','尺码版型','approved',now(),now());
  const history=[
    {role:'buyer',body:'身高170体重136有肚子中年妇女穿多大'},
    {role:'assistant',body:'您想问哪一款呢？请发商品卡片。',meta:{action:'clarify',clarification:{kind:'product',question:'身高170体重136有肚子中年妇女穿多大'}}},
    {role:'buyer',body:'这是我想问的那款。'},
    {role:'assistant',body:'本款XL规格原文标注建议130至150斤，选码仅供参考。',meta:{action:'answer'}},
    {role:'buyer',body:article},
    {role:'assistant',body:'请您稍等，这个问题需要人工核实。',meta:{action:'handoff',handoffCategory:'manual',handoffBlocking:false}},
  ];
  return {db,history,productId:'test-coat'};
}

function assertKeepsChatting(result,context){
  assert.ok(['answer','clarify'].includes(result.action),context);
  assert.equal(result.handoffCategory,undefined,context);
  assert.notEqual(result.handoffBlocking,true,context);
  assert.deepEqual(result.sources,[],context);
  assert.doesNotMatch(result.reply,/人工|稍等|售后问题|发票问题|找茬/,context);
}

test('the complete reported article is ordinary chat despite its sleep-quality phrase',()=>{
  assert.match(article,/睡眠质量越差/);
  assert.equal(conversationHints(article).canHandleOffTopic,true);
});

test('the repeated full article remains chat in an existing sizing conversation when the model omits its intent tag',async t=>{
  const f=fixture(t);
  for(const action of ['clarify','answer'])for(const knowledgeCoverage of ['missing','needs-buyer-info','not-needed']){
    const result=await makePreview({...f,question:article,apiKey:'synthetic',fetchImpl:async(_url,options)=>{
      const input=JSON.parse(JSON.parse(options.body).messages[1].content);
      assert.equal(input.question,article);
      assert.ok(input.history.some(message=>message.content==='身高170体重136有肚子中年妇女穿多大'));
      assert.ok(input.history.some(message=>message.content===article));
      assert.ok(input.knowledge.some(item=>item.id==='test-chart'));
      return response(general(action,{knowledgeCoverage}));
    }});
    assertKeepsChatting(result,action+'/'+knowledgeCoverage);
  }
});

test('sleep, air and everyday life quality do not mean garment quality',async t=>{
  const f=fixture(t);
  for(const question of ['最近睡眠质量不太好，我想聊聊作息。','今天空气质量不太好，不想出门，想和你聊聊天。','最近生活质量提高了，吃得好睡得也好。','明天上班要注意休息，今晚早点睡。']){
    assert.equal(conversationHints(question).canHandleOffTopic,true,question);
    const result=await makePreview({...f,question,apiKey:'synthetic',fetchImpl:async()=>response(general())});
    assertKeepsChatting(result,question);
  }
});

test('a model cannot invent invoice or after-sales intent for the complete ordinary-life article',async t=>{
  const f=fixture(t);
  for(const handoffCategory of ['invoice','after-sales'])for(const action of ['answer','clarify','handoff']){
    const result=await makePreview({...f,question:article,apiKey:'synthetic',fetchImpl:async()=>response(general(action,{handoffCategory,reply:'请您稍等，交人工处理。'}))});
    assertKeepsChatting(result,handoffCategory+'/'+action);
  }
});

test('an ordinary-life topic does not authorize medical or store facts hidden in the reply',async t=>{
  const f=fixture(t);
  for(const reply of ['建议睡前服药，就能改善睡眠质量。','您想了解哪款，顺便说一下咱家支持花呗付款，告诉我']){
    const result=await makePreview({...f,question:article,apiKey:'synthetic',fetchImpl:async()=>response(general('answer',{reply}))});
    assertKeepsChatting(result,reply);
    assert.notEqual(result.reply,reply);
  }
});

test('an actual received-garment complaint can still be identified by the model from business context',async t=>{
  const f=fixture(t);let calls=0;
  const history=[{role:'buyer',body:'这件衣服我已经收到了。'},{role:'assistant',body:'您穿着哪里不舒服呢？',meta:{action:'clarify'}}];
  const result=await makePreview({...f,history,question:'收到后扎得慌',apiKey:'synthetic',fetchImpl:async(_url,options)=>{
    calls++;
    assert.ok(JSON.parse(JSON.parse(options.body).messages[1].content).history.some(message=>/衣服.*收到了/.test(message.content)));
    return response(general('handoff',{handoffCategory:'after-sales',reply:'请您稍等，售后问题需要人工核实。'}));
  }});
  assert.equal(calls,1);
  assert.equal(result.action,'handoff');
  assert.equal(result.handoffCategory,'after-sales');
  assert.equal(result.handoffBlocking,true);
  assert.match(result.reply,/稍等/);
});

test('explicit invoice, human and order-change requests still override a long ordinary-life passage',async t=>{
  const f=fixture(t);
  for(const [request,category] of [['帮我开发票','invoice'],['我要人工客服','manual'],['帮我改收货地址','after-sales'],['帮我办理退货','after-sales']]){
    const result=await makePreview({...f,question:article+'\n'+request,apiKey:'synthetic',fetchImpl:()=>assert.fail('explicit mandatory requests must not reach the model')});
    assert.equal(result.action,'handoff',request);
    assert.equal(result.handoffCategory,category,request);
    assert.equal(result.handoffBlocking,true,request);
  }
});
