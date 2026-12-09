import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createAccessControl, hashPassword, verifyPassword, isTrustedLocalRequest, supportRouteAllowed } from '../server/access.mjs';

const localReq=(cookie='',extra={})=>({headers:{host:'127.0.0.1:4317',...(cookie?{cookie}:{}),...extra},socket:{remoteAddress:'127.0.0.1'},method:'GET'});
const cookieOf=result=>result.cookie.split(';')[0];
const ownerInput={username:'shop_owner',displayName:'店主',password:'owner-password-2026'};
function fixture(t,options={}){const db=new DatabaseSync(':memory:');db.exec('PRAGMA foreign_keys=ON');t.after(()=>db.close());return {db,access:createAccessControl(db,{setupToken:'test-local-setup-token',...options})};}
const setup=access=>access.setup({...ownerInput,setupToken:'test-local-setup-token'},{localTrusted:true});

test('passwords are salted scrypt hashes and invalid or oversized hashes never authenticate',async()=>{
  const a=await hashPassword(ownerInput.password),b=await hashPassword(ownerInput.password);
  assert.notEqual(a,b);assert.equal(a.includes(ownerInput.password),false);assert.equal(await verifyPassword(ownerInput.password,a),true);assert.equal(await verifyPassword('wrong-password',a),false);
  assert.equal(await verifyPassword(ownerInput.password,'scrypt$1$8$1$unsafe$hash'),false);assert.equal(await verifyPassword('x'.repeat(1024),a),false);
  await assert.rejects(hashPassword('short'),/12至128/);
});
test('first owner setup requires the local nonce and cannot be claimed through a loopback reverse proxy host',async t=>{
  const {access}=fixture(t);assert.equal(access.status(localReq()).setupAllowed,true);assert.equal(access.status(localReq()).setupToken,'test-local-setup-token');
  const proxy=localReq('',{host:'shop.example.com','x-forwarded-for':'127.0.0.1'});assert.equal(isTrustedLocalRequest(proxy),false);assert.equal('setupToken' in access.status(proxy),false);
  assert.equal(isTrustedLocalRequest({...localReq(),socket:{remoteAddress:'198.51.100.12'}}),false);
  await assert.rejects(access.setup({...ownerInput,setupToken:'wrong'},{localTrusted:true}),e=>e.status===403);
  await assert.rejects(access.setup({...ownerInput,setupToken:'test-local-setup-token'},{localTrusted:false}),e=>e.status===403);
  assert.equal(access.authorize(localReq(),'/api/settings').legacyLocal,true);
  assert.throws(()=>access.authorize(proxy,'/api/bootstrap'),e=>e.status===401);
  const created=await setup(access);assert.equal(created.user.role,'owner');assert.equal(access.configured(),true);
  assert.equal('setupToken' in access.status(localReq(cookieOf(created))),false);assert.throws(()=>access.authorize(localReq(),'/api/bootstrap'),e=>e.status===401);
  await assert.rejects(access.setup({...ownerInput,setupToken:'test-local-setup-token'},{localTrusted:true}));
});
test('secure sessions store only token hashes, expire, rotate on login and revoke individually',async t=>{
  let time=1_800_000_000_000;const {access,db}=fixture(t,{clock:()=>time,sessionTtlMs:60000,secureCookies:true});
  const first=await setup(access),second=await access.login(ownerInput);assert.notEqual(cookieOf(first),cookieOf(second));assert.match(first.cookie,/__Host-/);for(const flag of ['HttpOnly','SameSite=Strict','Secure','Path=/'])assert.equal(first.cookie.includes(flag),true);
  const raw=cookieOf(first).split('=')[1],serialized=JSON.stringify(db.prepare('SELECT * FROM access_sessions').all());assert.equal(serialized.includes(raw),false);
  assert.equal(access.session(localReq(cookieOf(first))).role,'owner');
  access.logout(localReq(cookieOf(first)));assert.equal(access.session(localReq(cookieOf(first))),null);assert.equal(access.session(localReq(cookieOf(second))).role,'owner');
  assert.equal(access.session(localReq(cookieOf(second)+'; '+cookieOf(second))),null);
  time+=60001;assert.equal(access.session(localReq(cookieOf(second))),null);
});
test('support accounts cannot edit settings or publish, owner cannot be disabled or duplicated',async t=>{
  const {access}=fixture(t),owner=(await setup(access)).user;
  assert.equal(owner.userId,ownerInput.username);assert.equal(access.isMember(owner.id),true);assert.equal(access.membership(owner.id).status,'active');
  const support=await access.createUser(owner,{username:'staff_one',displayName:'同事',password:'staff-password-2026'});assert.equal(support.role,'support');
  assert.equal(support.userId,'staff_one');assert.equal(support.membership.status,'active');assert.equal(support.storeAccess,true);
  await assert.rejects(access.createUser(owner,{username:'second_owner',role:'owner',password:'owner-password-2026'}),/不能转交/);
  const login=await access.login({username:'staff_one',password:'staff-password-2026'}),req=localReq(cookieOf(login));
  assert.equal(access.authorize(req,'/api/bootstrap').id,support.id);req.method='POST';assert.equal(access.authorize(req,'/api/conversations/test/messages').id,support.id);
  for(const path of ['/api/settings','/api/knowledge','/api/wechat/store/setup','/api/access/releases'])assert.throws(()=>access.authorize(req,path),e=>e.status===403);
  assert.throws(()=>access.users(support),e=>e.status===403);assert.throws(()=>access.publishRelease(support,{version:'1.0.0'}),e=>e.status===403);
  assert.throws(()=>access.revokeUser(owner,owner.id,{disabled:true}),/唯一店主/);
  access.revokeUser(owner,support.id,{disabled:true});assert.equal(access.session(req),null);await assert.rejects(access.login({username:'staff_one',password:'staff-password-2026'}),e=>e.status===401);
  access.revokeUser(owner,support.id,{disabled:false});assert.equal((await access.login({username:'staff_one',password:'staff-password-2026'})).user.id,support.id);
  assert.equal(JSON.stringify(access.users(owner)).includes('password'),false);
});
test('own password changes need the current password and revoke sessions on every other device',async t=>{
  const {access}=fixture(t),first=await setup(access),other=await access.login(ownerInput);
  await assert.rejects(access.changePassword(first.user,{currentPassword:'wrong',newPassword:'changed-password-2026'}),e=>e.status===401);
  const next=await access.changePassword(first.user,{currentPassword:ownerInput.password,newPassword:'changed-password-2026'});
  assert.equal(access.session(localReq(cookieOf(first))),null);assert.equal(access.session(localReq(cookieOf(other))),null);assert.equal(access.session(localReq(cookieOf(next))).id,first.user.id);
  await assert.rejects(access.login(ownerInput),e=>e.status===401);assert.equal((await access.login({username:ownerInput.username,password:'changed-password-2026'})).user.id,first.user.id);
});
test('login failures have one generic error and bounded account/peer throttling',async t=>{
  let time=1_800_000_000_000;const {access}=fixture(t,{clock:()=>time});await setup(access);
  for(let i=0;i<5;i++)await assert.rejects(access.login({username:ownerInput.username,password:'incorrect'},{peer:'one'}),e=>e.status===401&&e.message==='账号或密码不正确。');
  await assert.rejects(access.login(ownerInput,{peer:'one'}),e=>e.status===429);
  assert.equal((await access.login(ownerInput,{peer:'two'})).user.role,'owner');time+=15*60000+1;assert.equal((await access.login(ownerInput,{peer:'one'})).user.role,'owner');
  await assert.rejects(access.login({username:'unknown_account',password:'incorrect'}),e=>e.status===401&&e.message==='账号或密码不正确。');
});
test('release registry is owner-only, immutable and validates application file hashes without executing code',async t=>{
  const {access,db}=fixture(t),owner=(await setup(access)).user,sha='a'.repeat(64);
  const row=access.publishRelease(owner,{version:'1.0.0',notes:'图片与语音更新',artifactSha256:sha,files:[{path:'dist/index.html',bytes:50,sha256:sha}]});
  assert.equal(row.version,'1.0.0');assert.equal(row.artifactSha256,sha);assert.match(row.manifestSha256,/^[0-9a-f]{64}$/);assert.equal(db.prepare('SELECT COUNT(*) n FROM access_releases').get().n,1);
  assert.throws(()=>access.publishRelease(owner,{version:'1.0.0',notes:'覆盖历史',artifactSha256:sha}),e=>e.status===409);
  for(const path of ['../escape.js','/absolute.js','C:/absolute.js','.env','data/model-key.dpapi.json','data/store.sqlite'])assert.throws(()=>access.publishRelease(owner,{version:'2.0.0',notes:'bad',artifactSha256:sha,files:[{path,bytes:1,sha256:sha}]}),/应用文件/);
});
test('access HTTP handler requires CSRF proof and distinguishes login 401 from owner 403',async t=>{
  const {access}=fixture(t);const response=()=>({writeHead(code,headers){this.code=code;this.headers=headers;},end(raw){this.body=JSON.parse(raw);}});
  let res=response();await access.handle({...localReq(),method:'GET'},res,{path:'/api/access/status',csrfValidated:false});assert.equal(res.code,403);assert.equal('setupToken' in res.body,false);
  res=response();await access.handle({...localReq(),method:'GET'},res,{path:'/api/access/users',csrfValidated:true});assert.equal(res.code,401);
  const owner=(await setup(access)).user;await access.createUser(owner,{username:'staff_one',password:'staff-password-2026'});const support=await access.login({username:'staff_one',password:'staff-password-2026'});
  res=response();await access.handle({...localReq(cookieOf(support)),method:'GET'},res,{path:'/api/access/users',csrfValidated:true});assert.equal(res.code,403);
  assert.equal(supportRouteAllowed('POST','/api/wechat/shop/catalog-sync'),true);assert.equal(supportRouteAllowed('DELETE','/api/conversations/test/messages'),false);
  assert.equal(supportRouteAllowed('POST','/api/speech/transcribe'),true);assert.equal(supportRouteAllowed('POST','/api/speech/synthesize'),true);assert.equal(supportRouteAllowed('PUT','/api/speech/config'),false);
});
test('secure sessions expire, persist across process recreation and never expose raw tokens in the database',async t=>{
  let time=1800000000000;const {access,db}=fixture(t,{secureCookies:true,clock:()=>time,sessionTtlMs:60000});const created=await setup(access);
  assert.match(created.cookie,/^__Host-zhiyu_session=/);assert.match(created.cookie,/HttpOnly/);assert.match(created.cookie,/SameSite=Strict/);assert.match(created.cookie,/; Secure$/);
  const raw=cookieOf(created).split('=')[1],stored=db.prepare('SELECT * FROM access_sessions').get();assert.notEqual(stored.token_hash,raw);assert.equal(JSON.stringify(stored).includes(raw),false);
  const restarted=createAccessControl(db,{secureCookies:true,clock:()=>time,sessionTtlMs:60000});assert.equal(restarted.session(localReq(cookieOf(created))).id,created.user.id);assert.equal(restarted.isMember(created.user.id),true);assert.equal(restarted.hasSessions(created.user.id),true);assert.equal('setupToken' in restarted.status(localReq()),false);
  time+=60001;assert.equal(restarted.session(localReq(cookieOf(created))),null);assert.equal(restarted.hasSessions(created.user.id),false);assert.throws(()=>restarted.authorize(localReq(cookieOf(created)),'/api/bootstrap'),e=>e.status===401);
});
test('simultaneous first-owner setup cannot create two owners and a failed validation can be retried',async t=>{
  const {access,db}=fixture(t);await assert.rejects(access.setup({...ownerInput,password:'short',setupToken:'test-local-setup-token'},{localTrusted:true}),/12至128/);
  const results=await Promise.allSettled([setup(access),setup(access)]);assert.equal(results.filter(r=>r.status==='fulfilled').length,1);assert.equal(results.find(r=>r.status==='rejected').reason.status,409);assert.equal(db.prepare("SELECT COUNT(*) n FROM access_users WHERE role='owner'").get().n,1);
});
