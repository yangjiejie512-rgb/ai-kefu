import test from 'node:test';
import assert from 'node:assert/strict';
import {openStore} from '../server/store.mjs';
import {createReceptionCoordinator} from '../server/reception-coordinator.mjs';
import {isReceptionAction} from '../server/reception-action.mjs';

const accountId='synthetic-coordinator-shop',conversationId='synthetic-coordinator-chat';
const base={question:'米灰M那份大约几时能够寄走呀？',history:[],currentMessages:[],accountId,conversationId};
const plan=()=>({ok:true,source:'reception-planner',protocol:'function-calling',task:'product-dispatch',action:'query_current_stock',meaning:'check-dispatch-time',slots:{color:'米灰',size:'M'},model:'synthetic-planner',provider:'qwen',usage:{input:20,output:5}});
function fixture(t,overrides={}){
  const db=openStore(':memory:',false);t.after(()=>db.close());
  db.exec('CREATE TABLE training_coach_rules(id TEXT PRIMARY KEY,type TEXT,title TEXT,content TEXT,keywords TEXT,question TEXT,answer TEXT,account_id TEXT,product_id TEXT,status TEXT,knowledge_id TEXT,updated_at TEXT)');
  const scope={account_id:accountId,mode:'ai',version:0},calls=[];
  const reply={action:'answer',mode:'product-stock',reply:'亲，这款下单后一般是10天左右发出。',sources:[{id:'verified-source',source:'merchant-approved-dispatch-policy'}],usage:null,merchantDispatchPolicy:{configuredDays:15,estimateDays:[10,10]}};
  const planner={plan:async input=>{calls.push(['plan',input]);return plan();},complete:async input=>{calls.push(['complete',input]);return {ok:true,usage:{input:30,output:4}};},...overrides.planner};
  const coordinator=createReceptionCoordinator({db,planner,getScope:()=>({...scope}),getRequiredCategory:()=>null,available:()=>true,
    legacy:async input=>{calls.push(['legacy',input]);return {mode:'legacy',reply:'原接待流程',action:'clarify'};},
    execute:async input=>{calls.push(['execute',input]);assert.ok(isReceptionAction(input.semanticAction,{accountId,conversationId}));return reply;},...overrides,planner});
  return {coordinator,scope,calls,reply};
}

test('semantic coordinator preserves verified reply and evidence exactly and accounts for both model stages',async t=>{
  const f=fixture(t),result=await f.coordinator.run(base);
  assert.equal(result.reply,f.reply.reply);assert.equal(result.sources,f.reply.sources);assert.equal(result.merchantDispatchPolicy,f.reply.merchantDispatchPolicy);
  assert.deepEqual(result.usage,{input:50,output:9});assert.deepEqual(f.calls.map(([kind])=>kind),['plan','execute','complete']);
  assert.equal(f.calls[2][1].result,f.reply);assert.equal(result.semanticReception.resultUsed,true);
});

test('planner failures, malformed choices and invented slots fall back to existing reception without executing a query',async t=>{
  for(const value of [{ok:false,reason:'model-unavailable'},{...plan(),slots:{color:'凭空紫色'}},{...plan(),task:'order-price'},null]){
    const f=fixture(t,{planner:{plan:async()=>value}}),result=await f.coordinator.run(base);
    assert.equal(result.mode,'legacy');assert.deepEqual(f.calls.map(([kind])=>kind),['legacy']);
  }
});

test('an unavailable completion preserves the backend answer instead of losing an already completed read',async t=>{
  const f=fixture(t,{planner:{complete:async()=>{throw new Error('synthetic timeout');}}});
  const result=await f.coordinator.run(base);assert.equal(result.reply,f.reply.reply);assert.equal(result.semanticReception.resultUsed,false);
});

test('a billed planning response is still accounted for when its choice falls back to the original route',async t=>{
  const f=fixture(t,{planner:{plan:async()=>({ok:false,reason:'invalid-tool-call',model:'synthetic-planner',provider:'qwen',usage:{input:20,output:5}})}});
  const result=await f.coordinator.run(base);assert.equal(result.mode,'legacy');assert.deepEqual(result.usage,{input:20,output:5});assert.deepEqual(f.calls.map(([kind])=>kind),['legacy']);
});

test('manual takeover at any awaited stage invalidates the semantic result',async t=>{
  for(const stage of ['plan','execute','complete']){
    let f;const takeover=()=>{f.scope.mode='human';f.scope.version++;};
    const overrides=stage==='execute'?{execute:async()=>{takeover();return f.reply;}}:{planner:{[stage]:async()=>{takeover();return stage==='plan'?plan():{ok:true};}}};
    f=fixture(t,overrides);await assert.rejects(f.coordinator.run(base),error=>error.status===409&&/接待状态/.test(error.message));
    assert.equal(f.calls.some(([kind])=>kind==='legacy'),false);
  }
});

test('current shop changes invalidate a query; model-supplied product identities never replace the scoped native card',async t=>{
  const history=[{role:'buyer',body:'这款',meta:{productCard:{id:'100000001'}}}];
  const f=fixture(t,{planner:{plan:async()=>({...plan(),nativeProductId:'999999999',accountId:'other-shop'})}});
  await f.coordinator.run({...base,history});const input=f.calls.find(([kind])=>kind==='execute')[1];assert.equal(input.semanticAction.nativeProductId,'100000001');assert.equal(input.semanticAction.accountId,accountId);
  f.scope.account_id='another-shop';await assert.rejects(f.coordinator.run(base),error=>error.status===409);
});

test('returned-to-AI historical audit flags do not permanently lock ordinary queries, while a current required wait still wins',async t=>{
  const f=fixture(t),history=[{role:'buyer',body:'我要人工'},{role:'assistant',body:'等候人工',meta:{action:'handoff',handoffCategory:'manual',handoffBlocking:true}},{role:'system',body:'已交回AI'}];
  await f.coordinator.run({...base,history});const state=f.calls.find(([kind])=>kind==='plan')[1].state;assert.equal(state.protected.manualRequired,false);assert.equal(state.protected.operationAuthorization,false);
  f.calls.length=0;await f.coordinator.run({...base,history,requiredCategory:'manual'});assert.deepEqual(f.calls.map(([kind])=>kind),['legacy']);
});

test('semantic guesses cannot turn a denied purchase into an order lookup or a purchased dispatch complaint into item stock',async t=>{
  const orderPlan={...plan(),task:'order-logistics',action:'query_buyer_orders',meaning:'check-order-logistics',slots:{}};
  for(const [question,value]of [['我还没下单，这款什么时候发货？',orderPlan],['还没有买呢，这款价格多少？',{...orderPlan,task:'order-price',action:'query_order_price',meaning:'check-order-price'}],['我已下单，黑色M还没发货，不是有现货吗？',{...plan(),task:'product-stock',meaning:'check-availability',slots:{}}]]){
    const f=fixture(t,{planner:{plan:async()=>value}}),result=await f.coordinator.run({...base,question});assert.equal(result.mode,'legacy');assert.deepEqual(f.calls.map(([kind])=>kind),['legacy']);
  }
});
