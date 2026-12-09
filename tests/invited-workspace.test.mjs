import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import {createApp} from '../server/app.mjs';

const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a6X8AAAAASUVORK5CYII=','base64');
const password='synthetic-invitation-password-2026';

async function fixture(t){
  const external=[];
  const app=createApp({dbPath:':memory:',seed:false,apiKey:'',fetchImpl:async input=>{external.push(String(input));assert.fail('Invitation tests must not call any external or business API');}});
  app.server.listen(0,'127.0.0.1');await once(app.server,'listening');t.after(()=>app.close());
  const base='http://127.0.0.1:'+app.server.address().port;
  async function request(cookie,path,method='GET',value,headers={}){
    const response=await fetch(base+'/api'+path,{method,headers:{'X-Local-Token':app.token,'Content-Type':'application/json',...(cookie?{Cookie:cookie}:{}),...headers},...(value===undefined?{}:{body:JSON.stringify(value)}),signal:AbortSignal.timeout(5000)});
    return {status:response.status,data:await response.json(),cookie:response.headers.get('set-cookie')?.split(';')[0]};
  }
  const status=await request(null,'/access/status');
  const owner=await request(null,'/access/setup','POST',{userId:'invitation_fixture_owner',displayName:'邀请测试店主',password,setupToken:status.data.setupToken});
  assert.equal(owner.status,201);assert.ok(owner.cookie);assert.equal(owner.data.storeAccess,true);
  const colleagues=[];
  for(const n of [1,2]){
    const userId='invitation_fixture_support_'+n;
    const registered=await request(null,'/access/register','POST',{userId,displayName:'邀请测试客服'+n,password});
    assert.equal(registered.status,201);assert.ok(registered.cookie);assert.equal(registered.data.user.role,'support');
    assert.equal(registered.data.user.userId,userId);assert.notEqual(registered.data.user.id,userId);
    colleagues.push({id:registered.data.user.id,userId:registered.data.user.userId,cookie:registered.cookie,registered:registered.data});
  }
  const accounts=[],chats=[];
  for(const [index,platform] of ['wechat','douyin'].entries()){
    const account=await request(owner.cookie,'/accounts','POST',{platform,name:'邀请测试渠道'+index});assert.equal(account.status,201);accounts.push(account.data.id);
    const chat=await request(owner.cookie,'/conversations','POST',{accountId:account.data.id,buyer:'同名隔离买家',seatId:'seat-presale'});assert.equal(chat.status,201);chats.push(chat.data.id);
  }
  const cid=chats[0],now=new Date().toISOString(),imageMessage=randomUUID(),latestMessage=randomUUID();
  const source='https://channels.weixin.qq.com/shop/commkf/downloadmedia?encrypted_param=synthetic_invite_fixture';
  // The media is pre-cached in this memory database. Even its positive reads
  // cannot contact WeChat, a media host, or another external service.
  app.db.prepare('INSERT INTO wechat_buyers VALUES (?,?,?,?,?)').run(accounts[0],'synthetic_invitation_buyer',cid,Math.floor(Date.now()/1000),0);
  app.db.prepare('INSERT INTO messages VALUES (?,?,?,?,?,?)').run(imageMessage,cid,'buyer','[买家发送了图片]',JSON.stringify({remote:true,msgType:'image',mediaUrl:source}),now);
  app.db.prepare('INSERT INTO messages VALUES (?,?,?,?,?,?)').run(latestMessage,cid,'buyer','隔离的第二条买家消息','{}',now);
  app.db.prepare('INSERT INTO wechat_buyer_media(message_id,conversation_id,account_id,source_url,kind,mime_type,name,media,created_at,accessed_at) VALUES (?,?,?,?,?,?,?,?,?,?)').run(imageMessage,cid,accounts[0],source,'image','image/png','fixture.png',png,now,now);
  const asset=await request(owner.cookie,'/chat-images','POST',{name:'synthetic-avatar.png',mimeType:'image/png',data:png.toString('base64')});assert.equal(asset.status,201);
  app.db.prepare('INSERT INTO conversation_profiles(conversation_id,remark,updated_by,updated_at,avatar_asset_id) VALUES (?,?,?,?,?)').run(cid,'邀请前的共享备注',owner.data.user.id,now,asset.data.id);
  const invite=async colleague=>{const result=await request(owner.cookie,'/access/invitations','POST',{userId:colleague.userId});assert.equal(result.status,200);return result.data;};
  const accept=async colleague=>{const result=await request(colleague.cookie,'/access/invitations/accept','POST',{});assert.equal(result.status,200);return result.data;};
  return {app,request,owner,colleagues,accounts,chats,cid,imageMessage,latestMessage,assetId:asset.data.id,external,invite,accept};
}

const businessRoutes=f=>[
  ['/bootstrap'],['/agents'],['/chat-assets/'+f.assetId],['/chat-images/'+f.assetId],
  ['/conversations/'+f.cid+'/messages/'+f.imageMessage+'/media'],['/conversations/'+f.cid+'/avatar'],
  ['/conversations/'+f.cid+'/activity'],['/conversations/'+f.cid+'/aftersales'],
  ['/agents/presence','POST',{available:true}],
  ['/conversations/'+f.cid+'/read','POST',{messageId:f.latestMessage}],
  ['/conversations/'+f.cid+'/assignment','POST',{action:'claim'}],
  ['/conversations/'+f.cid+'/buyer','PUT',{remark:'无权限的备注'}],
  ['/conversations/'+f.cid+'/avatar','PUT',{assetId:f.assetId}],
  ['/conversations/'+f.cid+'/takeover','POST',{mode:'human'}],
  ['/conversations/'+f.cid+'/messages','POST',{role:'human',body:'无权限的回复'}],
  ['/conversations/'+f.cid+'/aftersales/lookup','POST',{orderId:'10001'}],
  ['/conversations/'+f.cid+'/aftersales/prepare','POST',{operation:'request-refund',orderId:'10001'}],
];

async function deniedBusiness(f,colleague,{spoof=false}={}){
  const ownerId=f.owner.data.user.id;
  for(const [path,method='GET',value] of businessRoutes(f)){
    const body=value&&spoof?{...value,actor:{id:ownerId,role:'owner'},userId:ownerId,senderUserId:ownerId}:value;
    const headers=spoof?{'X-Actor-Id':ownerId,'X-User-Id':ownerId,'X-User-Role':'owner'}:{};
    const result=await f.request(colleague.cookie,path,method,body,headers);
    assert.equal(result.status,403,method+' '+path+' must require accepted store membership');
    assert.equal(result.data.code,'STORE_ACCESS_REQUIRED',path+' must fail at the membership gate');
    assert.equal('messages' in result.data||'data' in result.data,false,path+' must not leak business data');
  }
  assert.deepEqual(f.external,[]);
}

test('self-registration stays pending and cannot read or change any shop business endpoint',async t=>{
  const f=await fixture(t),colleague=f.colleagues[0];
  assert.equal(colleague.registered.membership.status,'pending');assert.equal(colleague.registered.storeAccess,false);
  const status=await f.request(colleague.cookie,'/access/status');assert.equal(status.status,200);assert.equal(status.data.user.id,colleague.id);assert.equal(status.data.storeAccess,false);assert.equal(status.data.membership.status,'pending');
  assert.equal((await f.request(colleague.cookie,'/access/invitations/accept','POST',{})).status,409);
  await deniedBusiness(f,colleague,{spoof:true});
  const agents=await f.request(f.owner.cookie,'/agents');assert.equal(agents.status,200);assert.equal(agents.data.some(agent=>agent.id===colleague.id),false,'Pending registration must not appear as an assignable staff member');
  const assigned=await f.request(f.owner.cookie,'/conversations/'+f.cid+'/assignment','POST',{action:'assign',userId:colleague.id});assert.equal(assigned.status,400,'The owner must not assign a conversation to a pending registration');
  assert.equal(f.app.assignments.get(f.cid).assigned_user_id,null);
});

test('owner invitation alone grants no store data until that colleague accepts',async t=>{
  const f=await fixture(t),colleague=f.colleagues[0];
  const invited=await f.invite(colleague);assert.equal(invited.id,colleague.id);assert.equal(invited.membership.status,'invited');assert.equal(invited.storeAccess,false);
  const status=await f.request(colleague.cookie,'/access/status');assert.equal(status.data.membership.status,'invited');assert.equal(status.data.storeAccess,false);
  await deniedBusiness(f,colleague);
  const assignment=await f.request(f.owner.cookie,'/conversations/'+f.cid+'/assignment','POST',{action:'assign',userId:colleague.id});assert.equal(assignment.status,400,'Invited but unaccepted staff must not receive customer conversations');
  assert.equal((await f.request(f.colleagues[1].cookie,'/access/invitations/accept','POST',{})).status,409,'A different registration cannot accept this invitation');
  const accepted=await f.accept(colleague);assert.equal(accepted.storeAccess,true);assert.equal(accepted.membership.status,'active');
  assert.equal((await f.request(colleague.cookie,'/bootstrap')).status,200);assert.deepEqual(f.external,[]);
});

test('accepted colleagues share all shop records, protected media and one read watermark',async t=>{
  const f=await fixture(t),[one,two]=f.colleagues;
  for(const colleague of [one,two]){await f.invite(colleague);await f.accept(colleague);}
  for(const colleague of [one,two]){
    const bootstrap=await f.request(colleague.cookie,'/bootstrap');assert.equal(bootstrap.status,200);assert.equal(bootstrap.data.currentActor.id,colleague.id);
    for(const aid of f.accounts)assert.ok(bootstrap.data.accounts.some(account=>account.id===aid));
    for(const cid of f.chats)assert.ok(bootstrap.data.conversations.some(conversation=>conversation.id===cid));
    const conversation=bootstrap.data.conversations.find(conversation=>conversation.id===f.cid);assert.equal(conversation.buyer,'邀请前的共享备注');assert.equal(conversation.unread_count,2);
    assert.equal(conversation.buyer_avatar.assetId,f.assetId);assert.equal(bootstrap.data.messages.filter(message=>message.conversation_id===f.cid).length,2);
    for(const path of ['/chat-assets/'+f.assetId,'/conversations/'+f.cid+'/messages/'+f.imageMessage+'/media','/conversations/'+f.cid+'/avatar']){
      const media=await f.request(colleague.cookie,path);assert.equal(media.status,200,path);assert.equal(media.data.data,png.toString('base64'));
    }
    assert.equal((await f.request(colleague.cookie,'/agents')).status,200);assert.equal((await f.request(colleague.cookie,'/conversations/'+f.cid+'/aftersales')).status,200);
  }
  const partial=await f.request(one.cookie,'/conversations/'+f.cid+'/read','POST',{messageId:f.imageMessage});assert.equal(partial.status,200);assert.equal(partial.data.unread_count,1);assert.equal(partial.data.last_read_by,one.id);
  for(const colleague of [two,{cookie:f.owner.cookie}]){
    const bootstrap=await f.request(colleague.cookie,'/bootstrap'),conversation=bootstrap.data.conversations.find(conversation=>conversation.id===f.cid);
    assert.equal(conversation.unread_count,1);assert.equal(conversation.last_read_by,one.id);assert.equal(conversation.last_read_message_id,f.imageMessage);
  }
  const read=await f.request(two.cookie,'/conversations/'+f.cid+'/read','POST',{messageId:f.latestMessage});assert.equal(read.status,200);assert.equal(read.data.unread_count,0);
  const ownerSnapshot=await f.request(f.owner.cookie,'/bootstrap');assert.equal(ownerSnapshot.data.conversations.find(conversation=>conversation.id===f.cid).unread_count,0);
  const unread=await f.request(one.cookie,'/conversations/'+f.cid+'/read','POST',{messageId:f.latestMessage,unread:true});assert.equal(unread.status,200);assert.equal(unread.data.unread_count,1);
  const shared=await f.request(two.cookie,'/bootstrap');assert.equal(shared.data.conversations.find(conversation=>conversation.id===f.cid).unread_count,1);assert.equal(shared.data.conversations.find(conversation=>conversation.id===f.cid).read_marked_by,one.id);
  assert.deepEqual(f.external,[]);
});

test('removal revokes business access immediately for existing cookies and forged request actors',async t=>{
  const f=await fixture(t),colleague=f.colleagues[0];await f.invite(colleague);await f.accept(colleague);
  assert.equal((await f.request(colleague.cookie,'/bootstrap')).status,200);
  const beforeMessages=f.app.db.prepare('SELECT count(*) AS n FROM messages').get().n;
  const revoked=await f.request(f.owner.cookie,'/access/invitations/'+encodeURIComponent(colleague.id)+'/revoke','POST',{});assert.equal(revoked.status,200);assert.equal(revoked.data.storeAccess,false);assert.equal(revoked.data.membership.status,'revoked');
  // Authentication still exists, so these checks specifically prove revoked
  // membership is re-read on every operation rather than trusting old cookies.
  const status=await f.request(colleague.cookie,'/access/status');assert.equal(status.status,200);assert.equal(status.data.user.id,colleague.id);assert.equal(status.data.storeAccess,false);
  await deniedBusiness(f,colleague,{spoof:true});
  const login=await f.request(null,'/access/login','POST',{userId:colleague.userId,password});assert.equal(login.status,200);assert.equal(login.data.storeAccess,false);assert.equal((await f.request(login.cookie,'/bootstrap')).status,403);
  assert.equal((await f.request(colleague.cookie,'/access/invitations/accept','POST',{})).status,409);
  assert.equal(f.app.db.prepare('SELECT count(*) AS n FROM messages').get().n,beforeMessages);assert.equal(f.app.assignments.get(f.cid).assigned_user_id,null);assert.equal((await f.request(f.owner.cookie,'/bootstrap')).status,200);
});

test('revoked member UUIDs with forged owner roles fail direct business factory guards too',async t=>{
  const f=await fixture(t),colleague=f.colleagues[0];await f.invite(colleague);await f.accept(colleague);
  assert.equal((await f.request(f.owner.cookie,'/access/invitations/'+colleague.id+'/revoke','POST',{})).status,200);
  const forged={id:colleague.id,role:'owner',displayName:'伪造店主',disabled:false,storeAccess:true,membership:{status:'active'}};
  const denied=error=>[401,403].includes(error.status);
  assert.throws(()=>f.app.assignments.claim(f.cid,forged),denied);
  assert.throws(()=>f.app.assignments.heartbeat(forged,{available:true}),denied);
  assert.throws(()=>f.app.conversationActivity.list(f.cid,forged),denied);
  assert.throws(()=>f.app.aftersales.list(f.cid,forged),denied);
  assert.ok(f.app.readState,'createApp must export its membership-protected readState for isolated verification');
  assert.throws(()=>f.app.readState.mark(f.cid,forged,{messageId:f.latestMessage}),denied);
  assert.deepEqual(f.external,[]);
});
