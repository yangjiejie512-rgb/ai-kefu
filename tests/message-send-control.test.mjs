import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createApp} from '../server/app.mjs';
import {cancelUnsubmittedHumanMessage} from '../server/message-send-control.mjs';

const stamp=()=>new Date().toISOString();
const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a6X8AAAAASUVORK5CYII=';
const password='synthetic-send-control-password';
function deferred(){let resolve;const promise=new Promise(done=>{resolve=done;});return{promise,resolve};}

// Every channel, credential, buyer and platform receipt below is synthetic.
// Requests use an in-memory database and a loopback HTTP server. No live API
// is called, and an unlisted platform path fails immediately.
async function fixture(t,{onSend,onUpload}={}){
  let secrets={};const sent=[],uploads=[],external=[];
  let app;
  app=createApp({dbPath:':memory:',seed:false,apiKey:'',wechatDebounceMs:1_000_000,
    channelSecretStore:{available:true,load:()=>secrets,save:value=>{secrets=structuredClone(value);}},
    fetchImpl:async(input,options={})=>{
      const path=new URL(input).pathname;external.push(path);
      assert.equal(/recall|revoke|delete/i.test(path),false,'Cancelling a queue entry must not call a platform recall');
      if(path==='/cgi-bin/stable_token')return Response.json({access_token:'synthetic-send-control-token',expires_in:7200});
      if(path==='/relay/pull')return Response.json({items:[],verifiedAt:stamp()});
      if(path==='/relay/ack')return Response.json({ok:true});
      if(path==='/channels/ec/product/list/get')return Response.json({errcode:0,product_ids:[],total_num:0,next_key:''});
      if(path==='/channels/ec/commkf/cosupload'){
        uploads.push(options.body);
        return onUpload?onUpload({app,form:options.body,uploads}):Response.json({errcode:0,cos_url:'https://channels.weixin.qq.com/shop/commkf/downloadmedia?synthetic=send-control-'+uploads.length});
      }
      if(path==='/channels/ec/commkf/sendmsg'){
        const body=JSON.parse(options.body);sent.push(body);
        const row=app.db.prepare('SELECT * FROM wechat_outbox WHERE id=?').get(body.request_id.replace(/-image(?:-\d+)?$/,''));
        assert.ok(row,'The outgoing request keeps a stable synthetic queue ID');
        const payload=JSON.parse(row.payload),meta=JSON.parse(app.db.prepare('SELECT meta FROM messages WHERE id=?').get(row.message_id).meta);
        assert.equal(payload.sendAttemptStarted,true,'Submission is persisted before the mocked HTTP request starts');
        assert.ok(Number.isFinite(Date.parse(meta.sendAttemptStartedAt)),'The uncertain-submission marker is durable before any response');
        return onSend?onSend({app,body,sent}):Response.json({errcode:0,msg_id:'92233720368547758'+String(sent.length).padStart(2,'0')});
      }
      assert.fail('Unexpected isolated platform request '+path);
    }});
  app.server.listen(0,'127.0.0.1');await once(app.server,'listening');t.after(()=>app.close());
  const origin='http://127.0.0.1:'+app.server.address().port;
  async function request(path,method='GET',value,cookie){
    const response=await fetch(origin+'/api'+path,{method,headers:{'X-Local-Token':app.token,'Content-Type':'application/json',...(cookie?{Cookie:cookie}:{})},
      ...(value===undefined?{}:{body:JSON.stringify(value)}),signal:AbortSignal.timeout(5000)});
    return{status:response.status,data:await response.json(),cookie:response.headers.get('set-cookie')?.split(';')[0]};
  }
  const status=await request('/access/status');
  const owner=await request('/access/setup','POST',{userId:'synthetic_send_control_owner',displayName:'合成发送测试店主',password,setupToken:status.data.setupToken});
  assert.equal(owner.status,201);const auth=(path,method='GET',body)=>request(path,method,body,owner.cookie);
  const account=await auth('/accounts','POST',{platform:'wechat',name:'合成取消发送店'});assert.equal(account.status,201);const aid=account.data.id;
  assert.equal((await auth('/wechat/'+aid+'/setup','POST',{})).status,200);
  assert.equal((await auth('/wechat/'+aid+'/config','PUT',{appId:'wx0123456789abcdef',appSecret:'0123456789abcdef0123456789abcdef',relayUrl:'https://synthetic-send-control.example.com'})).status,200);
  assert.equal((await auth('/wechat/'+aid+'/check','POST',{})).status,200);
  assert.equal((await auth('/wechat/'+aid+'/enabled','POST',{enabled:true})).status,200);
  let serial=0;
  async function chat(){
    const response=await auth('/conversations','POST',{accountId:aid,buyer:'合成取消发送买家'+(++serial),seatId:'seat-presale'});assert.equal(response.status,201);
    const cid=response.data.id;app.db.prepare("UPDATE conversations SET mode='human' WHERE id=?").run(cid);
    app.db.prepare('INSERT INTO wechat_buyers VALUES (?,?,?,?,?)').run(aid,'synthetic-send-buyer-'+serial,cid,Math.floor(Date.now()/1000),0);
    assert.equal((await auth('/conversations/'+cid+'/assignment','POST',{action:'assign',userId:owner.data.user.id})).status,200);
    return cid;
  }
  const cid=await chat();
  const enqueue=(body='这是合成人工回复',{conversationId=cid,sender=owner.data.user.id,role='human',meta={}}={})=>app.wechat.enqueue(conversationId,role,body,{senderUserId:sender,senderName:'合成客服',...meta});
  const saved=mid=>{const message=app.db.prepare('SELECT * FROM messages WHERE id=?').get(mid),outbox=app.db.prepare('SELECT * FROM wechat_outbox WHERE message_id=?').get(mid);return{...message,meta:JSON.parse(message.meta),outbox,payload:JSON.parse(outbox.payload)};};
  function patch(mid,{meta,payload,outbox}={}){
    const row=saved(mid);
    if(meta)app.db.prepare('UPDATE messages SET meta=? WHERE id=?').run(JSON.stringify({...row.meta,...meta}),mid);
    if(payload)app.db.prepare('UPDATE wechat_outbox SET payload=? WHERE message_id=?').run(JSON.stringify({...row.payload,...payload}),mid);
    for(const [column,value] of Object.entries(outbox||{})){assert.ok(['status','attempts','account_id','open_id'].includes(column));app.db.prepare('UPDATE wechat_outbox SET '+column+'=? WHERE message_id=?').run(value,mid);}
  }
  const cancel=(mid,conversationId=cid,cookie=owner.cookie)=>request('/conversations/'+conversationId+'/messages/'+mid+'/cancel-send','POST',{},cookie);
  async function colleague(n,{member=true}={}){
    const userId='synthetic_send_control_staff_'+n,registered=await request('/access/register','POST',{userId,displayName:'合成客服'+n,password});assert.equal(registered.status,201);
    if(member){assert.equal((await auth('/access/invitations','POST',{userId})).status,200);assert.equal((await request('/access/invitations/accept','POST',{},registered.cookie)).status,200);}
    return{id:registered.data.user.id,cookie:registered.cookie};
  }
  return{app,request,auth,aid,cid,owner,sent,uploads,external,chat,enqueue,saved,patch,cancel,colleague};
}

test('HTTP cancellation preserves raw text, is idempotent and prevents every later platform send',async t=>{
  const f=await fixture(t),body='原始人工文字/::)\n[捂脸]',mid=f.enqueue(body),before=f.saved(mid);
  assert.equal(before.payload.sendCancellationVersion,1);assert.equal(before.meta.sendCancellationVersion,1);
  const first=await f.cancel(mid);assert.equal(first.status,200);assert.equal(first.data.cancelled,true);assert.equal(first.data.platformRecalled,false);
  const second=await f.cancel(mid);assert.equal(second.status,200);assert.equal(second.data.cancelledAt,first.data.cancelledAt);
  assert.equal(f.app.db.prepare("SELECT count(*) AS n FROM conversation_operations WHERE conversation_id=? AND kind='send-cancelled'").get(f.cid).n,1);
  const after=f.saved(mid);assert.equal(after.body,body);assert.equal(after.outbox.status,'cancelled');assert.equal(after.meta.cancelSource,'manual');
  assert.equal(after.meta.cancelledBy,f.owner.data.user.id);assert.equal(after.meta.delivery,'cancelled');assert.equal(after.payload.sendAttemptStarted,undefined);
  await f.app.wechat.sync();assert.deepEqual(f.sent,[]);assert.deepEqual(f.uploads,[]);
  assert.equal(f.app.db.prepare('SELECT count(*) AS n FROM messages WHERE conversation_id=?').get(f.cid).n,1,'Cancellation keeps the original record and adds no AI answer');
});

test('only the current conversation, shop, buyer and an unsubmitted new human queue entry can be cancelled',async t=>{
  const f=await fixture(t),owner={id:f.owner.data.user.id,role:'owner'},buyer=f.app.wechat.remote(f.cid);
  const blocked=[
    [{payload:{sendCancellationVersion:null}},'MESSAGE_SUBMISSION_UNCERTAIN'],
    [{meta:{sendCancellationVersion:null}},'MESSAGE_SUBMISSION_UNCERTAIN'],
    [{payload:{sendAttemptStarted:true}},'MESSAGE_ALREADY_SUBMITTED'],
    [{meta:{sendAttemptStartedAt:stamp()}},'MESSAGE_ALREADY_SUBMITTED'],
    [{payload:{deliveredParts:1}},'MESSAGE_ALREADY_SUBMITTED'],
    [{meta:{wechatSentParts:[{msgId:'synthetic-existing-receipt',kind:'text'}]}},'MESSAGE_ALREADY_SUBMITTED'],
    [{outbox:{attempts:1}},'MESSAGE_ALREADY_SUBMITTED'],
    [{outbox:{status:'sent'}},'MESSAGE_ALREADY_SUBMITTED'],
    [{outbox:{status:'failed'}},'MESSAGE_ALREADY_SUBMITTED'],
    [{outbox:{open_id:'synthetic-other-buyer'}},'MESSAGE_SCOPE_CHANGED'],
  ];
  for(const [change,code] of blocked){
    const mid=f.enqueue('需要保留的原始文字');f.patch(mid,change);const before=f.saved(mid);
    assert.throws(()=>cancelUnsubmittedHumanMessage({db:f.app.db,cid:f.cid,mid,actor:owner,buyer}),error=>error.code===code,JSON.stringify(change));
    assert.deepEqual(f.saved(mid),before,'Rejected cancellation must not alter body, payload or metadata');
  }
  const active=f.enqueue();assert.throws(()=>cancelUnsubmittedHumanMessage({db:f.app.db,cid:f.cid,mid:active,actor:owner,buyer,isDeliveryActive:true}),error=>error.code==='MESSAGE_ALREADY_SUBMITTED');
  const foreign=f.enqueue();assert.throws(()=>cancelUnsubmittedHumanMessage({db:f.app.db,cid:f.cid,mid:foreign,actor:owner,buyer:{...buyer,account_id:'synthetic-other-account'}}),error=>error.code==='MESSAGE_SCOPE_CHANGED');
  const otherCid=await f.chat();assert.equal((await f.cancel(foreign,otherCid)).status,404);
  const ai=f.enqueue('合成AI等待内容',{role:'assistant',meta:{action:'answer'}});assert.equal((await f.cancel(ai)).status,400);assert.equal(f.saved(ai).outbox.status,'queued');
});

test('membership, assignee and message author are enforced before an HTTP cancellation is committed',async t=>{
  const f=await fixture(t),one=await f.colleague(1),two=await f.colleague(2),pending=await f.colleague(3,{member:false});
  assert.equal((await f.auth('/conversations/'+f.cid+'/assignment','POST',{action:'assign',userId:one.id})).status,200);
  const own=f.enqueue('客服一自己的回复',{sender:one.id});assert.equal((await f.cancel(own,f.cid,two.cookie)).status,409);
  assert.equal((await f.cancel(own,f.cid,pending.cookie)).status,403);assert.equal(f.saved(own).outbox.status,'queued');
  assert.equal((await f.cancel(own,f.cid,one.cookie)).status,200);
  const another=f.enqueue('客服二的回复',{sender:two.id});assert.equal((await f.cancel(another,f.cid,one.cookie)).status,403);
  assert.equal(f.saved(another).outbox.status,'queued');
  assert.equal((await f.auth('/conversations/'+f.cid+'/assignment','POST',{action:'assign',userId:f.owner.data.user.id})).status,200);
  // Reassignment deliberately cancels the old queue through the established
  // takeover path. Seed the author mismatch only after the new owner binding.
  const ownerControlled=f.enqueue('店主核对的其他作者待发回复',{sender:two.id});
  assert.equal((await f.cancel(ownerControlled)).status,200,'An assigned owner can cancel another sender’s still-unsubmitted human message');
  assert.equal((await f.auth('/conversations/'+f.cid+'/assignment','POST',{action:'assign',userId:one.id})).status,200);
  const revoked=f.enqueue('即将失去权限的客服回复',{sender:one.id});
  assert.equal((await f.auth('/access/invitations/'+one.id+'/revoke','POST',{})).status,200);
  assert.equal((await f.cancel(revoked,f.cid,one.cookie)).status,403);assert.equal(f.saved(revoked).outbox.status,'queued');
});

test('once sendmsg starts its durable marker blocks cancellation while the platform response is still pending',async t=>{
  const started=deferred(),release=deferred();let first=true;
  const f=await fixture(t,{onSend:async()=>{if(first){first=false;started.resolve();await release.promise;}return Response.json({errcode:0,msg_id:'9223372036854775807'});}}),mid=f.enqueue('网络在途的人工文字');
  const sending=f.app.wechat.sync();t.after(async()=>{release.resolve();await sending;});await started.promise;
  const queued=f.saved(mid);assert.equal(queued.outbox.status,'queued');assert.equal(queued.payload.sendAttemptStarted,true);assert.ok(queued.meta.sendAttemptStartedAt);
  const response=await f.cancel(mid);assert.equal(response.status,409);assert.equal(f.saved(mid).outbox.status,'queued');
  release.resolve();await sending;const delivered=f.saved(mid);assert.equal(delivered.outbox.status,'sent');
  assert.deepEqual(delivered.meta.wechatSentParts,[{msgId:'9223372036854775807',kind:'text'}]);
  assert.equal((await f.cancel(mid)).status,409);assert.equal(f.sent.length,1);
});

test('a lost response keeps submission uncertain and cannot be converted into a claimed unsent cancellation',async t=>{
  const f=await fixture(t,{onSend:()=>{throw new Error('synthetic lost platform response');}}),mid=f.enqueue('模拟响应丢失');
  await f.app.wechat.sync();const row=f.saved(mid);
  assert.equal(row.outbox.status,'queued');assert.equal(row.outbox.attempts,1);assert.equal(row.payload.sendAttemptStarted,true);assert.ok(row.meta.sendAttemptStartedAt);
  assert.equal((await f.cancel(mid)).status,409);assert.equal(f.saved(mid).body,'模拟响应丢失');assert.equal(f.saved(mid).outbox.status,'queued');assert.equal(f.sent.length,1);
});

test('multipart receipts preserve exact platform IDs and the correct asset source and index for quoted images',async t=>{
  const f=await fixture(t),assets=[];
  for(const name of ['合成图片一','合成图片二']){const image=await f.auth('/chat-images','POST',{name,mimeType:'image/png',data:png});assert.equal(image.status,201);assets.push(image.data);}
  const mid=f.enqueue('文字加两张图片',{meta:{images:assets}});await f.app.wechat.sync();
  const row=f.saved(mid);assert.equal(row.outbox.status,'sent');assert.equal(row.body,'文字加两张图片');
  assert.deepEqual(f.sent.map(part=>part.msg_type),['text','image','image']);assert.equal(f.uploads.length,2);
  assert.deepEqual(row.meta.wechatSentParts,[
    {msgId:'9223372036854775801',kind:'text'},
    {msgId:'9223372036854775802',kind:'image',assetId:assets[0].id,assetSource:'chat'},
    {msgId:'9223372036854775803',kind:'image',assetId:assets[1].id,assetSource:'chat'},
  ]);
  assert.equal(row.payload.deliveredParts,3);assert.equal((await f.cancel(mid)).status,409);
});

test('a partially delivered reply keeps confirmed receipts and cannot cancel its remaining uncertain part',async t=>{
  let imageAttempts=0;const f=await fixture(t,{onSend:({body})=>{
    if(body.msg_type==='image'&&!imageAttempts++)throw new Error('synthetic image receipt loss');
    return Response.json({errcode:0,msg_id:body.msg_type==='image'?'9223372036854775802':'9223372036854775801'});
  }});
  const image=await f.auth('/chat-images','POST',{name:'合成部分发送图片',mimeType:'image/png',data:png});assert.equal(image.status,201);
  const mid=f.enqueue('已确认文字，图片状态未知',{meta:{images:[image.data]}});await f.app.wechat.sync();
  const row=f.saved(mid);assert.equal(row.outbox.status,'queued');assert.equal(row.payload.deliveredParts,1);assert.equal(row.outbox.attempts,1);
  assert.deepEqual(row.meta.wechatSentParts,[{msgId:'9223372036854775801',kind:'text'}]);
  assert.equal((await f.cancel(mid)).status,409);assert.equal(f.saved(mid).outbox.status,'queued');assert.equal(f.sent.length,2);
  f.app.db.prepare('UPDATE wechat_outbox SET retry_at=0 WHERE message_id=?').run(mid);await f.app.wechat.sync();
  assert.deepEqual(f.sent.map(part=>part.msg_type),['text','image','image']);assert.equal(f.sent[1].request_id,f.sent[2].request_id);
  assert.deepEqual(f.saved(mid).meta.wechatSentParts,[{msgId:'9223372036854775801',kind:'text'},
    {msgId:'9223372036854775802',kind:'image',assetId:image.data.id,assetSource:'chat'}]);
  assert.equal(f.saved(mid).outbox.status,'sent');assert.equal(f.uploads.length,1,'Retry uses the uploaded media and sends only its unconfirmed part');
});

test('image-only receipts distinguish approved knowledge and chat assets without a phantom text offset',async t=>{
  const f=await fixture(t),at=stamp(),knowledgeId='synthetic-send-knowledge',chartId='synthetic-send-chart';
  f.app.db.prepare('INSERT INTO knowledge VALUES (?,?,?,?,?,?,?,?)').run(knowledgeId,null,'合成已审核图片说明','合成尺码图','尺码版型','approved',at,at);
  f.app.db.prepare('INSERT INTO knowledge_accounts VALUES (?,?)').run(knowledgeId,f.aid);
  f.app.db.prepare('INSERT INTO knowledge_images VALUES (?,?,?,?,?)').run(chartId,knowledgeId,'合成尺码图',Buffer.from(png,'base64'),at);
  const image=await f.auth('/chat-images','POST',{name:'合成无文字回复图片',mimeType:'image/png',data:png});assert.equal(image.status,201);
  const mid=f.enqueue('',{meta:{attachments:[{id:chartId}],images:[image.data]}});await f.app.wechat.sync();
  assert.deepEqual(f.sent.map(part=>part.msg_type),['image','image']);assert.equal(f.saved(mid).outbox.status,'sent');
  assert.deepEqual(f.saved(mid).meta.wechatSentParts,[
    {msgId:'9223372036854775801',kind:'image',assetId:chartId,assetSource:'knowledge'},
    {msgId:'9223372036854775802',kind:'image',assetId:image.data.id,assetSource:'chat'},
  ]);
});
