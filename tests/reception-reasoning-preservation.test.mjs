import test from 'node:test';
import assert from 'node:assert/strict';
import {openStore,readSettings} from '../server/store.mjs';
import {makePreview} from '../server/assistant.mjs';
import {createReceptionCoordinator} from '../server/reception-coordinator.mjs';
import {createReceptionPlanner} from '../server/reception-planner.mjs';
import {createReceptionAction,isReceptionAction} from '../server/reception-action.mjs';

// Memory-only invariants for expanding reasoning. Every inference is mocked;
// no connection credentials, real customer records or live APIs are consulted.
const accountId='reasoning-preservation-shop',conversationId='reasoning-preservation-chat';
const stamp='2026-12-03T10:00:00.000Z',clock=()=>Date.parse(stamp);
const input={accountId,conversationId,question:'米灰M这件什么时候能寄呢？',history:[],currentMessages:[]};
const plan=()=>({ok:true,source:'reception-planner',protocol:'function-calling',task:'product-dispatch',action:'query_current_stock',meaning:'check-dispatch-time',slots:{color:'米灰',size:'M'},usage:{input:5,output:2}});
const snapshot=db=>JSON.stringify(Object.fromEntries(['settings','fixed_replies','knowledge','knowledge_accounts','knowledge_platforms','training_coach_rules','conversations','conversation_accounts','messages'].map(table=>[table,db.prepare('SELECT * FROM '+table+' ORDER BY rowid').all()])));
function fixture(t){
  const db=openStore(':memory:',false);t.after(()=>db.close());
  db.prepare('INSERT INTO channel_accounts VALUES (?,?,?,?,?,?,?)').run(accountId,'wechat','合成推理测试店','','',stamp,stamp);
  db.exec('CREATE TABLE training_coach_rules(id TEXT PRIMARY KEY,type TEXT,title TEXT,content TEXT,keywords TEXT,question TEXT,answer TEXT,account_id TEXT,product_id TEXT,status TEXT,knowledge_id TEXT,updated_at TEXT)');
  const fixed=(id,question,reply)=>db.prepare('INSERT INTO fixed_replies VALUES (?,?,?,?,?,?,?)').run(id,JSON.stringify([question]),reply,'exact',1,stamp,stamp);
  const rule=(id,{type='qa',question='这件如何收纳？',answer='平铺折叠后存放。',keywords=[]}={})=>{
    const knowledgeId=id+'-knowledge';
    if(type==='qa'){
      db.prepare('INSERT INTO knowledge VALUES (?,?,?,?,?,?,?,?)').run(knowledgeId,null,id,answer,'店铺政策','approved',stamp,stamp);
      db.prepare('INSERT INTO knowledge_accounts VALUES (?,?)').run(knowledgeId,accountId);
    }
    db.prepare('INSERT INTO training_coach_rules VALUES (?,?,?,?,?,?,?,?,?,?,?,?)').run(id,type,id,type==='handoff'?'人工处理。':'',JSON.stringify(keywords),question,answer,accountId,null,'approved',type==='qa'?knowledgeId:null,stamp);
  };
  const settings={...readSettings(db),unknownFuturePolicy:{enabled:true,values:['preserve-this']},merchantPolicyRevision:'synthetic-owner-reviewed'};
  db.prepare('UPDATE settings SET value=? WHERE id=1').run(JSON.stringify(settings));
  const scope={account_id:accountId,mode:'ai',version:7,enabled:1},calls=[];
  const verified={mode:'product-stock',action:'answer',answerScope:'knowledge',reply:'亲，这款下单后一般是10天左右发出。',sources:[{id:'locked-dispatch-source',source:'merchant-approved-dispatch-policy',accountId,checkedAt:stamp,body:'店主已核准的发货安排：一般10天左右。'}],merchantDispatchPolicy:{configuredDays:15,estimateDays:[10,10],approvedAt:stamp},usage:null};
  const planner={plan:async()=>{calls.push('plan');return plan();},complete:async()=>{calls.push('complete');return {ok:true};}};
  const options={db,planner,available:()=>true,getScope:()=>({...scope}),getRequiredCategory:()=>null,
    legacy:async request=>{calls.push('legacy');return makePreview({db,...request,clock,fetchImpl:()=>assert.fail('Protected replies must not invoke a model')});},
    execute:async request=>{calls.push('execute');assert.equal(isReceptionAction(request.semanticAction,{accountId,conversationId}),true);return verified;}};
  return {db,fixed,rule,settings,scope,calls,verified,planner,options,run:(request=input,extra={})=>createReceptionCoordinator({...options,...extra}).run(request)};
}

test('reasoning preservation: explicit operations and actual pending waits keep the protected route before any model or read tool',async t=>{
  for(const question of ['我要人工客服','我要开发票','帮我退款','帮我把订单M改成L','帮我修改一下订单备注']){
    const f=fixture(t),before=snapshot(f.db),result=await f.run({...input,question});
    assert.equal(result.action,'handoff',question);assert.equal(result.handoffBlocking,true);assert.deepEqual(f.calls,['legacy']);assert.equal(snapshot(f.db),before);
  }
  const f=fixture(t),before=snapshot(f.db),result=await f.run(input,{getRequiredCategory:()=> 'manual'});
  assert.equal(result.action,'handoff');assert.equal(result.handoffCategory,'manual');assert.deepEqual(f.calls,['legacy']);assert.equal(snapshot(f.db),before);
});

test('reasoning preservation: fixed wording, exact audited QA and audited handoff stay authoritative without changing any stored configuration',async t=>{
  const f=fixture(t),original='  店主固定原文\n必须保留换行。  ';
  f.fixed('fixed','固定收纳问法',original);f.rule('qa',{question:'审核收纳问法',answer:'按店主原文平铺收纳。'});f.rule('handoff',{type:'handoff',keywords:['批发定制']});
  const before=snapshot(f.db);
  for(const [question,mode,reply] of [['固定收纳问法','fixed',original],['审核收纳问法','training-qa','按店主原文平铺收纳。'],['我想批发定制','training-rule',null]]){
    f.calls.length=0;const result=await f.run({...input,question});assert.equal(result.mode,mode);if(reply!==null)assert.equal(result.reply,reply);else assert.equal(result.action,'handoff');assert.deepEqual(f.calls,['legacy']);
  }
  assert.equal(snapshot(f.db),before);assert.deepEqual(readSettings(f.db),f.settings);
});

test('reasoning preservation: conflicting enabled fixed answers cannot become a model-authored compromise',async t=>{
  const f=fixture(t);f.fixed('one','同一个规则问题','固定一');f.fixed('two','同一个规则问题','固定二');
  const before=snapshot(f.db),result=await f.run({...input,question:'同一个规则问题'});
  assert.equal(result.action,'handoff');assert.match(result.reason,/冲突/);assert.deepEqual(f.calls,['legacy']);assert.equal(snapshot(f.db),before);
});

test('reasoning preservation: an extra completion cannot rewrite an authoritative dispatch window or turn it into a delivery guarantee',async t=>{
  const f=fixture(t);f.planner.complete=async()=>({ok:true,reply:'保证明天送达，已经通知仓库优先发货。',sourceIds:['forged-source']});
  const before=snapshot(f.db),result=await f.run();assert.equal(result.reply,f.verified.reply);assert.equal(result.merchantDispatchPolicy,f.verified.merchantDispatchPolicy);assert.equal(result.sources,f.verified.sources);assert.equal(snapshot(f.db),before);assert.doesNotMatch(result.reply,/保证|已通知|明天/);
});

test('reasoning preservation: takeover or shop changes at each awaited phase invalidate the result instead of falling back into another query',async t=>{
  for(const phase of ['plan','execute','complete'])for(const kind of ['takeover','shop']){
    const f=fixture(t),change=()=>{if(kind==='shop')f.scope.account_id='another-shop';else{f.scope.mode='human';f.scope.version++;}};
    if(phase==='execute')f.options.execute=async()=>{f.calls.push('execute');change();return f.verified;};
    else f.planner[phase]=async()=>{f.calls.push(phase);change();return phase==='plan'?plan():{ok:true};};
    await assert.rejects(f.run(),error=>error.status===409,phase+'/'+kind);assert.equal(f.calls.includes('legacy'),false);
  }
});

test('reasoning preservation: unknown or serialized capabilities never grant model-controlled arbitrary APIs, privacy reveals or order writes',async t=>{
  const f=fixture(t),state={accountId,conversationId,product:{nativeProductId:'10001',identityVerified:true,confirmedSpecifications:{}}};
  for(const action of ['shipping-address','order/sensitiveinfo/decode','modify_order','refund_order','fetch_url','constructor']){
    const candidate={...plan(),action};assert.equal(createReceptionAction(candidate,{...input,state}),null);
  }
  const genuine=createReceptionAction(plan(),{...input,state});assert.ok(genuine);assert.equal(isReceptionAction({...genuine}),false);assert.equal(isReceptionAction(JSON.parse(JSON.stringify(genuine))),false);
  assert.equal(isReceptionAction(genuine,{accountId:'foreign-shop'}),false);assert.equal(isReceptionAction(genuine,{conversationId:'foreign-chat'}),false);
});

test('reasoning preservation: planning sees semantic context rather than raw shipping privacy, foreign shop history or platform identities',async t=>{
  const f=fixture(t),requests=[],secret='synthetic-reasoning-private-key';
  const planner=createReceptionPlanner({db:f.db,getKey:()=>secret,clock,fetchImpl:async(_url,options)=>{
    const request=JSON.parse(options.body);requests.push(request);
    return Response.json({choices:[{finish_reason:'tool_calls',message:{role:'assistant',content:null,tool_calls:[{id:'read-only-planning',type:'function',function:{name:'read_current_product',arguments:JSON.stringify({task:'product-question',meaning:'ask-product-information',slots:{},subject:'warmth'})}}]}}]});
  }});
  const result=await planner.plan({question:'这件在东北的冬天扛得住不？',accountId,state:{accountId,conversationId,
    product:{nativeProductId:'12345678901234567890',identityVerified:true,confirmedSpecifications:{}},
    shippingAddress:{current:{recipientName:'PRIVATE-SHIPPING-NAME',phone:'13900001234',detail:'PRIVATE-SHIPPING-ADDRESS'}},
    history:[{role:'assistant',text:'PRIVATE-UNVERIFIED-AI-FACT'},{role:'buyer',accountId:'foreign-shop',text:'PRIVATE-FOREIGN-BUYER'}],
    rawOrder:{openid:'PRIVATE-OPEN-ID',address_info:{detail_info:'PRIVATE-RAW-ADDRESS'}},apiKey:secret}});
  assert.equal(result.ok,true);assert.equal(requests.length,1);
  const content=JSON.stringify(requests[0].messages);assert.doesNotMatch(content,/PRIVATE-|13900001234|12345678901234567890|synthetic-reasoning-private-key/);
  for(const tool of requests[0].tools)assert.doesNotMatch(tool.function.name,/sensitive|shipping.address|decrypt|modify|refund|write|execute/i);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM messages').get().n,0);
});
