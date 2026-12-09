import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createApp} from '../server/app.mjs';

async function fixture(t,{failOnce=false,billing=false}={}){
 let calls=0;
 const app=createApp({dbPath:':memory:',apiKey:'synthetic-repair-model-key',fetchImpl:async()=>{
  calls++;if(billing)return Response.json({error:{code:'Arrearage',message:'PRIVATE-secret-provider-data'}},{status:403});
  const content=failOnce&&calls===1?'INVALID-JSON':JSON.stringify({reply:'已整理为草案，请核对后启用。',proposals:[{type:'qa',title:'合成收纳示例',question:'这款怎么收纳？',answer:'平铺折叠，放在干燥处。'}]});
  return Response.json({choices:[{finish_reason:'stop',message:{content}}]});
 }});
 app.server.listen(0,'127.0.0.1');await once(app.server,'listening');t.after(()=>app.close());
 const origin='http://127.0.0.1:'+app.server.address().port;
 const request=async(path,method='GET',data,cookie)=>{const response=await fetch(origin+'/api'+path,{method,headers:{'X-Local-Token':app.token,'Content-Type':'application/json',...(cookie?{Cookie:cookie}:{})},...(data?{body:JSON.stringify(data)}:{})});return {status:response.status,data:await response.json(),cookie:response.headers.get('set-cookie')?.split(';')[0]};};
 const initial=await request('/access/status'),setup=await request('/access/setup','POST',{username:'repair_owner',password:'synthetic-repair-owner-pass',setupToken:initial.data.setupToken});assert.equal(setup.status,201);
 return {...app,request,cookie:setup.cookie,calls:()=>calls};
}

test('an owner can correct by dialogue, recover a malformed draft, review, replay and pause without sending any buyer messages',async t=>{
 const f=await fixture(t,{failOnce:true}),cookie=f.cookie;
 const initial=f.db.prepare('SELECT COUNT(*) n FROM messages').get().n;
 const created=await f.request('/training/repairs','POST',{question:'这款怎么收纳？',actualReply:'请找人工。',productId:'sample-cardigan',note:'有已确认收纳方式，应使用标准回答。',expectedAction:'answer',expectedReply:'平铺折叠，放在干燥处。'},cookie);assert.equal(created.status,201);
 const base='/training/repairs/'+created.data.repair.id;
 const analyzed=await f.request(base+'/analyze','POST',{expectedVersion:created.data.repair.version,requestId:'synthetic-repair-analysis-1'},cookie);assert.equal(analyzed.status,200);assert.equal(analyzed.data.repair.analysisState,'draft_ready');assert.equal(f.calls(),2);
 const session=await f.request('/training/coach/sessions/'+analyzed.data.repair.sessionId,'GET',null,cookie);assert.equal(session.data.messages.length,2);assert.equal(session.data.rules.length,1);assert.equal(session.data.rules[0].status,'draft');assert.equal(session.data.messages[1].recoveredAfterRetry,true);
 const before=await f.request(base+'/test','POST',{expectedVersion:analyzed.data.repair.version},cookie);assert.equal(before.status,200);assert.notEqual(before.data.repair.lastTest.action,'answer');
 const rule=session.data.rules[0],approved=await f.request('/training/coach/rules/'+rule.id,'PUT',{expectedVersion:rule.version,status:'approved'},cookie);assert.equal(approved.status,200);
 const after=await f.request(base+'/test','POST',{expectedVersion:before.data.repair.version},cookie);assert.equal(after.status,200);assert.equal(after.data.repair.lastTest.action,'answer');assert.equal(after.data.repair.lastTest.reply,'平铺折叠，放在干燥处。');assert.equal(after.data.repair.lastTest.replyMatches,true);assert.equal(after.data.repair.lastTest.needsOwnerReview,true);assert.equal(after.data.repair.lastTest.buyerMessagesSent,0);
 const paused=await f.request('/training/coach/rules/'+rule.id,'PUT',{expectedVersion:approved.data.version,status:'paused'},cookie);assert.equal(paused.status,200);
 const reverted=await f.request(base+'/test','POST',{expectedVersion:after.data.repair.version},cookie);assert.equal(reverted.status,200);assert.notEqual(reverted.data.repair.lastTest.action,'answer');assert.equal(f.calls(),2);
 assert.equal(f.db.prepare('SELECT COUNT(*) n FROM messages').get().n,initial);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM wechat_outbox').get().n,0);
});

test('diagnostics and correction APIs are private owner operations and local inspection makes no paid call',async t=>{
 const f=await fixture(t),cookie=f.cookie;
 const created=await f.request('/access/users','POST',{username:'repair_staff',displayName:'同事',password:'synthetic-repair-staff-pass'},cookie);assert.equal(created.status,201);
 const login=await f.request('/access/login','POST',{username:'repair_staff',password:'synthetic-repair-staff-pass'});assert.equal(login.status,200);
 for(const route of ['/training/maintenance','/training/repairs','/training/repairs/sources']){
  assert.equal((await f.request(route,'GET',null,login.cookie)).status,403);assert.equal((await f.request(route)).status,401);
  assert.equal((await f.request(route,'GET',null,cookie)).status,200);
 }
 assert.equal(f.calls(),0);
});

test('billing failure explains the recoverable account issue without claiming a code repair or creating active rules',async t=>{
 const f=await fixture(t,{billing:true});
 const session=await f.request('/training/coach/sessions','POST',{title:'计费受限隔离测试'},f.cookie);
 const sent=await f.request('/training/coach/sessions/'+session.data.session.id+'/messages','POST',{content:'为什么刚才没回答？',requestId:'synthetic-billing-1'},f.cookie);
 assert.equal(sent.status,200);assert.match(sent.data.messages.at(-1).content,/余额或计费状态受限/);assert.doesNotMatch(JSON.stringify(sent.data),/PRIVATE|synthetic-repair-model-key/);assert.equal(sent.data.rules.length,0);assert.equal(f.calls(),1);
});
