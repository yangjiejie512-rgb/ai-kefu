import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createApp } from '../server/app.mjs';
import { openStore, readSettings, now } from '../server/store.mjs';
import { makePreview } from '../server/assistant.mjs';

function database(t,{approved=false}={}) {
  const db=openStore(':memory:');t.after(()=>db.close());
  if(approved)db.prepare('INSERT INTO knowledge VALUES (?,?,?,?,?,?,?,?)').run('sizing',null,'测试衣长','测试款衣长 60 厘米。','尺码版型','approved',now(),now());
  return db;
}
function settings(db,value){db.prepare('UPDATE settings SET value=? WHERE id=1').run(JSON.stringify({...readSettings(db),...value}));}
function preset(db,{id='shipping',keywords=['运费险'],reply='店主原文：有赠送运费险。',enabled=1}={}){
  db.prepare('INSERT INTO fixed_replies VALUES (?,?,?,?,?,?,?)').run(id,JSON.stringify(keywords),reply,'inquiry',enabled,now(),now());return reply;
}
function modelResponse(content,extra={}) {return new Response(JSON.stringify({choices:[{message:{content:JSON.stringify(content),reasoning_content:'private-provider-reasoning-never-persist'},finish_reason:'stop',...extra}],usage:{prompt_tokens:200,completion_tokens:320,completion_tokens_details:{reasoning_tokens:250}}}));}
const generated={action:'answer',reply:'测试款衣长 60 厘米。',reason:'依据测试资料。',sourceIds:['sizing']};

test('thinking and fast modes send correct parameters and count reasoning within output',async t=>{
  const db=database(t,{approved:true});let sent;
  const call=()=>makePreview({db,question:'衣长',apiKey:'fake',fetchImpl:async(_url,options)=>{sent=JSON.parse(options.body);return modelResponse(generated);}});
  settings(db,{enableThinking:true,thinkingBudget:512});
  const result=await call();
  assert.equal(sent.enable_thinking,true);assert.equal(sent.thinking_budget,512);assert.equal(sent.max_completion_tokens,1212);
  assert.deepEqual(sent.response_format,{type:'json_object'});
  assert.deepEqual(result.usage,{input:200,output:320,reasoning:250});
  assert.equal(result.thinkingEnabled,true);assert.equal(JSON.stringify(result).includes('private-provider-reasoning'),false);
  settings(db,{enableThinking:false});const fast=await call();
  assert.equal(sent.enable_thinking,false);assert.equal('thinking_budget'in sent,false);assert.equal(sent.max_completion_tokens,700);assert.equal(fast.thinkingEnabled,false);
  settings(db,{model:'qwen-plus',enableThinking:true});await call();
  assert.equal('response_format'in sent,false);assert.equal(sent.max_tokens,700);assert.equal(sent.thinking_budget,512);
});

test('direct fixed matches bypass all model calls even with thinking and semantic matching enabled',async t=>{
  const db=database(t);const reply=preset(db);
  const result=await makePreview({db,question:'有运费险吗？',apiKey:'fake',fetchImpl:()=>assert.fail('direct match must not call model')});
  assert.equal(result.reply,reply);assert.equal(result.mode,'fixed');assert.equal(result.usage,null);
});

test('semantic selection returns saved text verbatim and ignores any model rewrite',async t=>{
  const db=database(t);const reply=preset(db);preset(db,{id:'disabled',enabled:0});let context;
  const result=await makePreview({db,question:'你们送不送运费保险呀',apiKey:'fake',fetchImpl:async(_url,options)=>{
    context=JSON.parse(JSON.parse(options.body).messages[1].content);
    return modelResponse({action:'answer',fixedReplyId:'shipping',reply:'模型擅自改写的内容',sourceIds:[]});
  }});
  assert.equal(result.mode,'fixed-ai');assert.equal(result.reply,reply);assert.equal(result.fixedReplyId,'shipping');assert.equal(result.thinkingEnabled,true);
  assert.equal(result.usage.reasoning,250);assert.deepEqual(context.fixedReplies.map(r=>r.id),['shipping']);
  assert.equal(context.knowledge.length,0);assert.equal(JSON.stringify(result).includes('擅自改写'),false);
});

test('semantic response cannot select an unknown or disabled rule',async t=>{
  const db=database(t);preset(db);preset(db,{id:'disabled',enabled:0});
  for(const fixedReplyId of ['unknown','disabled',{bad:true}])await assert.rejects(makePreview({db,question:'你们送运费保险不',apiKey:'fake',fetchImpl:async()=>modelResponse({action:'answer',fixedReplyId,reply:'',sourceIds:[]})}),/无效的固定回答/);
});

test('semantic non-match without knowledge hands off with a safe fixed notice',async t=>{
  const db=database(t);preset(db);
  const result=await makePreview({db,question:'发货用哪家快递',apiKey:'fake',fetchImpl:async()=>modelResponse({action:'handoff',fixedReplyId:null,reply:'不应采纳的未审核店铺说法',sourceIds:[]})});
  assert.equal(result.action,'handoff');assert.equal(result.reply.includes('不应采纳'),false);assert.equal(result.usage.output,320);
});

test('manual requests still win and semantic matching can be disabled',async t=>{
  const db=database(t);preset(db);
  const fetchImpl=()=>assert.fail('must not call model');
  assert.equal((await makePreview({db,question:'找人工问一下运费险',apiKey:'fake',fetchImpl})).action,'handoff');
  settings(db,{semanticFixedReplies:false});
  const result=await makePreview({db,question:'运费保险你家送不送',apiKey:'fake',fetchImpl:async(_url,options)=>{
    assert.deepEqual(JSON.parse(JSON.parse(options.body).messages[1].content).fixedReplies,[]);
    return modelResponse({action:'handoff',reply:'此项具体政策需要核实。',sourceIds:[]});
  }});
  assert.equal(result.action,'handoff');
});

test('truncated completion is rejected even if its content parses as JSON',async t=>{
  const db=database(t,{approved:true});
  await assert.rejects(makePreview({db,question:'衣长',apiKey:'fake',fetchImpl:async()=>modelResponse(generated,{finish_reason:'length'})}),/长度上限/);
});

test('reply settings are validated atomically and exposed in bootstrap',async t=>{
  const app=createApp({dbPath:':memory:',apiKey:''});t.after(()=>app.close());app.server.listen(0,'127.0.0.1');await once(app.server,'listening');
  const base=`http://127.0.0.1:${app.server.address().port}`;
  async function update(body){return fetch(base+'/api/settings',{method:'PATCH',headers:{'X-Local-Token':app.token,'Content-Type':'application/json'},body:JSON.stringify(body)});}
  assert.equal((await update({enableThinking:false,thinkingBudget:2048,semanticFixedReplies:false})).status,200);
  const before=readSettings(app.db);
  for(const body of [{enableThinking:'yes'},{thinkingBudget:999999,model:'qwen4-max'},{semanticFixedReplies:1}])assert.equal((await update(body)).status,400);
  assert.deepEqual(readSettings(app.db),before);
  const state=await (await fetch(base+'/api/bootstrap',{headers:{'X-Local-Token':app.token}})).json();
  assert.equal(state.settings.thinkingBudget,2048);assert.equal(state.provider.thinkingSupported,true);
});
