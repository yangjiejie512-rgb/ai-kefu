import test from 'node:test';
import assert from 'node:assert/strict';
import {openStore} from '../server/store.mjs';
import {makePreview} from '../server/assistant.mjs';

const stamp='2026-11-29T01:00:00.000Z';
function fixture(t){
  const db=openStore(':memory:',false);t.after(()=>db.close());
  db.prepare('INSERT INTO channel_accounts VALUES (?,?,?,?,?,?,?)').run('shop','wechat','合成店铺','','',stamp,stamp);
  const officialProduct={accountId:'shop',nativeProductId:'10001796554228',title:'合成49257秋冬加厚弯刀牛仔阔腿裤',status:5};
  const source={id:'official-jeans',source:'wechat-official-online-product',...officialProduct,dataType:1,fetchedAt:stamp,body:'商品参数：版型宽松，厚度加厚；内里不加绒。'};
  return {db,officialProduct,officialProductEvidence:[source],accountId:'shop',productMatch:{status:'unmatched',nativeProductId:officialProduct.nativeProductId},apiKey:'synthetic-context-validation',clock:()=>Date.parse(stamp)};
}
const correct={action:'answer',answerScope:'knowledge',conversationIntent:'shopping',knowledgeCoverage:'complete',reply:'这款为加厚面料，内里不加绒。',sourceIds:['official-jeans']};
const unrelated={action:'clarify',answerScope:'general',conversationIntent:'off-topic',knowledgeCoverage:'not-needed',reply:'这段内容我看到了。您这边有想了解的店铺商品或购物问题吗？',sourceIds:[]};

test('a mistaken off-topic model response is corrected against the identified native product before delivery',async t=>{
  const f=fixture(t),calls=[];
  const result=await makePreview({...f,question:'秋冬加厚？你们是加绒还是厚度？',fetchImpl:async(_url,options)=>{
    const input=JSON.parse(options.body);calls.push(input);
    return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(calls.length===1?unrelated:correct)}}]});
  }});
  assert.equal(calls.length,2);assert.equal(result.action,'answer');assert.equal(result.reply,correct.reply);
  const context=JSON.parse(calls[0].messages[1].content);
  assert.equal(context.currentProduct.nativeProductId,f.officialProduct.nativeProductId);assert.equal(context.currentProduct.identityVerified,true);assert.equal(context.questionIntent.productQuestion,true);
  assert.match(calls[1].messages.at(-1).content,/validationCorrection/);assert.deepEqual(result.sources.map(source=>source.id),['official-jeans']);
});

test('repeated requests for a known product link get one correction instead of reaching the buyer',async t=>{
  const f=fixture(t);let count=0;
  const wrong={...unrelated,conversationIntent:'shopping',knowledgeCoverage:'needs-buyer-info',reply:'您想了解哪一款？请发一下商品卡片或款号。'};
  const result=await makePreview({...f,question:'这款版型正吗',fetchImpl:async()=>Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(++count===1?wrong:{...correct,reply:'这款商品参数标注为宽松版型。'})}}]})});
  assert.equal(count,2);assert.equal(result.action,'answer');assert.doesNotMatch(result.reply,/哪一款|发一下/);
});

test('two unrelated replies cannot be sent just because the model selected general clarification',async t=>{
  const f=fixture(t);let count=0;
  const result=await makePreview({...f,question:'加绒还是加厚？',fetchImpl:async()=>{count++;return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(unrelated)}}]});}});
  assert.equal(count,2);assert.equal(result.action,'handoff');assert.doesNotMatch(result.reply,/购物问题吗|这段内容/);assert.match(result.reason,/拦截无关回复/);
});

test('acknowledging that a known link need not be resent is not mistaken for another link request',async t=>{
  const f=fixture(t);
  for(const acknowledgement of ['不用您再提供商品链接了','无需您再发送商品卡片','我不会再问您想问哪款了']){
    let count=0;const reply=acknowledgement+'，这款官方参数标注为宽松版型。';
    const result=await makePreview({...f,question:'这款版型正吗',fetchImpl:async()=>{count++;return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify({...correct,reply})}}]});}});
    assert.equal(count,1,acknowledgement);assert.equal(result.action,'answer',acknowledgement);assert.equal(result.reply,reply);
  }
});

test('live activity pricing is explicitly separated from ordinary product information in model context',async t=>{
  const f=fixture(t);let context,instruction;
  const result=await makePreview({...f,question:'直播多少价格？',fetchImpl:async(_url,options)=>{
    const input=JSON.parse(options.body);context=JSON.parse(input.messages[1].content);instruction=input.messages[0].content;
    return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify({action:'handoff',answerScope:'general',knowledgeCoverage:'missing',reply:'直播活动价格需要核实。',sourceIds:[]})}}]});
  }});
  assert.equal(context.questionIntent.asksLivePrice,true);assert.equal(context.currentProduct.nativeProductId,f.officialProduct.nativeProductId);assert.match(instruction,/普通商品页\/SKU价格不证明直播间专享价/);assert.equal(result.action,'handoff');assert.doesNotMatch(result.reply,/\d+元/);
});
