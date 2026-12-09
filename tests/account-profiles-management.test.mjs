import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {DatabaseSync} from 'node:sqlite';
import {createAccessControl,supportRouteAllowed} from '../server/access.mjs';
import {createApp} from '../server/app.mjs';

const password='account-management-fixture-2026';
const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a6X8AAAAASUVORK5CYII=';
async function fixture(t){
  const app=createApp({dbPath:':memory:',apiKey:'',fetchImpl:()=>assert.fail('account tests cannot call a platform')});
  app.server.listen(0,'127.0.0.1');await once(app.server,'listening');t.after(()=>app.close());
  const origin='http://127.0.0.1:'+app.server.address().port;
  async function request(path,method='GET',data,cookie=''){
    const result=await fetch(origin+'/api'+path,{method,headers:{'X-Local-Token':app.token,'Content-Type':'application/json',...(cookie?{Cookie:cookie}:{})},...(data===undefined?{}:{body:JSON.stringify(data)})});
    return {status:result.status,data:await result.json(),cookie:result.headers.get('set-cookie')?.split(';')[0]};
  }
  const initial=await request('/access/status');
  const setup=await request('/access/setup','POST',{username:'test_owner',displayName:'原店主',password,setupToken:initial.data.setupToken});
  const ownerCookie=setup.cookie,owner=setup.data.user;
  const first=await request('/access/users','POST',{username:'staff_lin',displayName:'原小林',password},ownerCookie);
  const second=await request('/access/users','POST',{username:'staff_chen',displayName:'小陈',password},ownerCookie);
  assert.equal(first.status,201);assert.equal(second.status,201);
  const login=await request('/access/login','POST',{username:'staff_lin',password});
  return {...app,request,ownerCookie,owner,staff:first.data,other:second.data,staffCookie:login.cookie};
}

test('self and owner nicknames share immediately with avatars across active shop members, without changing login IDs',async t=>{
  const f=await fixture(t);
  let result=await f.request('/access/profile','PUT',{displayName:'  小林客服  '},f.staffCookie);
  assert.equal(result.status,200);assert.equal(result.data.displayName,'小林客服');assert.equal(result.data.nickname,'小林客服');assert.equal(result.data.username,'staff_lin');
  assert.equal((await f.request('/access/users/'+f.other.id+'/profile','PUT',{displayName:'越权修改'},f.staffCookie)).status,403);
  result=await f.request('/access/users/'+f.other.id+'/profile','PUT',{displayName:'售后小陈'},f.ownerCookie);
  assert.equal(result.status,200);
  assert.equal((await f.request('/access/users/'+f.owner.id+'/profile','PUT',{displayName:'店长'},f.ownerCookie)).status,200);
  const image=await f.request('/chat-assets','POST',{name:'staff.png',kind:'image',mimeType:'image/png',data:png},f.ownerCookie);
  assert.equal(image.status,201);
  assert.equal((await f.request('/agents/'+f.other.id+'/avatar','PUT',{assetId:image.data.id},f.ownerCookie)).status,200);
  const bootstrap=await f.request('/bootstrap','GET',undefined,f.staffCookie);
  assert.equal(bootstrap.status,200);assert.equal(bootstrap.data.currentActor.displayName,'小林客服');
  const shared=bootstrap.data.agents.find(agent=>agent.id===f.other.id);
  assert.equal(shared.displayName,'售后小陈');assert.equal(shared.avatar.assetId,image.data.id);
  assert.equal(bootstrap.data.agents.find(agent=>agent.id===f.owner.id).displayName,'店长');
  assert.equal((await f.request('/agents/'+f.other.id+'/avatar','GET',undefined,f.staffCookie)).data.data,png);
  assert.equal((await f.request('/access/login','POST',{username:'staff_lin',password})).status,200);
  assert.equal((await f.request('/access/profile','PUT',{displayName:'空会话'})).status,401);
  for(const displayName of ['', '   ', 'x'.repeat(81), 'bad\u0000name', 123]){
    assert.equal((await f.request('/access/profile','PUT',{displayName},f.staffCookie)).status,400);
  }
  assert.equal((await f.request('/access/profile','PUT',{},f.staffCookie)).status,400);
  assert.equal((await f.request('/access/status','GET',undefined,f.staffCookie)).data.user.displayName,'小林客服');
});

test('ordinary staff rename themselves while responsible names and roster identities synchronize for other staff and owner',async t=>{
  const f=await fixture(t),cid='demo-conversation';
  const otherLogin=await f.request('/access/login','POST',{username:'staff_chen',password});
  assert.equal((await f.request('/conversations/'+cid+'/takeover','POST',{mode:'human'},f.staffCookie)).status,200);
  const avatar=await f.request('/chat-assets','POST',{name:'staff-self.png',kind:'image',mimeType:'image/png',data:png},f.staffCookie);
  assert.equal((await f.request('/agents/'+f.staff.id+'/avatar','PUT',{assetId:avatar.data.id},f.staffCookie)).status,200);
  const renamed=await f.request('/access/profile','PUT',{displayName:'售前小林'},f.staffCookie);
  assert.equal(renamed.status,200);assert.equal(renamed.data.role,'support');assert.equal(renamed.data.id,f.staff.id);assert.equal(renamed.data.username,'staff_lin');
  for(const cookie of [f.ownerCookie,otherLogin.cookie]){
    const shared=await f.request('/bootstrap','GET',undefined,cookie);
    const agent=shared.data.agents.find(agent=>agent.id===f.staff.id),conversation=shared.data.conversations.find(conversation=>conversation.id===cid);
    assert.equal(agent.displayName,'售前小林');assert.equal(agent.avatar.assetId,avatar.data.id);
    assert.equal(conversation.assigned_name,'售前小林');assert.equal(conversation.assigned_user_id,f.staff.id);assert.equal(conversation.assigned_avatar.assetId,avatar.data.id);
  }
  const ownStatus=await f.request('/access/status','GET',undefined,f.staffCookie);
  assert.equal(ownStatus.data.user.displayName,'售前小林');assert.equal(ownStatus.data.user.role,'support');
  assert.equal((await f.request('/access/users/'+f.owner.id+'/profile','PUT',{displayName:'员工试改管理员'},f.staffCookie)).status,403);
  assert.equal((await f.request('/access/users/'+f.other.id+'/profile','PUT',{displayName:'员工试改同事'},f.staffCookie)).status,403);
});

test('owner deletes a subaccount atomically, releases live conversations and preserves chat authorship and reserved user ID',async t=>{
  const f=await fixture(t);
  const cid='demo-conversation';
  assert.equal((await f.request('/conversations/'+cid+'/takeover','POST',{mode:'human'},f.staffCookie)).status,200);
  assert.equal((await f.request('/conversations/'+cid+'/messages','POST',{role:'human',body:'删除前保存的真实历史测试'},f.staffCookie)).status,200);
  const before=f.assignments.get(cid);assert.equal(before.assigned_user_id,f.staff.id);
  const priorMessages=f.db.prepare('SELECT COUNT(*) AS n FROM messages WHERE conversation_id=?').get(cid).n;
  assert.equal((await f.request('/access/users/'+f.staff.id,'DELETE',{},f.staffCookie)).status,403);
  assert.equal((await f.request('/access/users/'+f.owner.id,'DELETE',{},f.ownerCookie)).status,409);
  assert.equal((await f.request('/access/users/'+f.staff.id,'DELETE',{},f.ownerCookie)).status,200);
  assert.equal((await f.request('/bootstrap','GET',undefined,f.staffCookie)).status,401);
  assert.equal((await f.request('/access/login','POST',{username:'staff_lin',password})).status,401);
  const after=f.assignments.get(cid);assert.equal(after.assigned_user_id,null);assert.equal(after.assignment_state,'waiting');assert.equal(after.assignment_version,before.assignment_version+1);
  assert.equal(f.db.prepare('SELECT mode FROM conversations WHERE id=?').get(cid).mode,'human');
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM messages WHERE conversation_id=?').get(cid).n,priorMessages);
  assert.equal(JSON.parse(f.db.prepare("SELECT meta FROM messages WHERE conversation_id=? AND role='human' ORDER BY rowid DESC LIMIT 1").get(cid).meta).senderUserId,f.staff.id);
  assert.ok((await f.request('/conversations/'+cid+'/activity','GET',undefined,f.ownerCookie)).data.items.some(row=>row.kind==='reply'&&row.actorId===f.staff.id&&row.actorName==='原小林'));
  assert.equal((await f.request('/access/users','GET',undefined,f.ownerCookie)).data.some(user=>user.id===f.staff.id),false);
  const archived=(await f.request('/access/users?includeDeleted=1','GET',undefined,f.ownerCookie)).data.find(user=>user.id===f.staff.id);
  assert.equal(archived.deleted,true);assert.equal(archived.disabled,true);assert.equal(archived.membership.status,'revoked');
  assert.equal((await f.request('/agents','GET',undefined,f.ownerCookie)).data.some(user=>user.id===f.staff.id),false);
  assert.equal((await f.request('/access/users/'+f.staff.id+'/revoke','POST',{disabled:false},f.ownerCookie)).status,404);
  assert.equal((await f.request('/access/users/'+f.staff.id+'/profile','PUT',{displayName:'已删除改名'},f.ownerCookie)).status,404);
  assert.equal((await f.request('/access/register','POST',{userId:'staff_lin',password})).status,409);
  assert.equal((await f.request('/access/users/'+f.staff.id,'DELETE',{},f.ownerCookie)).status,200);
  assert.equal(f.assignments.get(cid).assignment_version,after.assignment_version);
  assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM access_audit WHERE action='support-deleted'").get().n,1);
});

test('restoring an accidentally deleted account requires a fresh invitation and does not restore sessions or assignments',async t=>{
  const f=await fixture(t);await f.request('/access/users/'+f.staff.id,'DELETE',{},f.ownerCookie);
  assert.equal((await f.request('/access/users/'+f.staff.id+'/restore','POST',{},f.staffCookie)).status,401);
  const restored=await f.request('/access/users/'+f.staff.id+'/restore','POST',{},f.ownerCookie);
  assert.equal(restored.status,200);assert.equal(restored.data.disabled,false);assert.equal(restored.data.storeAccess,false);assert.equal(restored.data.membership.status,'revoked');
  assert.equal((await f.request('/bootstrap','GET',undefined,f.staffCookie)).status,401);
  const login=await f.request('/access/login','POST',{username:'staff_lin',password});assert.equal(login.status,200);assert.equal(login.data.storeAccess,false);
  assert.equal((await f.request('/bootstrap','GET',undefined,login.cookie)).status,403);
  assert.equal((await f.request('/access/invitations','POST',{userId:'staff_lin'},f.ownerCookie)).status,200);
  assert.equal((await f.request('/access/invitations/accept','POST',{},login.cookie)).status,200);
  assert.equal((await f.request('/bootstrap','GET',undefined,login.cookie)).status,200);
  assert.equal((await f.request('/access/users/'+f.staff.id+'/restore','POST',{},f.ownerCookie)).status,409);
  assert.equal((await f.request('/access/users/'+f.owner.id+'/restore','POST',{},f.ownerCookie)).status,404);
});

test('a failed conversation release rolls the entire account deletion back',async t=>{
  const db=new DatabaseSync(':memory:');t.after(()=>db.close());
  const access=createAccessControl(db,{setupToken:'fixture-token',onUserDeleted:()=>{throw Error('simulated release conflict');}});
  const owner=await access.setup({username:'test_owner',password,setupToken:'fixture-token'},{localTrusted:true});
  const staff=await access.createUser(owner.user,{username:'staff_lin',password});
  const login=await access.login({username:'staff_lin',password});
  assert.throws(()=>access.deleteUser(owner.user,staff.id),/simulated release conflict/);
  assert.equal(access.isMember(staff.id),true);assert.equal(access.hasSessions(staff.id),true);assert.equal(access.users(owner.user).find(user=>user.id===staff.id).deleted,false);
  assert.equal(access.session({headers:{cookie:login.cookie.split(';')[0]}}).id,staff.id);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM access_user_deletions').get().n,0);
});

test('new media and search endpoints retain member-only route scope',()=>{
  assert.equal(supportRouteAllowed('POST','/api/chat-assets/upload'),true);
  assert.equal(supportRouteAllowed('GET','/api/chat-assets/test-id/content'),true);
  assert.equal(supportRouteAllowed('GET','/api/conversations/search'),true);
  assert.equal(supportRouteAllowed('DELETE','/api/chat-assets/test-id/content'),false);
  assert.equal(supportRouteAllowed('GET','/api/chat-assets/test-id/content/extra'),false);
});
