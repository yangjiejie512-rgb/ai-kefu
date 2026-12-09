import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {openStore} from '../server/store.mjs';
import {createCodeRepairProposer} from '../server/code-repair-model.mjs';

const path='shared/product-shopping-intent.mjs',content="export const syntheticCodeRepair=()=> 'before';\n",sha256=createHash('sha256').update(content).digest('hex');
const file={path,sha256,content};
const proposal=()=>({summary:'修正合成函数返回值；验证由后续隔离测试完成。',files:[{path,baseSha256:sha256,edits:[{old:"'before'",new:"'after'"}]}],regressionTest:{name:'合成故障回归',content:"import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport {syntheticCodeRepair} from '../shared/product-shopping-intent.mjs';\ntest('specific regression',()=>assert.equal(syntheticCodeRepair(),'after'));\n"}});
const input=()=>({description:'合成业务函数返回了错误的 before 值，请修复其实际行为。',expected:'函数应返回 after，原故障应有独立断言回归。',files:[{...file}]});
function fixture(t){const db=openStore(':memory:',false);t.after(()=>db.close());const model=(provider='qwen',id='qwen3.7-flash')=>db.prepare('UPDATE settings SET value=? WHERE id=1').run(JSON.stringify({provider,model:id,enableThinking:false}));model();return {db,model};}
const json=(value=proposal(),finish='stop')=>new Response(JSON.stringify({choices:[{message:{content:typeof value==='string'?value:JSON.stringify(value),reasoning_content:'PRIVATE-REASONING'},finish_reason:finish}]}),{headers:{'Content-Type':'application/json'}});
function sse({value=proposal(),done=true,finish='stop'}={}){
  const answer=JSON.stringify(value),events=[{choices:[{index:0,delta:{reasoning_content:'PRIVATE-REASONING'}}]},{choices:[{index:0,delta:{content:answer.slice(0,19)}}]},{choices:[{index:0,delta:{content:answer.slice(19)},finish_reason:finish}]}];
  const bytes=new TextEncoder().encode(events.map(row=>'data: '+JSON.stringify(row)+'\n\n').join('')+(done?'data: [DONE]\n\n':''));let offset=0;
  return new Response(new ReadableStream({pull(controller){if(offset>=bytes.length)return controller.close();controller.enqueue(bytes.slice(offset,offset+13));offset+=13;}}));
}

test('code repair proposes through the current provider with bounded tokens, only selected source and no customer/training writes',async t=>{
  const {db,model}=fixture(t),calls=[],keys=[];
  const propose=createCodeRepairProposer({db,getKey:provider=>{keys.push(provider);return 'PRIVATE-KEY-'+provider;},fetchImpl:async(url,options)=>{const body=JSON.parse(options.body);calls.push({url,options,body});return body.stream?sse():json();}});
  const providers=[['qwen','qwen3.7-flash','https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions'],['kimi','kimi-k3.1-pro','https://api.moonshot.cn/v1/chat/completions'],['doubao','doubao-seed-2-1-lite-260915','https://ark.cn-beijing.volces.com/api/v3/chat/completions'],['doubao','ep-20261130-synthetic','https://ark.cn-beijing.volces.com/api/v3/chat/completions']];
  for(const [provider,id,url]of providers){model(provider,id);const value=await propose({...input(),hiddenCustomerData:'DO-NOT-TRANSMIT',apiKey:'DO-NOT-TRANSMIT'}),call=calls.at(-1);assert.deepEqual(value,proposal());assert.equal(call.url,url);assert.equal(call.body.model,id);assert.equal(call.options.method,'POST');assert.equal(call.options.redirect,'error');assert.equal(call.options.headers.Authorization,'Bearer PRIVATE-KEY-'+provider);assert.ok((call.body.max_tokens||call.body.max_completion_tokens)<=40000);assert.ok((call.body.max_tokens||call.body.max_completion_tokens)>=8192);assert.deepEqual(JSON.parse(call.body.messages[1].content).files,[file]);assert.match(call.body.messages[0].content,/不执行任何操作/);assert.doesNotMatch(JSON.stringify(call.body),/PRIVATE-KEY|DO-NOT-TRANSMIT/);assert.doesNotMatch(JSON.stringify(value),/PRIVATE-REASONING/);}
  assert.deepEqual(keys,providers.map(row=>row[0]));assert.equal(db.prepare('SELECT COUNT(*) n FROM messages').get().n,0);
});

test('model input rejects unselected/config paths, incorrect hashes and oversized source before any paid request',async t=>{
  const {db}=fixture(t);let calls=0;const propose=createCodeRepairProposer({db,getKey:()=> 'synthetic-secret',fetchImpl:async()=>{calls++;return json();}});
  for(const files of [[{...file,path:'package.json'}],[{...file,path:'server/code-repair-model.mjs'}],[{...file,path:'../server/assistant.mjs'}],[{...file,sha256:'0'.repeat(64)}],[file,file]])await assert.rejects(propose({...input(),files}),error=>error.status===400||error.status===409);
  const large='a'.repeat(120001);await assert.rejects(propose({...input(),files:[{...file,content:large,sha256:createHash('sha256').update(large).digest('hex')}]}),error=>error.code==='CODE_REPAIR_INPUT_TOO_LARGE');assert.equal(calls,0);
});

test('invalid model, missing key and pre-cancelled jobs fail before model I/O',async t=>{
  const {db,model}=fixture(t);let calls=0;const propose=createCodeRepairProposer({db,getKey:()=>'',fetchImpl:async()=>{calls++;return json();}});
  await assert.rejects(propose(input()),error=>error.code==='CODE_REPAIR_MODEL_AUTH');model('qwen','https://untrusted.invalid/model');await assert.rejects(propose(input()),error=>error.code==='CODE_REPAIR_MODEL_CONFIG');const abort=new AbortController();abort.abort();await assert.rejects(propose({...input(),signal:abort.signal}),error=>error.code==='CODE_REPAIR_MODEL_CANCELLED');assert.equal(calls,0);
});

test('strict model JSON rejects commands, alternate target files, bad base revisions and ambiguous or overlapping replacements',async t=>{
  const {db}=fixture(t);let answer=proposal();const propose=createCodeRepairProposer({db,getKey:()=> 'synthetic-secret',fetchImpl:async()=>json(answer)});
  const cases=[value=>({...value,commands:['echo unsafe']}),value=>({...value,files:[{...value.files[0],path:'server/app.mjs'}]}),value=>({...value,files:[{...value.files[0],baseSha256:'0'.repeat(64)}]}),value=>({...value,files:[{...value.files[0],edits:[{old:'missing literal',new:'changed'}]}]}),value=>({...value,files:[{...value.files[0],edits:[{old:"'before'",new:"'after'"},{old:'before',new:'after'}]}]}),value=>({...value,files:[]})];
  for(const change of cases){answer=change(proposal());await assert.rejects(propose(input()),error=>error.code.startsWith('CODE_REPAIR_MODEL_'));}
  answer='```json\n'+JSON.stringify(proposal())+'\n```';await assert.rejects(propose(input()),error=>error.code==='CODE_REPAIR_MODEL_INVALID');
});

test('regression proposals cannot overwrite existing tests, access commands/environment/network or skip their assertions',async t=>{
  const {db}=fixture(t);let answer=proposal();const propose=createCodeRepairProposer({db,getKey:()=> 'synthetic-secret',fetchImpl:async()=>json(answer)});
  for(const extra of ["import {exec} from 'node:child_process';",'process.env.SECRET;',"await fetch('https://untrusted.invalid');","import '../tests/existing.test.mjs';",'test.skip("skip",()=>{});',"await import('node:fs');"]){answer=proposal();answer.regressionTest.content+=extra;await assert.rejects(propose(input()),error=>error.code==='CODE_REPAIR_MODEL_INVALID');}
  answer=proposal();answer.regressionTest.path='tests/existing.test.mjs';await assert.rejects(propose(input()),error=>error.code==='CODE_REPAIR_MODEL_INVALID');
});

test('incomplete/truncated/oversized model responses do not produce accepted patches',async t=>{
  const {db,model}=fixture(t);let response;const propose=createCodeRepairProposer({db,getKey:()=> 'synthetic-secret',fetchImpl:async()=>response});
  response=json(proposal(),'length');await assert.rejects(propose(input()),error=>error.code==='CODE_REPAIR_MODEL_INVALID');
  response=new Response(' '.repeat(256*1024+1));await assert.rejects(propose(input()),error=>error.code==='CODE_REPAIR_MODEL_TOO_LARGE');
  model('kimi','kimi-k3.1-pro');response=sse({done:false});await assert.rejects(propose(input()),error=>error.code==='CODE_REPAIR_MODEL_INVALID');response=sse({finish:'length'});await assert.rejects(propose(input()),error=>error.code==='CODE_REPAIR_MODEL_INVALID');
});

test('provider failures and accidental credential echoes expose only safe errors and are not automatically retried',async t=>{
  const {db}=fixture(t);let calls=0;const secret='PRIVATE-KEY-DO-NOT-RETURN';let response=new Response('provider stack '+secret,{status:403});
  const propose=createCodeRepairProposer({db,getKey:()=>secret,fetchImpl:async()=>{calls++;if(response instanceof Error)throw response;return response;}});
  await assert.rejects(propose(input()),error=>error.code==='CODE_REPAIR_MODEL_AUTH'&&!error.message.includes(secret));assert.equal(calls,1);
  response=new Error(secret);await assert.rejects(propose(input()),error=>error.code==='CODE_REPAIR_MODEL_UNAVAILABLE'&&!error.message.includes(secret));assert.equal(calls,2);
  response=json({...proposal(),summary:secret});await assert.rejects(propose(input()),error=>error.code==='CODE_REPAIR_MODEL_INVALID'&&!error.message.includes(secret));assert.equal(calls,3);
});

test('repair descriptions redact accidentally pasted credentials, while source containing the active key is rejected without changing its hash',async t=>{
  const {db}=fixture(t),secret='ACTIVE-KEY-PRIVATE-DO-NOT-SEND';let calls=0,body;
  const propose=createCodeRepairProposer({db,getKey:()=>secret,fetchImpl:async(_url,options)=>{calls++;body=JSON.parse(options.body);return json();}});
  const description=input().description+' 当前调用错误 '+secret+'，其他配置 api_key: sk-abcdefghijklmnopqrstuvwx，密码: synthetic-private-password。';
  const expected=input().expected+' 不得泄露 '+secret+'。';
  await propose({...input(),description,expected});assert.equal(calls,1);assert.doesNotMatch(JSON.stringify(body),/ACTIVE-KEY-PRIVATE|sk-abcdefghijklmnopqrstuvwx|synthetic-private-password/);const sent=JSON.parse(body.messages[1].content);assert.match(sent.description,/已隐藏/);assert.deepEqual(sent.files,[file]);
  const contentWithKey=file.content+'// '+secret+'\n',sensitive={...file,content:contentWithKey,sha256:createHash('sha256').update(contentWithKey).digest('hex')};
  await assert.rejects(propose({...input(),files:[sensitive]}),error=>error.code==='CODE_REPAIR_SOURCE_SENSITIVE'&&!error.message.includes(secret));assert.equal(calls,1);assert.equal(sensitive.content,contentWithKey);assert.equal(sensitive.sha256,createHash('sha256').update(contentWithKey).digest('hex'));
});
