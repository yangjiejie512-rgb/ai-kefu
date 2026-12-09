import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.mjs';
import { openStore, readSettings, now } from '../server/store.mjs';
import { makePreview } from '../server/assistant.mjs';
import { MODEL_CATALOG, NON_CHAT_MODELS, modelRequestOptions } from '../shared/model-catalog.mjs';

function database(t) {
  const db=openStore(':memory:');t.after(()=>db.close());
  db.prepare('INSERT INTO knowledge VALUES (?,?,?,?,?,?,?,?)').run('sizing',null,'测试衣长','测试款衣长 60 厘米。','尺码版型','approved',now(),now());
  return db;
}
const answer={action:'answer',reply:'测试款衣长 60 厘米。',reason:'依据测试资料。',sourceIds:['sizing']};
function setModel(db,model,extra={}){db.prepare('UPDATE settings SET value=? WHERE id=1').run(JSON.stringify({...readSettings(db),model,...extra}));}
function sse(content=answer,{finish='stop',done=true,error=false}={}) {
  const text=JSON.stringify(content),split=Math.floor(text.length/2);
  const chunks=[
    {choices:[{index:0,delta:{reasoning_content:'private-internal-reasoning'},finish_reason:null}]},
    {choices:[{index:0,delta:{content:text.slice(0,split)}}]},
    {choices:[{index:0,delta:{content:text.slice(split)}}]},
    {choices:[{index:0,delta:{},finish_reason:finish}]},
    {choices:[],usage:{prompt_tokens:100,completion_tokens:150,completion_tokens_details:{reasoning_tokens:80}}},
    ...(error?[{error:{message:'sensitive provider detail must not leak'}}]:[]),
  ];
  const bytes=new TextEncoder().encode(': heartbeat\r\n\r\n'+chunks.map(c=>'data: '+JSON.stringify(c)+'\r\n\r\n').join('')+(done?'data: [DONE]\r\n\r\n':''));
  // Tiny byte chunks deliberately split UTF-8 characters, JSON and SSE boundaries.
  let index=0;
  return new Response(new ReadableStream({pull(controller){if(index>=bytes.length)return controller.close();controller.enqueue(bytes.slice(index,index+7));index+=7;}}),{headers:{'Content-Type':'text/event-stream'}});
}
async function fixture(t,options={}) {
  const app=createApp({dbPath:':memory:',apiKey:'',...options});
  let closed=false;const close=async()=>{if(!closed){closed=true;await app.close();}};t.after(close);
  app.server.listen(0,'127.0.0.1');await once(app.server,'listening');
  const base=`http://127.0.0.1:${app.server.address().port}`;
  const request=async(path,body)=>{const r=await fetch(base+path,{method:body?'PATCH':'GET',headers:{'X-Local-Token':app.token,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});return {status:r.status,data:await r.json()};};
  return {app,close,request};
}

test('all listed chat models route to the selected ID with compatible thinking and output controls',async t=>{
  const db=database(t);
  for(const info of MODEL_CATALOG.filter(info=>info.provider==='qwen')){
    setModel(db,info.id,{enableThinking:true,thinkingBudget:512,reasoningEffort:'medium'});let sent,calls=0;
    const result=await makePreview({db,question:'衣长',apiKey:'fake',fetchImpl:async(_url,options)=>{
      calls++;sent=JSON.parse(options.body);
      return sent.stream?sse():new Response(JSON.stringify({choices:[{message:{content:JSON.stringify(answer)},finish_reason:'stop'}]}));
    }});
    assert.equal(calls,1,info.id);assert.equal(sent.model,info.id);assert.equal(result.model,info.id);assert.equal(result.thinkingEnabled,true);
    if(info.thinking==='required')assert.equal('enable_thinking'in sent,false);
    if(info.thinkingControl==='effort'){assert.equal(sent.reasoning_effort,'medium');assert.equal('thinking_budget'in sent,false);assert.deepEqual(sent.modalities,['text']);}
    else {assert.equal(sent.thinking_budget,512);assert.equal('reasoning_effort'in sent,false);}
    if(info.stream){assert.equal(sent.stream_options.include_usage,true);assert.deepEqual(result.usage,{input:100,output:150,reasoning:80});}
    assert.equal(result.reply,answer.reply);assert.equal(JSON.stringify(result).includes('private-internal'),false);
  }
});

test('thinking-only models cannot accidentally request fast mode; Omni uses none to disable thinking',()=>{
  for(const model of ['qwen3.7-max-preview','qwen3.7-max-2026-05-17','qwen3.8-2.4t-a95b']){
    const {params,thinking}=modelRequestOptions({model,enableThinking:false});
    assert.equal(thinking,true);assert.equal('enable_thinking'in params,false);assert.equal(params.thinking_budget,1024);
  }
  const {params,thinking}=modelRequestOptions({model:'qwen3.8-omni-flash',enableThinking:false});
  assert.equal(thinking,false);assert.equal(params.reasoning_effort,'none');assert.equal('thinking_budget'in params,false);
});

test('switching models restores independent profiles and survives service recreation',async t=>{
  const directory=mkdtempSync(join(tmpdir(),'zhiyu-model-profiles-'));
  const dbPath=join(directory,'store.sqlite');const first=await fixture(t,{dbPath});
  const update=async body=>{const r=await first.request('/api/settings',body);assert.equal(r.status,200);return r.data.settings;};
  await update({enableThinking:false,thinkingBudget:512});
  let s=await update({model:'qwen3.7-max'});assert.equal(s.enableThinking,true);assert.equal(s.thinkingBudget,1024);
  await update({thinkingBudget:2048});
  await update({model:'qwen3.8-omni-flash',reasoningEffort:'medium'});
  s=await update({model:'qwen3.7-flash'});assert.equal(s.enableThinking,false);assert.equal(s.thinkingBudget,512);
  s=await update({model:'qwen3.7-max'});assert.equal(s.enableThinking,true);assert.equal(s.thinkingBudget,2048);
  await first.close();
  const second=await fixture(t,{dbPath});
  t.after(()=>rmSync(directory,{recursive:true,force:true}));
  s=(await second.request('/api/bootstrap')).data.settings;assert.equal(s.model,'qwen3.7-max');assert.equal(s.thinkingBudget,2048);
  s=(await second.request('/api/settings',{model:'qwen3.8-omni-flash'})).data.settings;assert.equal(s.reasoningEffort,'medium');assert.equal(s.enableThinking,true);
});

test('unsupported types and invalid thinking changes are rejected atomically',async t=>{
  const {app,request}=await fixture(t);const before=readSettings(app.db);
  for(const body of [
    ...NON_CHAT_MODELS.map(m=>({model:m.id})),{model:'qwen3.8-plus'},
    {model:'qwen3.7-max-preview',enableThinking:false},{model:'qwen3.8-2.4t-a95b',enableThinking:false},
    {model:'qwen3.8-omni-flash',reasoningEffort:'unlimited'},
  ]){assert.equal((await request('/api/settings',body)).status,400);assert.deepEqual(readSettings(app.db),before);}
  const state=(await request('/api/bootstrap')).data;assert.equal(state.provider.modelProfilesSupported,true);
  assert.equal(state.provider.modelCatalog.filter(info=>info.provider==='qwen').length,17);
  assert.equal(state.provider.modelCatalog.length,MODEL_CATALOG.length);
});

test('stream interruptions, provider errors, filtered and truncated replies are blocked',async t=>{
  const db=database(t);setModel(db,'qwen3.8-27b');
  for(const options of [{done:false},{finish:null},{error:true},{finish:'length'},{finish:'content_filter'}]){
    await assert.rejects(makePreview({db,question:'衣长',apiKey:'fake',fetchImpl:async()=>sse(answer,options)}),err=>{
      assert.equal(err.status,502);assert.equal(err.message.includes('sensitive'),false);return true;
    });
  }
});

test('streaming semantic selection returns the fixed original, never the model rewrite',async t=>{
  const db=database(t);setModel(db,'qwen3.8-omni-flash');
  db.prepare('INSERT INTO fixed_replies VALUES (?,?,?,?,?,?,?)').run('fixed',JSON.stringify(['运费险']),'店主原文：有运费险。','inquiry',1,now(),now());
  const result=await makePreview({db,question:'送运费保险吗',apiKey:'fake',fetchImpl:async()=>sse({action:'answer',fixedReplyId:'fixed',reply:'错误的改写',sourceIds:[]})});
  assert.equal(result.reply,'店主原文：有运费险。');assert.equal(result.mode,'fixed-ai');
  const direct=await makePreview({db,question:'运费险',apiKey:'fake',fetchImpl:()=>assert.fail('must bypass model')});
  assert.equal(direct.mode,'fixed');assert.equal(direct.usage,null);
});

test('account errors do not silently switch to another model or create extra calls',async t=>{
  const db=database(t);setModel(db,'qwen4-max');let calls=0;
  await assert.rejects(makePreview({db,question:'衣长',apiKey:'fake',fetchImpl:async()=>{calls++;return new Response('{}',{status:403});}}),/权限/);
  assert.equal(calls,1);assert.equal(readSettings(db).model,'qwen4-max');
});
