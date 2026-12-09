import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createApp} from '../server/app.mjs';
import {now} from '../server/store.mjs';
import {pendingHandoffs} from '../src/handoff-state.mjs';

const styleQuestion='你们的衣服不好看呢';
const logisticsQuestion='我的快递下单都10天了，怎么还没到呢';
const operations=[['我要退款','after-sales'],['我要开发票','invoice'],['帮我改一下收货地址','after-sales'],['我要找人工客服','manual']];

function incoming(content,id){
  return {ToUserName:'gh_synthetic_ordinary_shop',FromUserName:'synthetic_ordinary_buyer',CreateTime:Math.floor(Date.now()/1000),
    MsgType:'event',Event:'commkf_send_msg_to_kf',msg_event:'EVENT_TYPE_SEND_MSG',msg_type:'text',msg_id:id,text:{content}};
}

// Real application/connector/outbox code, isolated in memory. All remote fetches
// are intercepted; no production database, actual model or shop is accessed.
async function fixture(t){
  let secrets={},sequence=0;
  const sent=[],calls=[],state={modelCalls:0,unexpected:[]};
  const app=createApp({dbPath:':memory:',apiKey:'synthetic-ordinary-model-key',wechatDebounceMs:1_000_000,
    channelSecretStore:{available:true,load:()=>secrets,save:value=>{secrets=structuredClone(value);}},
    fetchImpl:async(url,options={})=>{
      const parsed=new URL(url),path=parsed.pathname,payload=options.body?JSON.parse(options.body):null;
      calls.push({path,payload});
      if(path==='/cgi-bin/stable_token')return Response.json({access_token:'synthetic-ordinary-token',expires_in:7200});
      if(path==='/relay/pull')return Response.json({items:[],verifiedAt:now()});
      if(path==='/relay/ack')return Response.json({ok:true});
      if(path==='/channels/ec/product/list/get')return Response.json({errcode:0,product_ids:[],next_key:'',total_num:0});
      if(path==='/channels/ec/order/list/get')return Response.json({errcode:0,order_id_list:[],has_more:false,next_key:''});
      if(path==='/channels/ec/commkf/sendmsg'){
        sent.push(payload);return Response.json({errcode:0,msg_id:'synthetic-ordinary-sent-'+sent.length});
      }
      if(parsed.hostname==='dashscope.aliyuncs.com'){
        state.modelCalls++;assert.fail('These ordinary replies and hard handoffs must stay local');
      }
      state.unexpected.push(parsed.hostname+path);
      assert.fail('Unexpected remote request in isolated ordinary integration: '+parsed.hostname+path);
    }});
  app.server.listen(0,'127.0.0.1');await once(app.server,'listening');
  t.after(async()=>{await app.close();assert.deepEqual(state.unexpected,[]);});
  const origin='http://127.0.0.1:'+app.server.address().port;
  async function request(path,method='GET',body){
    const response=await fetch(origin+'/api'+path,{method,headers:{'X-Local-Token':app.token,'Content-Type':'application/json'},
      ...(body===undefined?{}:{body:JSON.stringify(body)})});
    return {status:response.status,data:await response.json()};
  }
  const account=await request('/accounts','POST',{name:'合成普通对话隔离店',platform:'wechat'});assert.equal(account.status,201);const aid=account.data.id;
  assert.equal((await request('/wechat/'+aid+'/setup','POST',{})).status,200);
  assert.equal((await request('/wechat/'+aid+'/config','PUT',{appId:'wx0123456789abcdef',appSecret:'syntheticOrdinarySecret2026',relayUrl:'https://callback.example.com'})).status,200);
  assert.equal((await request('/wechat/'+aid+'/check','POST',{})).status,200);
  assert.equal((await request('/wechat/'+aid+'/enabled','POST',{enabled:true})).status,200);
  const cid=()=>app.db.prepare('SELECT conversation_id FROM wechat_buyers WHERE account_id=?').get(aid)?.conversation_id;
  const ingest=text=>{app.wechat.ingest(aid,incoming(text,'synthetic-ordinary-input-'+(++sequence)));return cid();};
  const latest=()=>{
    const message=app.db.prepare("SELECT * FROM messages WHERE conversation_id=? AND role='assistant' ORDER BY rowid DESC LIMIT 1").get(cid());
    return message?{...message,meta:JSON.parse(message.meta)}:null;
  };
  const generate=async()=>{await app.wechat.generate(cid());await app.wechat.sync();return latest();};
  const pending=async()=>pendingHandoffs((await request('/bootstrap')).data).filter(item=>item.id===cid());
  const orderCalls=()=>calls.filter(call=>/^\/channels\/ec\/(?:order|logistics)\//.test(call.path));
  const primeLogistics=async()=>{
    ingest(logisticsQuestion);const answer=await generate();
    assert.equal(answer.meta.mode,'ai-logistics');assert.equal(answer.meta.action,'clarify');
    assert.match(answer.body,/订单卡片|完整订单号/);assert.ok(orderCalls().length>=4);
    for(const call of orderCalls()){assert.equal(call.path,'/channels/ec/order/list/get');assert.equal(call.payload.openid,'synthetic_ordinary_buyer');}
    return orderCalls().length;
  };
  return {...app,aid,sent,calls,state,request,cid,ingest,latest,generate,pending,orderCalls,primeLogistics};
}

function assertOrdinary(f,message,kind){
  assert.equal(message.meta.mode,'rule');assert.equal(message.meta.action,'clarify');assert.equal(message.meta.delivery,'sent');
  assert.equal(message.meta.ordinaryConversation.kind,kind);assert.equal(message.meta.knowledgeCoverage,'not-needed');
  assert.doesNotMatch(message.body,/人工|稍等|订单卡片|订单号|有货|在售|纯棉|元|厘米/);
  assert.deepEqual(message.meta.sources,[]);assert.deepEqual(message.meta.attachments||[],[]);
  assert.equal(message.meta.actionSourceId,undefined);assert.equal(f.state.modelCalls,0);
}

test('subjective clothing feedback is a local preference conversation with zero model or order calls',async t=>{
  const f=await fixture(t);f.ingest(styleQuestion);const reply=await f.generate();
  assertOrdinary(f,reply,'style-feedback');assert.match(reply.body,/喜欢|风格|喜好/);
  assert.equal(reply.meta.endsPreviousTopic,true);assert.equal(f.orderCalls().length,0);assert.deepEqual(await f.pending(),[]);
});

for(const question of ['我没下单呢，你听不懂吗','我根本没下单，，哈哈哈'])test('a punctuated no-order correction stops real app logistics discovery: '+question,async t=>{
  const f=await fixture(t),before=await f.primeLogistics();
  f.ingest(question);let reply=await f.generate();
  assertOrdinary(f,reply,'no-order');assert.match(reply.body,/没有下单|没下单/);
  assert.equal(reply.meta.endsPreviousTopic,true);assert.equal(reply.meta.ordinaryConversation.resetsOrderContext,true);
  assert.equal(f.orderCalls().length,before);
  for(const followup of ['你好','我随便看看']){
    f.ingest(followup);reply=await f.generate();
    assert.ok(['answer','clarify'].includes(reply.meta.action));assert.doesNotMatch(reply.body,/订单卡片|订单号|物流|人工|稍等/);
    assert.equal(f.orderCalls().length,before);assert.equal(f.state.modelCalls,0);
  }
  assert.deepEqual(await f.pending(),[]);
});

test('a new aesthetic topic ends the unanswered read-only logistics topic',async t=>{
  const f=await fixture(t),before=await f.primeLogistics();
  f.ingest(styleQuestion);assertOrdinary(f,await f.generate(),'style-feedback');
  f.ingest('你好');const reply=await f.generate();
  assert.doesNotMatch(reply.body,/订单卡片|订单号|物流|人工/);assert.equal(f.orderCalls().length,before);
  assert.equal(f.state.modelCalls,0);assert.deepEqual(await f.pending(),[]);
});

test('the reported dismissal ends stale order discovery and sends only a short acknowledgement',async t=>{
  const f=await fixture(t),before=await f.primeLogistics();
  f.ingest('你可以退下了');const reply=await f.generate();
  assert.equal(reply.meta.action,'answer');assert.equal(reply.meta.delivery,'sent');
  assert.equal(reply.meta.ordinaryConversation.kind,'closing');assert.equal(reply.meta.endsPreviousTopic,true);
  assert.match(reply.body,/好的.*有需要/);assert.doesNotMatch(reply.body,/订单|颜色|尺码|人工|[？?]/);
  assert.equal(f.orderCalls().length,before);assert.equal(f.state.modelCalls,0);
  assert.deepEqual(await f.pending(),[]);
});

for(const route of ['fixed','training'])test('approved '+route+' wording retains priority over a generic aesthetic reply',async t=>{
  const f=await fixture(t),time=now(),wording='您平时喜欢哪类设计？可以先说说您的喜好。';
  if(route==='fixed')f.db.prepare('INSERT INTO fixed_replies VALUES (?,?,?,?,?,?,?)').run('ordinary-approved-fixed',JSON.stringify([styleQuestion]),wording,'exact',1,time,time);
  else{
    f.db.prepare('INSERT INTO access_users VALUES (?,?,?,?,?,?,?,?)').run('ordinary-training-author','ordinary-training-author','合成训练作者','support','synthetic-unused-hash',0,time,time);
    f.db.prepare('INSERT INTO knowledge(id,product_id,title,body,kind,status,created_at,updated_at) VALUES (?,NULL,?,?,?,?,?,?)')
      .run('ordinary-training-knowledge','已审核审美问答',wording,'训练问答','approved',time,time);
    f.db.prepare(`INSERT INTO training_coach_rules(id,type,title,content,question,answer,account_id,status,knowledge_id,created_by,created_at,updated_at)
      VALUES (?,'qa',?,?,?,?,?,'approved',?,?,?,?)`).run('ordinary-approved-training','审美偏好问答',wording,styleQuestion,wording,f.aid,'ordinary-training-knowledge','ordinary-training-author',time,time);
  }
  f.ingest(styleQuestion);const reply=await f.generate();
  assert.equal(reply.body,wording);assert.equal(reply.meta.mode,route==='fixed'?'fixed':'training-qa');
  assert.equal(reply.meta.action,'answer');assert.equal(f.orderCalls().length,0);assert.equal(f.state.modelCalls,0);
});

for(const [operation,category] of operations)test('a new operation appended to a no-order correction keeps its human route: '+operation,async t=>{
  const f=await fixture(t);f.ingest('我没下单呢，你听不懂吗，'+operation);const reply=await f.generate();
  assert.equal(reply.meta.action,'handoff');assert.equal(reply.meta.handoffCategory,category);assert.equal(reply.meta.handoffBlocking,true);
  assert.equal(f.orderCalls().length,0);assert.equal(f.state.modelCalls,0);assert.equal((await f.pending())[0]?.handoffCategory,category);
});

for(const [operation,category] of operations)test('a genuine pending operation survives a later no-order correction and style feedback: '+operation,async t=>{
  const f=await fixture(t);f.ingest(operation);await f.generate();const count=f.sent.length;
  for(const question of ['我没下单呢，你听不懂吗',styleQuestion]){f.ingest(question);await f.generate();}
  assert.equal(f.sent.length,count);assert.equal((await f.pending())[0]?.handoffCategory,category);
  assert.equal((await f.pending())[0]?.handoffBlocking,true);assert.equal(f.orderCalls().length,0);assert.equal(f.state.modelCalls,0);
});

test('mixed sizing and defect questions do not receive an ordinary aesthetic shortcut',async t=>{
  for(const question of [styleQuestion+'，胸围多少',styleQuestion+'，拉链坏了']){
    const f=await fixture(t);f.ingest(question);const reply=await f.generate();
    assert.equal(reply.meta.ordinaryConversation,undefined);assert.equal(f.orderCalls().length,0);assert.equal(f.state.modelCalls,0);
    assert.ok(reply.meta.action==='handoff'||reply.meta.clarification?.kind==='product');
  }
});
