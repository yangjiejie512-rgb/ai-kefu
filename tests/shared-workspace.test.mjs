import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createApp} from '../server/app.mjs';

// All shops and conversations below are local fixtures. Any call to a platform,
// model, media host, or financial provider is an error in this test suite.
async function workspace(t){
  const external=[];let secrets={};
  const app=createApp({dbPath:':memory:',apiKey:'',
    channelSecretStore:{available:true,load:()=>secrets,save:value=>{secrets=structuredClone(value);}},
    fetchImpl:async input=>{external.push(String(input));assert.fail('Shared workspace test must not call an external service');}});
  app.server.listen(0,'127.0.0.1');await once(app.server,'listening');t.after(()=>app.close());
  const base='http://127.0.0.1:'+app.server.address().port;
  async function request(cookie,path,method='GET',value){
    const response=await fetch(base+'/api'+path,{method,headers:{'X-Local-Token':app.token,'Content-Type':'application/json',...(cookie?{Cookie:cookie}:{})},...(value===undefined?{}:{body:JSON.stringify(value)}),signal:AbortSignal.timeout(5000)});
    return {status:response.status,data:await response.json(),cookie:response.headers.get('set-cookie')?.split(';')[0]};
  }
  const status=await request(null,'/access/status');
  const owner=await request(null,'/access/setup','POST',{username:'shared_owner',displayName:'共享店主',password:'synthetic-shared-owner-password',setupToken:status.data.setupToken});assert.equal(owner.status,201);
  const supports=[];
  for(const n of [1,2]){
    const username='shared_support_'+n,password='synthetic-shared-support-password-'+n;
    const created=await request(owner.cookie,'/access/users','POST',{username,password,displayName:'共享客服'+n});assert.equal(created.status,201);
    const login=await request(null,'/access/login','POST',{username,password});assert.equal(login.status,200);
    supports.push({...created.data,cookie:login.cookie});
  }
  const shops=[];
  for(const [index,platform] of ['wechat','wechat','douyin','kuaishou','xiaohongshu','pinduoduo','baidu'].entries()){
    const account=await request(owner.cookie,'/accounts','POST',{platform,name:'隔离共享店铺'+index});assert.equal(account.status,201);
    const chat=await request(owner.cookie,'/conversations','POST',{accountId:account.data.id,buyer:'隔离买家'+index,seatId:'seat-presale'});assert.equal(chat.status,201);
    shops.push({platform,accountId:account.data.id,cid:chat.data.id});
  }
  return {app,request,owner,supports,shops,external};
}

async function snapshot(f,actor){const value=await f.request(actor.cookie,'/bootstrap');assert.equal(value.status,200);return value.data;}
const findConversation=(state,cid)=>{const row=state.conversations.find(row=>row.id===cid);assert.ok(row,'Conversation is visible in the shared snapshot');return row;};

test('both support logins can read all registered channels, multiple shops and shared owner changes',async t=>{
  const f=await workspace(t),[one,two]=f.supports;
  assert.equal((await f.request(null,'/bootstrap')).status,401);
  for(const actor of [one,two]){
    const state=await snapshot(f,actor);assert.equal(state.currentActor.id,actor.id);
    for(const shop of f.shops){assert.equal(state.accounts.find(a=>a.id===shop.accountId)?.platform,shop.platform);assert.equal(findConversation(state,shop.cid).account_id,shop.accountId);}
    assert.equal(state.wechatConnections.some(connection=>connection.enabled||connection.relayUrl),false);
  }
  const shop=f.shops[4];
  assert.equal((await f.request(f.owner.cookie,'/accounts/'+shop.accountId,'PUT',{name:'店主更新后的店铺名称',notes:'本地共享测试登记'})).status,200);
  const knowledge=await f.request(f.owner.cookie,'/knowledge','POST',{title:'全店共同资料',body:'这是双方应当读取到的已审核测试资料。',kind:'常见问答',status:'approved',scopeType:'global'});assert.equal(knowledge.status,201);
  const fixed=await f.request(f.owner.cookie,'/fixed-replies','POST',{keywords:['隔离共享验证'],reply:'同一套工作台的固定回答',matchMode:'exact',enabled:true});assert.equal(fixed.status,201);
  assert.equal((await f.request(f.owner.cookie,'/settings','PATCH',{storeName:'共享测试工作台'})).status,200);
  assert.equal((await f.request(f.owner.cookie,'/seats/seat-presale','PATCH',{enabled:false})).status,200);
  for(const actor of [one,two]){
    const state=await snapshot(f,actor);
    assert.equal(state.accounts.find(a=>a.id===shop.accountId).name,'店主更新后的店铺名称');
    assert.equal(state.knowledge.find(k=>k.id===knowledge.data.id).body,'这是双方应当读取到的已审核测试资料。');
    assert.equal(state.fixedReplies.find(r=>r.id===fixed.data.id).reply,'同一套工作台的固定回答');
    assert.equal(state.settings.storeName,'共享测试工作台');assert.equal(state.seats.find(s=>s.id==='seat-presale').enabled,false);
  }
  assert.deepEqual(f.external,[]);
});

test('a colleague can observe messages, buyer remarks and reassignment without gaining write access',async t=>{
  const f=await workspace(t),[one,two]=f.supports,{cid}=f.shops[2];
  assert.equal((await f.request(one.cookie,'/conversations/'+cid+'/assignment','POST',{action:'claim'})).status,200);
  assert.equal((await f.request(one.cookie,'/conversations/'+cid+'/takeover','POST',{mode:'human'})).status,200);
  assert.equal((await f.request(one.cookie,'/conversations/'+cid+'/buyer','PUT',{remark:'双方可见的核实备注'})).status,200);
  assert.equal((await f.request(one.cookie,'/conversations/'+cid+'/messages','POST',{role:'human',body:'共享会话中的客服一回复'})).status,200);
  let state=await snapshot(f,two),conversation=findConversation(state,cid);
  assert.equal(conversation.buyer,'双方可见的核实备注');assert.equal(conversation.assigned_user_id,one.id);assert.equal(conversation.mode,'human');
  const message=state.messages.find(m=>m.conversation_id===cid&&m.body==='共享会话中的客服一回复');assert.ok(message);assert.equal(message.meta.senderUserId,one.id);
  assert.equal((await f.request(two.cookie,'/conversations/'+cid+'/takeover','POST',{mode:'human'})).status,409);
  assert.equal((await f.request(two.cookie,'/conversations/'+cid+'/messages','POST',{role:'human',body:'禁止重复接待的回复'})).status,409);
  const reassigned=await f.request(f.owner.cookie,'/conversations/'+cid+'/assignment','POST',{action:'assign',userId:two.id,expectedVersion:conversation.assignment_version});assert.equal(reassigned.status,200);
  assert.equal((await f.request(one.cookie,'/conversations/'+cid+'/messages','POST',{role:'human',body:'旧客服不得继续回复'})).status,409);
  assert.equal((await f.request(two.cookie,'/conversations/'+cid+'/messages','POST',{role:'human',body:'共享会话中的客服二回复'})).status,200);
  state=await snapshot(f,one);conversation=findConversation(state,cid);assert.equal(conversation.assigned_user_id,two.id);
  assert.ok(state.messages.some(m=>m.conversation_id===cid&&m.body==='共享会话中的客服二回复'&&m.meta.senderUserId===two.id));
  assert.equal(state.messages.some(m=>m.body==='禁止重复接待的回复'||m.body==='旧客服不得继续回复'),false);assert.deepEqual(f.external,[]);
});

test('an assigned support colleague can hand the same human conversation and history to an online teammate',async t=>{
  const f=await workspace(t),[one,two]=f.supports,{cid}=f.shops[2],path='/conversations/'+cid;
  assert.equal((await f.request(one.cookie,path+'/takeover','POST',{mode:'human'})).status,200);
  assert.equal((await f.request(one.cookie,path+'/messages','POST',{role:'human',body:'保留原有人工回复'})).status,200);
  const before=await snapshot(f,one),assigned=findConversation(before,cid);
  const originalHistory=before.messages.filter(message=>message.conversation_id===cid);
  const transfer={action:'transfer',userId:two.id,expectedVersion:assigned.assignment_version};
  assert.equal((await f.request(two.cookie,path+'/assignment','POST',transfer)).status,403);
  assert.equal((await f.request(one.cookie,path+'/assignment','POST',transfer)).status,409);
  assert.equal((await f.request(two.cookie,'/agents/presence','POST',{status:'away'})).status,200);
  const waiting=await f.request(one.cookie,path+'/assignment','POST',transfer);
  assert.equal(waiting.status,200);
  assert.deepEqual([waiting.data.assigned_user_id,waiting.data.assignment_kind,waiting.data.assignment_state],[two.id,'transfer','waiting']);
  const arrival=await snapshot(f,two),incoming=findConversation(arrival,cid);
  assert.deepEqual([incoming.id,incoming.mode,incoming.account_id],[cid,'human',assigned.account_id]);
  assert.deepEqual(arrival.messages.filter(message=>message.conversation_id===cid),originalHistory);
  assert.equal((await f.request(one.cookie,path+'/messages','POST',{role:'human',body:'原客服不能继续回复'})).status,409);
  const accept={action:'accept-transfer',expectedVersion:waiting.data.assignment_version};
  assert.equal((await f.request(one.cookie,path+'/assignment','POST',accept)).status,403);
  const active=await f.request(two.cookie,path+'/assignment','POST',accept);
  assert.equal(active.status,200);
  assert.equal(active.data.assignment_state,'active');
  assert.equal((await f.request(two.cookie,path+'/assignment','POST',accept)).status,409);
  assert.deepEqual((await snapshot(f,two)).messages.filter(message=>message.conversation_id===cid),originalHistory);
  assert.equal((await f.request(two.cookie,path+'/messages','POST',{role:'human',body:'接续人工回复'})).status,200);
  const final=await snapshot(f,one);
  assert.equal(findConversation(final,cid).assigned_user_id,two.id);
  assert.ok(final.messages.some(message=>message.conversation_id===cid&&message.body==='接续人工回复'&&message.meta.senderUserId===two.id));
  const activity=(await f.request(two.cookie,path+'/activity')).data.items;
  assert.ok(activity.some(item=>item.actorName==='共享客服1'&&item.detail==='转交给：共享客服2'));
  assert.ok(activity.some(item=>item.actorName==='共享客服2'&&item.detail==='接收同事转交的会话'));
  assert.deepEqual(f.external,[]);
});

test('transfer leaves queued replies and chat history intact and waits for pending human delivery',async t=>{
  const f=await workspace(t),[one,two]=f.supports,shop=f.shops[0],{app}=f;
  assert.equal((await f.request(f.owner.cookie,'/wechat/'+shop.accountId+'/setup','POST',{})).status,200);
  app.wechat.ingest(shop.accountId,{ToUserName:'synthetic_shop',FromUserName:'synthetic_transfer_buyer',CreateTime:Math.floor(Date.now()/1000),MsgType:'event',Event:'commkf_send_msg_to_kf',msg_event:'EVENT_TYPE_SEND_MSG',msg_id:'transfer-test-buyer-message',msg_type:'text',text:{content:'原有买家消息'}});
  const cid=app.db.prepare("SELECT conversation_id FROM wechat_buyers WHERE open_id='synthetic_transfer_buyer'").get().conversation_id,path='/conversations/'+cid;
  assert.equal((await f.request(one.cookie,path+'/takeover','POST',{mode:'human'})).status,200);
  assert.equal((await f.request(two.cookie,'/agents/presence','POST',{status:'online'})).status,200);
  const assigned=findConversation(await snapshot(f,one),cid),stamp=new Date().toISOString();
  const message='synthetic-transfer-test-queued';
  app.db.prepare('INSERT INTO messages VALUES (?,?,?,?,?,?)').run(message,cid,'human','原有排队回复',JSON.stringify({delivery:'queued',senderUserId:one.id}),stamp);
  app.db.prepare('INSERT INTO wechat_outbox(id,account_id,conversation_id,message_id,open_id,kind,payload,status,retry_at,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)')
    .run(message,shop.accountId,cid,message,'synthetic_transfer_buyer','human',JSON.stringify({content:'原有排队回复'}),'queued',Date.now()+60_000,stamp);
  const queued=()=>app.db.prepare('SELECT * FROM wechat_outbox WHERE id=?').get(message);
  const transfer={action:'transfer',userId:two.id,expectedVersion:assigned.assignment_version};
  const before=queued(),blocked=await f.request(one.cookie,path+'/assignment','POST',transfer);
  assert.equal(blocked.status,409);
  assert.match(blocked.data.error,/待发送的人工回复/);
  assert.deepEqual(queued(),before);
  assert.equal(findConversation(await snapshot(f,one),cid).assignment_version,assigned.assignment_version);
  app.db.prepare("UPDATE wechat_outbox SET status='sent' WHERE id=?").run(message);
  const sent=queued();
  // This unrelated pending wait would be cancelled by the existing takeover operation.
  const wait='synthetic-transfer-test-wait';
  app.db.prepare('INSERT INTO messages VALUES (?,?,?,?,?,?)').run(wait,cid,'assistant','原有等候提示',JSON.stringify({action:'handoff',delivery:'queued',handoffBlocking:true}),stamp);
  app.db.prepare('INSERT INTO wechat_outbox(id,account_id,conversation_id,message_id,open_id,kind,payload,status,retry_at,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)')
    .run(wait,shop.accountId,cid,wait,'synthetic_transfer_buyer','wait',JSON.stringify({content:'原有等候提示'}),'queued',Date.now()+60_000,stamp);
  const waiting=await f.request(one.cookie,path+'/assignment','POST',transfer);
  assert.equal(waiting.status,200);
  assert.equal((await f.request(two.cookie,path+'/assignment','POST',{action:'accept-transfer',expectedVersion:waiting.data.assignment_version})).status,200);
  assert.deepEqual(queued(),sent);
  assert.equal(app.db.prepare('SELECT status FROM wechat_outbox WHERE id=?').get(wait).status,'queued');
  assert.deepEqual(f.external,[]);
});

test('simultaneous claims have one winner and stale assignment versions cannot overwrite the winner',async t=>{
  const f=await workspace(t),{cid}=f.shops[3],initial=findConversation(await snapshot(f,f.owner),cid);
  const attempts=await Promise.all(f.supports.map(actor=>f.request(actor.cookie,'/conversations/'+cid+'/assignment','POST',{action:'claim',expectedVersion:initial.assignment_version})));
  assert.deepEqual(attempts.map(r=>r.status).sort(),[200,409]);
  const winner=f.supports[attempts.findIndex(r=>r.status===200)],loser=f.supports[attempts.findIndex(r=>r.status===409)];
  const actual=findConversation(await snapshot(f,loser),cid);assert.equal(actual.assigned_user_id,winner.id);
  assert.equal((await f.request(f.owner.cookie,'/conversations/'+cid+'/assignment','POST',{action:'assign',userId:loser.id,expectedVersion:initial.assignment_version})).status,409);
  assert.equal((await f.request(loser.cookie,'/conversations/'+cid+'/assignment','POST',{action:'release',expectedVersion:actual.assignment_version})).status,403);
  assert.equal((await f.request(loser.cookie,'/conversations/'+cid+'/takeover','POST',{mode:'human'})).status,409);
  assert.equal(findConversation(await snapshot(f,winner),cid).assigned_user_id,winner.id);assert.deepEqual(f.external,[]);
});

test('sharing visibility preserves owner-only configuration, account and financial execution permissions',async t=>{
  const f=await workspace(t),[one]=f.supports,shop=f.shops[0];
  const blocked=[
    ['/accounts','POST',{platform:'douyin',name:'客服不能创建店铺'}],
    ['/accounts/'+shop.accountId,'PUT',{name:'客服不能更改店铺登记'}],
    ['/knowledge','POST',{title:'不能保存的资料',body:'仅店主维护',status:'approved'}],
    ['/settings','PATCH',{storeName:'客服不能更改接待规则'}],
    ['/seats/seat-presale','PATCH',{enabled:false}],
    ['/access/users','POST',{username:'forbidden_support',password:'synthetic-forbidden-password'}],
    ['/access/releases','POST',{version:'99.0.0',notes:'客服不能发布更新'}],
    ['/conversations/'+shop.cid+'/aftersales/execute','POST',{planId:'not-a-real-plan',confirm:true}],
  ];
  for(const [path,method,value] of blocked)assert.equal((await f.request(one.cookie,path,method,value)).status,403,path+' remains owner-only');
  assert.equal((await f.request(one.cookie,'/bootstrap')).status,200);assert.deepEqual(f.external,[]);
});


test('shared operation history names the real colleague and is readable without taking their conversation',async t=>{
  const f=await workspace(t),[one,two]=f.supports,{cid}=f.shops[2];
  assert.equal((await f.request(one.cookie,'/conversations/'+cid+'/takeover','POST',{mode:'human'})).status,200);
  assert.equal((await f.request(one.cookie,'/conversations/'+cid+'/messages','POST',{role:'human',body:'共享记录测试回复'})).status,200);
  assert.equal((await f.request(one.cookie,'/conversations/'+cid+'/buyer','PUT',{remark:'共享备注测试'})).status,200);
  const history=await f.request(two.cookie,'/conversations/'+cid+'/activity');assert.equal(history.status,200);
  for(const kind of ['assignment','takeover','reply','renamed'])assert.ok(history.data.items.some(item=>item.kind===kind&&item.actorName==='共享客服1'));
  assert.equal((await f.request(null,'/conversations/'+cid+'/activity')).status,401);
  assert.equal((await f.request(two.cookie,'/conversations/missing/activity')).status,404);
  const unrelated=await f.request(two.cookie,'/conversations/'+f.shops[3].cid+'/activity');assert.equal(unrelated.status,200);assert.equal(unrelated.data.items.length,0);
  assert.equal((await f.request(two.cookie,'/conversations/'+cid+'/activity','POST',{actorId:one.id,kind:'takeover'})).status,403);
  assert.deepEqual(f.external,[]);
});
