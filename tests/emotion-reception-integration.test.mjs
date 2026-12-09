import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createApp} from '../server/app.mjs';
import {now} from '../server/store.mjs';
import {pendingHandoffs} from '../src/handoff-state.mjs';

const provocations=['你们是不是有病啊','你就会这句？'];
const operations=[['我要退款','after-sales'],['我要开发票','invoice'],['帮我改一下收货地址','after-sales'],['我要找人工客服','manual']];
const waitText='您好，您的问题需要人工处理，请稍等。';

function envelope(id,content,extra={}){
  return {ToUserName:'gh_synthetic_emotion_shop',FromUserName:'synthetic_emotion_buyer',CreateTime:Math.floor(Date.now()/1000),
    MsgType:'event',Event:'commkf_send_msg_to_kf',msg_event:'EVENT_TYPE_SEND_MSG',msg_id:id,msg_type:'text',text:{content},...extra};
}

// The actual app preview, connector, outbox and reception policy are exercised.
// Only loopback HTTP is real: platform, model and media requests are intercepted.
async function fixture(t,{apiKey='synthetic-emotion-model-key'}={}){
  let secrets={},counter=0;
  const sent=[],calls=[],state={modelCalls:0,mediaReads:0};
  const app=createApp({dbPath:':memory:',apiKey,wechatDebounceMs:1_000_000,
    channelSecretStore:{available:true,load:()=>secrets,save:value=>{secrets=structuredClone(value);}},
    fetchImpl:async(url,options={})=>{
      const parsed=new URL(url),path=parsed.pathname;
      calls.push(path);
      if(path==='/cgi-bin/stable_token')return Response.json({access_token:'synthetic-emotion-token',expires_in:7200});
      if(path==='/relay/pull')return Response.json({items:[],verifiedAt:now()});
      if(path==='/relay/ack')return Response.json({ok:true});
      if(path==='/channels/ec/product/list/get')return Response.json({errcode:0,product_ids:[],next_key:'',total_num:0});
      if(path==='/channels/ec/commkf/sendmsg'){
        sent.push(JSON.parse(options.body));return Response.json({errcode:0,msg_id:'synthetic-emotion-sent-'+sent.length});
      }
      if(parsed.hostname==='channels.weixin.qq.com'&&path==='/shop/commkf/downloadmedia'){
        state.mediaReads++;return new Response('synthetic unavailable attachment',{status:403});
      }
      if(parsed.hostname==='dashscope.aliyuncs.com'){
        state.modelCalls++;assert.fail('Pure emotion and mandatory handoffs must not call a paid model');
      }
      assert.fail('Unexpected external request in isolated emotion integration: '+parsed.hostname+path);
    }});
  app.server.listen(0,'127.0.0.1');await once(app.server,'listening');t.after(()=>app.close());
  const origin='http://127.0.0.1:'+app.server.address().port;
  async function request(path,method='GET',body){
    const response=await fetch(origin+'/api'+path,{method,headers:{'X-Local-Token':app.token,'Content-Type':'application/json'},
      ...(body===undefined?{}:{body:JSON.stringify(body)})});
    return {status:response.status,data:await response.json()};
  }
  const account=await request('/accounts','POST',{platform:'wechat',name:'合成情绪接待隔离店'});assert.equal(account.status,201);const aid=account.data.id;
  assert.equal((await request('/wechat/'+aid+'/setup','POST',{})).status,200);
  assert.equal((await request('/wechat/'+aid+'/config','PUT',{appId:'wx0123456789abcdef',appSecret:'syntheticEmotionSecret2026',relayUrl:'https://callback.example.com'})).status,200);
  assert.equal((await request('/wechat/'+aid+'/check','POST',{})).status,200);
  assert.equal((await request('/wechat/'+aid+'/enabled','POST',{enabled:true})).status,200);
  const cid=()=>app.db.prepare('SELECT conversation_id FROM wechat_buyers WHERE account_id=?').get(aid)?.conversation_id;
  const ingest=(content,extra={})=>{app.wechat.ingest(aid,envelope('synthetic-emotion-input-'+(++counter),content,extra));return cid();};
  const lastBuyer=()=>app.db.prepare("SELECT id FROM messages WHERE conversation_id=? AND role='buyer' ORDER BY rowid DESC LIMIT 1").get(cid()).id;
  const latest=()=>{
    const row=app.db.prepare("SELECT * FROM messages WHERE conversation_id=? AND role='assistant' ORDER BY rowid DESC LIMIT 1").get(cid());
    return row?{...row,meta:JSON.parse(row.meta)}:null;
  };
  const generate=async()=>{await app.wechat.generate(cid());await app.wechat.sync();return latest();};
  const pending=async()=>pendingHandoffs((await request('/bootstrap')).data).filter(item=>item.id===cid());
  const seedWait=({category='after-sales',blocking=false,delivery='sent'}={})=>{
    const mid=app.wechat.enqueue(cid(),'assistant',waitText,{mode:'rule',action:'handoff',handoffCategory:category,handoffBlocking:blocking,replyTo:lastBuyer()});
    if(delivery==='sent'){
      app.db.prepare("UPDATE wechat_outbox SET status='sent' WHERE id=?").run(mid);
      app.db.prepare("UPDATE messages SET meta=json_set(meta,'$.delivery','sent','$.sentAt',?) WHERE id=?").run(now(),mid);
    }
    return mid;
  };
  const assistantCount=()=>app.db.prepare("SELECT count(*) n FROM messages WHERE conversation_id=? AND role='assistant'").get(cid()).n;
  return {...app,aid,state,calls,sent,request,cid,ingest,lastBuyer,latest,generate,pending,seedWait,assistantCount};
}

function assertCalm(f,message){
  assert.ok(['answer','clarify'].includes(message.meta.action));
  assert.equal(message.meta.delivery,'sent');assert.equal(message.meta.mode,'rule');
  assert.doesNotMatch(message.body,/人工|稍等|等候|售后|发票|退款/);
  assert.deepEqual(message.meta.sources,[]);
  assert.equal(message.meta.actionSourceId,undefined);assert.equal(message.meta.fixedReplyId,undefined);
  assert.equal(message.meta.productCard,undefined);
  assert.deepEqual(message.meta.attachments||[],[]);assert.deepEqual(message.meta.images||[],[]);
  assert.equal(f.state.modelCalls,0);
}

for(const apiKey of ['', 'synthetic-emotion-model-key'])test('both exact provocations receive local calm replies with '+(apiKey?'a connected model':'no model key'),async t=>{
  const f=await fixture(t,{apiKey});
  for(const question of provocations){
    const preview=await f.request('/preview','POST',{question,accountId:f.aid});
    assert.equal(preview.status,200);assert.ok(['answer','clarify'].includes(preview.data.action));
    assert.equal(preview.data.mode,'rule');assert.equal(preview.data.model,null);assert.equal(preview.data.usage,null);
    f.ingest(question);assertCalm(f,await f.generate());
    assert.deepEqual(await f.pending(),[]);
  }
  assert.equal(f.sent.length,2);
  assert.equal(f.db.prepare("SELECT count(*) n FROM wechat_outbox WHERE kind='wait'").get().n,0);
  assert.equal(f.db.prepare("SELECT count(*) n FROM events WHERE kind='handoff'").get().n,0);
});

test('pure provocation outranks legacy conflicting fixed text and approved keyword handoff training',async t=>{
  const f=await fixture(t),time=now();
  for(const [index,reply] of [waitText,'请等待人工售后客服核实。'].entries())f.db.prepare('INSERT INTO fixed_replies VALUES (?,?,?,?,?,?,?)')
    .run('emotion-fixed-'+index,JSON.stringify(provocations),reply,'exact',1,time,time);
  // Synthetic legacy import: runtime precedence must hold even with an enabled
  // rule that would otherwise route these exact phrases to a person.
  f.db.prepare('INSERT INTO access_users VALUES (?,?,?,?,?,?,?,?)').run('synthetic-training-author','synthetic-training-author','合成规则作者','support','synthetic-unused-hash',0,time,time);
  f.db.prepare(`INSERT INTO training_coach_rules(id,type,title,content,keywords,account_id,status,created_by,created_at,updated_at)
    VALUES (?,?,?,?,?,?,'approved',?,?,?)`).run('emotion-keyword-handoff','handoff','旧情绪转人工规则','遇到挑衅则转人工。',JSON.stringify(provocations),f.aid,'synthetic-training-author',time,time);
  for(const question of provocations){f.ingest(question);assertCalm(f,await f.generate());}
  assert.deepEqual(await f.pending(),[]);
});

for(const [operation,category] of operations)for(const order of ['same message','emotion first','operation first'])test('a real '+category+' request survives provocation: '+order+' / '+operation,async t=>{
  const f=await fixture(t);
  if(order==='same message')f.ingest(provocations[0]+'，'+operation);
  else if(order==='emotion first'){f.ingest(provocations[0]);f.ingest(operation);}
  else {f.ingest(operation);f.ingest(provocations[1]);}
  const reply=await f.generate();
  assert.equal(reply.meta.action,'handoff');assert.equal(reply.meta.handoffCategory,category);
  assert.equal(reply.meta.handoffBlocking,true);assert.equal(f.state.modelCalls,0);
  assert.equal((await f.pending())[0]?.handoffCategory,category);
  assert.equal(f.sent.length,1);
});

for(const [operation,category] of operations)test('an answered provocation does not swallow the next real request: '+operation,async t=>{
  const f=await fixture(t);f.ingest(provocations[0]);assertCalm(f,await f.generate());
  f.ingest(operation);const reply=await f.generate();
  assert.equal(reply.meta.action,'handoff');assert.equal(reply.meta.handoffCategory,category);
  assert.equal(reply.meta.handoffBlocking,true);assert.equal(f.state.modelCalls,0);
  assert.equal((await f.pending())[0]?.handoffCategory,category);assert.equal(f.sent.length,2);
});

for(const category of ['after-sales','invoice'])for(const blocking of [false,true])for(const delivery of ['queued','sent'])
  test('an old '+delivery+' '+category+' emotion wait cannot lock later provocations, blocking='+blocking,async t=>{
    const f=await fixture(t);f.ingest(provocations[0]);
    const oldWait=f.seedWait({category,blocking,delivery});
    f.ingest(provocations[1]);assertCalm(f,await f.generate());
    assert.equal(f.db.prepare('SELECT status FROM wechat_outbox WHERE id=?').get(oldWait).status,delivery==='queued'?'cancelled':'sent');
    assert.deepEqual(await f.pending(),[]);
    f.ingest(provocations[0]);assertCalm(f,await f.generate());assert.deepEqual(await f.pending(),[]);
    assert.equal(f.sent.length,2);
    assert.equal(f.db.prepare("SELECT count(*) n FROM wechat_outbox WHERE kind='wait' AND id!=?").get(oldWait).n,0);
    assert.equal(f.state.modelCalls,0);
  });

for(const [operation,category] of operations)test('a genuine pending '+category+' task remains after later pure insults: '+operation,async t=>{
  const f=await fixture(t);f.ingest(operation);const wait=await f.generate();
  assert.equal(wait.meta.handoffCategory,category);const before=f.assistantCount();
  for(const question of provocations){f.ingest(question);await f.generate();}
  assert.equal(f.assistantCount(),before,'the unresolved task must keep its existing wait rather than send a calm answer');
  assert.equal(f.sent.length,1);assert.equal((await f.pending())[0]?.handoffCategory,category);
  assert.equal((await f.pending())[0]?.handoffBlocking,true);assert.equal(f.state.modelCalls,0);
});

for(const [operation,category] of operations)test('a false emotion wait does not erase the independent real task: '+operation,async t=>{
  const f=await fixture(t);f.ingest(operation);const genuine=await f.generate();
  f.ingest(provocations[0]);f.seedWait({category:'after-sales',blocking:false,delivery:'sent'});
  f.ingest(provocations[1]);await f.generate();
  const pending=await f.pending();
  assert.equal(pending[0]?.handoffCategory,category);assert.equal(pending[0]?.handoffBlocking,true);
  const original=JSON.parse(f.db.prepare('SELECT meta FROM messages WHERE id=?').get(genuine.id).meta);
  assert.equal(original.handoffBlocking,true);assert.equal(original.handoffCategory,category);
  assert.equal(f.state.modelCalls,0);
  const calm=f.db.prepare("SELECT count(*) n FROM messages WHERE conversation_id=? AND role='assistant' AND json_extract(meta,'$.action') IN ('answer','clarify')").get(f.cid()).n;
  assert.equal(calm,0);
});

test('a handled old after-sales topic does not contaminate a new pure provocation',async t=>{
  const f=await fixture(t);f.ingest('我要退款');await f.generate();
  f.db.prepare('INSERT INTO messages VALUES (?,?,?,?,?,?)').run('synthetic-completed-human-reply',f.cid(),'human','这笔问题已为您核实处理。','{}',now());
  f.ingest(provocations[0]);assertCalm(f,await f.generate());assert.deepEqual(await f.pending(),[]);
});

test('human takeover prevents AI from answering either provocation',async t=>{
  const f=await fixture(t);f.ingest('你好');
  assert.equal((await f.request('/conversations/'+f.cid()+'/takeover','POST',{mode:'human'})).status,200);
  const before=f.assistantCount();
  for(const question of provocations){f.ingest(question);await f.wechat.generate(f.cid());}
  await f.wechat.sync();
  assert.equal(f.assistantCount(),before);assert.equal(f.sent.length,0);assert.equal(f.state.modelCalls,0);
  assert.equal(f.db.prepare('SELECT mode FROM conversations WHERE id=?').get(f.cid()).mode,'human');
});

test('an unreadable attachment accompanying provocation keeps the attachment verification path',async t=>{
  const f=await fixture(t);
  f.ingest('',{msg_type:'image',image:{cos_url:'https://channels.weixin.qq.com/shop/commkf/downloadmedia?synthetic=emotion-attachment'}});
  f.ingest(provocations[0]);const reply=await f.generate();
  assert.equal(reply.meta.action,'handoff');assert.equal(reply.meta.handoffCategory,'manual');
  assert.equal(f.state.mediaReads,1);assert.equal(f.state.modelCalls,0);
  assert.match(reply.body,/人工|稍等|稍候/);
});

test('a product link accompanying provocation is not silently answered as pure emotion',async t=>{
  const f=await fixture(t);f.ingest(provocations[1]+' https://example.com/unreadable-product');
  const reply=await f.generate();
  assert.match(reply.body,/卡片|链接|款号|人工|稍等/);
  assert.ok(reply.meta.action==='handoff'||reply.meta.clarification?.kind==='product');
  assert.equal(f.state.modelCalls,0);
});
