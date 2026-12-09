import test from 'node:test';
import assert from 'node:assert/strict';
import {openStore,readSettings} from '../server/store.mjs';
import {createReceptionReasoning} from '../server/reception-reasoning.mjs';
import {isReceptionAction} from '../server/reception-action.mjs';

// The model, executor and every record are synthetic. This suite cannot call
// any platform, reveal order shipping information or change a customer order.
const accountId='reasoning-loop-shop',conversationId='reasoning-loop-chat',nativeProductId='10001555';
const at='2026-12-03T10:00:00.000Z';
const buyer=(body,meta={})=>({role:'buyer',body,meta});
const currentCard=()=>buyer('[买家发送了商品卡片]',{remote:true,msgType:'product_share',productCard:{id:nativeProductId}});
const base={question:'米灰 M 这号还能拿到几件吗？',accountId,conversationId,history:[currentCard()],currentMessages:[]};
const action=(task='product-stock',extra={})=>{
  const types={
    'product-stock':['query_current_stock','check-availability'],
    'product-dispatch':['query_current_stock','check-dispatch-time'],
    'product-question':['read_current_product','ask-product-information'],
    'product-options':['read_current_product','list-product-options'],
    'order-logistics':['query_buyer_orders','check-order-logistics'],
    'order-price':['query_order_price','check-order-price'],
  };
  const [tool,meaning]=types[task];
  return {ok:true,source:'reception-planner',protocol:'function-calling',task,action:tool,meaning,slots:{},...extra};
};
const tool=plan=>({kind:'tool',plan});
const final=(extra={})=>({kind:'final',reply:'这款请按已核实的商品资料选择。',answerType:'evidence',sourceIds:['stock-proof'],missingFields:[],...extra});
const lockedResult=()=>({mode:'product-stock',action:'answer',answerScope:'knowledge',reply:'米灰 M 码目前暂无现货。',sources:[{id:'stock-proof',source:'kuaimai-warehouse-stock',accountId,nativeProductId,checkedAt:at,body:'米灰 M 对应规格的仓库实际可用数为0。'}],kuaimaiInventory:{status:'verified',accountId,nativeProductId,checkedAt:at,items:[{nativeSkuId:'100015551',availableStock:0}]},attachments:[],model:null,usage:null});
function fixture(t,extra={}){
  const db=openStore(':memory:',false);t.after(()=>db.close());
  db.prepare('INSERT INTO channel_accounts VALUES (?,?,?,?,?,?,?)').run(accountId,'wechat','合成多步推理店','','',at,at);
  db.exec('CREATE TABLE training_coach_rules(id TEXT PRIMARY KEY,type TEXT,title TEXT,content TEXT,keywords TEXT,question TEXT,answer TEXT,account_id TEXT,product_id TEXT,status TEXT,knowledge_id TEXT,updated_at TEXT)');
  const scope={account_id:accountId,mode:'ai',version:3,enabled:1},state={epoch:0,events:[tool(action()),final()],result:lockedResult(),knowledge:null,onStart:null,onNext:null,onExecute:null,onKnowledge:null,onLegacy:null};
  const calls=[],session=Object.freeze({syntheticOpaqueSession:true});
  const model={
    start:input=>{calls.push({op:'start',input});state.onStart?.();return session;},
    next:async input=>{calls.push({op:'next',input});assert.equal(input.session,session);await state.onNext?.(input);return state.events.shift()||{kind:'fallback'};},
    close:value=>{calls.push({op:'close',session:value});assert.equal(value,session);},
  };
  const options={db,model,getScope:()=>({...scope}),getEpoch:()=>state.epoch,getRequiredCategory:()=>null,available:()=>true,maxSteps:3,
    execute:async(input,built)=>{calls.push({op:'execute',input,state:built});assert.ok(isReceptionAction(input.semanticAction,{accountId,conversationId}));await state.onExecute?.(input);return state.result;},
    readKnowledge:async(input,built,plan)=>{calls.push({op:'knowledge',input,state:built,plan});await state.onKnowledge?.();return state.knowledge;},
    legacy:async input=>{calls.push({op:'legacy',input});await state.onLegacy?.();return {mode:'synthetic-legacy',action:'clarify',reply:'请补充您要了解的具体问题。',sources:[]};},...extra};
  return {db,scope,state,calls,model,options,run:(input=base,override={})=>createReceptionReasoning({...options,...override}).run(input)};
}
const ops=f=>f.calls.map(call=>call.op);
const noExecution=f=>assert.equal(f.calls.some(call=>['execute','knowledge'].includes(call.op)),false);

test('reasoning loop: existing fixed, approved QA, approved handoff, ordinary greeting and real manual waits bypass the model entirely',async t=>{
  const f=fixture(t),fixedText='店主原有固定回复，保留原样。';
  f.db.prepare('INSERT INTO fixed_replies VALUES (?,?,?,?,?,?,?)').run('saved-fixed',JSON.stringify(['这是固定规则问题']),fixedText,'exact',1,at,at);
  f.db.prepare('INSERT INTO knowledge VALUES (?,?,?,?,?,?,?,?)').run('qa-proof',null,'已审核资料','原有问答。','店铺政策','approved',at,at);
  f.db.prepare('INSERT INTO knowledge_accounts VALUES (?,?)').run('qa-proof',accountId);
  f.db.prepare('INSERT INTO training_coach_rules VALUES (?,?,?,?,?,?,?,?,?,?,?,?)').run('saved-qa','qa','问答','','[]','这是已审核问答问题','原有问答。',accountId,null,'approved','qa-proof',at);
  f.db.prepare('INSERT INTO training_coach_rules VALUES (?,?,?,?,?,?,?,?,?,?,?,?)').run('saved-handoff','handoff','转人工','人工处理',JSON.stringify(['批发定制']),'','',accountId,null,'approved',null,at);
  for(const question of ['这是固定规则问题','这是已审核问答问题','我想批发定制','你好','我要人工客服','我要发票','帮我退款','帮我把M改为L']){
    f.calls.length=0;await f.run({...base,question,...(question==='你好'?{history:[]}: {})});assert.deepEqual(ops(f),['legacy'],question);
  }
  f.calls.length=0;await f.run(base,{getRequiredCategory:()=> 'manual'});assert.deepEqual(ops(f),['legacy']);
});

test('reasoning loop: disabled or human conversations and unavailable models never start autonomous reasoning',async t=>{
  for(const mode of ['human','disabled','unavailable']){
    const f=fixture(t);if(mode==='human')f.scope.mode='human';if(mode==='disabled')f.scope.enabled=0;
    await f.run(base,mode==='unavailable'?{available:()=>false}:{});noExecution(f);assert.equal(ops(f).includes('start'),false);
  }
});

test('reasoning loop: old verified stock and dispatch policy replies cannot be rewritten by a model final',async t=>{
  for(const dispatch of [false,true]){
    const f=fixture(t);
    if(dispatch)f.state.result={...lockedResult(),reply:'这款是预售，预计付款后5—7天左右发出。',merchantDispatchPolicy:{configuredDays:10,estimateDays:[5,7],approvedAt:at},sources:[{id:'stock-proof',source:'merchant-approved-dispatch-policy',accountId,checkedAt:at,body:'店主已审核：预售10天对应预计5—7天左右发出。'}]};
    f.state.events=[tool(action(dispatch?'product-dispatch':'product-stock')),final({reply:'保证明天送达，已经通知仓库优先发货。',sourceIds:['stock-proof']})];
    const result=await f.run();assert.equal(result.reply,f.state.result.reply);assert.equal(result.mode,f.state.result.mode);assert.doesNotMatch(result.reply,/保证|已通知|明天送达/);
    assert.equal(f.calls.filter(call=>call.op==='execute').length,1);assert.equal(f.calls.filter(call=>call.op==='close').length,1);
  }
});

test('reasoning loop: every execution uses the backend product scope and an unforgeable capability',async t=>{
  const f=fixture(t);f.state.events=[tool(action('product-stock',{nativeProductId:'99999999',accountId:'foreign-shop',conversationId:'foreign-chat'})),final()];
  await f.run();const executed=f.calls.find(call=>call.op==='execute');
  // Strict rejection is also valid; accepting an otherwise valid request must
  // never transfer the model's invented identifiers into backend authority.
  if(executed){assert.equal(executed.input.accountId,accountId);assert.equal(executed.input.conversationId,conversationId);assert.equal(executed.input.semanticAction.nativeProductId,nativeProductId);}else noExecution(f);
});

test('reasoning loop: unknown, privacy-reveal and write capabilities never reach an executor',async t=>{
  for(const name of ['shipping-address','order/sensitiveinfo/decode','fetch_url','modify_order','refund_order','query_customer_phone','constructor']){
    const f=fixture(t);f.state.events=[tool(action('product-stock',{action:name}))];await f.run();noExecution(f);assert.equal(f.calls.filter(call=>call.op==='close').length,1,name);
  }
});

test('reasoning loop: invented SKU selections are rejected before any stock read',async t=>{
  for(const slots of [{color:'凭空紫色'},{size:'5XL'},{size:'170cm'},{color:'https://foreign.invalid'}]){
    const f=fixture(t);f.state.events=[tool(action('product-stock',{slots}))];await f.run();noExecution(f);
  }
});

test('reasoning loop: explicit not-yet-purchased and prospective dispatch never select an old buyer order',async t=>{
  for(const question of ['我还没下单，这款最快几时能寄？','如果今天拍下这件，什么时候会发？'])for(const task of ['order-logistics','order-price']){
    const f=fixture(t);f.state.events=[tool(action(task))];await f.run({...base,question,history:[{role:'assistant',body:'旧订单查询结果',meta:{mode:'ai-logistics',action:'answer',logistics:{accountId,orderId:'3700000000000000001'}}}]});noExecution(f);
  }
});

test('reasoning loop: an already purchased shipping complaint cannot be substituted with current product inventory',async t=>{
  for(const task of ['product-stock','product-dispatch','product-options']){
    const f=fixture(t);f.state.events=[tool(action(task))];await f.run({...base,question:'我已经下单一周了，黑色M怎么一直没发，不是现货吗？'});noExecution(f);
  }
});

test('reasoning loop: duplicate tools or a fourth model round never issue repeated unbounded reads',async t=>{
  const f=fixture(t);f.state.events=Array.from({length:8},()=>tool(action()));await f.run();assert.ok(f.calls.filter(call=>call.op==='next').length<=3);assert.ok(f.calls.filter(call=>call.op==='execute').length<=1);assert.equal(f.calls.filter(call=>call.op==='close').length,1);
});

test('reasoning loop: a configured excessive step budget cannot exceed three model rounds or two executed tools',async t=>{
  const f=fixture(t);f.state.events=[tool(action('product-question',{subject:'care'})),tool(action('product-options')),tool(action('product-stock')),tool(action('product-dispatch')),final()];
  try{await f.run(base,{maxSteps:99});}catch(error){assert.match(error.message,/step|步骤|步数|budget|limit|最多|invalid/i);}
  assert.ok(f.calls.filter(call=>call.op==='next').length<=3);assert.ok(f.calls.filter(call=>call.op==='execute').length<=2);
});

test('reasoning loop: scope or configuration changes during start, planning, facts or knowledge invalidate the whole result',async t=>{
  for(const phase of ['start','next','execute','knowledge'])for(const change of ['mode','version','account','disabled','epoch']){
    const f=fixture(t),mutate=()=>{
      if(change==='mode')f.scope.mode='human';if(change==='version')f.scope.version++;if(change==='account')f.scope.account_id='changed-shop';if(change==='disabled')f.scope.enabled=0;if(change==='epoch')f.state.epoch++;
    };
    if(phase==='start')f.state.onStart=mutate;
    if(phase==='next')f.state.onNext=mutate;
    if(phase==='execute')f.state.onExecute=mutate;
    if(phase==='knowledge'){f.state.events=[tool(action('product-question',{action:'read_approved_knowledge',subject:'care'}))];f.state.onKnowledge=mutate;}
    await assert.rejects(f.run(),error=>error.status===409,phase+'/'+change);assert.equal(ops(f).includes('legacy'),false,phase+'/'+change);
    assert.ok(f.calls.filter(call=>call.op==='close').length<=1);
  }
});

test('reasoning loop: source-free or forged-source factual answers cannot invent stock, fees or successful operations',async t=>{
  for(const decision of [
    final({reply:'这款有100件现货，明天保证到。',sourceIds:['invented-source']}),
    final({reply:'已经帮您退款并改好地址。',answerType:'general',sourceIds:[]}),
    final({reply:'本店都免运费，纯棉成分100%。',answerType:'general',sourceIds:[]}),
  ]){
    const f=fixture(t);f.state.events=[decision];const result=await f.run();assert.doesNotMatch(result.reply,/100件|明天保证到|已经帮您退款|改好地址|免运费|纯棉成分100/);noExecution(f);assert.equal(f.calls.filter(call=>call.op==='close').length,1);
  }
});

test('reasoning loop: planner failures close the session and retain existing reception without persistence or invented facts',async t=>{
  const f=fixture(t),before=JSON.stringify({settings:readSettings(f.db),knowledge:f.db.prepare('SELECT * FROM knowledge').all(),messages:f.db.prepare('SELECT * FROM messages').all()});
  f.state.onNext=()=>{throw new Error('SYNTHETIC-PRIVATE-MODEL-ERROR');};
  const result=await f.run();assert.equal(result.mode,'synthetic-legacy');assert.doesNotMatch(JSON.stringify(result),/SYNTHETIC-PRIVATE/);assert.equal(f.calls.filter(call=>call.op==='close').length,1);noExecution(f);
  assert.equal(JSON.stringify({settings:readSettings(f.db),knowledge:f.db.prepare('SELECT * FROM knowledge').all(),messages:f.db.prepare('SELECT * FROM messages').all()}),before);
});

test('reasoning loop: two scoped approved-information reads can answer an unfamiliar combined question naturally in three model rounds',async t=>{
  const f=fixture(t),results=[
    {mode:'reasoning-knowledge',action:'facts',reply:'',sources:[{id:'approved-care',source:'approved-knowledge',accountId,title:'洗护说明',body:'建议手洗后阴干，不可烘干。'}]},
    {mode:'reasoning-knowledge',action:'facts',reply:'',sources:[{id:'approved-storage',source:'approved-knowledge',accountId,title:'收纳说明',body:'晾干后可以平铺折叠收纳。'}]},
  ];
  f.options.readKnowledge=async(input,built,plan)=>{f.calls.push({op:'knowledge',input,state:built,plan});return results.shift();};
  const reply='可以先手洗后阴干，不要烘干；等晾干后再平铺折叠收纳。';
  f.state.events=[tool(action('product-question',{action:'read_approved_knowledge',subject:'care'})),tool(action('product-question',{action:'read_approved_knowledge',subject:'other'})),final({reply,sourceIds:['o1s1','o2s1']})];
  const before=JSON.stringify({settings:readSettings(f.db),messages:f.db.prepare('SELECT * FROM messages').all()});
  const result=await f.run({...base,question:'沾脏后打理好了，接着叠起来收好行吗？'});
  assert.equal(result.action,'answer');assert.equal(result.reply,reply);assert.equal(f.calls.filter(call=>call.op==='knowledge').length,2);assert.equal(f.calls.filter(call=>call.op==='execute').length,0);
  const rounds=f.calls.filter(call=>call.op==='next');assert.deepEqual(rounds.map(call=>call.input.step),[0,1,2]);assert.ok(rounds.every(call=>call.input.maxSteps===3));
  assert.match(JSON.stringify(rounds[1].input.observation),/o1s1|手洗后阴干/);assert.match(JSON.stringify(rounds[2].input.observation),/o2s1|平铺折叠/);
  assert.equal(f.calls.filter(call=>call.op==='close').length,1);assert.equal(JSON.stringify({settings:readSettings(f.db),messages:f.db.prepare('SELECT * FROM messages').all()}),before);
});

test('reasoning loop: approved ordinary text cannot justify invented stock, a refund, a dispatch promise or a forged evidence alias',async t=>{
  for(const decision of [
    final({reply:'可以手洗，这款有20件现货。',sourceIds:['o1s1']}),
    final({reply:'建议手洗，保证明天送达。',sourceIds:['o1s1']}),
    final({reply:'已经帮您退款。',sourceIds:['o1s1']}),
    final({reply:'这件防水耐磨又高弹，可以手洗后阴干。',sourceIds:['o1s1']}),
    final({reply:'建议手洗后阴干。',sourceIds:['o99s1']}),
  ]){
    const f=fixture(t);f.state.knowledge={mode:'reasoning-knowledge',action:'facts',reply:'',sources:[{id:'approved-care',source:'approved-knowledge',accountId,title:'洗护说明',body:'建议手洗后阴干，不可烘干。'}]};
    f.state.events=[tool(action('product-question',{action:'read_approved_knowledge',subject:'care'})),decision];
    const result=await f.run({...base,question:'这个日常打理怎么处理呢？'});assert.doesNotMatch(result.reply,/20件|保证明天送达|已经帮您退款|防水|耐磨|高弹/);
    assert.equal(result.mode,'synthetic-legacy');assert.equal(f.calls.filter(call=>call.op==='knowledge').length,1);assert.equal(f.calls.filter(call=>call.op==='close').length,1);
  }
});

test('reasoning loop: current known product and chosen specifications do not become a repeated request for the same information',async t=>{
  const f=fixture(t);f.state.events=[final({answerType:'clarify',reply:'请发商品卡片，并告诉我颜色和尺码。',sourceIds:[],missingFields:['product','color','size']})];
  const history=[currentCard(),{role:'assistant',body:'已记住米灰M。',meta:{mode:'product-stock',action:'answer',productStock:{selectionContext:{accountId,nativeProductId,confirmedSpecifications:{color:'米灰',size:'M'}}}}}];
  const result=await f.run({...base,question:'刚才这份还能拿到吗？',history});assert.notEqual(result.reply,'请发商品卡片，并告诉我颜色和尺码。');noExecution(f);
});

test('reasoning loop: a completed old human wait cannot permanently prevent independent approved-information answers after return to AI',async t=>{
  const f=fixture(t);f.state.knowledge={mode:'reasoning-knowledge',action:'facts',reply:'',sources:[{id:'approved-care',source:'approved-knowledge',accountId,title:'清洗说明',body:'建议手洗后阴干，不可烘干。'}]};
  const reply='可以手洗后阴干，不要烘干。';
  f.state.events=[tool(action('product-question',{action:'read_approved_knowledge',subject:'care'})),final({reply,sourceIds:['o1s1']})];
  const history=[buyer('我要人工客服'),{role:'assistant',body:'等待人工。',meta:{action:'handoff',handoffCategory:'manual',handoffBlocking:true}},{role:'system',body:'已交回AI；从下一条买家消息开始自动接待。'},currentCard()];
  const result=await f.run({...base,question:'这个日常打理怎么处理呢？',history});assert.equal(result.mode,'reception-reasoning');assert.equal(result.reply,reply);assert.equal(ops(f).includes('legacy'),false);
});

test('reasoning loop: rejected foreign-scope locked results cannot reappear through the legacy fallback selector',async t=>{
  for(const mismatch of ['account','conversation','source']){
    const f=fixture(t);f.state.result={...lockedResult(),reply:'PRIVATE-FOREIGN-ORDER-DATA'};
    if(mismatch==='account')f.state.result.accountId='foreign-shop';
    if(mismatch==='conversation')f.state.result.conversationId='foreign-chat';
    if(mismatch==='source')f.state.result.sources=f.state.result.sources.map(source=>({...source,accountId:'foreign-shop'}));
    let result;try{result=await f.run();}catch(error){assert.equal(error.status,409);continue;}
    assert.doesNotMatch(JSON.stringify(result),/PRIVATE-FOREIGN|foreign-shop|foreign-chat/);assert.equal(result.mode,'synthetic-legacy');
  }
});

test('reasoning loop: model and fact-handler usage is counted once when preserving a locked reply',async t=>{
  const f=fixture(t);f.state.result={...lockedResult(),usage:{input:30,output:4}};
  f.state.events=[{...tool(action()),usage:{input:10,output:2}},final({usage:{input:20,output:3}})];
  const result=await f.run();assert.deepEqual(result.usage,{input:60,output:9});assert.equal(result.reply,f.state.result.reply);assert.equal(f.calls.filter(call=>call.op==='execute').length,1);
});
