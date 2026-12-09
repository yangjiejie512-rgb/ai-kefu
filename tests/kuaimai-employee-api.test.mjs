import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {request as httpRequest} from 'node:http';
import {createApp} from '../server/app.mjs';
import {createKuaimaiEmployeeConnection} from '../server/erp/kuaimai-employee-connection.mjs';

const token='synthetic-kuaimai-employee-token-2026-ONLY-TEST';
const replacement='synthetic-kuaimai-replacement-token-ONLY-TEST';
const erpUrl='https://erp1.superboss.cc/';
const identity={companyId:'90071992547409939991',companyName:'合成仓库',staffId:'90071992547409939992',name:'合成员工'};
const time=Date.parse('2026-11-30T08:00:00.000Z');
const password='synthetic-kuaimai-owner-password';
const clone=value=>value==null?value:structuredClone(value);
const validIdentity=()=>Response.json({result:1,data:identity});
const vipErpUrl='https://viperp.superboss.cc/';
const priorErpUrl='https://erpb.superboss.cc/';
const existingAuthorization={accessToken:token,erpUrl:priorErpUrl,identity,verifiedAt:new Date(time-1000).toISOString()};
const suggestVip=()=>Response.json({result:903,message:'https://viperp.superboss.cc'});

function memorySecrets(initial=null,{available=true,saveError=false,loadError=false}={}){
  let value=clone(initial);const writes=[];
  return {available,mode:'test-isolated-encrypted-store',writes,
    load(){if(loadError)throw new Error('PRIVATE DPAPI failure '+token);return clone(value);},
    save(record){if(saveError)throw new Error('PRIVATE file failure '+record.accessToken);writes.push(clone(record));value=clone(record);},
    saved:()=>clone(value)};
}
function http(port,path,method,data,headers){
  return new Promise((resolve,reject)=>{
    const encoded=data===undefined?null:JSON.stringify(data);
    const req=httpRequest({hostname:'127.0.0.1',port,path,method,headers:{'Content-Type':'application/json',
      ...(encoded===null?{}:{'Content-Length':Buffer.byteLength(encoded)}),...headers}},res=>{
      let raw='';res.setEncoding('utf8');res.on('data',chunk=>raw+=chunk);res.on('end',()=>{
        try{resolve({status:res.statusCode,data:JSON.parse(raw),raw,cookie:res.headers['set-cookie']?.[0]?.split(';')[0]});}catch(error){reject(error);}
      });
    });req.on('error',reject);if(encoded!==null)req.write(encoded);req.end();
  });
}
async function fixture(t,{store=memorySecrets(),https=false}={}){
  const calls=[],unexpected=[];let respond=validIdentity;
  const app=createApp({dbPath:':memory:',seed:false,apiKey:'',clock:()=>time,kuaimaiEmployeeSecretStore:store,
    ...(https?{publicOrigin:'https://support.example.com',bootstrapToken:'k'.repeat(43)}:{}),
    fetchImpl:async(input,options={})=>{
      const url=String(input),headers=new Headers(options.headers),body=JSON.parse(options.body||'{}');
      if(url!=='https://open-cli.kuaimai.com/api/forward'){
        unexpected.push(url);assert.fail('An identity-only integration must never query inventory, notes or other hosts');
      }
      const call={url,method:options.method,headers,body,redirect:options.redirect};calls.push(call);return respond(call);
    }});
  app.server.listen(0,'127.0.0.1');await once(app.server,'listening');
  t.after(async()=>{await app.close();assert.deepEqual(unexpected,[]);});
  const baseHeaders={'X-Local-Token':app.token,...(https?{Host:'support.example.com',Origin:'https://support.example.com'}:{})};
  const request=(path,method='GET',data,headers={})=>http(app.server.address().port,'/api'+path,method,data,{...baseHeaders,...headers});
  let ownerCookie;
  async function owner(){
    if(ownerCookie)return {Cookie:ownerCookie};
    const status=await request('/access/status');
    const created=await request('/access/setup','POST',{username:'kuaimai_owner',password,setupToken:https?'k'.repeat(43):status.data.setupToken});
    assert.equal(created.status,201,created.raw);ownerCookie=created.cookie;return {Cookie:ownerCookie};
  }
  const configure=(accessToken=token,headers)=>request('/erp/kuaimai/config','PUT',{accessToken,erpUrl},headers);
  return {...app,store,calls,request,owner,configure,respond:value=>{respond=value;}};
}
function assertPrivate(value){
  const raw=typeof value==='string'?value:JSON.stringify(value);
  for(const privateValue of [token,replacement,'PRIVATE DPAPI','PRIVATE file failure','PRIVATE vendor'])assert.equal(raw.includes(privateValue),false,raw);
  assert.doesNotMatch(raw,/"(?:accessToken|appSecret|session|refreshToken)"\s*:/);
}
function assertIdentityOnly(value){
  assert.equal(value.inventoryConnected,false);assert.equal(value.notesConnected,false);
  assertPrivate(value);
}

test('an unconfigured employee connection is inspectable without making an external request or claiming warehouse access',async t=>{
  const f=await fixture(t),result=await f.request('/erp/kuaimai');assert.equal(result.status,200,result.raw);
  assert.equal(result.data.configured,false);assert.equal(result.data.status,'not-configured');assert.equal(result.data.identity,null);
  assertIdentityOnly(result.data);assert.equal(f.calls.length,0);assert.equal(f.store.writes.length,0);
  const check=await f.request('/erp/kuaimai/check','POST',{});assert.ok(check.status>=400&&check.status<500,check.raw);
  assertPrivate(check.raw);assert.equal(f.calls.length,0);
});

test('verified employee identity is saved only after the fixed read-only identity call and the token never enters public state',async t=>{
  const f=await fixture(t);let release,arrived;
  const reached=new Promise(resolve=>{arrived=resolve;});
  f.respond(()=>{arrived();return new Promise(resolve=>{release=()=>resolve(validIdentity());});});
  const pending=f.configure();await reached;assert.equal(f.store.saved(),null);assert.equal(f.store.writes.length,0);release();
  const configured=await pending;assert.equal(configured.status,200,configured.raw);
  assert.equal(configured.data.configured,true);assert.equal(configured.data.status,'identity-verified');assert.deepEqual(configured.data.identity,identity);
  assert.equal(configured.data.verifiedAt,new Date(time).toISOString());assertIdentityOnly(configured.data);
  assert.equal(f.calls.length,1);const [call]=f.calls;
  assert.equal(call.method,'POST');assert.equal(call.headers.get('accessToken'),token);assert.equal(call.headers.get('cookie'),null);
  assert.deepEqual(call.body,{targetHost:erpUrl,method:'GET',path:'/user/info',queryParams:{api_name:'user_info'}});
  assert.equal(call.redirect,'error');assert.equal(JSON.stringify(call.body).includes(token),false);
  assert.equal(f.store.saved().accessToken,token);assert.equal(f.store.writes.length,1);
  const status=await f.request('/erp/kuaimai');assert.equal(status.status,200);assertPrivate(status.raw);
  const bootstrap=await f.request('/bootstrap');assert.equal(bootstrap.status,200);assertPrivate(bootstrap.raw);
  assert.equal(f.calls.length,1,'GET status and bootstrap must not revalidate or fetch business data');
  const tables=f.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all();
  for(const {name} of tables){const rows=f.db.prepare('SELECT * FROM "'+name+'"').all();assert.equal(JSON.stringify(rows).includes(token),false,'Token leaked into SQLite table '+name);}
});

test('check uses the saved employee token and a process reload requires fresh verification without erasing encrypted authorization',async t=>{
  const store=memorySecrets();const first=await fixture(t,{store});assert.equal((await first.configure()).status,200);
  const f=await fixture(t,{store}),loaded=await f.request('/erp/kuaimai');assert.equal(loaded.status,200);
  assert.equal(loaded.data.configured,true);assert.equal(loaded.data.status,'unverified');assertIdentityOnly(loaded.data);assert.equal(f.calls.length,0);
  const checked=await f.request('/erp/kuaimai/check','POST',{});assert.equal(checked.status,200,checked.raw);
  assert.equal(checked.data.status,'identity-verified');assert.deepEqual(checked.data.identity,identity);assertIdentityOnly(checked.data);
  assert.equal(f.calls.length,1);assert.equal(f.calls[0].headers.get('accessToken'),token);assert.equal(store.writes.length,2);
});

test('manual check reuses the saved token at the verified VIP origin and persists repair only for the same company and employee',async t=>{
  const f=await fixture(t,{store:memorySecrets(existingAuthorization)}),owner=await f.owner();
  f.respond(call=>call.body.targetHost===priorErpUrl?suggestVip():validIdentity());
  const initial=await f.request('/erp/kuaimai','GET',undefined,owner);
  assert.equal(initial.data.erpUrl,priorErpUrl);
  assert.equal(f.calls.length,0);
  const checked=await f.request('/erp/kuaimai/check','POST',{},owner);
  assert.equal(checked.status,200,checked.raw);
  assert.equal(checked.data.environmentRepaired,true);
  assert.equal(checked.data.status,'identity-verified');
  assert.equal(checked.data.erpUrl,vipErpUrl);
  assert.deepEqual(checked.data.identity,identity);
  assertIdentityOnly(checked.data);
  assert.deepEqual(f.calls.map(call=>call.body.targetHost),[priorErpUrl,vipErpUrl]);
  for(const call of f.calls){
    assert.equal(call.headers.get('accessToken'),token);
    assert.equal(call.redirect,'error');
    assert.deepEqual(call.body,{targetHost:call.body.targetHost,method:'GET',path:'/user/info',queryParams:{api_name:'user_info'}});
    assertPrivate(call.body);
  }
  assert.equal(f.store.writes.length,1);
  assert.deepEqual(f.store.saved(),{...existingAuthorization,erpUrl:vipErpUrl,verifiedAt:new Date(time).toISOString()});
  const status=await f.request('/erp/kuaimai','GET',undefined,owner);
  assert.equal(status.data.erpUrl,vipErpUrl);
  assert.equal(status.data.environmentRepaired,undefined);
});

test('manual ERP environment repair retains the saved authorization when identity differs, the retry fails or saving fails',async t=>{
  for(const [candidate,saveError,expectedStatus,code] of [
    [()=>Response.json({result:1,data:{...identity,companyId:'2'}}),false,409,'KUAIMAI_IDENTITY_MISMATCH'],
    [()=>Response.json({result:1,data:{...identity,staffId:'3'}}),false,409,'KUAIMAI_IDENTITY_MISMATCH'],
    [suggestVip,false,409,'KUAIMAI_WRONG_ENVIRONMENT'],
    [validIdentity,true,500,undefined],
  ]){
    const f=await fixture(t,{store:memorySecrets(existingAuthorization,{saveError})});
    f.respond(call=>call.body.targetHost===priorErpUrl?suggestVip():candidate());
    const failed=await f.request('/erp/kuaimai/check','POST',{});
    assert.equal(failed.status,expectedStatus,failed.raw);
    assert.equal(failed.data.code,code);
    assertPrivate(failed.raw);
    assert.deepEqual(f.calls.map(call=>call.body.targetHost),[priorErpUrl,vipErpUrl]);
    assert.equal(f.store.writes.length,0);
    assert.deepEqual(f.store.saved(),existingAuthorization);
    const status=await f.request('/erp/kuaimai');
    assert.equal(status.data.erpUrl,priorErpUrl);
    assert.equal(status.data.verifiedAt,existingAuthorization.verifiedAt);
    assert.notEqual(status.data.status,'identity-verified');
  }
});

test('manual check skips repair without a previous complete identity or a different reviewed VIP target',async t=>{
  for(const [before,respond] of [
    [{...existingAuthorization,identity:{...identity,staffId:undefined}},suggestVip],
    [{...existingAuthorization,erpUrl:vipErpUrl},suggestVip],
    [existingAuthorization,()=>Response.json({result:903,message:'https://erp2.superboss.cc/'})],
  ]){
    const f=await fixture(t,{store:memorySecrets(before)});
    f.respond(respond);
    const failed=await f.request('/erp/kuaimai/check','POST',{});
    assert.equal(failed.status,409,failed.raw);
    assert.equal(failed.data.code,'KUAIMAI_WRONG_ENVIRONMENT');
    assertPrivate(failed.raw);
    assert.deepEqual(f.calls.map(call=>call.body.targetHost),[before.erpUrl]);
    assert.equal(f.store.writes.length,0);
    assert.deepEqual(f.store.saved(),before);
  }
});

test('background credential checks and explicit token configuration do not repair ERP addresses',async t=>{
  const store=memorySecrets(existingAuthorization),f=await fixture(t,{store});
  f.respond(suggestVip);
  const failed=await f.configure(replacement);
  assert.equal(failed.status,409,failed.raw);
  assert.equal(failed.data.code,'KUAIMAI_WRONG_ENVIRONMENT');
  assert.deepEqual(f.calls.map(call=>call.body.targetHost),[erpUrl]);
  const targets=[];
  const connection=createKuaimaiEmployeeConnection({secretStore:store,clock:()=>time,fetchImpl:async(url,options)=>{
    assert.equal(url,'https://open-cli.kuaimai.com/api/forward');
    targets.push(JSON.parse(options.body).targetHost);
    return suggestVip();
  }});
  await assert.rejects(connection.check(),{code:'KUAIMAI_WRONG_ENVIRONMENT'});
  assert.deepEqual(targets,[priorErpUrl]);
  assert.deepEqual(store.saved(),existingAuthorization);
  assert.equal(store.writes.length,0);
});

test('the actual erpa dashboard URL verifies and persists the canonical origin while keeping the employee token private',async t=>{
  const f=await fixture(t),canonical='https://erpa.superboss.cc/';
  const result=await f.request('/erp/kuaimai/config','PUT',{accessToken:token,erpUrl:canonical+'index.html#/index/'});
  assert.equal(result.status,200,result.raw);assert.equal(result.data.status,'identity-verified');assert.equal(result.data.erpUrl,canonical);
  assert.deepEqual(result.data.identity,identity);assertIdentityOnly(result.data);assert.equal(f.calls.length,1);
  assert.equal(f.calls[0].url,'https://open-cli.kuaimai.com/api/forward');assert.equal(f.calls[0].body.targetHost,canonical);
  assert.equal(f.calls[0].headers.get('accessToken'),token);assert.equal(JSON.stringify(f.calls[0].body).includes(token),false);
  assert.equal(f.store.saved().erpUrl,canonical);assert.equal(f.store.saved().accessToken,token);
  const status=await f.request('/erp/kuaimai');assert.equal(status.data.erpUrl,canonical);assertPrivate(status.raw);
});

test('an unavailable candidate token cannot overwrite a working employee authorization or leak provider diagnostics',async t=>{
  const f=await fixture(t);assert.equal((await f.configure()).status,200);const before=f.store.saved();
  f.respond(()=>{throw new Error('PRIVATE vendor '+replacement);});
  const failed=await f.configure(replacement);assert.equal(failed.status,503,failed.raw);assertPrivate(failed.raw);
  assert.deepEqual(f.store.saved(),before);assert.equal(f.store.writes.length,1);assert.equal(f.calls.length,2,'A failed identity request is not retried');
  const status=await f.request('/erp/kuaimai');assert.equal(status.data.status,'identity-verified');assert.deepEqual(status.data.identity,identity);assertIdentityOnly(status.data);
});

test('a saved token that fails revalidation stops claiming a verified connection while retaining the previous encrypted record',async t=>{
  const f=await fixture(t),owner=await f.owner();assert.equal((await f.configure(token,owner)).status,200);const before=f.store.saved();
  f.respond(()=>Response.json({message:'PRIVATE vendor '+token},{status:401}));
  const failed=await f.request('/erp/kuaimai/check','POST',{},owner);assert.equal(failed.status,422,failed.raw);assert.equal(failed.data.code,'KUAIMAI_AUTH_EXPIRED');assertPrivate(failed.raw);
  const status=await f.request('/erp/kuaimai','GET',undefined,owner);assert.equal(status.data.configured,true);assert.notEqual(status.data.status,'identity-verified');assertIdentityOnly(status.data);
  const session=await f.request('/access/status','GET',undefined,owner);assert.equal(session.data.user.role,'owner');assert.equal((await f.request('/bootstrap','GET',undefined,owner)).status,200);
  assert.deepEqual(f.store.saved(),before);assert.equal(f.calls.length,2);assert.equal(f.store.writes.length,1);
});

test('malformed or credential-bearing identity responses are rejected without saving or echoing the authorization',async t=>{
  const f=await fixture(t);
  for(const payload of [{result:1,data:{companyId:'1'}},{result:1,data:{...identity,name:token}}]){
    f.respond(()=>Response.json(payload));const failed=await f.configure();assert.equal(failed.status,502,failed.raw);assertPrivate(failed.raw);
    assert.equal(f.store.saved(),null);assert.equal(f.store.writes.length,0);
  }
});

test('only the four normalized identity fields survive a vendor response containing extra authentication or permission data',async t=>{
  const f=await fixture(t);f.respond(()=>Response.json({result:1,data:{...identity,accessToken:token,
    permissions:['PRIVATE vendor stock-admin'],warehouseIds:['PRIVATE vendor warehouse']},session:token}));
  const configured=await f.configure();assert.equal(configured.status,200,configured.raw);assertPrivate(configured.raw);
  assert.deepEqual(configured.data.identity,identity);assert.deepEqual(f.store.saved().identity,identity);
  assert.deepEqual(Object.keys(f.store.saved()).sort(),['accessToken','erpUrl','identity','verifiedAt']);
  const status=await f.request('/erp/kuaimai');assertPrivate(status.raw);assert.deepEqual(status.data.identity,identity);
});

test('documented expired and wrong-environment replies and HTTP permission errors never replace a verified token or trigger redirect retries',async t=>{
  const f=await fixture(t),owner=await f.owner();assert.equal((await f.configure(token,owner)).status,200);const before=f.store.saved();
  const cases=[
    {status:200,payload:{result:901,message:'PRIVATE vendor '+replacement},expected:422,code:'KUAIMAI_AUTH_EXPIRED'},
    {status:200,payload:{result:903,message:'https://erp2.superboss.cc/ PRIVATE vendor '+replacement},expected:409,code:'KUAIMAI_WRONG_ENVIRONMENT'},
    {status:403,payload:{message:'PRIVATE vendor '+replacement},expected:422,code:'KUAIMAI_PERMISSION'},
  ];
  for(const [index,value] of cases.entries()){
    f.respond(()=>Response.json(value.payload,{status:value.status}));const failed=await f.configure(replacement,owner);
    assert.equal(failed.status,value.expected,failed.raw);assert.equal(failed.data.code,value.code);assertPrivate(failed.raw);
    assert.deepEqual(f.store.saved(),before);assert.equal(f.store.writes.length,1);assert.equal(f.calls.length,index+2);
    assert.equal((await f.request('/bootstrap','GET',undefined,owner)).status,200,'A vendor authorization failure must not invalidate the owner login');
  }
  assert.equal(f.calls.every(call=>call.body.targetHost===erpUrl&&call.redirect==='error'),true);
});

test('unsupported target hosts, credentials in URLs and insecure ERP origins never receive a token',async t=>{
  const f=await fixture(t);
  for(const target of ['http://erp1.superboss.cc/','https://attacker.example/','https://erp1.superboss.cc.attacker.example/','https://user:pass@erp1.superboss.cc/','https://erp1.superboss.cc:444/','https://127.0.0.1/',
    'https://erpa.superboss.cc.attacker.example/','https://erpa.superboss.cc@attacker.example/','https://user:pass@erpa.superboss.cc/','http://erpa.superboss.cc/','https://erpa.superboss.cc:444/','https://erpc.superboss.cc/']){
    const failed=await f.request('/erp/kuaimai/config','PUT',{accessToken:token,erpUrl:target});assert.ok(failed.status>=400&&failed.status<500,failed.raw);assertPrivate(failed.raw);
  }
  assert.equal(f.calls.length,0);assert.equal(f.store.writes.length,0);
});

test('configuration accepts only the employee-token and ERP-origin contract and rejects blank or injected transport settings',async t=>{
  const f=await fixture(t);
  for(const input of [{accessToken:'',erpUrl},{accessToken:token+'\nunsafe',erpUrl},{accessToken:token,erpUrl,method:'POST'},
    {accessToken:token,erpUrl,path:'/stock/query'},{accessToken:token,erpUrl,headers:{Cookie:'private'}}]){
    const failed=await f.request('/erp/kuaimai/config','PUT',input);assert.equal(failed.status,400,failed.raw);assertPrivate(failed.raw);
  }
  assert.equal(f.calls.length,0);assert.equal(f.store.writes.length,0);
});

test('unavailable encrypted storage fails before exposing a candidate token to the vendor',async t=>{
  const f=await fixture(t,{store:memorySecrets(null,{available:false})});
  const status=await f.request('/erp/kuaimai');assert.equal(status.data.secretStorageAvailable,false);assertIdentityOnly(status.data);
  const failed=await f.configure();assert.equal(failed.status,503,failed.raw);assertPrivate(failed.raw);assert.equal(f.calls.length,0);assert.equal(f.store.writes.length,0);
});

test('encryption save or decrypt failures expose safe actionable state and do not replace prior saved authorization',async t=>{
  const prior={accessToken:token,erpUrl,identity,verifiedAt:new Date(time-1000).toISOString()};
  const f=await fixture(t,{store:memorySecrets(prior,{saveError:true})});const failed=await f.configure(replacement);
  assert.equal(failed.status,500,failed.raw);assertPrivate(failed.raw);assert.deepEqual(f.store.saved(),prior);assert.equal(f.store.writes.length,0);
  const broken=await fixture(t,{store:memorySecrets(null,{loadError:true})}),status=await broken.request('/erp/kuaimai');
  assert.equal(status.status,200,status.raw);assert.equal(status.data.configured,false);assert.match(status.data.error,/解密|重新验证/);assertPrivate(status.raw);assert.equal(broken.calls.length,0);
});

test('a second check cannot race an in-flight candidate validation or replace its secret',async t=>{
  const f=await fixture(t);assert.equal((await f.configure()).status,200);let arrived,release;
  const reached=new Promise(resolve=>{arrived=resolve;});f.respond(()=>{arrived();return new Promise(resolve=>{release=()=>resolve(validIdentity());});});
  const pending=f.configure(replacement);await reached;
  const raced=await f.request('/erp/kuaimai/check','POST',{});assert.equal(raced.status,409,raced.raw);assert.equal(f.calls.length,2);
  assert.equal(f.store.saved().accessToken,token);release();assert.equal((await pending).status,200);assert.equal(f.store.saved().accessToken,replacement);
});

test('owner authentication, CSRF and origin checks protect employee-token configuration and verification',async t=>{
  const f=await fixture(t),owner=await f.owner();
  const created=await f.request('/access/users','POST',{username:'kuaimai_staff',displayName:'合成客服',password:'synthetic-kuaimai-staff-password'},owner);assert.equal(created.status,201);
  const login=await f.request('/access/login','POST',{username:'kuaimai_staff',password:'synthetic-kuaimai-staff-password'});assert.equal(login.status,200);
  for(const [method,path,data] of [['GET','/erp/kuaimai',undefined],['PUT','/erp/kuaimai/config',{accessToken:token,erpUrl}],['POST','/erp/kuaimai/check',{}]]){
    assert.equal((await f.request(path,method,data)).status,401,path);
    assert.equal((await f.request(path,method,data,{Cookie:login.cookie})).status,403,path);
    assert.equal((await f.request(path,method,data,{...owner,'X-Local-Token':''})).status,403,path);
    assert.equal((await f.request(path,method,data,{...owner,Origin:'https://attacker.example'})).status,403,path);
  }
  assert.equal(f.calls.length,0);assert.equal(f.store.writes.length,0);
  const configured=await f.configure(token,owner);assert.equal(configured.status,200,configured.raw);assertIdentityOnly(configured.data);
});

test('logging out of the browser preserves employee API authorization but prevents unauthenticated rechecks',async t=>{
  const f=await fixture(t),owner=await f.owner();assert.equal((await f.configure(token,owner)).status,200);const before=f.store.saved();
  assert.equal((await f.request('/access/logout','POST',{},owner)).status,200);
  assert.equal((await f.request('/erp/kuaimai/check','POST',{},owner)).status,401);assert.equal(f.calls.length,1);assert.deepEqual(f.store.saved(),before);
  const login=await f.request('/access/login','POST',{username:'kuaimai_owner',password});assert.equal(login.status,200);
  const checked=await f.request('/erp/kuaimai/check','POST',{}, {Cookie:login.cookie});assert.equal(checked.status,200,checked.raw);
  assert.equal(f.calls.length,2);assert.equal(f.calls[1].headers.get('accessToken'),token);assertIdentityOnly(checked.data);
});

test('a configured HTTPS owner can verify employee identity while mixed-origin or unclaimed remote mutation cannot',async t=>{
  const f=await fixture(t,{https:true});
  const unclaimed=await f.configure();assert.equal(unclaimed.status,401,unclaimed.raw);assert.equal(f.calls.length,0);
  const owner=await f.owner();const mixed=await f.configure(token,{...owner,Origin:'http://support.example.com'});assert.equal(mixed.status,403,mixed.raw);assert.equal(f.calls.length,0);
  const configured=await f.configure(token,owner);assert.equal(configured.status,200,configured.raw);assertIdentityOnly(configured.data);
  assert.equal(f.calls.length,1);assert.equal(f.store.saved().accessToken,token);
});
