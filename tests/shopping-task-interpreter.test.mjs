import test from 'node:test';
import assert from 'node:assert/strict';
import {openStore} from '../server/store.mjs';
import {createShoppingTaskInterpreter} from '../server/shopping-task-interpreter.mjs';

const secret='synthetic-shopping-task-key-DO-NOT-LEAK',accountId='task-shop';
const result=(patch={})=>({task:'shopping-recommendation',categoryKey:'pants',preferences:{season:'winter',warmth:'high',climate:'very-cold'},confidence:'high',reason:'replace-personal-old-garment',...patch});
const json=(answer=result(),finish='stop',usage)=>new Response(JSON.stringify({choices:[{message:{content:typeof answer==='string'?answer:JSON.stringify(answer),reasoning_content:'PRIVATE-REASONING'},finish_reason:finish}],...(usage?{usage}:{})}));
function sse({answer=result(),finish='stop',done=true,usage}={}){
  const content=JSON.stringify(answer),events=[{choices:[{index:0,delta:{reasoning_content:'PRIVATE-REASONING'}}]},{choices:[{index:0,delta:{content:content.slice(0,19)}}]},{choices:[{index:0,delta:{content:content.slice(19)},finish_reason:finish}]},...(usage?[{choices:[],usage}]:[])];
  const bytes=new TextEncoder().encode(events.map(event=>'data: '+JSON.stringify(event)+'\n\n').join('')+(done?'data: [DONE]\n\n':''));let offset=0;
  return new Response(new ReadableStream({pull(controller){if(offset>=bytes.length)return controller.close();controller.enqueue(bytes.slice(offset,offset+11));offset+=11;}}));
}
function fixture(t){const db=openStore(':memory:',false);t.after(()=>db.close());const model=(provider='qwen',id='qwen3.7-flash')=>db.prepare('UPDATE settings SET value=? WHERE id=1').run(JSON.stringify({provider,model:id,enableThinking:true,thinkingBudget:2048,reasoningEffort:'xhigh'}));model();return {db,model};}
const question='我自己的裤子穿两年磨破了，冬天又冷，想推荐一条新的裤子。';
const buyer=(body,meta={})=>({role:'buyer',body,meta});

test('semantic shopping interpretation uses the current provider once, minimal thinking and bounded JSON without performing any business action',async t=>{
  const {db,model}=fixture(t),calls=[];const interpreter=createShoppingTaskInterpreter({db,getKey:()=>secret,fetchImpl:async(url,options)=>{const body=JSON.parse(options.body);calls.push({url,options,body});return body.stream?sse():json();}});
  for(const [provider,id,url]of [['qwen','qwen3.7-flash','https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions'],['qwen','qwen3.8-2.4t-a95b','https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions'],['kimi','kimi-k3.1-pro','https://api.moonshot.cn/v1/chat/completions'],['doubao','doubao-seed-2-1-lite-260915','https://ark.cn-beijing.volces.com/api/v3/chat/completions'],['doubao','ep-20261130-synthetic','https://ark.cn-beijing.volces.com/api/v3/chat/completions']]){
    model(provider,id);const output=await interpreter.classify({question,accountId}),call=calls.at(-1);assert.equal(call.url,url);assert.equal(call.body.model,id);assert.equal(call.options.redirect,'error');assert.equal(call.options.headers.Authorization,'Bearer '+secret);assert.equal(call.body.max_tokens||call.body.max_completion_tokens,1500);assert.equal(output.task,'shopping-recommendation');assert.equal(output.category,'裤子');assert.doesNotMatch(JSON.stringify(output),/PRIVATE-REASONING|DO-NOT-LEAK/);
    if(id==='qwen3.7-flash'){assert.equal(call.body.enable_thinking,false);assert.equal(call.body.thinking_budget,undefined);}
    if(id==='qwen3.8-2.4t-a95b')assert.equal(call.body.thinking_budget,512);
    if(provider==='kimi')assert.equal(call.body.reasoning_effort,'low');
    if(id==='doubao-seed-2-1-lite-260915')assert.deepEqual(call.body.thinking,{type:'disabled'});
    if(id.startsWith('ep-')){assert.equal(call.body.thinking,undefined);assert.equal(call.body.reasoning_effort,undefined);}
  }
  assert.equal(calls.length,5);assert.equal(db.prepare('SELECT COUNT(*) n FROM messages').get().n,0);assert.equal(db.prepare('SELECT COUNT(*) n FROM knowledge').get().n,0);
});

test('history sends only bounded current-topic buyer text and safe shopping preferences, never assistant product facts or raw identifiers',async t=>{
  const {db}=fixture(t);let sent;const interpreter=createShoppingTaskInterpreter({db,getKey:()=>secret,fetchImpl:async(_url,options)=>{sent=JSON.parse(JSON.parse(options.body).messages[1].content);return json();}});
  const history=[buyer('OLD-PRE-BOUNDARY'),{role:'human',body:'PRIVATE-HUMAN-FACT',meta:{}},...Array.from({length:30},(_,index)=>buyer('本轮购物背景'+index+' '+('描述'.repeat(900)))),{role:'assistant',body:'PRIVATE-OFFICIAL-PRODUCT-FACT price=123 stock=456 nativeId=789',meta:{mode:'product-recommendation',recommendation:{accountId,key:'pants',category:'裤子',preferences:{season:'winter',warmth:'high',apiKey:'PRIVATE-METADATA-KEY'},title:'PRIVATE-RECOMMENDATION-TITLE'},officialProduct:{title:'PRIVATE-TITLE',description:'PRIVATE-FACT'},sources:[{body:'PRIVATE-SOURCE'}]}}];
  const raw=question+' 电话13800000000，邮箱owner@example.invalid，订单号374000000000055123，链接https://private.invalid/?token=PRIVATE-LINK，当前密钥 '+secret+'，password: PRIVATE-PASTED-PASSWORD';
  await interpreter.classify({question:raw,history,accountId});assert.ok(sent.history.length<=20);assert.ok(JSON.stringify(sent).length<=28000);assert.doesNotMatch(JSON.stringify(sent),/PRIVATE-|374000000000055123|13800000000|owner@example|OLD-PRE-BOUNDARY|DO-NOT-LEAK/);
  assert.ok(sent.history.filter(row=>row.role==='buyer').every(row=>row.text.length<=1200));const assistant=sent.history.find(row=>row.role==='assistant');assert.deepEqual(assistant,{role:'assistant',kind:'shopping-recommendation',categoryKey:'pants',preferences:{season:'winter',warmth:'high'}});assert.match(sent.question,/已隐藏|长编号|手机号|邮箱|订单编号|链接/);
});

test('cross-shop metadata, product/order attachments and explicit topic boundaries remove older shopping context',async t=>{
  const {db}=fixture(t);let historySent;const interpreter=createShoppingTaskInterpreter({db,getKey:()=>secret,fetchImpl:async(_url,options)=>{historySent=JSON.parse(JSON.parse(options.body).messages[1].content).history;return json();}});
  for(const boundary of [{role:'assistant',body:'PRIVATE-FOREIGN',meta:{mode:'product-recommendation',recommendation:{accountId:'foreign',key:'coat',preferences:{region:'东北'}}}},buyer('PRIVATE-CARD',{msgType:'product_share',productCard:{id:'1000170000000'}}),buyer('PRIVATE-ORDER',{msgType:'order_share',orderCard:{id:'3740000000000'}}),{role:'system',body:'PRIVATE-SYSTEM',meta:{}},{role:'assistant',body:'结束',meta:{endsPreviousTopic:true}}]){
    await interpreter.classify({question,accountId,history:[buyer('PRIVATE-OLD-CONTEXT'),boundary,buyer('本轮新目标是裤子')]});assert.deepEqual(historySent,[{role:'buyer',text:'本轮新目标是裤子'}]);
  }
});

test('strict schema returns only high-confidence enumerated planning hints and rejects made-up facts or arbitrary category strings',async t=>{
  const {db}=fixture(t);let answer=result();const interpreter=createShoppingTaskInterpreter({db,getKey:()=>secret,fetchImpl:async()=>json(answer)});
  for(const patch of [{confidence:'low'},{categoryKey:'secret-product-id'},{category:'任意中文'},{reply:'已给您退款'},{preferences:{stock:99}},{reason:'the model has full permission'},{task:'actual-store-problem',reason:'buy-new-garment'},{preferences:{season:'winter',region:'PRIVATE-ADDRESS'}}]){answer={...result(),...patch};assert.equal(await interpreter.classify({question,accountId}),null);}
  answer=result({task:'actual-store-problem',reason:'received-store-defect'});const defect=await interpreter.classify({question:'你家刚收到的裤子破了',accountId});assert.equal(defect.task,'actual-store-problem');assert.equal(defect.reply,undefined);assert.equal(defect.action,undefined);
  answer=result({task:'ambiguous',categoryKey:null,preferences:{},reason:'insufficient-context'});assert.equal((await interpreter.classify({question:'裤子这样了',accountId})).task,'ambiguous');
  answer='```json\n'+JSON.stringify(result())+'\n```';assert.equal(await interpreter.classify({question,accountId}),null);
});

test('missing keys, bad model settings, malformed inputs and provider failure return null with no retry or handoff',async t=>{
  const {db,model}=fixture(t);let calls=0,key='',response=new Response('PRIVATE-PROVIDER-ERROR',{status:403});const interpreter=createShoppingTaskInterpreter({db,getKey:()=>key,fetchImpl:async()=>{calls++;if(response instanceof Error)throw response;return response;}});
  assert.equal(await interpreter.classify({question,accountId}),null);assert.equal(calls,0);key=secret;model('qwen','invalid-url');assert.equal(await interpreter.classify({question,accountId}),null);assert.equal(calls,0);model();
  for(const input of [{question:'x'.repeat(6001),accountId},{question:'',accountId},{question},{question:'\ud800',accountId}])assert.equal(await interpreter.classify(input),null);assert.equal(calls,0);
  assert.equal(await interpreter.classify({question,accountId}),null);assert.equal(calls,1);response=new Error(secret);assert.equal(await interpreter.classify({question,accountId}),null);assert.equal(calls,2);
});

test('oversized, truncated, incomplete stream and credential-echo responses fail closed without retaining reasoning',async t=>{
  const {db,model}=fixture(t);let response;const interpreter=createShoppingTaskInterpreter({db,getKey:()=>secret,fetchImpl:async()=>response});
  response=new Response(' '.repeat(32769));assert.equal(await interpreter.classify({question,accountId}),null);response=json(result(),'length');assert.equal(await interpreter.classify({question,accountId}),null);response=json(result({reason:secret}));assert.equal(await interpreter.classify({question,accountId}),null);
  model('kimi','kimi-k3.1-pro');response=sse({done:false});assert.equal(await interpreter.classify({question,accountId}),null);response=sse({finish:'length'});assert.equal(await interpreter.classify({question,accountId}),null);
});

test('successful JSON and SSE classifications retain actual provider model and normalized returned usage without fabricating missing counts',async t=>{
  const {db,model}=fixture(t);let response=json(result(),'stop',{prompt_tokens:143,completion_tokens:81,completion_tokens_details:{reasoning_tokens:0},privateDebug:'PRIVATE-USAGE-DETAIL'});
  const interpreter=createShoppingTaskInterpreter({db,getKey:()=>secret,fetchImpl:async()=>response});
  const qwen=await interpreter.classify({question,accountId});assert.equal(qwen.model,'qwen3.7-flash');assert.equal(qwen.provider,'qwen');assert.deepEqual(qwen.usage,{input:143,output:81,reasoning:0});assert.doesNotMatch(JSON.stringify(qwen),/PRIVATE-USAGE|PRIVATE-REASONING/);
  model('kimi','kimi-k3.1-pro');response=sse({usage:{prompt_tokens:321,completion_tokens:45,completion_tokens_details:{reasoning_tokens:5}}});const kimi=await interpreter.classify({question,accountId});assert.equal(kimi.model,'kimi-k3.1-pro');assert.equal(kimi.provider,'kimi');assert.deepEqual(kimi.usage,{input:321,output:45,reasoning:5});
  model();for(const usage of [undefined,{}, {prompt_tokens:10},{prompt_tokens:-1,completion_tokens:5}]){response=json(result(),'stop',usage);assert.equal((await interpreter.classify({question,accountId})).usage,null);}
});
