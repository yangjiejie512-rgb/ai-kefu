import test from 'node:test';
import assert from 'node:assert/strict';
import {openStore,now} from '../server/store.mjs';
import {makePreview} from '../server/assistant.mjs';
import {fixedCandidates} from '../server/fixed-replies.mjs';
import {requiredHandoffCategory,immediateHandoffCategory} from '../shared/reception-policy.mjs';

function fixture(t){const db=openStore(':memory:',false);t.after(()=>db.close());return db;}
function preset(db,id,keywords,reply,mode='exact'){db.prepare('INSERT INTO fixed_replies VALUES (?,?,?,?,?,?,?)').run(id,JSON.stringify(keywords),reply,mode,1,now(),now());}
function response(content){return new Response(JSON.stringify({choices:[{message:{content:JSON.stringify(content)},finish_reason:'stop'}],usage:{prompt_tokens:100,completion_tokens:20}}));}

test('all 72 usual rules enter semantic selection and the selected saved reply is returned verbatim',async t=>{
  const db=fixture(t);for(let i=0;i<72;i++)preset(db,'rule-'+i,['场景'+i],i===71?'亲亲，咱家有赠送运费险。':'第'+i+'条专用话术');
  let input;
  const reply=await makePreview({db,question:'你们送不送运费保险呀',apiKey:'test',fetchImpl:async(_url,options)=>{
    input=JSON.parse(JSON.parse(options.body).messages[1].content);
    return response({action:'answer',fixedReplyId:'rule-71',reply:'模型改写不会采用',sourceIds:[]});
  }});
  assert.equal(input.fixedReplies.length,72);assert.equal(reply.fixedReplyId,'rule-71');assert.equal(reply.reply,'亲亲，咱家有赠送运费险。');
  assert.equal(fixedCandidates(db,'运费保险').length,72);
});

test('after-sales answers try approved fixed text before a generic after-sales handoff',async t=>{
  const db=fixture(t);preset(db,'return-policy',['退换政策'],'未穿洗且吊牌完整、不影响二次销售，支持七天无理由退换。');
  const exact=await makePreview({db,question:'退换政策',fetchImpl:()=>assert.fail('exact approved match needs no model')});
  assert.equal(exact.mode,'fixed');assert.equal(exact.action,'answer');
  const semantic=await makePreview({db,question:'有七天无理由退换货吗',apiKey:'test',fetchImpl:async()=>response({action:'answer',handoffCategory:'after-sales',fixedReplyId:'return-policy',reply:'',sourceIds:[]})});
  assert.equal(semantic.action,'answer');assert.equal(semantic.fixedReplyId,'return-policy');assert.equal(semantic.reply,exact.reply);
});

test('a return policy without an applicable fixed reply still waits for a person',async t=>{
  const db=fixture(t);preset(db,'late-return',['超过七天退货'],'您签收已经超过七天，请拍吊牌图核实。');
  const reply=await makePreview({db,question:'有七天无理由退换货吗',apiKey:'test',fetchImpl:async()=>response({action:'handoff',fixedReplyId:null,reply:'专项话术不适用',sourceIds:[]})});
  assert.equal(reply.action,'handoff');assert.equal(reply.handoffCategory,'after-sales');assert.equal(reply.handoffBlocking,true);assert.match(reply.reply,/稍等/);assert.doesNotMatch(reply.reply,/已经超过七天/);
});

test('after-sales exact matches are checked against buyer history before sending',async t=>{
  const db=fixture(t);preset(db,'generic-return',['还能退吗'],'您还未穿洗，可以按政策申请。');preset(db,'washed',['穿洗后退货'],'已经穿洗过，需要人工核实。');
  const history=[{role:'buyer',body:'我洗过了'},{role:'assistant',body:'请问还有什么需求？',meta:{action:'clarify'}}];let called=false;
  const reply=await makePreview({db,question:'还能退吗',history,apiKey:'test',fetchImpl:async(_url,options)=>{called=true;const input=JSON.parse(JSON.parse(options.body).messages[1].content);assert.equal(input.history[0].content,'我洗过了');return response({action:'answer',fixedReplyId:'washed',reply:'',sourceIds:[]});}});
  assert.equal(called,true);assert.equal(reply.fixedReplyId,'washed');assert.doesNotMatch(reply.reply,/还未穿洗/);
});

test('hard invoice, explicit human and order execution requests cannot be answered by fixed text',async t=>{
  const db=fixture(t);const questions=['可以开发票吗','我要人工客服','把M改成L','帮我退款','帮我通知快递员把包裹放楼下'];
  preset(db,'must-not-send',questions,'不应自动发送的固定话术');
  for(const question of questions){const result=await makePreview({db,question,apiKey:'test',fetchImpl:()=>assert.fail('hard requests must not call AI')});assert.equal(result.action,'handoff',question);assert.equal(result.handoffBlocking,true,question);assert.notEqual(result.reply,'不应自动发送的固定话术');}
});

test('unresolved product does not block a shop-wide fixed answer, but missing matches still hand off',async t=>{
  const db=fixture(t);preset(db,'shipping',['运费险'],'亲亲，咱家有赠送运费险。');
  const input={db,question:'这串款号找不到，我想问运费保险送不送',productMatch:{status:'unmatched'},apiKey:'test'};
  const reply=await makePreview({...input,fetchImpl:async()=>response({action:'answer',fixedReplyId:'shipping',reply:'',sourceIds:[]})});assert.equal(reply.fixedReplyId,'shipping');
  const missing=await makePreview({...input,fetchImpl:async()=>response({action:'handoff',reply:'没有匹配',sourceIds:[]})});assert.equal(missing.action,'handoff');
});

test('quoted history enters semantic context and completed old policy topics do not taint new questions',async t=>{
  const db=fixture(t);preset(db,'shipping',['运费险'],'店主固定原文');
  const history=[{role:'buyer',body:'退货政策'},{role:'assistant',body:'已回答政策',meta:JSON.stringify({action:'answer',fixedReplyId:'policy'})},{role:'buyer',body:'这个呢',meta:JSON.stringify({reference:{text:'有赠送运费险吗'},productCard:{id:'10001'}})}];
  assert.equal(requiredHandoffCategory('你能做啥',history.slice(0,2)),null);
  assert.equal(immediateHandoffCategory('有七天无理由吗'),null);
  assert.equal(immediateHandoffCategory('地址',[{role:'buyer',body:'请帮我改'},{role:'assistant',body:'改什么？',meta:{action:'clarify'}}]),'after-sales');
  await makePreview({db,question:'你家送不送那个保险',history,apiKey:'test',fetchImpl:async(_url,options)=>{const input=JSON.parse(JSON.parse(options.body).messages[1].content);assert.equal(input.history[2].quotedMessage,'有赠送运费险吗');assert.equal(input.history[2].productCardId,'10001');return response({action:'answer',fixedReplyId:'shipping',reply:'',sourceIds:[]});}});
});
