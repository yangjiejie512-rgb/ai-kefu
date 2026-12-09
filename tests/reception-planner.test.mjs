import test from 'node:test';
import assert from 'node:assert/strict';
import {openStore} from '../server/store.mjs';
import {createReceptionPlanner} from '../server/reception-planner.mjs';

const accountId='planner-test-shop',secret='synthetic-planner-key-DO-NOT-LEAK';
const args=(patch={})=>({task:'product-stock',meaning:'check-availability',slots:{color:'黑色',size:'M'},...patch});
const call=(value=args(),name='query_current_stock')=>({id:'call-test-1',type:'function',function:{name,arguments:typeof value==='string'?value:JSON.stringify(value)}});
const json=(toolCall=call(),patch={})=>new Response(JSON.stringify({choices:[{message:{role:'assistant',content:null,reasoning_content:'PRIVATE-REASONING',tool_calls:[toolCall],...patch.message},finish_reason:patch.finish??'tool_calls'}],usage:{prompt_tokens:80,completion_tokens:20,completion_tokens_details:{reasoning_tokens:3}}}));
function eventsResponse(events,{done=true}={}){
  const bytes=new TextEncoder().encode(events.map(event=>'data: '+JSON.stringify(event)+'\n\n').join('')+(done?'data: [DONE]\n\n':''));let offset=0;
  return new Response(new ReadableStream({pull(controller){if(offset>=bytes.length)return controller.close();controller.enqueue(bytes.slice(offset,offset+7));offset+=7;}}));
}
function sse(toolCall=call(),{finish='tool_calls',done=true}={}){
  const {name,arguments:value}=toolCall.function;
  return eventsResponse([
    {choices:[{index:0,delta:{role:'assistant',reasoning_content:'PRIVATE-REASONING'}}]},
    {choices:[{index:0,delta:{tool_calls:[{index:0,id:toolCall.id,type:'function',function:{name:name.slice(0,7),arguments:''}}]}}]},
    {choices:[{index:0,delta:{tool_calls:[{index:0,function:{name:name.slice(7),arguments:value.slice(0,13)}}]}}]},
    {choices:[{index:0,delta:{tool_calls:[{index:0,function:{arguments:value.slice(13)}}]},finish_reason:finish}]},
    {choices:[],usage:{prompt_tokens:90,completion_tokens:25,completion_tokens_details:{reasoning_tokens:5}}},
  ],{done});
}
const confirmation=(patch={})=>({useVerifiedReply:true,sourceIds:['source-1'],...patch});
function finalResponse(value=confirmation(),stream=false){
  const content=typeof value==='string'?value:JSON.stringify(value);
  return stream?eventsResponse([{choices:[{index:0,delta:{reasoning_content:'FINAL-PRIVATE-REASONING'}}]},{choices:[{index:0,delta:{content:content.slice(0,12)}}]},{choices:[{index:0,delta:{content:content.slice(12)},finish_reason:'stop'}]},{choices:[],usage:{prompt_tokens:100,completion_tokens:15}}]):new Response(JSON.stringify({choices:[{message:{content},finish_reason:'stop'}],usage:{prompt_tokens:100,completion_tokens:15}}));
}
function fixture(t){
  const db=openStore(':memory:',false);t.after(()=>db.close());
  const model=(provider='qwen',model='qwen3.7-flash')=>db.prepare('UPDATE settings SET value=? WHERE id=1').run(JSON.stringify({provider,model,enableThinking:true,thinkingBudget:2048,reasoningEffort:'xhigh'}));model();
  return {db,model};
}
const question='这款黑色 M 还有吗？';
const verifiedResult=()=>({mode:'product-stock',action:'answer',reply:'黑色 M 线上显示可售；发货按店主已审核安排说明。',sources:[{id:'wechat-stock:PRIVATE-ACCOUNT:12345678901234567890',title:'当前商品核验',body:'本轮系统核验线上库存；不代表仓库承诺。'}]});

test('planner uses real function tools on the selected Qwen/Kimi/Doubao provider without business writes or settings changes',async t=>{
  const {db,model}=fixture(t),calls=[],providers=[];
  const planner=createReceptionPlanner({db,getKey:provider=>{providers.push(provider);return secret;},fetchImpl:async(url,options)=>{const body=JSON.parse(options.body);calls.push({url,options,body});return body.stream?sse():json();}});
  for(const [provider,id,url]of [
    ['qwen','qwen3.7-flash','https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions'],
    ['qwen','qwen3.8-2.4t-a95b','https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions'],
    ['kimi','kimi-k3.1-pro','https://api.moonshot.cn/v1/chat/completions'],
    ['doubao','doubao-seed-2-1-lite-260915','https://ark.cn-beijing.volces.com/api/v3/chat/completions'],
    ['doubao','ep-20261203-synthetic','https://ark.cn-beijing.volces.com/api/v3/chat/completions'],
  ]){
    model(provider,id);const settings=db.prepare('SELECT value FROM settings WHERE id=1').get().value;
    const result=await planner.plan({question,accountId}),request=calls.at(-1);
    assert.equal(result.ok,true);assert.equal(result.task,'product-stock');assert.equal(result.action,'query_current_stock');assert.equal(result.protocol,'function-calling');assert.equal(result.canonicalQuestion,'这款 黑色 M码 有货吗？');
    assert.equal(request.url,url);assert.equal(request.body.model,id);assert.equal(request.options.redirect,'error');assert.equal(request.options.headers.Authorization,'Bearer '+secret);assert.equal(request.options.signal.aborted,false);
    assert.equal(request.body.tool_choice,'auto');assert.equal(request.body.parallel_tool_calls,false);assert.equal(request.body.response_format,undefined);assert.equal(request.body.tools.length,8);
    assert.ok(request.body.tools.every(tool=>tool.type==='function'&&tool.function.parameters.additionalProperties===false));
    assert.equal(request.body.max_completion_tokens||request.body.max_tokens,provider==='kimi'?16000:1600);
    assert.equal(result.model,id);assert.equal(result.provider,provider);assert.doesNotMatch(JSON.stringify(result),/PRIVATE-REASONING|DO-NOT-LEAK/);
    assert.equal(db.prepare('SELECT value FROM settings WHERE id=1').get().value,settings);
    if(id==='qwen3.7-flash'){assert.equal(request.body.enable_thinking,false);assert.equal(request.body.thinking_budget,undefined);}
    if(id==='qwen3.8-2.4t-a95b')assert.equal(request.body.thinking_budget,512);
    if(provider==='kimi'){assert.equal(request.body.reasoning_effort,'low');assert.equal(request.body.thinking,undefined);}
    if(id==='doubao-seed-2-1-lite-260915')assert.deepEqual(request.body.thinking,{type:'disabled'});
    if(id.startsWith('ep-')){assert.equal(request.body.thinking,undefined);assert.equal(request.body.reasoning_effort,undefined);}
  }
  assert.deepEqual(providers,['qwen','qwen','kimi','doubao','doubao']);assert.equal(calls.length,5);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM messages').get().n,0);assert.equal(db.prepare('SELECT COUNT(*) n FROM knowledge').get().n,0);
});

test('state projection retains actual confirmed product/order/pending shapes and only safe current-buyer semantic data',async t=>{
  const {db}=fixture(t);let input;
  const planner=createReceptionPlanner({db,getKey:()=>secret,fetchImpl:async(_url,options)=>{input=JSON.parse(JSON.parse(options.body).messages[1].content);return json(call(args({task:'product-dispatch',meaning:'check-dispatch-time'})));}});
  const state={accountId,conversationId:'PRIVATE-CONVERSATION',product:{nativeProductId:'12345678901234567890',identityVerified:true,confirmedSpecifications:{color:'黑色',size:'M'},stock:9999},order:{orderId:'99999999999999999999'},pending:{question:'这款什么时间能发？',inquiry:'dispatch'},topic:{endedPreviousTopic:false},history:[{role:'assistant',text:'PRIVATE-UNVERIFIED-FACT'},{role:'buyer',accountId:'other-shop',text:'PRIVATE-FOREIGN'},{role:'buyer',text:'我想了解这个商品'}],buyer:{statements:[{text:'订单号99999999999999999999 电话13800000000 owner@example.invalid 地址：PRIVATE-ADDRESS'}]},apiKey:'PRIVATE-STATE-KEY'};
  const output=await planner.plan({question:'我就是问刚才那款啥时候能寄',state,accountId});
  assert.equal(output.ok,true);assert.equal(output.task,'product-dispatch');assert.deepEqual(input.state.currentProduct,{known:true,referencePresent:true,needsVerification:false});assert.deepEqual(input.state.buyerOrder,{known:true});assert.deepEqual(input.state.slots,{color:'黑色',size:'M'});assert.equal(input.state.pendingClarification.inquiry,'dispatch');
  assert.doesNotMatch(JSON.stringify(input),/PRIVATE-|12345678901234567890|99999999999999999999|13800000000|owner@example|stock/);
  assert.match(JSON.stringify(input),/订单编号|手机号|邮箱|联系信息/);
});

test('foreign or unscoped state cannot supply specifications, and superseded history cannot independently revive slots',async t=>{
  const {db}=fixture(t);let next=call(),input;
  const planner=createReceptionPlanner({db,getKey:()=>secret,fetchImpl:async(_url,options)=>{input=JSON.parse(JSON.parse(options.body).messages[1].content);return json(next);}});
  for(const state of [{slots:{color:'黑色',size:'M'}},{accountId:'foreign',slots:{color:'黑色',size:'M'}}]){
    const output=await planner.plan({question:'还有吗',state,accountId});assert.equal(output.ok,false);assert.deepEqual(input.state,{});
  }
  next=call(args({slots:{color:'绿色'}}));
  const state={accountId,product:{identityVerified:true,confirmedSpecifications:{color:'黑色'}},history:[{role:'buyer',text:'以前说过绿色'}, {role:'buyer',text:'现在改成黑色'}]};
  assert.equal((await planner.plan({question:'还有吗',state,accountId})).ok,false);
  next=call(args({slots:{color:'黑色'}}));assert.equal((await planner.plan({question:'还有吗',state,accountId})).ok,true);
});

test('function schema rejects external capabilities, arbitrary IDs, invented slots, contradictory tasks, duplicate keys and plaintext replies',async t=>{
  const {db}=fixture(t);let response;
  const planner=createReceptionPlanner({db,getKey:()=>secret,fetchImpl:async()=>response});
  const invalid=[
    json(call(args(),'fetch_url')),json(call(args(),'constructor')),json(call(args({task:'order-price'}))),json(call(args({meaning:'anything'}))),
    json(call({...args(),url:'https://external.invalid'})),json(call({...args(),productId:'999'})),json(call(args({slots:{stock:12}}))),
    json(call(args({slots:{color:'蓝色',size:'M'}}))),json(call(args({slots:{size:'180cm'}}))),json(call(args({slots:{color:'https://external.invalid'}}))),
    json(call(args({slots:{color:'1234567890123456'}}))),json(call(args({slots:[]}))),json(call([args()])),
    json(call('{"task":"order-price","task":"product-stock","meaning":"check-availability","slots":{}}')),
    json(call(),{message:{tool_calls:[call(),call()]}}),json(call(),{message:{content:'已经发货'}}),
    json(call(),{message:{function_call:{name:'query_current_stock',arguments:'{}'}}}),json(call(),{finish:'stop'}),
  ];
  for(response of invalid)assert.equal((await planner.plan({question,accountId})).ok,false);
  response=json(call(args({task:'legacy',meaning:'existing-business-route',slots:{}}),'retain_existing_route'));const allowed=await planner.plan({question:'我要修改订单',accountId});assert.equal(allowed.ok,true);assert.equal(allowed.task,'legacy');assert.equal(allowed.reply,undefined);
});

test('canonical questions carry only typed task and evidenced selection while substantive questions remain original',async t=>{
  const {db}=fixture(t);let selected;
  const planner=createReceptionPlanner({db,getKey:()=>secret,fetchImpl:async()=>json(selected)});
  for(const [name,task,meaning,expected]of [
    ['read_current_product','product-options','list-product-options','这款有哪些颜色和尺码？'],
    ['query_buyer_orders','order-logistics','check-order-logistics','我已购买的订单物流到哪里了？'],
    ['query_order_price','order-price','check-order-price','我已购买的订单实际支付多少钱？'],
    ['read_current_product','product-question','ask-product-information','面料会扎吗？'],
    ['search_shop_products','recommendation','find-products','面料会扎吗？'],
    ['ask_missing_information','clarify','missing-information','面料会扎吗？'],
  ]){selected=call(args({task,meaning,slots:{}}),name);const output=await planner.plan({question:'面料会扎吗？',accountId});assert.equal(output.ok,true);assert.equal(output.canonicalQuestion,expected);}
});

test('optional category and knowledge subject hints are bounded enums usable only with their matching semantic tasks',async t=>{
  const {db}=fixture(t);let selected;
  const planner=createReceptionPlanner({db,getKey:()=>secret,fetchImpl:async()=>json(selected)});
  selected=call(args({task:'recommendation',meaning:'find-products',slots:{},categoryKey:'pants'}),'search_shop_products');
  assert.equal((await planner.plan({question:'东北冬天穿的新裤子，推荐一下',accountId})).categoryKey,'pants');
  selected=call(args({task:'product-question',meaning:'ask-product-information',slots:{},subject:'sizing'}),'read_current_product');
  assert.equal((await planner.plan({question:'身高165，想穿宽松一点',accountId})).subject,'sizing');
  for(const value of [args({categoryKey:'pants'}),args({subject:'material'}),args({task:'recommendation',meaning:'find-products',slots:{},categoryKey:'invented-product-id'}),args({task:'product-question',meaning:'ask-product-information',slots:{},subject:'invented fact'})]){
    selected=call(value,value.task==='recommendation'?'search_shop_products':value.task==='product-question'?'read_current_product':'query_current_stock');
    assert.equal((await planner.plan({question,accountId})).ok,false);
  }
});

test('known optional null or empty hints normalize to absence while required fields, unknown keys and ungrounded values remain strict',async t=>{
  const {db}=fixture(t);let selected;
  const planner=createReceptionPlanner({db,getKey:()=>secret,fetchImpl:async()=>json(selected)});
  selected=call(args({task:'recommendation',meaning:'find-products',categoryKey:'pants',subject:null,slots:{color:null,size:''}}),'search_shop_products');
  const recommendation=await planner.plan({question:'我在哈尔滨，旧棉裤不挡风，想挑一条新裤子',accountId});
  assert.equal(recommendation.ok,true);assert.equal(recommendation.categoryKey,'pants');assert.equal(recommendation.subject,undefined);assert.deepEqual(recommendation.slots,{});
  selected=call(args({task:'product-question',meaning:'ask-product-information',categoryKey:' ',subject:'',slots:{color:' ',size:null}}),'read_current_product');
  const product=await planner.plan({question:'面料会扎吗？',accountId});assert.equal(product.ok,true);assert.equal(product.subject,undefined);assert.deepEqual(product.slots,{});
  for(const value of [args({slots:null}),args({task:null}),args({meaning:''}),args({extra:null}),args({slots:{unknown:null}}),args({slots:{color:'蓝色',size:null}})]){
    selected=call(value);assert.equal((await planner.plan({question,accountId})).ok,false);
  }
});

test('numeric body measurements cannot become selected SKU sizes without an explicit buyer size label or confirmed state',async t=>{
  const {db}=fixture(t);
  const planner=createReceptionPlanner({db,getKey:()=>secret,fetchImpl:async()=>json(call(args({slots:{size:'168'}})))});
  assert.equal((await planner.plan({question:'身高168cm体重60kg，我穿多大',accountId})).ok,false);
  assert.equal((await planner.plan({question:'168cm，想宽松一点',accountId})).ok,false);
  for(const question of ['168码还有吗','尺码：168 还有吗','168'])assert.equal((await planner.plan({question,accountId})).ok,true);
  assert.equal((await planner.plan({question:'还有吗',accountId,state:{accountId,product:{identityVerified:true,confirmedSpecifications:{size:'168'}}}})).ok,true);
});

test('oversized, truncated, malformed and incomplete tool streams fail closed without exposing provider errors or credentials',async t=>{
  const {db,model}=fixture(t);let response;
  const planner=createReceptionPlanner({db,getKey:()=>secret,fetchImpl:async()=>response});
  response=new Response(' '.repeat(65537));assert.equal((await planner.plan({question,accountId})).ok,false);
  response=json(call(args({meaning:secret})));assert.equal((await planner.plan({question,accountId})).ok,false);
  response=json({...call(),id:secret});assert.equal((await planner.plan({question,accountId})).ok,false);
  response=json(call(),{message:{reasoning_content:secret}});assert.equal((await planner.plan({question,accountId})).ok,false);
  model('kimi','kimi-k3.1-pro');
  for(response of [
    sse(call(),{done:false}),sse(call(),{finish:'length'}),new Response('data: INVALID\n\ndata: [DONE]\n\n'),
    eventsResponse([{choices:[{index:0,delta:{tool_calls:[{index:1,id:'call-2',type:'function',function:{name:'query_current_stock',arguments:JSON.stringify(args())}}]},finish_reason:'tool_calls'}]}]),
    eventsResponse([{choices:[{index:0,delta:{content:'直接回复买家'},finish_reason:'tool_calls'}]}]),
  ])assert.equal((await planner.plan({question,accountId})).ok,false);
});

test('invalid input, protected business state, missing keys and unavailable providers return bounded failure with no retries',async t=>{
  const {db,model}=fixture(t);let key='',calls=0;
  const planner=createReceptionPlanner({db,getKey:()=>key,fetchImpl:async()=>{calls++;throw new Error(secret);}});
  for(const input of [{question:''},{question:'x'.repeat(6001),accountId},{question:'\ud800',accountId},{question}])assert.equal((await planner.plan(input)).ok,false);
  assert.equal((await planner.plan({question,accountId})).reason,'model-unavailable');assert.equal(calls,0);key=secret;
  for(const name of ['manualRequired','operationRequired','reviewedRuleRequired'])assert.equal((await planner.plan({question,accountId,state:{accountId,protected:{[name]:true}}})).reason,'protected-route');assert.equal(calls,0);
  model('qwen','bad-model');assert.equal((await planner.plan({question,accountId})).ok,false);assert.equal(calls,0);model();
  const failed=await planner.plan({question,accountId});assert.deepEqual(failed,{ok:false,reason:'model-unavailable'});assert.equal(calls,1);assert.doesNotMatch(JSON.stringify(failed),/DO-NOT-LEAK/);
});

test('rejected completed tool calls retain actual normalized provider usage without exposing arguments or fabricating absent token counts',async t=>{
  const {db,model}=fixture(t);let response;
  const planner=createReceptionPlanner({db,getKey:()=>secret,fetchImpl:async()=>response});
  const invalid=call({...args(),unsupportedFact:'PRIVATE-REJECTED-ARGUMENT'});
  response=json(invalid);const rejected=await planner.plan({question,accountId});
  assert.deepEqual(rejected,{ok:false,reason:'invalid-tool-call',usage:{input:80,output:20,reasoning:3},model:'qwen3.7-flash',provider:'qwen'});assert.doesNotMatch(JSON.stringify(rejected),/PRIVATE-|DO-NOT-LEAK|toolCall/);
  model('kimi','kimi-k3.1-pro');response=sse(invalid);const streamed=await planner.plan({question,accountId});
  assert.deepEqual(streamed,{ok:false,reason:'invalid-tool-call',usage:{input:90,output:25,reasoning:5},model:'kimi-k3.1-pro',provider:'kimi'});
  model();
  for(const usage of [undefined,{}, {prompt_tokens:5},{prompt_tokens:-1,completion_tokens:2}]){
    response=new Response(JSON.stringify({choices:[{message:{tool_calls:[invalid]},finish_reason:'tool_calls'}],...(usage?{usage}:{})}));
    assert.deepEqual(await planner.plan({question,accountId}),{ok:false,reason:'invalid-tool-call'});
  }
});

test('completion closes the actual function protocol with a backend tool result and preserves existing authoritative wording',async t=>{
  const {db}=fixture(t),requests=[];
  const planner=createReceptionPlanner({db,getKey:()=>secret,fetchImpl:async(_url,options)=>{const body=JSON.parse(options.body);requests.push(body);return requests.length===1?json():finalResponse();}});
  const plan=await planner.plan({question,accountId}),result=verifiedResult(),before=structuredClone(result);
  assert.equal(plan.ok,true);assert.equal(JSON.stringify(plan).includes('messages'),false);
  // Mutating public planning metadata must not change the protocol continuation.
  plan.toolCall.function.name='arbitrary_remote_function';
  const done=await planner.complete({plan,result,accountId});
  assert.equal(done.ok,true);assert.equal(done.useVerifiedReply,true);assert.deepEqual(done.sourceIds,[result.sources[0].id]);assert.deepEqual(done.usage,{input:100,output:15});assert.equal(done.reply,undefined);assert.deepEqual(result,before);
  const final=requests[1],assistant=final.messages.at(-2),tool=final.messages.at(-1),projection=JSON.parse(tool.content);
  assert.equal(assistant.role,'assistant');assert.equal(assistant.tool_calls.length,1);assert.equal(assistant.tool_calls[0].function.name,'query_current_stock');assert.equal(tool.role,'tool');assert.equal(tool.tool_call_id,assistant.tool_calls[0].id);
  assert.equal(projection.verifiedReply,result.reply);assert.equal(projection.sources[0].id,'source-1');assert.doesNotMatch(JSON.stringify(final.messages),/PRIVATE-ACCOUNT|12345678901234567890|DO-NOT-LEAK/);
  assert.equal(final.tool_choice,'none');assert.deepEqual(final.response_format,{type:'json_object'});
  assert.deepEqual(await planner.complete({plan,result,accountId}),{ok:false,reason:'invalid-plan'});assert.equal(requests.length,2);
});

test('Kimi preserves hidden reasoning only in private protocol context, completes SSE, and keeps the planning provider if settings change',async t=>{
  const {db,model}=fixture(t);model('kimi','kimi-k3.1-pro');const requests=[],keys=[];
  const planner=createReceptionPlanner({db,getKey:provider=>{keys.push(provider);return secret;},fetchImpl:async(url,options)=>{const body=JSON.parse(options.body);requests.push({url,body});return requests.length===1?sse():finalResponse(confirmation(),true);}});
  const plan=await planner.plan({question,accountId});assert.equal(plan.ok,true);assert.doesNotMatch(JSON.stringify(plan),/PRIVATE-REASONING/);model('doubao','doubao-seed-2-1-lite-260915');
  const done=await planner.complete({plan,result:verifiedResult(),accountId});assert.equal(done.ok,true);assert.equal(done.provider,'kimi');assert.deepEqual(keys,['kimi','kimi']);assert.equal(requests[1].body.model,'kimi-k3.1-pro');assert.equal(requests[1].body.messages.at(-2).reasoning_content,'PRIVATE-REASONING');assert.doesNotMatch(JSON.stringify(done),/PRIVATE-REASONING/);
});

test('completion rejects fabricated reply fields, sources and cross-account or forged plans while leaving backend result unchanged',async t=>{
  const {db}=fixture(t);let answer=confirmation(),count=0;
  const planner=createReceptionPlanner({db,getKey:()=>secret,fetchImpl:async(_url,options)=>{count++;const body=JSON.parse(options.body);return body.tool_choice==='none'?finalResponse(answer):json();}});
  const result=verifiedResult(),before=structuredClone(result);
  assert.equal((await planner.complete({plan:{ok:true},result,accountId})).reason,'invalid-plan');assert.equal(count,0);
  for(answer of [confirmation({sourceIds:['invented-source']}),confirmation({sourceIds:['source-1','source-1']}),confirmation({useVerifiedReply:false}),confirmation({reply:'库存一定有999件'}),[confirmation()],'不是JSON']){
    const plan=await planner.plan({question,accountId});const output=await planner.complete({plan,result,accountId});assert.equal(output.ok,false);assert.deepEqual(result,before);assert.equal(output.reply,undefined);
  }
  const plan=await planner.plan({question,accountId});assert.equal((await planner.complete({plan,result,accountId:'other-shop'})).reason,'invalid-plan');answer=confirmation();assert.equal((await planner.complete({plan,result,accountId})).ok,true);
});

test('completion without verified sources may retain a backend clarification, but never creates source references or customer text',async t=>{
  const {db}=fixture(t);const planner=createReceptionPlanner({db,getKey:()=>secret,fetchImpl:async(_url,options)=>JSON.parse(options.body).tool_choice==='none'?finalResponse(confirmation({sourceIds:[]})):json(call(args({task:'clarify',meaning:'missing-information',slots:{}}),'ask_missing_information'))});
  const plan=await planner.plan({question:'这件是什么？',accountId});const result={action:'clarify',reply:'请发一下您说的商品卡片。',sources:[]},done=await planner.complete({plan,result,accountId});
  assert.equal(done.ok,true);assert.deepEqual(done.sourceIds,[]);assert.equal(done.reply,undefined);assert.equal(result.reply,'请发一下您说的商品卡片。');
});
