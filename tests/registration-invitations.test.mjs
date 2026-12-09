import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {createAccessControl} from '../server/access.mjs';

const ownerInput={username:'invitation_owner',displayName:'测试超级管理员',password:'synthetic-owner-password-2026'};
const employeeInput={userId:'employee_one',displayName:'测试同事',password:'synthetic-employee-password-2026'};
const req=(cookie='',method='GET')=>({headers:{host:'127.0.0.1:4317',...(cookie?{cookie}:{} )},socket:{remoteAddress:'127.0.0.1'},method});
const cookieOf=result=>result.cookie.split(';')[0];
function fixture(t,{legacy=false}={}){
  const db=new DatabaseSync(':memory:');db.exec('PRAGMA foreign_keys=ON');let time=1_800_000_000_000;
  if(legacy){db.exec('CREATE TABLE access_users(id TEXT PRIMARY KEY,username TEXT NOT NULL UNIQUE,display_name TEXT NOT NULL,role TEXT NOT NULL,password_hash TEXT NOT NULL,disabled INTEGER NOT NULL DEFAULT 0,created_at TEXT NOT NULL,password_updated_at TEXT NOT NULL)');for(const [id,role] of [['legacy-owner','owner'],['legacy-support','support']])db.prepare('INSERT INTO access_users VALUES (?,?,?,?,?,?,?,?)').run(id,id,id,role,'not-a-real-password-hash',0,new Date(time).toISOString(),new Date(time).toISOString());}
  const options={clock:()=>time,setupToken:'synthetic-local-setup-token',sessionTtlMs:60000};const access=createAccessControl(db,options);t.after(()=>db.close());
  const setup=()=>access.setup({...ownerInput,setupToken:options.setupToken},{localTrusted:true});
  return {db,access,options,setup,advance:ms=>{time+=ms;}};
}
async function handle(access,path,{cookie='',method='POST',input={},csrf=true,onRead=()=>{}}={}){
  const response={writeHead(status,headers){this.status=status;this.headers=headers;},end(raw){this.body=JSON.parse(raw);}};
  await access.handle(req(cookie,method),response,{path,csrfValidated:csrf,localTrusted:true,readBody:async()=>{onRead();return input;}});return response;
}

test('registration requires a configured store and always creates a private pending support account',async t=>{
  const {access,db,setup}=fixture(t);assert.equal(access.status(req()).registerAllowed,false);await assert.rejects(access.register(employeeInput),e=>e.status===409);const owner=await setup();assert.equal(owner.membership.status,'active');assert.equal(owner.storeAccess,true);assert.equal(access.status(req()).registerAllowed,true);
  const registered=await access.register({...employeeInput,role:'owner',storeAccess:true,membership:{status:'active'}});assert.equal(registered.user.userId,employeeInput.userId);assert.equal(registered.user.username,employeeInput.userId);assert.notEqual(registered.user.id,employeeInput.userId);assert.equal(registered.user.role,'support');assert.equal(registered.membership.status,'pending');assert.equal(registered.storeAccess,false);assert.equal(db.prepare("SELECT COUNT(*) n FROM access_users WHERE role='owner'").get().n,1);assert.equal(access.isMember(registered.user.id),false);assert.equal(access.hasSessions(registered.user.id),true);
  const status=access.status(req(cookieOf(registered)));assert.equal(status.user.id,registered.user.id);assert.equal(status.membership.status,'pending');assert.equal(status.latestRelease,null);assert.equal(status.storeAccess,false);
  for(const [method,path] of [['GET','/api/bootstrap'],['GET','/api/chat-images/image'],['GET','/api/conversations/chat/messages/msg/media'],['GET','/api/health'],['POST','/api/conversations/chat/messages'],['POST','/api/agents/presence']])assert.throws(()=>access.authorize(req(cookieOf(registered),method),path),e=>e.status===403&&e.code==='STORE_ACCESS_REQUIRED');
  assert.throws(()=>access.releaseList(registered.user),e=>e.status===403&&e.code==='STORE_ACCESS_REQUIRED');
});

test('a registered employee joins only after the actual owner invites their unique public user ID and they accept',async t=>{
  const f=fixture(t),owner=await f.setup(),registered=await f.access.register(employeeInput);await assert.rejects(f.access.createUser({...registered.user,role:'owner'},{username:'forged',password:'synthetic-forged-password'}),e=>e.status===403);assert.throws(()=>f.access.invite({...registered.user,role:'owner'},{userId:employeeInput.userId}),e=>e.status===403);assert.throws(()=>f.access.acceptInvitation(registered.user),e=>e.status===409);
  const invited=f.access.invite(owner.user,{userId:'EMPLOYEE_ONE'});assert.equal(invited.membership.status,'invited');assert.equal(invited.membership.invitedBy,owner.user.id);assert.equal(invited.storeAccess,false);assert.throws(()=>f.access.authorize(req(cookieOf(registered)),'/api/bootstrap'),e=>e.code==='STORE_ACCESS_REQUIRED');
  f.advance(1000);const joined=f.access.acceptInvitation(registered.user);assert.equal(joined.membership.status,'active');assert.ok(joined.membership.joinedAt>joined.membership.invitedAt);assert.equal(joined.storeAccess,true);assert.equal(f.access.authorize(req(cookieOf(registered)),'/api/bootstrap').id,registered.user.id);assert.equal(f.access.isMember(registered.user.id),true);assert.equal(f.access.isMember(registered.user.userId),false);
  const view=f.access.users(owner.user).find(user=>user.id===registered.user.id);assert.equal(view.userId,employeeInput.userId);assert.equal(view.membership.status,'active');assert.equal(JSON.stringify(view).includes('password'),false);assert.equal('cookie' in view,false);
});

test('revocation immediately blocks existing cookies and release data while retaining account login and password changes',async t=>{
  const f=fixture(t),owner=await f.setup(),employee=await f.access.register(employeeInput);f.access.invite(owner.user,{userId:employeeInput.userId});f.access.acceptInvitation(employee.user);const oldCookie=cookieOf(employee);
  const revoked=f.access.revokeInvitation(owner.user,employee.user.id);assert.equal(revoked.membership.status,'revoked');assert.equal(f.access.isMember(employee.user.id),false);assert.equal(f.access.session(req(oldCookie)).id,employee.user.id);assert.equal(f.access.status(req(oldCookie)).latestRelease,null);assert.throws(()=>f.access.authorize(req(oldCookie),'/api/bootstrap'),e=>e.status===403&&e.code==='STORE_ACCESS_REQUIRED');assert.throws(()=>f.access.releaseList(employee.user),e=>e.status===403);assert.throws(()=>f.access.acceptInvitation(employee.user),e=>e.status===409);
  const login=await f.access.login({userId:employeeInput.userId,password:employeeInput.password});assert.equal(login.storeAccess,false);const changed=await f.access.changePassword(login.user,{currentPassword:employeeInput.password,newPassword:'synthetic-changed-employee-password'});assert.equal(changed.membership.status,'revoked');assert.equal(f.access.session(req(oldCookie)),null);assert.equal(f.access.session(req(cookieOf(changed))).id,employee.user.id);assert.throws(()=>f.access.authorize(req(cookieOf(changed)),'/api/bootstrap'),e=>e.code==='STORE_ACCESS_REQUIRED');
  f.access.invite(owner.user,{userId:employeeInput.userId});assert.equal(f.access.isMember(employee.user.id),false);f.access.acceptInvitation(changed.user);assert.equal(f.access.authorize(req(cookieOf(changed)),'/api/bootstrap').id,employee.user.id);
});

test('public user IDs use the existing NFKC and case normalization and concurrent duplicates fail with 409',async t=>{
  const f=fixture(t);await f.setup();const first=await f.access.register({...employeeInput,userId:'ＳＡＭＥ＿ＵＳＥＲ'});assert.equal(first.user.userId,'same_user');await assert.rejects(f.access.register({...employeeInput,userId:'SAME_USER'}),e=>e.status===409);
  const results=await Promise.allSettled([f.access.register({...employeeInput,userId:'race_user'}),f.access.register({...employeeInput,userId:'ＲＡＣＥ＿ＵＳＥＲ'})]);assert.equal(results.filter(r=>r.status==='fulfilled').length,1);assert.equal(results.find(r=>r.status==='rejected').reason.status,409);assert.equal(f.db.prepare("SELECT COUNT(*) n FROM access_users WHERE username='race_user'").get().n,1);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM access_memberships').get().n,f.db.prepare('SELECT COUNT(*) n FROM access_users').get().n);
  await assert.rejects(f.access.register({...employeeInput,userId:'identity_one',username:'identity_two'}),e=>e.status===400);
});

test('legacy migration grants existing users once, whereas restart preserves pending, invited and revoked memberships',async t=>{
  const f=fixture(t,{legacy:true});assert.equal(f.access.isMember('legacy-owner'),true);assert.equal(f.access.isMember('legacy-support'),true);const owner={id:'legacy-owner',role:'owner'};
  const pending=await f.access.register(employeeInput),invited=await f.access.register({...employeeInput,userId:'invited_user'}),revoked=await f.access.register({...employeeInput,userId:'revoked_user'});f.access.invite(owner,{userId:invited.user.userId});f.access.revokeInvitation(owner,revoked.user.id);
  f.db.prepare('DELETE FROM access_memberships WHERE user_id=?').run('legacy-support');const restarted=createAccessControl(f.db,f.options);assert.equal(restarted.membership(pending.user.id).status,'pending');assert.equal(restarted.membership(invited.user.id).status,'invited');assert.equal(restarted.membership(revoked.user.id).status,'revoked');assert.equal(restarted.isMember('legacy-support'),false);assert.equal(restarted.membership('legacy-support'),null);assert.equal(restarted.isMember('legacy-owner'),true);assert.equal(f.db.prepare('PRAGMA foreign_key_check').all().length,0);
});

test('only the current active owner can invite or revoke and the unique owner cannot be revoked',async t=>{
  const f=fixture(t),owner=await f.setup(),employee=await f.access.register(employeeInput),active=await f.access.createUser(owner.user,{username:'active_staff',password:'synthetic-active-staff-password'});assert.equal(active.storeAccess,true);
  for(const actor of [employee.user,{...active,role:'owner'}]){assert.throws(()=>f.access.invite(actor,{userId:employeeInput.userId}),e=>e.status===403);assert.throws(()=>f.access.revokeInvitation(actor,employee.user.id),e=>e.status===403);assert.throws(()=>f.access.users(actor),e=>e.status===403);}
  assert.throws(()=>f.access.revokeInvitation(owner.user,owner.user.id),e=>e.status===409);assert.throws(()=>f.access.invite(owner.user,{userId:'unregistered_user'}),e=>e.status===404);assert.throws(()=>f.access.invite(owner.user,{userId:employee.user.id}),e=>e.status===404);
  f.db.prepare('UPDATE access_users SET disabled=1 WHERE id=?').run(owner.user.id);assert.throws(()=>f.access.invite(owner.user,{userId:employeeInput.userId}),e=>e.status===401);assert.throws(()=>f.access.revokeInvitation(owner.user,employee.user.id),e=>e.status===401);
});

test('invitation acceptance cannot be directed at another user and repeated actions are idempotent',async t=>{
  const f=fixture(t),owner=await f.setup(),invited=await f.access.register(employeeInput),other=await f.access.register({...employeeInput,userId:'other_user'});f.access.invite(owner.user,{userId:employeeInput.userId});f.access.invite(owner.user,{userId:employeeInput.userId});
  const wrong=await handle(f.access,'/api/access/invitations/accept',{cookie:cookieOf(other),input:{userId:employeeInput.userId,id:invited.user.id}});assert.equal(wrong.status,409);assert.equal(f.access.isMember(other.user.id),false);assert.equal(f.access.membership(invited.user.id).status,'invited');
  f.access.acceptInvitation(invited.user);f.access.acceptInvitation(invited.user);f.access.revokeInvitation(owner.user,invited.user.id);f.access.revokeInvitation(owner.user,invited.user.id);for(const action of ['member-invited','member-joined','member-revoked'])assert.equal(f.db.prepare('SELECT COUNT(*) n FROM access_audit WHERE action=? AND target_id=?').get(action,invited.user.id).n,1);
});

test('registration and invitation HTTP routes require CSRF and return only their authorized account data',async t=>{
  const f=fixture(t),owner=await f.setup();let reads=0;const denied=await handle(f.access,'/api/access/register',{input:employeeInput,csrf:false,onRead:()=>{reads++;}});assert.equal(denied.status,403);assert.equal(reads,0);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM access_users').get().n,1);
  const registered=await handle(f.access,'/api/access/register',{input:employeeInput});assert.equal(registered.status,201);assert.equal(registered.body.membership.status,'pending');assert.equal(registered.body.storeAccess,false);assert.equal(JSON.stringify(registered.body).includes('password'),false);const employeeCookie=registered.headers['Set-Cookie'].split(';')[0];
  const listing=await handle(f.access,'/api/access/invitations',{method:'GET',cookie:cookieOf(owner)});assert.equal(listing.status,200);assert.equal(listing.body.find(row=>row.userId===employeeInput.userId).membership.status,'pending');const privateListing=await handle(f.access,'/api/access/invitations',{method:'GET',cookie:employeeCookie});assert.equal(privateListing.status,403);assert.equal(privateListing.body.code,'STORE_ACCESS_REQUIRED');
  const hiddenRelease=await handle(f.access,'/api/access/releases',{method:'GET',cookie:employeeCookie});assert.equal(hiddenRelease.status,403);const invited=await handle(f.access,'/api/access/invitations',{cookie:cookieOf(owner),input:{userId:employeeInput.userId}});assert.equal(invited.body.membership.status,'invited');const joined=await handle(f.access,'/api/access/invitations/accept',{cookie:employeeCookie});assert.equal(joined.body.storeAccess,true);const revoked=await handle(f.access,'/api/access/invitations/'+registered.body.user.id+'/revoke',{cookie:cookieOf(owner)});assert.equal(revoked.body.membership.status,'revoked');assert.equal(f.access.status(req(employeeCookie)).storeAccess,false);const loggedOut=await handle(f.access,'/api/access/logout',{cookie:employeeCookie});assert.equal(loggedOut.status,200);assert.equal(f.access.session(req(employeeCookie)),null);
});

test('registration hashing is limited to four concurrent operations and peer retries are bounded',async t=>{
  const f=fixture(t);await f.setup();const results=await Promise.allSettled(Array.from({length:8},(_,i)=>f.access.register({...employeeInput,userId:'parallel_'+i},{peer:'parallel-registration-peer'})));assert.equal(results.filter(r=>r.status==='fulfilled').length,4);assert.equal(results.filter(r=>r.status==='rejected'&&r.reason.status===429).length,4);
  for(let i=0;i<10;i++)await assert.rejects(f.access.register({...employeeInput,userId:ownerInput.username},{peer:'throttled-peer'}),e=>e.status===409);await assert.rejects(f.access.register(employeeInput,{peer:'throttled-peer'}),e=>e.status===429);f.advance(15*60000+1);assert.equal((await f.access.register(employeeInput,{peer:'throttled-peer'})).membership.status,'pending');
});

test('hasSessions reflects the last device logout and expiry without equating a pending session to membership',async t=>{
  const f=fixture(t),first=await f.setup(),second=await f.access.login(ownerInput);assert.equal(f.access.hasSessions(first.user.id),true);f.access.logout(req(cookieOf(first)));assert.equal(f.access.hasSessions(first.user.id),true);f.access.logout(req(cookieOf(second)));assert.equal(f.access.hasSessions(first.user.id),false);assert.equal(f.access.isMember(first.user.id),true);
  const employee=await f.access.register(employeeInput);assert.equal(f.access.hasSessions(employee.user.id),true);assert.equal(f.access.isMember(employee.user.id),false);f.advance(60001);assert.equal(f.access.hasSessions(employee.user.id),false);assert.equal(f.access.hasSessions(undefined),false);
});

test('owner grants recheck database role and membership after awaiting password hashing',async t=>{
  const f=fixture(t),owner=await f.setup();const creating=f.access.createUser(owner.user,{username:'late_staff',password:'synthetic-late-staff-password'});f.db.prepare("UPDATE access_memberships SET status='revoked' WHERE user_id=?").run(owner.user.id);await assert.rejects(creating,e=>e.status===403&&e.code==='STORE_ACCESS_REQUIRED');assert.equal(f.db.prepare("SELECT COUNT(*) n FROM access_users WHERE username='late_staff'").get().n,0);
});
