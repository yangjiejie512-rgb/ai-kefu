import test from 'node:test';
import assert from 'node:assert/strict';
import{DatabaseSync}from'node:sqlite';
import{randomBytes}from'node:crypto';
import{mkdtempSync,writeFileSync,mkdirSync,unlinkSync,rmdirSync}from'node:fs';
import{tmpdir}from'node:os';
import{join}from'node:path';
import{once}from'node:events';
import{request as httpRequest}from'node:http';
import{createAccessControl}from'../server/access.mjs';
import{createApp}from'../server/app.mjs';
import{readBootstrapToken,verifyServerSecretStorage}from'../server/bootstrap-config.mjs';

const owner={username:'cloud_owner',displayName:'云端管理员',password:'fake-cloud-password-2026'};
const remoteReq={method:'GET',socket:{remoteAddress:'127.0.0.1'},headers:{host:'support.example.com'}};

test('protected cloud bootstrap never discloses activation code and only grants one owner',async t=>{
  const db=new DatabaseSync(':memory:');t.after(()=>db.close());const code=randomBytes(32).toString('base64url');
  const access=createAccessControl(db,{secureCookies:true,allowRemoteSetup:true,setupToken:code});
  const before=access.status(remoteReq);assert.equal(before.setupAllowed,true);assert.equal(before.setupMode,'protected-remote');assert.equal('setupToken'in before,false);assert.equal(JSON.stringify(before).includes(code),false);
  const local=access.status({headers:{host:'127.0.0.1'},socket:{remoteAddress:'127.0.0.1'}});assert.equal('setupToken'in local,false);
  assert.throws(()=>access.authorize({method:'GET',headers:{host:'127.0.0.1'},socket:{remoteAddress:'127.0.0.1'}},'/api/bootstrap'),e=>e.status===401);
  await assert.rejects(access.setup({...owner,setupToken:'forged'},{localTrusted:false}),e=>e.status===403);
  const claims=await Promise.allSettled([access.setup({...owner,setupToken:code},{localTrusted:false}),access.setup({...owner,username:'other_owner',setupToken:code},{localTrusted:false})]);
  assert.equal(claims.filter(result=>result.status==='fulfilled').length,1);assert.equal(db.prepare("SELECT count(*) n FROM access_users WHERE role='owner'").get().n,1);
  const created=claims.find(result=>result.status==='fulfilled').value;assert.match(created.cookie,/__Host-zhiyu_session/);assert.match(created.cookie,/Secure/);
  assert.equal(access.status(remoteReq).setupAllowed,false);await assert.rejects(access.setup({...owner,setupToken:code},{localTrusted:false}));
  const restarted=createAccessControl(db,{secureCookies:true,allowRemoteSetup:true,setupToken:code});assert.equal(restarted.status(remoteReq).setupAllowed,false);await assert.rejects(restarted.setup({...owner,setupToken:code},{localTrusted:false}),e=>e.status===409);
});

test('remote bootstrap requires strong configured code and rate-limits guesses',async t=>{
  const badDb=new DatabaseSync(':memory:');t.after(()=>badDb.close());assert.throws(()=>createAccessControl(badDb,{allowRemoteSetup:true,setupToken:'weak'}),/HTTPS/);
  const db=new DatabaseSync(':memory:');t.after(()=>db.close());let time=0;const code=randomBytes(32).toString('base64url'),access=createAccessControl(db,{secureCookies:true,allowRemoteSetup:true,setupToken:code,clock:()=>time});
  for(let i=0;i<10;i++)await assert.rejects(access.setup({...owner,setupToken:'bad'},{peer:'fixture-client'}),e=>e.status===403);
  await assert.rejects(access.setup({...owner,setupToken:'bad'},{peer:'fixture-client'}),e=>e.status===429);time+=15*60000+1;await assert.rejects(access.setup({...owner,setupToken:'bad'},{peer:'fixture-client'}),e=>e.status===403);
  for(let i=1;i<10;i++)await assert.rejects(access.setup({...owner,setupToken:'bad'},{peer:'fixture-client'}),e=>e.status===403);
  assert.equal((await access.setup({...owner,setupToken:code},{peer:'fixture-client'})).user.role,'owner');
});

test('portable server runtime stops on missing or unreadable encrypted storage before listening',()=>{
  const good={available:true,load:()=>null},bad={available:true,load:()=>{throw Error('test-secret-must-not-appear');}};
  assert.doesNotThrow(()=>verifyServerSecretStorage({platform:'linux',keyStore:good,channelSecretStore:good}));
  assert.throws(()=>verifyServerSecretStorage({platform:'linux',keyStore:{available:false},channelSecretStore:good}),/服务未启动/);
  assert.throws(()=>verifyServerSecretStorage({platform:'linux',keyStore:good,channelSecretStore:bad}),error=>/服务未启动/.test(error.message)&&!error.message.includes('test-secret'));
  assert.throws(()=>verifyServerSecretStorage({platform:'win32',masterKeyFile:'explicit-portable-key',keyStore:bad,channelSecretStore:good}),/服务未启动/);
  assert.doesNotThrow(()=>verifyServerSecretStorage({platform:'win32',masterKeyFile:'',keyStore:bad,channelSecretStore:bad}));
});

test('bootstrap secret loader accepts explicit protected file and refuses invalid file sources',t=>{
  const dir=mkdtempSync(join(tmpdir(),'ai-kefu-bootstrap-'));t.after(()=>{unlinkSync(join(dir,'bootstrap-token'));rmdirSync(join(dir,'directory'));rmdirSync(dir);});
  const file=join(dir,'bootstrap-token'),code=randomBytes(32).toString('base64url');writeFileSync(file,code+'\n',{mode:0o600});
  assert.equal(readBootstrapToken(file),code);assert.equal(readBootstrapToken(undefined),undefined);
  writeFileSync(file,'invalid');assert.throws(()=>readBootstrapToken(file),/初始化口令文件/);assert.throws(()=>readBootstrapToken(join(dir,'missing')),/初始化口令文件/);mkdirSync(join(dir,'directory'));assert.throws(()=>readBootstrapToken(join(dir,'directory')),/初始化口令文件/);
});

test('real HTTP cloud initialization remains gated by HTTPS origin, CSRF and initialization code',async t=>{
  const code=randomBytes(32).toString('base64url');
  assert.throws(()=>createApp({dbPath:':memory:',bootstrapToken:code}),/HTTPS/);
  const app=createApp({dbPath:':memory:',seed:false,publicOrigin:'https://support.example.com',bootstrapToken:code,fetchImpl:()=>assert.fail('No external calls allowed')});
  app.server.listen(0,'127.0.0.1');await once(app.server,'listening');t.after(()=>app.close());
  const invoke=(path,method='GET',body,headers={})=>new Promise((resolve,reject)=>{
    const raw=body===undefined?null:JSON.stringify(body);const req=httpRequest({hostname:'127.0.0.1',port:app.server.address().port,path:'/api'+path,method,headers:{Host:'support.example.com',Origin:'https://support.example.com','X-Local-Token':app.token,'Content-Type':'application/json',...(raw?{'Content-Length':Buffer.byteLength(raw)}:{}),...headers}},res=>{let output='';res.on('data',c=>output+=c);res.on('end',()=>resolve({status:res.statusCode,body:JSON.parse(output),cookie:res.headers['set-cookie']?.[0]}));});req.on('error',reject);req.end(raw);
  });
  const status=await invoke('/access/status');assert.equal(status.body.setupMode,'protected-remote');assert.equal('setupToken'in status.body,false);
  assert.equal((await invoke('/bootstrap')).status,401);
  assert.equal((await invoke('/access/setup','POST',{...owner,setupToken:code},{Origin:'https://other.example.com'})).status,403);
  assert.equal((await invoke('/access/setup','POST',{...owner,setupToken:code},{'X-Local-Token':''})).status,403);
  assert.equal((await invoke('/access/setup','POST',{...owner,setupToken:'wrong'})).status,403);
  const created=await invoke('/access/setup','POST',{...owner,setupToken:code});assert.equal(created.status,201);assert.match(created.cookie,/Secure/);
  const state=await invoke('/bootstrap','GET',undefined,{Cookie:created.cookie.split(';')[0]});assert.equal(state.status,200);assert.equal(state.body.currentActor.role,'owner');assert.equal(JSON.stringify(state.body).includes(code),false);
  assert.equal((await invoke('/access/setup','POST',{...owner,username:'second_admin',setupToken:code})).status,403);
});
