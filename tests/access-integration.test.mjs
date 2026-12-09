import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { request as httpRequest } from 'node:http';
import { mkdtempSync, existsSync, unlinkSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.mjs';
import { openStore } from '../server/store.mjs';
import { createAccessControl } from '../server/access.mjs';

const password='local-integration-password-2026';
function localRequest(port,path,method='GET',data,headers={}){
  return new Promise((resolve,reject)=>{
    const encoded=data===undefined?null:JSON.stringify(data);
    const req=httpRequest({hostname:'127.0.0.1',port,path,method,headers:{'Content-Type':'application/json',...(encoded?{'Content-Length':Buffer.byteLength(encoded)}:{}),...headers}},res=>{let body='';res.setEncoding('utf8');res.on('data',chunk=>body+=chunk);res.on('end',()=>{try{resolve({status:res.statusCode,data:JSON.parse(body),cookie:res.headers['set-cookie']?.[0],headers:res.headers});}catch(error){reject(error);}});});req.on('error',reject);if(encoded)req.write(encoded);req.end();
  });
}
async function fixture(t,options={}){
  const {manualClose=false,...appOptions}=options;
  const app=createApp({dbPath:':memory:',apiKey:'',fetchImpl:()=>assert.fail('auth tests must not call external services'),...appOptions});
  app.server.listen(0,'127.0.0.1');await once(app.server,'listening');if(!manualClose)t.after(()=>app.close());
  const port=app.server.address().port;
  const request=(path,method='GET',data,headers={})=>localRequest(port,path,method,data,{'X-Local-Token':app.token,...headers});
  async function createOwner(){const status=await request('/api/access/status');const setup=await request('/api/access/setup','POST',{username:'test_owner',password,setupToken:status.data.setupToken});assert.equal(setup.status,201);return setup.cookie.split(';')[0];}
  return {...app,port,request,createOwner};
}
test('local HTTP remains opt-in until first owner and setup needs both CSRF and the local setup nonce',async t=>{
  const f=await fixture(t);assert.equal((await f.request('/api/bootstrap')).status,200);
  const initial=await f.request('/api/access/status');assert.equal(initial.data.configured,false);assert.equal(initial.data.setupAllowed,true);assert.match(initial.data.setupToken,/^[a-z0-9_-]{43}$/i);
  const input={username:'test_owner',password,setupToken:initial.data.setupToken};
  assert.equal((await f.request('/api/access/setup','POST',input,{'X-Local-Token':''})).status,403);
  assert.equal((await f.request('/api/access/setup','POST',{...input,setupToken:'forged'})).status,403);
  assert.equal(f.access.configured(),false);
  const owner=await f.request('/api/access/setup','POST',input);assert.equal(owner.status,201);assert.match(owner.cookie,/HttpOnly/);assert.match(owner.cookie,/SameSite=Strict/);
  const noSession=await f.request('/api/bootstrap');assert.equal(noSession.status,401);assert.equal(noSession.data.code,'AUTH_REQUIRED');
  const cookie=owner.cookie.split(';')[0];assert.equal((await f.request('/api/bootstrap','GET',undefined,{Cookie:cookie})).status,200);
  const status=await f.request('/api/access/status','GET',undefined,{Cookie:cookie});assert.equal(status.data.user.role,'owner');assert.equal('setupToken' in status.data,false);
  const encoded=JSON.stringify(status.data);assert.equal(encoded.includes(password),false);assert.equal(encoded.includes('password_hash'),false);
});
test('owner login, support sending/takeover and forbidden configuration are enforced by real HTTP endpoints',async t=>{
  const f=await fixture(t),ownerCookie=await f.createOwner();
  const ownerHeaders={Cookie:ownerCookie};
  const account=await f.request('/api/accounts','POST',{name:'权限测试店铺',platform:'wechat'},ownerHeaders);assert.equal(account.status,201);
  const created=await f.request('/api/access/users','POST',{username:'test_support',displayName:'测试客服',password:'support-integration-password-2026'},ownerHeaders);assert.equal(created.status,201);assert.equal('password_hash' in created.data,false);
  const bad=await f.request('/api/access/login','POST',{username:'test_support',password:'wrong'});assert.equal(bad.status,401);
  const login=await f.request('/api/access/login','POST',{username:'test_support',password:'support-integration-password-2026'});assert.equal(login.status,200);const supportCookie=login.cookie.split(';')[0],supportHeaders={Cookie:supportCookie};
  assert.equal((await f.request('/api/bootstrap','GET',undefined,supportHeaders)).status,200);
  assert.equal((await f.request('/api/conversations/demo-conversation/takeover','POST',{mode:'human'},supportHeaders)).status,200);
  assert.equal((await f.request('/api/conversations/demo-conversation/messages','POST',{role:'human',body:'权限隔离测试回复'},supportHeaders)).status,200);
  const forbidden=[['/api/settings','PATCH',{storeName:'unauthorized'}],['/api/knowledge','POST',{}],['/api/training/import','POST',{}],['/api/training/review','POST',{}],['/api/wechat/'+account.data.id+'/setup','POST',{}],['/api/wechat/'+account.data.id+'/keys','PUT',{}],['/api/model/key','POST',{apiKey:'never-save-this-test-value'}],['/api/access/releases','POST',{version:'1.0.0'}],['/api/access/users','POST',{username:'forged_owner',role:'owner'}]];
  for(const [path,method,body] of forbidden){const result=await f.request(path,method,body,supportHeaders);assert.equal(result.status,403,path);assert.equal(result.data.code,'ACCESS_FORBIDDEN',path);}
  const describe=await f.request('/api/wechat/'+account.data.id+'/config','GET',undefined,supportHeaders);assert.equal(describe.status,200);for(const key of ['appSecret','callbackToken','aesKey','relayToken','accessToken'])assert.equal(key in describe.data,false);
  const logout=await f.request('/api/access/logout','POST',{},supportHeaders);assert.equal(logout.status,200);assert.equal((await f.request('/api/bootstrap','GET',undefined,supportHeaders)).status,401);
  const ownerLogin=await f.request('/api/access/login','POST',{username:'test_owner',password});assert.equal(ownerLogin.status,200);assert.equal(ownerLogin.data.user.role,'owner');
});
test('Host, Origin and login CSRF are checked before private access or owner setup',async t=>{
  const f=await fixture(t);const initial=await f.request('/api/access/status');
  const fakeHost=await f.request('/api/access/status','GET',undefined,{Host:'attacker.example.com'});assert.equal(fakeHost.status,403);assert.equal('setupToken' in fakeHost.data,false);
  const badOrigin=await f.request('/api/access/setup','POST',{username:'test_owner',password,setupToken:initial.data.setupToken},{Origin:'https://attacker.example.com'});assert.equal(badOrigin.status,403);assert.equal(f.access.configured(),false);
  await f.createOwner();
  assert.equal((await f.request('/api/access/login','POST',{username:'test_owner',password},{'X-Local-Token':''})).status,403);
  assert.equal((await f.request('/api/access/login','POST',{username:'test_owner',password},{Origin:'null'})).status,403);
});
test('public HTTPS origin cannot start unclaimed and shared proxy requests require secure authenticated sessions',async t=>{
  assert.throws(()=>createApp({dbPath:':memory:',apiKey:'',publicOrigin:'https://support.example.com'}),/先在本机建立店主账号/);
  assert.throws(()=>createApp({dbPath:':memory:',apiKey:'',publicOrigin:'http://support.example.com'}),/HTTPS/);
  const directory=mkdtempSync(join(tmpdir(),'zhiyu-access-shared-')),dbPath=join(directory,'store.sqlite');
  const db=openStore(dbPath);const access=createAccessControl(db);const nonce=access.status({socket:{remoteAddress:'127.0.0.1'},headers:{host:'127.0.0.1'}}).setupToken;await access.setup({username:'test_owner',password,setupToken:nonce},{localTrusted:true});db.close();
  const f=await fixture(t,{dbPath,publicOrigin:'https://support.example.com',manualClose:true});
  t.after(async()=>{await f.close();for(const suffix of ['','-wal','-shm'])if(existsSync(dbPath+suffix))unlinkSync(dbPath+suffix);rmdirSync(directory);});
  const publicHeaders={Host:'support.example.com',Origin:'https://support.example.com'};
  const status=await f.request('/api/access/status','GET',undefined,publicHeaders);assert.equal(status.status,200);assert.equal(status.data.setupAllowed,false);assert.equal('setupToken' in status.data,false);
  assert.equal((await f.request('/api/bootstrap','GET',undefined,publicHeaders)).status,401);
  assert.equal((await f.request('/api/access/login','POST',{username:'test_owner',password},{Host:'support.example.com',Origin:'http://support.example.com'})).status,403);
  const login=await f.request('/api/access/login','POST',{username:'test_owner',password},publicHeaders);assert.equal(login.status,200);assert.match(login.cookie,/^__Host-zhiyu_session=/);assert.match(login.cookie,/; Secure$/);
  assert.equal((await f.request('/api/bootstrap','GET',undefined,{...publicHeaders,Cookie:login.cookie.split(';')[0]})).status,200);
});
