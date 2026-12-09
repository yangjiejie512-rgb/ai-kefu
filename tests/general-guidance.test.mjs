import test from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../server/store.mjs';
import { makePreview } from '../server/assistant.mjs';

const question='针织衫平时怎么折叠收纳？';
const guidance='针织衫可以平铺叠好收纳，避免长时间悬挂拉伸。先确认衣物干燥，存放在干燥通风处，具体护理以洗护标签为准。';
function response(reply,extra={}){return new Response(JSON.stringify({choices:[{message:{content:JSON.stringify({action:'answer',answerScope:'general',reply,reason:'不依赖具体订单信息的操作指引。',sourceIds:[],...extra})},finish_reason:'stop'}],usage:{prompt_tokens:200,completion_tokens:180}}));}
function dbFor(t,approved=true){
  const db=openStore(':memory:');t.after(()=>db.close());
  if(approved)db.prepare('INSERT INTO knowledge VALUES (?,?,?,?,?,?,?,?)').run('approved-care',null,'测试店铺统一选码和护理标准','测试店铺统一尺码标准：XL建议130至150斤，需确认身高和穿着偏好。针织衫平铺折叠收纳，护理以洗护标签为准。','常见问答','approved','2026-11-24','2026-11-24');
  return db;
}

test('missing approved care information waits for a person without invoking AI',async t=>{
  const db=dbFor(t,false);
  const result=await makePreview({db,question,apiKey:'fake',fetchImpl:()=>assert.fail('missing information must hand off')});
  assert.equal(result.action,'handoff');assert.equal(result.handoffCategory,'manual');assert.match(result.reply,/请您稍等/);
});

test('identified product with missing size facts requires handoff rather than repeated buyer questions',async t=>{
  const db=dbFor(t,false);
  const result=await makePreview({db,question:'这件怎么选尺码',productId:'sample-cardigan',apiKey:'fake',fetchImpl:()=>assert.fail('no approved size information')});
  assert.equal(result.action,'handoff');assert.match(result.reply,/请您稍等/);assert.deepEqual(result.sources,[]);
});

test('approved information can support an answer while generic unsupported advice hands off',async t=>{
  const db=dbFor(t);
  for(const [extra,expected] of [[{answerScope:'knowledge',sourceIds:['approved-care'],knowledgeCoverage:'complete'},'answer'],[{knowledgeCoverage:'missing'},'handoff'],[{},'handoff']]){
    const result=await makePreview({db,question,apiKey:'fake',fetchImpl:async(_url,options)=>{
      const body=JSON.parse(options.body),context=JSON.parse(body.messages[1].content);
      assert.equal(body.enable_thinking,true);assert.equal(context.knowledge[0].id,'approved-care');
      assert.match(body.messages[0].content,/需要的资料缺失/);
      return response(guidance,extra);
    }});
    assert.equal(result.action,expected);
  }
});

test('general guidance cannot claim it performed unavailable courier or order actions',async t=>{
  const db=dbFor(t);
  for(const reply of ['好的，已帮你通知快递员放楼下。','已经备注订单了。','我这边马上帮您联系快递员。','已经查到您的订单正在派送。']){
    await assert.rejects(makePreview({db,question,apiKey:'fake',fetchImpl:async()=>response(reply)}),/尚未接入/);
  }
});

test('general guidance cannot bypass evidence requirements for shop prices, fabric or order facts',async t=>{
  const db=dbFor(t);
  for(const reply of ['本店这款是纯棉。','退货运费是 8 元。','您的订单已发货。','这款衣长 60 厘米。']){
    await assert.rejects(makePreview({db,question:'商品情况',apiKey:'fake',fetchImpl:async()=>response(reply)}),/未核实/);
  }
  await assert.rejects(makePreview({db,question:'商品情况',apiKey:'fake',fetchImpl:async()=>response('这款是纯棉。',{answerScope:'knowledge'})}),/资料依据/);
});

test('explicit human requests and disputes retain priority over general guidance',async t=>{
  const db=dbFor(t);
  for(const question of ['找人工客服通知快递员','快递丢了我要投诉赔偿']){
    const result=await makePreview({db,question,apiKey:'fake',fetchImpl:()=>assert.fail('must not call AI')});
    assert.equal(result.action,'handoff');assert.equal(result.mode,'rule');
  }
});

test('buyer height clarification is allowed without treating it as garment measurements',async t=>{
  const db=dbFor(t);
  for(const reply of ['您说的130是体重130斤，还是身高130厘米呢？','您是指130cm的身高吗？']){
    const result=await makePreview({db,question:'你好!130穿多大码',apiKey:'fake',fetchImpl:async()=>response(reply,{action:'clarify'})});
    assert.equal(result.action,'clarify');assert.equal(result.reply,reply);
  }
  const result=await makePreview({db,question:'我想宽松一点',history:[{role:'buyer',body:'身高170cm，体重130斤'}],apiKey:'fake',fetchImpl:async()=>response('您的身高是170厘米，请问看中的是哪款？',{action:'clarify'})});
  assert.equal(result.action,'clarify');
});

test('height clarification does not exempt invented measurements, prices or assistant-only numbers',async t=>{
  const db=dbFor(t);
  for(const reply of ['您的身高是130厘米吗？这款衣长60厘米。','您身高130厘米吗？这款99元。','您的身高是165厘米吗？']){
    await assert.rejects(makePreview({db,question:'你好!130穿多大码',apiKey:'fake',fetchImpl:async()=>response(reply,{action:'clarify'})}),/未核实/);
  }
  await assert.rejects(makePreview({db,question:'你好!130穿多大码',history:[{role:'assistant',body:'您身高165厘米'}],apiKey:'fake',fetchImpl:async()=>response('您的身高是165厘米吗？',{action:'clarify'})}),/未核实/);
});

test('sizing requests carry buyer corrections and selected product alongside sizing instructions',async t=>{
  const db=dbFor(t);
  const history=[{role:'buyer',body:'130是体重，49878是款号'},{role:'buyer',body:'身高170，想穿宽松点'}];
  const result=await makePreview({db,question:'这款选多大',productId:'sample-cardigan',history,apiKey:'fake',fetchImpl:async(_url,options)=>{
    const body=JSON.parse(options.body),context=JSON.parse(body.messages[1].content);
    assert.equal(context.product,'示例 · 云感针织开衫');
    assert.deepEqual(context.history,history.map(m=>({role:m.role,content:m.body})));
    assert.match(body.messages[0].content,/不能拆成身高和体重/);
    assert.match(body.messages[0].content,/不重复追问已明确的信息/);
    assert.match(body.messages[0].content,/不得猜测推荐S\/M\/L\/XL/);
    return response('请问您希望搭配薄内搭还是厚内搭呢？',{action:'clarify',knowledgeCoverage:'needs-buyer-info'});
  }});
  assert.equal(result.action,'clarify');
});

test('threats and profanity can be handled calmly even while the model is disconnected',async t=>{
  const db=dbFor(t);
  for(const question of [
    '我让你全网都卖不了货','我要让你们倒闭，你给我等着','我要投诉你们','我要曝光你们',
    '你个傻逼','你们人工客服都是废物','他妈的，滚蛋！','SB','fuck you',
    '不需要转人工，你们真是垃圾',
  ]){
    const result=await makePreview({db,question,fetchImpl:()=>assert.fail('model is disconnected')});
    assert.equal(result.action,'clarify',question);
    assert.equal(result.answerScope,'general',question);
    assert.doesNotMatch(result.reply,/人工|赔偿|赔付|退款/,question);
    assert.deepEqual(result.sources,[]);
    assert.equal(result.usage,null);
  }
  const offline=await makePreview({db,question:'我让你全网都卖不了货'});
  assert.equal(offline.action,'clarify');
});

test('emotion alone is reassured before model selection while unanswered shopping context can still use AI',async t=>{
  const db=dbFor(t);
  for(const apiKey of ['','fake']){
    const result=await makePreview({db,question:'我让你全网都卖不了货',apiKey,fetchImpl:async()=>assert.fail('pure emotion needs no model call')});
    assert.equal(result.action,'clarify');
    assert.doesNotMatch(result.reply,/人工/);
    assert.equal(result.mode,'rule');
    assert.equal(result.usage,null);
  }
  const result=await makePreview({
    db,question:'我让你全网都卖不了货',
    history:[{role:'buyer',body:'130斤，想买棉服选多大？'}],apiKey:'fake',
    fetchImpl:async(_url,options)=>{
      const {history}=JSON.parse(JSON.parse(options.body).messages[1].content);
      assert.equal(history[0].content,'130斤，想买棉服选多大？');
      return response('我理解您着急选码，您看中的是哪一款棉服呢？',{action:'clarify'});
    },
  });
  assert.match(result.reply,/棉服/);
});

test('profanity does not hide explicit human requests or concrete complaint issues',async t=>{
  const db=dbFor(t);
  for(const question of ['你个傻逼，我要找人工客服','傻逼，转个人工','垃圾，我要人工','衣服过敏了，你们他妈的给我赔偿','快递丢了，我要曝光你们并索赔偿']){
    const result=await makePreview({db,question,apiKey:'fake',fetchImpl:()=>assert.fail('existing handoff conditions still apply')});
    assert.equal(result.action,'handoff',question);
  }
});

test('a shopping question with profanity reaches AI with instructions to continue service',async t=>{
  const db=dbFor(t);
  const result=await makePreview({db,question:'他妈的，这款130斤穿多大码？',apiKey:'fake',fetchImpl:async(_url,options)=>{
    const sent=JSON.parse(options.body);
    assert.match(sent.messages[0].content,/威胁、粗口、辱骂/);
    return response('请问您的身高是多少？您看中的是哪一款呢？',{action:'clarify'});
  }});
  assert.equal(result.mode,'model');
  assert.equal(result.action,'clarify');
});

test('implicit after-sales with no valid preset returns the required waiting message',async t=>{
  const db=dbFor(t);
  const result=await makePreview({
    db,question:'这次到手的有一股刺鼻味儿，怎么回事',
    apiKey:'fake',fetchImpl:async(_url,options)=>{
      const sent=JSON.parse(options.body);
      assert.match(sent.messages[0].content,/售后类问答优先使用适用的 fixedReplies 和已审核 knowledge/);
      return response('不应采纳的自行处理建议',{action:'answer',handoffCategory:'after-sales',fixedReplyId:'unrelated'});
    },
  });
  assert.equal(result.action,'handoff');
  assert.equal(result.handoffCategory,'after-sales');
  assert.match(result.reply,/请您稍等/);
  assert.doesNotMatch(result.reply,/自行处理/);
  assert.deepEqual(result.usage,{input:200,output:180});
});
