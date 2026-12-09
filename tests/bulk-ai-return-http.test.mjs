import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createApp} from '../server/app.mjs';
import {now} from '../server/store.mjs';

const endpoint='/api/conversations/return-all-to-ai',password='synthetic-bulk-http-password-2026';
const json=value=>Response.json(value);
async function fixture(t,{authenticate=true,onExternal}={}){
  let secrets={};const sent=[];
  const app=createApp({dbPath:':memory:',seed:false,apiKey:'synthetic-bulk-http-model-key',wechatDebounceMs:100000,
    channelSecretStore:{available:true,load:()=>secrets,save:value=>{secrets=structuredClone(value);}},
    fetchImpl:async(url,options)=>{
      const parsed=new URL(url);if(onExternal){const result=await onExternal(parsed,options);if(result)return result;}
      if(parsed.pathname==='/cgi-bin/stable_token')return json({access_token:'synthetic-bulk-wx-token',expires_in:7200});
      if(parsed.pathname==='/relay/pull')return json({items:[],verifiedAt:now()});
      if(parsed.pathname==='/relay/ack')return json({ok:true});
      if(parsed.pathname==='/channels/ec/commkf/sendmsg'){sent.push(JSON.parse(options.body));return json({errcode:0,msg_id:'synthetic-bulk-sent-'+sent.length});}
      assert.fail('Unexpected external call '+parsed.hostname+parsed.pathname);
    }});
  t.after(()=>app.close());app.server.listen(0,'127.0.0.1');await once(app.server,'listening');const base='http://127.0.0.1:'+app.server.address().port;
  let owner,support,other,pending;
  if(authenticate){
    const setupRequest={headers:{host:'127.0.0.1'},socket:{remoteAddress:'127.0.0.1'}};
    owner=await app.access.setup({username:'bulk_http_owner',password,setupToken:app.access.status(setupRequest).setupToken},{localTrusted:true});
    for(const username of ['bulk_http_support','bulk_http_other'])await app.access.createUser(owner.user,{username,displayName:username,password});
    support=await app.access.login({username:'bulk_http_support',password});other=await app.access.login({username:'bulk_http_other',password});
    pending=await app.access.register({userId:'bulk_http_pending',displayName:'未加入客服',password});
  }
  const request=async(path,body={},session=owner,extraHeaders={},method='POST')=>{
    const response=await fetch(base+path,{method,headers:{'Content-Type':'application/json','X-Local-Token':app.token,
      ...(session?.cookie?{Cookie:session.cookie.split(';')[0]}:{}),...extraHeaders},...(method==='GET'?{}:{body:JSON.stringify(body)})});
    return {status:response.status,data:await response.json()};
  };
  function seedChats(){
    const humanIds=['global-wx','global-dy','global-xhs','global-unlinked'];
    for(const [aid,platform]of [['bulk-account-wx','wechat'],['bulk-account-dy','douyin'],['bulk-account-xhs','xiaohongshu']])app.db.prepare('INSERT INTO channel_accounts VALUES (?,?,?,?,?,?,?)').run(aid,platform,aid,'','',now(),now());
    for(const [index,cid]of [...humanIds,'global-existing-ai'].entries()){
      app.db.prepare('INSERT INTO conversations VALUES (?,?,?,?,?,?,?)').run(cid,cid,null,'seat-presale',cid==='global-existing-ai'?'ai':'human',10+index,now());
      if(index<3)app.db.prepare('INSERT INTO conversation_accounts VALUES (?,?)').run(cid,['bulk-account-wx','bulk-account-dy','bulk-account-xhs'][index]);
    }
    if(owner){app.assignments.assign('global-wx',owner.user,{userId:support.user.id});app.assignments.assign('global-dy',owner.user,{userId:other.user.id});}
    return humanIds;
  }
  const snapshot=()=>({conversations:app.db.prepare('SELECT * FROM conversations ORDER BY id').all(),assignments:app.db.prepare('SELECT * FROM conversation_assignments ORDER BY conversation_id').all(),
    messages:app.db.prepare('SELECT * FROM messages ORDER BY rowid').all(),activity:app.db.prepare('SELECT * FROM conversation_operations ORDER BY rowid').all(),logs:app.db.prepare('SELECT * FROM conversation_assignment_log ORDER BY rowid').all()});
  return {...app,owner,support,other,pending,request,seedChats,snapshot,sent};
}

test('the authenticated owner HTTP operation covers all stores and channels despite selected-filter input, and repeating returns zero',async t=>{
  const f=await fixture(t),ids=f.seedChats(),before=f.snapshot();
  const result=await f.request(endpoint,{accountId:'bulk-account-wx',channel:'wechat',conversationIds:['global-wx']});
  assert.equal(result.status,200);assert.equal(result.data.ok,true);assert.equal(result.data.returnedCount,4);assert.deepEqual([...result.data.conversationIds].sort(),ids.sort());
  for(const cid of ids){
    const row=f.db.prepare('SELECT mode,version FROM conversations WHERE id=?').get(cid);assert.equal(row.mode,'ai');assert.equal(row.version,before.conversations.find(c=>c.id===cid).version+1);
    assert.equal(f.assignments.get(cid).assigned_user_id,null);assert.equal(f.assignments.get(cid).assignment_state,'resolved');
    assert.equal(f.db.prepare("SELECT count(*) n FROM messages WHERE conversation_id=? AND role='system'").get(cid).n,1);
    const activity=await f.request('/api/conversations/'+cid+'/activity',undefined,f.owner,{},'GET');assert.equal(activity.status,200);
    assert.ok(activity.data.items.some(item=>item.kind==='returned-to-ai'&&item.actorId===f.owner.user.id));
  }
  assert.deepEqual(f.db.prepare('SELECT * FROM conversations WHERE id=?').get('global-existing-ai'),before.conversations.find(c=>c.id==='global-existing-ai'));
  const after=f.snapshot(),repeat=await f.request(endpoint,{});assert.equal(repeat.status,200);assert.deepEqual(repeat.data,{ok:true,returnedCount:0,conversationIds:[]});assert.deepEqual(f.snapshot(),after);assert.equal(f.sent.length,0);
});

test('support, pending members, absent sessions, forged roles, disabled owners and missing CSRF cannot perform a global return',async t=>{
  const f=await fixture(t);f.seedChats();const before=f.snapshot();
  for(const [session,status]of [[f.support,403],[f.pending,403],[null,401]]){
    const result=await f.request(endpoint,{role:'owner',actor:{id:f.owner.user.id,role:'owner'}},session);assert.equal(result.status,status);assert.deepEqual(f.snapshot(),before);
  }
  assert.equal((await f.request(endpoint,{},f.owner,{'X-Local-Token':''})).status,403);assert.deepEqual(f.snapshot(),before);
  f.db.prepare('UPDATE access_users SET disabled=1 WHERE id=?').run(f.owner.user.id);
  assert.equal((await f.request(endpoint,{},f.owner)).status,401);assert.deepEqual(f.snapshot(),before);assert.equal(f.sent.length,0);
});

test('a failed marker insertion rolls back the entire HTTP batch instead of reporting partial success',async t=>{
  const f=await fixture(t);f.seedChats();const before=f.snapshot();
  f.db.exec("CREATE TRIGGER synthetic_bulk_marker_failure BEFORE INSERT ON messages WHEN NEW.conversation_id='global-wx' AND NEW.role='system' BEGIN SELECT RAISE(ABORT,'synthetic marker failure'); END");
  const result=await f.request(endpoint,{});assert.equal(result.status,500);assert.deepEqual(f.snapshot(),before);assert.equal(f.db.isTransaction,false);assert.equal(f.sent.length,0);
});

test('requiring a real owner for the global endpoint leaves the existing local and assigned single-conversation return paths intact',async t=>{
  const local=await fixture(t,{authenticate:false});local.seedChats();assert.equal((await local.request(endpoint,{})).status,401);
  assert.equal((await local.request('/api/conversations/global-wx/takeover',{mode:'ai'})).status,200);
  const f=await fixture(t);f.seedChats();
  assert.equal((await f.request('/api/conversations/global-wx/takeover',{mode:'ai'},f.other)).status,409);
  assert.equal((await f.request('/api/conversations/global-wx/takeover',{mode:'ai'},f.support)).status,200);
  assert.equal(f.db.prepare('SELECT mode FROM conversations WHERE id=?').get('global-wx').mode,'ai');
  assert.equal(f.db.prepare('SELECT mode FROM conversations WHERE id=?').get('global-dy').mode,'human');
});

test('a bulk return cancels queued human work and an in-flight old AI draft, then waits for a new buyer message',async t=>{
  const entered=Promise.withResolvers(),release=Promise.withResolvers();let modelCalls=0;
  const modelReply=()=>json({choices:[{finish_reason:'stop',message:{content:JSON.stringify({action:'answer',answerScope:'knowledge',knowledgeCoverage:'complete',conversationIntent:'shopping',
    reply:'本店每天上午9点开始营业。',sourceIds:['bulk-hours'],fixedReplyId:null,actionSourceId:null})}}]});
  const f=await fixture(t,{onExternal:async parsed=>{
    if(parsed.hostname==='dashscope.aliyuncs.com'){modelCalls++;if(modelCalls===1){entered.resolve();return release.promise;}return modelReply();}
  }});
  const account=await f.request('/api/accounts',{name:'合成微信店铺',platform:'wechat'});assert.equal(account.status,201);const aid=account.data.id;
  await f.request('/api/wechat/'+aid+'/setup',{});
  assert.equal((await f.request('/api/wechat/'+aid+'/config',{appId:'wx0123456789abcdef',appSecret:'syntheticBulkShopSecret2026',relayUrl:'https://bulk-relay.example.com'},f.owner,{},'PUT')).status,200);
  assert.equal((await f.request('/api/wechat/'+aid+'/check',{})).status,200);assert.equal((await f.request('/api/wechat/'+aid+'/enabled',{enabled:true})).status,200);
  f.db.prepare('INSERT INTO knowledge(id,product_id,title,body,kind,status,created_at,updated_at) VALUES (?,NULL,?,?,?,?,?,?)').run('bulk-hours','本店营业时间','本店每天上午9点开始营业。','店铺说明','approved',now(),now());
  const incoming=(text,msgId)=>({ToUserName:'gh_synthetic_bulk',FromUserName:'synthetic-bulk-buyer',CreateTime:Math.floor(Date.now()/1000),MsgType:'event',Event:'commkf_send_msg_to_kf',
    msg_event:'EVENT_TYPE_SEND_MSG',msg_type:'text',msg_id:msgId,text:{content:text}});
  f.wechat.ingest(aid,incoming('请问店铺几点开始营业？','bulk-old-question'));const cid=f.db.prepare('SELECT conversation_id FROM wechat_buyers WHERE account_id=?').get(aid).conversation_id;
  const generating=f.wechat.generate(cid);t.after(()=>release.resolve(modelReply()));
  await entered.promise;
  try{
    assert.equal((await f.request('/api/conversations/'+cid+'/takeover',{mode:'human'})).status,200);
    assert.equal((await f.request('/api/conversations/'+cid+'/messages',{role:'human',body:'旧人工草稿不应继续发送'})).status,200);
    const queued=f.db.prepare("SELECT * FROM wechat_outbox WHERE conversation_id=? AND kind='human'").get(cid);assert.equal(queued.status,'queued');
    const result=await f.request(endpoint,{});assert.equal(result.status,200);assert.equal(result.data.returnedCount,1);
    assert.equal(f.db.prepare('SELECT status FROM wechat_outbox WHERE id=?').get(queued.id).status,'cancelled');
    release.resolve(modelReply());await generating;await f.wechat.generate(cid);await f.wechat.sync();
    assert.equal(modelCalls,1);assert.equal(f.sent.length,0);assert.equal(f.db.prepare("SELECT count(*) n FROM messages WHERE conversation_id=? AND role='assistant'").get(cid).n,0);
    f.wechat.ingest(aid,incoming('再问一次店铺几点开始营业？','bulk-new-question'));await f.wechat.generate(cid);await f.wechat.sync();
    assert.equal(modelCalls,2);assert.equal(f.sent.length,1);assert.match(f.sent[0].text.content,/9点/);assert.doesNotMatch(f.sent[0].text.content,/旧人工草稿/);
  }finally{release.resolve(modelReply());await generating;}
});

test('a text part already in flight cannot continue with its remaining product card after the global return',async t=>{
  const entered=Promise.withResolvers(),release=Promise.withResolvers(),wire=[];const native='100010432552';
  const f=await fixture(t,{onExternal:async(parsed,options)=>{
    if(parsed.pathname==='/channels/ec/product/get')return json({errcode:0,product:{product_id:native,title:'04325 合成外套',status:5,spu_code:'04325'}});
    if(parsed.pathname==='/channels/ec/commkf/sendmsg'){
      wire.push(JSON.parse(options.body));if(wire.length===1){entered.resolve();return release.promise;}
      return json({errcode:0,msg_id:'unexpected-extra-part'});
    }
  }});
  const account=await f.request('/api/accounts',{name:'合成多段发送店铺',platform:'wechat'}),aid=account.data.id;
  await f.request('/api/wechat/'+aid+'/setup',{});
  assert.equal((await f.request('/api/wechat/'+aid+'/config',{appId:'wx0123456789abcdef',appSecret:'syntheticBulkShopSecret2026',relayUrl:'https://bulk-relay.example.com'},f.owner,{},'PUT')).status,200);
  assert.equal((await f.request('/api/wechat/'+aid+'/check',{})).status,200);assert.equal((await f.request('/api/wechat/'+aid+'/enabled',{enabled:true})).status,200);
  f.wechat.ingest(aid,{ToUserName:'gh_synthetic_bulk',FromUserName:'synthetic-multipart-buyer',CreateTime:Math.floor(Date.now()/1000),MsgType:'event',Event:'commkf_send_msg_to_kf',
    msg_event:'EVENT_TYPE_SEND_MSG',msg_type:'text',msg_id:'bulk-multipart-question',text:{content:'你好'}});
  const cid=f.db.prepare('SELECT conversation_id FROM wechat_buyers WHERE account_id=?').get(aid).conversation_id;
  assert.equal((await f.request('/api/conversations/'+cid+'/takeover',{mode:'human'})).status,200);
  assert.equal((await f.request('/api/conversations/'+cid+'/messages',{role:'human',body:'给您发这张商品卡',productCardId:native})).status,200);
  const queued=f.db.prepare("SELECT id FROM wechat_outbox WHERE conversation_id=? AND kind='human'").get(cid),sending=f.wechat.sync();
  try{
    await entered.promise;assert.equal(wire.length,1);assert.equal(wire[0].msg_type,'text');
    const result=await f.request(endpoint,{});assert.equal(result.status,200);assert.equal(result.data.returnedCount,1);
    release.resolve(json({errcode:0,msg_id:'first-part-already-in-flight'}));await sending;
    assert.equal(wire.length,1,'The already-started text may complete, but the product card must not follow');
    const row=f.db.prepare('SELECT status,payload FROM wechat_outbox WHERE id=?').get(queued.id);assert.equal(row.status,'cancelled');assert.equal(JSON.parse(row.payload).deliveredParts,1);
    await f.wechat.generate(cid);await f.wechat.sync();assert.equal(wire.length,1);assert.equal(f.db.prepare('SELECT mode FROM conversations WHERE id=?').get(cid).mode,'ai');
  }finally{release.resolve(json({errcode:0,msg_id:'first-part-already-in-flight'}));await sending;}
});
