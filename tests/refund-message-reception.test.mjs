import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createApp} from '../server/app.mjs';
import {now} from '../server/store.mjs';
import {pendingHandoffs} from '../src/handoff-state.mjs';

const reported='我把钱退给你，收错货的商家把你的货寄过来了，你就把钱又还给我，好吗？';
const day=()=>Date.parse('2026-11-28T06:00:00Z');
const night=()=>Date.parse('2026-11-28T15:10:00Z');

// Actual app/connector/outbox, isolated in memory with intercepted platform and
// model fetches. These tests cannot read a live store or deliver buyer messages.
async function fixture(t,{clock=day}={}){
  let secrets={},sequence=0;const sent=[],paths=[];
  const state={modelCalls:0,orderCalls:0,unexpected:[]};
  const app=createApp({dbPath:':memory:',apiKey:'synthetic-refund-model-key',wechatDebounceMs:1_000_000,clock,
    channelSecretStore:{available:true,load:()=>secrets,save:value=>{secrets=structuredClone(value);}},
    fetchImpl:async(url,options={})=>{
      const parsed=new URL(url),path=parsed.pathname;paths.push(path);
      if(path==='/cgi-bin/stable_token')return Response.json({access_token:'synthetic-refund-token',expires_in:7200});
      if(path==='/relay/pull')return Response.json({items:[],verifiedAt:now()});
      if(path==='/relay/ack')return Response.json({ok:true});
      if(path==='/channels/ec/product/list/get')return Response.json({errcode:0,product_ids:[],next_key:'',total_num:0});
      if(path==='/channels/ec/commkf/sendmsg'){
        sent.push(JSON.parse(options.body));return Response.json({errcode:0,msg_id:'synthetic-refund-sent-'+sent.length});
      }
      if(/^\/channels\/ec\/(?:order|logistics)\//.test(path))state.orderCalls++;
      if(parsed.hostname==='dashscope.aliyuncs.com')state.modelCalls++;
      state.unexpected.push(parsed.hostname+path);
      assert.fail('Unexpected remote request in isolated money-intent integration: '+parsed.hostname+path);
    }});
  app.server.listen(0,'127.0.0.1');await once(app.server,'listening');
  t.after(async()=>{await app.close();assert.deepEqual(state.unexpected,[]);});
  const origin='http://127.0.0.1:'+app.server.address().port;
  async function request(path,method='GET',body){
    const result=await fetch(origin+'/api'+path,{method,headers:{'X-Local-Token':app.token,'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})});
    return {status:result.status,data:await result.json()};
  }
  const account=await request('/accounts','POST',{name:'合成款项隔离店',platform:'wechat'});assert.equal(account.status,201);const aid=account.data.id;
  assert.equal((await request('/wechat/'+aid+'/setup','POST',{})).status,200);
  assert.equal((await request('/wechat/'+aid+'/config','PUT',{appId:'wx0123456789abcdef',appSecret:'syntheticRefundSecret2026',relayUrl:'https://callback.example.com'})).status,200);
  assert.equal((await request('/wechat/'+aid+'/check','POST',{})).status,200);
  assert.equal((await request('/wechat/'+aid+'/enabled','POST',{enabled:true})).status,200);
  const cid=()=>app.db.prepare('SELECT conversation_id FROM wechat_buyers WHERE account_id=?').get(aid)?.conversation_id;
  const ingest=content=>{
    app.wechat.ingest(aid,{ToUserName:'gh_synthetic_refund_shop',FromUserName:'synthetic_refund_buyer',CreateTime:Math.floor(Date.now()/1000),
      MsgType:'event',Event:'commkf_send_msg_to_kf',msg_event:'EVENT_TYPE_SEND_MSG',msg_type:'text',msg_id:'synthetic-refund-'+(++sequence),text:{content}});
    return cid();
  };
  const latest=()=>{const message=app.db.prepare("SELECT * FROM messages WHERE conversation_id=? AND role='assistant' ORDER BY rowid DESC LIMIT 1").get(cid());return message?{...message,meta:JSON.parse(message.meta)}:null;};
  const generate=async()=>{await app.wechat.generate(cid());await app.wechat.sync();return latest();};
  const pending=async()=>pendingHandoffs((await request('/bootstrap')).data).filter(item=>item.id===cid());
  return {...app,aid,request,cid,ingest,latest,generate,pending,sent,state,paths};
}

async function assertPendingMoney(f,reply){
  assert.equal(reply.meta.action,'handoff');assert.equal(reply.meta.handoffCategory,'after-sales');
  assert.equal(reply.meta.handoffBlocking,true);assert.equal(reply.meta.delivery,'sent');
  assert.match(reply.body,/人工客服/);assert.doesNotMatch(reply.body,/这段内容我看到了|购物问题吗|已经退|已到账/);
  const pending=await f.pending();assert.equal(pending.length,1);assert.equal(pending[0].handoffCategory,'after-sales');assert.equal(pending[0].handoffBlocking,true);
  assert.equal(f.state.modelCalls,0);assert.equal(f.state.orderCalls,0);
}

for(const [label,clock] of [['daytime',day],['after 23:00 Beijing',night]])test('the reported message reaches the shared human queue '+label,async t=>{
  const f=await fixture(t,{clock});f.ingest(reported);const reply=await f.generate();
  await assertPendingMoney(f,reply);assert.equal(f.sent.length,1);
  if(clock===night)assert.match(reply.body,/人工客服已经下班.*明天早上8点/);
  else assert.doesNotMatch(reply.body,/已经下班/);
});

test('several inbound fragments are combined into one money handoff without order lookup',async t=>{
  const f=await fixture(t);
  for(const fragment of ['我把钱退给你','收错货的商家把你的货寄过来了','你就把钱又还给我','好吗？'])f.ingest(fragment);
  await assertPendingMoney(f,await f.generate());assert.equal(f.sent.length,1);
});

test('an earlier unrelated or emotional AI answer does not hide a later real money arrangement',async t=>{
  const f=await fixture(t);f.ingest('你就会这句？');let reply=await f.generate();
  assert.equal(reply.meta.emotionOnly,true);assert.deepEqual(await f.pending(),[]);
  f.ingest(reported);reply=await f.generate();await assertPendingMoney(f,reply);assert.equal(f.sent.length,2);
});

test('the genuine money handoff stays visible after later insults or laughter',async t=>{
  const f=await fixture(t);f.ingest(reported);await assertPendingMoney(f,await f.generate());
  for(const next of ['你们是不是有病啊','哈哈哈','你就会这句？']){f.ingest(next);await f.generate();}
  assert.equal(f.sent.length,1);await assertPendingMoney(f,f.latest());
});

test('a matching fixed answer cannot approve the reported money operation in real reception',async t=>{
  const f=await fixture(t),time=now();
  f.db.prepare('INSERT INTO fixed_replies VALUES (?,?,?,?,?,?,?)').run('synthetic-money-fixed',JSON.stringify([reported]),'好的，钱已经退给您了。','exact',1,time,time);
  f.ingest(reported);await assertPendingMoney(f,await f.generate());assert.equal(f.sent.length,1);
});
