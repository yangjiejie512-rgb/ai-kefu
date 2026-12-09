import test from 'node:test';
import assert from 'node:assert/strict';
import {openStore} from '../server/store.mjs';
import {resolveModelRequest} from '../shared/model-catalog.mjs';
import {createReceptionReasonerModel} from '../server/reception-reasoner-model.mjs';

const accountId='synthetic-reasoner-shop',secret='synthetic-reasoner-api-secret',question='这款黑色 M 还有吗？';
const stock={task:'product-stock',meaning:'check-availability',slots:{color:'黑色',size:'M'}};
const finalArgs=(extra={})=>({reply:'好的，不用谢。',sourceIds:[],answerType:'general',missingFields:[],...extra});
function toolResponse(name='query_current_stock',args=stock,{id='call1',reasoning='PRIVATE-REASONING',used=true,finish='tool_calls',content=null,extraMessage={}}={}){
  return Response.json({choices:[{message:{role:'assistant',content,reasoning_content:reasoning,tool_calls:[{id,type:'function',function:{name,arguments:typeof args==='string'?args:JSON.stringify(args)}}],...extraMessage},finish_reason:finish}],...(used?{usage:{prompt_tokens:20,completion_tokens:10,completion_tokens_details:{reasoning_tokens:4}}}:{})});
}
const finalResponse=(args=finalArgs(),options={})=>toolResponse('respond_to_buyer',args,options);
const observation=(extra={})=>({id:'o1',task:'product-stock',action:'answer',reply:'黑色 M 当前有货。',sources:[{id:'o1s1',title:'当前库存',body:'黑色 M 当前有货。'}],missingFields:[],locked:true,...extra});
function fixture(t){
  const db=openStore(':memory:',false);t.after(()=>db.close());let responder=()=>toolResponse();const calls=[];
  const configure=(extra={})=>{const settings={provider:'qwen',model:'qwen3.7-flash',enableThinking:true,thinkingBudget:1024,reasoningEffort:'low',...extra};db.prepare('UPDATE settings SET value=? WHERE id=1').run(JSON.stringify(settings));return settings;};configure();
  const model=createReceptionReasonerModel({db,getKey:()=>secret,fetchImpl:async(url,options)=>{const body=JSON.parse(options.body);calls.push({url,options,body});return responder({url,options,body,index:calls.length});}});
  const start=(input={})=>model.start({question,state:{accountId,product:{identityVerified:true,confirmedSpecifications:{color:'黑色',size:'M'}}},accountId,...input});
  return {db,model,calls,start,configure,respond:fn=>{responder=fn;}};
}

test('start is synchronous, opaque and local while each next request inherits saved model thinking and token limits exactly',async t=>{
  const f=fixture(t);
  for(const settings of [
    {provider:'qwen',model:'qwen3.7-flash',enableThinking:true,thinkingBudget:2048},
    {provider:'qwen',model:'qwen3.7-flash',enableThinking:false,thinkingBudget:512},
    {provider:'qwen',model:'qwen3.8-2.4t-a95b',enableThinking:true,thinkingBudget:1024},
    {provider:'kimi',model:'kimi-k3.1-pro',enableThinking:true,reasoningEffort:'high'},
    {provider:'doubao',model:'doubao-seed-2-1-lite-260915',enableThinking:true,reasoningEffort:'high'},
    {provider:'doubao',model:'ep-20261203-synthetic',enableThinking:false},
  ]){
    const saved=f.configure(settings),before=f.db.prepare('SELECT value FROM settings WHERE id=1').get().value,prior=f.calls.length,session=f.start();
    assert.equal(typeof session,'object');assert.deepEqual(Object.keys(session),[]);assert.equal(JSON.stringify(session),'{}');assert.equal(f.calls.length,prior);
    f.respond(({body})=>body.stream?sseResponse():toolResponse());
    const result=await f.model.next({session,step:0}),call=f.calls.at(-1),expected=resolveModelRequest(saved);
    assert.equal(result.kind,'tool');assert.equal(result.model,settings.model);assert.equal(result.provider,settings.provider);assert.equal(call.url,expected.url);
    for(const [name,value] of Object.entries(expected.params))if(name!=='response_format')assert.deepEqual(call.body[name],value,name);
    assert.equal(call.body.response_format,undefined);assert.equal(call.body.tool_choice,'auto');assert.equal(call.body.parallel_tool_calls,false);assert.equal(call.options.redirect,'error');
    assert.equal(call.body.tools.length,9);assert.ok(call.body.tools.every(tool=>tool.function.parameters.additionalProperties===false));
    assert.equal(call.body.tools.some(tool=>tool.function.name==='ask_missing_information'),false);
    assert.equal(f.db.prepare('SELECT value FROM settings WHERE id=1').get().value,before);f.model.close(session);
  }
});

test('the full internal tool/thinking conversation is continued without returning chain or raw observation metadata',async t=>{
  const f=fixture(t),session=f.start();
  const first=await f.model.next({session,step:0});assert.equal(first.kind,'tool');assert.equal(first.plan.ok,true);assert.equal(first.plan.source,'reception-planner');
  f.respond(()=>finalResponse(finalArgs({reply:'黑色 M 当前有货。',sourceIds:['o1s1'],answerType:'evidence'}),{id:'call2'}));
  const result=await f.model.next({session,step:1,observation:observation({rawmeta:{token:'PRIVATE-META'},sources:[{id:'o1s1',title:'当前库存',body:'黑色 M 当前有货。',nativeProductId:'1000000000000000001',apiKey:'PRIVATE-KEY'}]})});
  assert.equal(result.kind,'final');assert.equal(result.reply,'黑色 M 当前有货。');assert.deepEqual(result.sourceIds,['o1s1']);
  const messages=f.calls.at(-1).body.messages,assistant=messages.find(message=>message.role==='assistant'),tool=messages.find(message=>message.role==='tool');
  assert.equal(assistant.reasoning_content,'PRIVATE-REASONING');assert.equal(assistant.tool_calls[0].id,'call1');assert.equal(tool.tool_call_id,'call1');
  assert.doesNotMatch(tool.content,/PRIVATE-|1000000000000000001|apiKey|rawmeta/);assert.doesNotMatch(JSON.stringify(result),/PRIVATE-|reasoning_content|tool_calls/);
  assert.equal((await f.model.next({session,step:2})).kind,'fallback');assert.equal(f.calls.length,2);
});

test('the final zero-based step exposes only respond_to_buyer and disallows a third read request',async t=>{
  const f=fixture(t),session=f.start();await f.model.next({session,step:0});
  f.respond(()=>toolResponse('read_approved_knowledge',{task:'product-question',meaning:'ask-product-information',slots:{},subject:'care',query:'棉服清洗保养方法'},{id:'call2'}));
  assert.equal((await f.model.next({session,step:1,observation:observation()})).kind,'tool');
  f.respond(()=>finalResponse(finalArgs({reply:'请问您想了解这件衣服的哪方面呢？',answerType:'clarify',missingFields:['goal']}),{id:'call3'}));
  const result=await f.model.next({session,step:2,observation:{id:'o2',task:'product-question',action:'clarify',reply:'请补充清洗问题。',sources:[],missingFields:['goal'],locked:false}});
  assert.equal(result.kind,'final');assert.deepEqual(f.calls.at(-1).body.tools.map(tool=>tool.function.name),['respond_to_buyer']);assert.equal(f.calls.length,3);
  const g=fixture(t),other=g.start();await g.model.next({session:other,step:0});g.respond(()=>toolResponse('query_current_stock',stock,{id:'call2'}));
  const blocked=await g.model.next({session:other,step:1,maxSteps:2,observation:observation()});assert.equal(blocked.kind,'fallback');assert.equal(g.calls.length,1,'maxSteps cannot be changed midway');
});

test('dialogue projection retains semantic buyer and assistant context but labels it historical and strips identities, privacy and credentials',async t=>{
  const f=fixture(t),session=f.start({question:'不是刚才那款，看看这个，电话13800000000 '+secret,state:{accountId,conversationId:'PRIVATE-CONVERSATION',product:{nativeProductId:'1000000000000000001',identityVerified:false,confirmedSpecifications:{}},order:{orderId:'3700000000000000001'},history:[{role:'assistant',text:'之前推荐的那款比较常规保暖。'},{role:'buyer',text:'我不要那款，想要加厚的。'},{role:'buyer',accountId:'foreign',text:'PRIVATE-FOREIGN'},{role:'human',text:'PRIVATE-HUMAN-RAW'}],buyer:{statements:[{text:'姓名：PRIVATE-PERSON 电话13800000000 地址：PRIVATE-ADDRESS https://private.example.invalid owner@example.invalid'}]},rawmeta:{apiKey:'PRIVATE-STATE'},apiKey:secret}});
  await f.model.next({session,step:0});const input=JSON.parse(f.calls[0].body.messages[1].content),body=JSON.stringify(input);
  assert.ok(input.state.history.some(row=>row.role==='assistant'));assert.ok(input.state.history.some(row=>row.role==='buyer'));assert.equal(input.state.historyAuthority,'historical-context-only-not-current-facts');
  assert.deepEqual(input.state.currentProduct,{referencePresent:true,known:false,needsVerification:true});assert.deepEqual(input.state.buyerOrder,{known:true});
  assert.doesNotMatch(body,/PRIVATE-|13800000000|1000000000000000001|3700000000000000001|private.example|owner@example/);assert.equal(body.includes(secret),false);
});

test('approved knowledge alone may carry a safe semantic query and every other tool rejects it',async t=>{
  const f=fixture(t),session=f.start({question:'清洗后怎样晾才不会变形？'});
  f.respond(()=>toolResponse('read_approved_knowledge',{task:'product-question',meaning:'ask-product-information',slots:{},subject:'care',query:'洗护清洗晾晒防变形'}));
  const result=await f.model.next({session,step:0});assert.equal(result.kind,'tool');assert.equal(result.plan.query,'洗护清洗晾晒防变形');
  for(const query of ['https://private.example.invalid/api','订单号3700000000000000001','地址：PRIVATE-ADDRESS','/api/orders','x'.repeat(241)]){
    const g=fixture(t);g.respond(()=>toolResponse('read_approved_knowledge',{task:'product-question',meaning:'ask-product-information',slots:{},query}));assert.equal((await g.model.next({session:g.start(),step:0})).kind,'fallback');
  }
  const g=fixture(t);g.respond(()=>toolResponse('query_current_stock',{...stock,query:'库存'}));assert.equal((await g.model.next({session:g.start(),step:0})).kind,'fallback');
});

test('facts-only approved knowledge observations can support a final response without inventing a backend reply',async t=>{
  const f=fixture(t),session=f.start({question:'衣服清洗后怎么晾？'});
  f.respond(()=>toolResponse('read_approved_knowledge',{task:'product-question',meaning:'ask-product-information',slots:{},subject:'care',query:'洗护晾晒方法'}));
  assert.equal((await f.model.next({session,step:0})).kind,'tool');
  f.respond(()=>finalResponse(finalArgs({reply:'建议手洗后阴干。',sourceIds:['o1s1'],answerType:'evidence'}),{id:'call2'}));
  const result=await f.model.next({session,step:1,observation:{id:'o1',task:'product-question',action:'facts',reply:'',sources:[{id:'o1s1',title:'洗护说明',body:'建议手洗后阴干。'}],missingFields:[],locked:false}});
  assert.equal(result.kind,'final');assert.equal(result.reply,'建议手洗后阴干。');
});

test('genuinely missing information is a direct final clarification and the undeclared legacy clarification tool is rejected',async t=>{
  const f=fixture(t);f.respond(()=>finalResponse(finalArgs({reply:'您想了解哪一款呢？可以发一下商品卡片。',answerType:'clarify',missingFields:['product']})));
  const result=await f.model.next({session:f.start({question:'这个洗完怎么晾？',state:{accountId}}),step:0});
  assert.equal(result.kind,'final');assert.equal(result.answerType,'clarify');assert.deepEqual(result.missingFields,['product']);
  const g=fixture(t);g.respond(()=>toolResponse('ask_missing_information',{task:'clarify',meaning:'missing-information',slots:{}}));
  assert.equal((await g.model.next({session:g.start(),step:0})).kind,'fallback');
});

test('request guidance distinguishes personal garment length and size advice from listing available options',async t=>{
  const f=fixture(t);f.respond(()=>toolResponse('read_current_product',{task:'product-question',meaning:'ask-product-information',slots:{},subject:'measurement'}));
  const session=f.start({question:'担心裤子会不会短',state:{accountId,product:{nativeProductId:'1000000000000000001',identityVerified:false,confirmedSpecifications:{}},history:[{role:'buyer',text:'我169高，138斤，刚才商品卡已经发了'}]}});
  const result=await f.model.next({session,step:0});assert.equal(result.kind,'tool');assert.equal(result.plan.task,'product-question');assert.equal(result.plan.subject,'measurement');
  const body=f.calls[0].body,tool=body.tools.find(tool=>tool.function.name==='read_current_product').function;
  for(const value of [tool.description,tool.parameters.properties.task.description,body.messages[0].content]){assert.match(value,/product-question/);assert.match(value,/product-options/);assert.match(value,/裤长|短不短|裤子.*短/);assert.match(value,/身高体重/);}
  assert.match(tool.description,/不能用选项列表代替个人尺寸咨询/);assert.match(tool.parameters.properties.subject.description,/measurement/);assert.match(body.messages[0].content,/169.*138/);
});

test('invalid capabilities, IDs, unknown keys, invented selections and duplicate JSON keys cannot produce a tool plan',async t=>{
  const invalid=[['change_order_address',stock],['query_current_stock',{...stock,accountId:'foreign'}],['query_current_stock',{...stock,slots:{color:'绿色'}}],['query_current_stock',{...stock,slots:{orderId:'3700000000000000001'}}],['query_current_stock',{...stock,slots:{size:'138'}}],['query_buyer_orders',{task:'order-logistics',meaning:'check-order-logistics',slots:{size:'M'}}],['read_approved_knowledge',{task:'product-question',meaning:'ask-product-information',slots:{color:'黑色'},subject:'care'}],['query_current_stock','{"task":"product-stock","task":"product-stock","meaning":"check-availability","slots":{}}'],['query_current_stock','{"task":"product-stock","meaning":"check-availability","slots":{"color":"黑色","c\\u006flor":"黑色"}}']];
  for(const [name,args]of invalid){const f=fixture(t);f.respond(()=>toolResponse(name,args));const result=await f.model.next({session:f.start(),step:0});assert.equal(result.kind,'fallback',name);assert.deepEqual(result.usage,{input:20,output:10,reasoning:4});assert.equal(f.calls.length,1);}
});

test('actual Qwen nonstream index zero and spaced native arguments normalize without granting new authority',async t=>{
  const f=fixture(t);f.respond(()=>Response.json({choices:[{finish_reason:'tool_calls',message:{role:'assistant',content:null,tool_calls:[{index:0,id:'call_qwen_0',type:'function',function:{name:'read_approved_knowledge',arguments:'{ "query": "机洗烘干洗涤方式", "meaning": "ask-product-information", "subject": "care", "task": "product-question", "slots": {} }'}}]}}],usage:{prompt_tokens:20,completion_tokens:10}}));
  const result=await f.model.next({session:f.start(),step:0});assert.equal(result.kind,'tool');assert.equal(result.plan.query,'机洗烘干洗涤方式');
  const g=fixture(t);g.respond(()=>Response.json({choices:[{finish_reason:'tool_calls',message:{tool_calls:[{index:1,id:'bad_index',type:'function',function:{name:'read_approved_knowledge',arguments:JSON.stringify({task:'product-question',meaning:'ask-product-information',slots:{},query:'洗护'})}}]}}],usage:{prompt_tokens:20,completion_tokens:10}}));
  assert.equal((await g.model.next({session:g.start(),step:0})).kind,'fallback');
});

test('known absent optional fields and inapplicable product-options subject are harmless metadata only',async t=>{
  for(const [name,args]of [
    ['read_approved_knowledge',{task:'product-question',meaning:'ask-product-information',slots:{},categoryKey:null,subject:' ',query:null}],
    ['query_current_stock',{...stock,categoryKey:'',subject:null,query:' '}],
    ['read_current_product',{task:'product-options',meaning:'list-product-options',subject:'sizing',slots:{}}],
  ]){const f=fixture(t);f.respond(()=>toolResponse(name,args));const result=await f.model.next({session:f.start(),step:0});assert.equal(result.kind,'tool');assert.equal(Object.hasOwn(result.plan,'categoryKey'),false);if(name!=='read_approved_knowledge')assert.equal(Object.hasOwn(result.plan,'query'),false);if(name==='read_current_product')assert.equal(Object.hasOwn(result.plan,'subject'),false);}
  for(const args of [{task:'product-options',meaning:'list-product-options',slots:{},subject:'invented-operation'},{...stock,orderId:null},{...stock,query:'修改订单'}]){const f=fixture(t);f.respond(()=>toolResponse(args.task==='product-options'?'read_current_product':'query_current_stock',args));assert.equal((await f.model.next({session:f.start(),step:0})).kind,'fallback');}
});

test('ASCII size and color fragments embedded inside ordinary words do not ground SKU selections',async t=>{
  for(const [question,chosen]of [['This material is cotton',{size:'S'}],['Can I pay with credit card',{color:'red'}]]){
    const f=fixture(t);f.respond(()=>toolResponse('query_current_stock',{task:'product-stock',meaning:'check-availability',slots:chosen}));
    const result=await f.model.next({session:f.start({question,state:{accountId}}),step:0});assert.equal(result.kind,'fallback');
  }
});

test('final schema validates source aliases, missing fields, operation claims and secret leakage before returning prose',async t=>{
  for(const args of [finalArgs({reply:'这款有现货。',answerType:'evidence'}),finalArgs({sourceIds:['o1s1']}),finalArgs({missingFields:['color']}),finalArgs({answerType:'clarify',missingFields:['budget']}),finalArgs({reply:'已为您修改地址。'}),finalArgs({reply:secret}),finalArgs({reply:'请联系13800000000'}),finalArgs({reply:'x'.repeat(3001)}),{...finalArgs(),orderId:'3700000000000000001'}]){
    const f=fixture(t);f.respond(()=>finalResponse(args));const result=await f.model.next({session:f.start(),step:0});assert.equal(result.kind,'fallback');assert.deepEqual(result.usage,{input:20,output:10,reasoning:4});assert.equal(JSON.stringify(result).includes(secret),false);
  }
  const f=fixture(t);f.respond(()=>finalResponse());const result=await f.model.next({session:f.start(),step:0});assert.equal(result.kind,'final');assert.equal(result.reply,'好的，不用谢。');
});

test('unrecognized or cross-observation aliases never enter a final response and raw source metadata is not forwarded',async t=>{
  for(const observed of [observation({id:'raw-id'}),observation({sources:[{id:'wechat:stock:123',title:'bad',body:'bad'}]}),observation({sources:[{id:'o2s1',title:'bad',body:'bad'}]}),observation({task:'order-price'})]){
    const f=fixture(t),session=f.start();await f.model.next({session,step:0});const result=await f.model.next({session,step:1,observation:observed});assert.equal(result.kind,'fallback');assert.equal(f.calls.length,1);
  }
});

function sseResponse(){
  const args=JSON.stringify(stock),chunks=[{choices:[{index:0,delta:{role:'assistant',reasoning_content:'PRIVATE-STREAM-THOUGHT'}}]},{choices:[{index:0,delta:{tool_calls:[{index:0,id:'call1',type:'function',function:{name:'query_current_stock',arguments:args.slice(0,20)}}]}}]},{choices:[{index:0,delta:{tool_calls:[{index:0,function:{arguments:args.slice(20)}}]},finish_reason:'tool_calls'}]},{choices:[],usage:{prompt_tokens:30,completion_tokens:12,completion_tokens_details:{reasoning_tokens:5}}}];
  return new Response(chunks.map(chunk=>'data: '+JSON.stringify(chunk)+'\n\n').join('')+'data: [DONE]\n\n',{headers:{'Content-Type':'text/event-stream'}});
}
test('streaming tool fragments preserve thinking internally while billed invalid or partial outputs fail closed',async t=>{
  const f=fixture(t);f.configure({model:'qwen3.8-2.4t-a95b'});f.respond(()=>sseResponse());const result=await f.model.next({session:f.start(),step:0});assert.equal(result.kind,'tool');assert.deepEqual(result.usage,{input:30,output:12,reasoning:5});assert.doesNotMatch(JSON.stringify(result),/PRIVATE-STREAM/);
  const g=fixture(t);g.respond(()=>toolResponse('query_current_stock',stock,{finish:'length'}));const failed=await g.model.next({session:g.start(),step:0});assert.equal(failed.kind,'fallback');assert.deepEqual(failed.usage,{input:20,output:10,reasoning:4});
  const h=fixture(t);h.respond(()=>toolResponse('query_current_stock',stock,{used:false}));assert.equal((await h.model.next({session:h.start(),step:0})).reason,'usage-unavailable');assert.equal(h.calls.length,1);
});

test('invalid sessions, out-of-order steps, profile changes and missing observations never cause extra paid requests',async t=>{
  const f=fixture(t);assert.equal((await f.model.next({session:{},step:0})).kind,'fallback');assert.equal(f.calls.length,0);
  const invalid=f.start();assert.equal((await f.model.next({session:invalid,step:1})).kind,'fallback');assert.equal(f.calls.length,0);
  const changed=f.start();f.configure({thinkingBudget:2048});assert.equal((await f.model.next({session:changed,step:0})).reason,'model-settings-changed');assert.equal(f.calls.length,0);
  const session=f.start();await f.model.next({session,step:0});assert.equal((await f.model.next({session,step:1})).reason,'invalid-observation');assert.equal(f.calls.length,1);
});

test('HTTP errors are not retried and close aborts an in-flight model request without returning its chain',async t=>{
  const f=fixture(t);f.respond(()=>Response.json({error:{message:secret}},{status:429}));const error=await f.model.next({session:f.start(),step:0});assert.equal(error.kind,'fallback');assert.equal(f.calls.length,1);assert.equal(JSON.stringify(error).includes(secret),false);
  const g=fixture(t);let started;const ready=new Promise(resolve=>{started=resolve;});g.respond(()=>{started();return new Promise(()=>{});});const session=g.start(),pending=g.model.next({session,step:0});await ready;g.model.close(session);assert.equal((await pending).kind,'fallback');assert.equal(g.calls[0].options.signal.aborted,true);assert.equal(g.calls.length,1);
});
