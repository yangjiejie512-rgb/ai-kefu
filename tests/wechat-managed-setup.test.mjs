import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createApp} from '../server/app.mjs';

const managedRelay='http://127.0.0.1:4318',appId='wx0123456789abcdef',otherAppId='wxfedcba9876543210';
const externalRelay='https://legacy-relay.example.com';
const appSecret='syntheticShopSecret1234567890';
async function fixture(t,{publicOrigin='https://support.example.com',capability=()=>Response.json({format:1,multiStore:true}),relayResponse=()=>Response.json({items:[]})}={}){
  let secrets={},writes=0;const calls=[];
  const bootstrapToken='s'.repeat(43);
  const app=createApp({dbPath:':memory:',seed:false,apiKey:'',publicOrigin,...(publicOrigin?{bootstrapToken}:{}),
    channelSecretStore:{available:true,load:()=>secrets,save:value=>{secrets=structuredClone(value);writes++;}},
    fetchImpl:async(url,options)=>{
      calls.push({url,options});
      if(url===managedRelay+'/capabilities')return capability();
      if(new URL(url).pathname==='/relay/pull')return relayResponse();
      assert.fail('Unexpected external request '+url);
    }});
  const nonce=publicOrigin?bootstrapToken:app.access.status({headers:{host:'127.0.0.1'},socket:{remoteAddress:'127.0.0.1'}}).setupToken;
  const owner=await app.access.setup({username:'managed_owner',password:'synthetic-owner-password-2026',setupToken:nonce},{localTrusted:true});
  app.server.listen(0,'127.0.0.1');await once(app.server,'listening');t.after(()=>app.close());
  const base='http://127.0.0.1:'+app.server.address().port,cookie=owner.cookie.split(';')[0];
  async function request(path,method='POST',body,session=cookie){
    const response=await fetch(base+'/api'+path,{method,headers:{'X-Local-Token':app.token,'Content-Type':'application/json',...(session?{Cookie:session}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});
    return {status:response.status,data:await response.json()};
  }
  async function shop(name='新微信店'){
    const result=await request('/accounts','POST',{name,platform:'wechat'});assert.equal(result.status,201);
    const aid=result.data.id,setup=app.wechat.setup(aid);return {aid,setup};
  }
  const snapshot=()=>({connections:app.db.prepare('SELECT * FROM wechat_connections ORDER BY account_id').all(),secrets:structuredClone(secrets),writes});
  const configure=(aid,relayUrl=externalRelay,id=appId)=>app.wechat.save(aid,{appId:id,appSecret,relayUrl,callbackUrl:'https://legacy-callback.example.com/wechat/callback'});
  return {...app,request,shop,configure,snapshot,calls,owner};
}

test('owner receives server-configured managed addresses for a new shop without saving or rotating secrets',async t=>{
  const f=await fixture(t),{aid}=await f.shop();
  const before=f.snapshot();
  const result=await f.request('/wechat/'+aid+'/managed-options','POST',{publicOrigin:'https://attacker.example.com',relayUrl:'http://attacker.example.com'});
  assert.equal(result.status,200);
  assert.deepEqual(result.data,{relayUrl:managedRelay,callbackUrl:'https://support.example.com/wechat/callback'});
  assert.deepEqual(f.snapshot(),before);
  assert.equal(f.calls.length,1);assert.equal(f.calls[0].url,managedRelay+'/capabilities');
  assert.equal(f.calls[0].options.method,'GET');assert.equal(f.calls[0].options.redirect,'error');
  assert.equal(f.calls[0].options.headers,undefined,'capability probe sends no store credential');
});

test('an existing external relay and every saved credential survive obtaining a managed option',async t=>{
  const f=await fixture(t),{aid}=await f.shop();f.configure(aid);
  const before=f.snapshot();assert.equal((await f.request('/wechat/'+aid+'/managed-options')).status,200);
  assert.deepEqual(f.snapshot(),before);
  assert.equal(f.wechat.describe(aid).relayUrl,externalRelay);
});

test('managed options require an owner session and reject enabled reception before probing',async t=>{
  const f=await fixture(t),{aid}=await f.shop();
  const support=await f.access.createUser(f.owner.user,{username:'managed_support',password:'synthetic-support-password-2026'});
  assert.equal(support.role,'support');
  const login=await f.access.login({username:'managed_support',password:'synthetic-support-password-2026'});
  assert.equal((await f.request('/wechat/'+aid+'/managed-options','POST',undefined,'')).status,401);
  assert.equal((await f.request('/wechat/'+aid+'/managed-options','POST',undefined,login.cookie.split(';')[0])).status,403);
  f.db.prepare('UPDATE wechat_connections SET enabled=1 WHERE account_id=?').run(aid);
  const before=f.snapshot(),result=await f.request('/wechat/'+aid+'/managed-options');
  assert.equal(result.status,400);assert.match(result.data.error,/暂停.*真实接待/);
  assert.deepEqual(f.snapshot(),before);assert.equal(f.calls.length,0);
  f.db.prepare('UPDATE wechat_connections SET enabled=0 WHERE account_id=?').run(aid);
});

test('missing configured public origin cannot be inferred from the browser or client body',async t=>{
  const f=await fixture(t,{publicOrigin:''}),{aid}=await f.shop(),before=f.snapshot();
  const result=await f.request('/wechat/'+aid+'/managed-options','POST',{publicOrigin:'https://support.example.com'});
  assert.equal(result.status,503);assert.match(result.data.error,/SUPPORT_PUBLIC_ORIGIN/);
  assert.equal(f.calls.length,0);assert.deepEqual(f.snapshot(),before);
});

test('legacy, unavailable and incompatible receivers produce an administrator action without changing settings',async t=>{
  for(const [name,capability] of [
    ['legacy',()=>new Response('not found',{status:404})],
    ['network',()=>{throw new Error('synthetic offline');}],
    ['invalid JSON',()=>new Response('invalid')],
    ['single store',()=>Response.json({format:1,multiStore:false})],
    ['unknown format',()=>Response.json({format:2,multiStore:true})],
  ])await t.test(name,async child=>{
    const f=await fixture(child,{capability}),{aid}=await f.shop();f.configure(aid);const before=f.snapshot();
    const result=await f.request('/wechat/'+aid+'/managed-options');
    assert.equal(result.status,503);assert.match(result.data.error,/管理员启用|管理员.*启用/);assert.match(result.data.error,/新版多店接收服务/);
    assert.deepEqual(f.snapshot(),before);
  });
});

test('managed options reject a store enabled while the receiver capability probe is in flight',async t=>{
  const entered=Promise.withResolvers(),release=Promise.withResolvers();
  const f=await fixture(t,{capability:()=>{entered.resolve();return release.promise;}}),{aid}=await f.shop();
  const pending=f.request('/wechat/'+aid+'/managed-options');await entered.promise;
  f.db.prepare('UPDATE wechat_connections SET enabled=1 WHERE account_id=?').run(aid);const before=f.snapshot();
  release.resolve(Response.json({format:1,multiStore:true}));const result=await pending;
  assert.equal(result.status,400);assert.match(result.data.error,/暂停/);assert.deepEqual(f.snapshot(),before);
  f.db.prepare('UPDATE wechat_connections SET enabled=0 WHERE account_id=?').run(aid);
});

test('managed plans and saves reject duplicated managed AppID, callback token and relay token while external legacy configurations stay usable',async t=>{
  for(const field of ['appId','callbackToken','relayToken'])await t.test(field,async child=>{
    const f=await fixture(child),a=await f.shop('托管店A'),b=await f.shop('外部旧店B');
    f.configure(a.aid,managedRelay);f.configure(b.aid,externalRelay,field==='appId'?appId:otherAppId);
    if(field!=='appId')f.wechat.setServerTokens(b.aid,{callbackToken:field==='callbackToken'?a.setup.callbackToken:'IndependentCallback',relayToken:field==='relayToken'?a.setup.relayToken:'x'.repeat(64)});
    const before=f.snapshot(),result=await f.request('/wechat/'+b.aid+'/managed-options');
    assert.equal(result.status,400);assert.match(result.data.error,/占用|重复/);assert.deepEqual(f.snapshot(),before);
    assert.throws(()=>f.configure(b.aid,managedRelay,field==='appId'?appId:otherAppId),/占用|重复/);
    assert.deepEqual(f.snapshot(),before,'rejected save leaves external address and encrypted secret unchanged');
    assert.equal(f.wechat.describe(b.aid).relayUrl,externalRelay);
  });
});

test('changing tokens or AppID on a managed store cannot reuse another managed identity',async t=>{
  const f=await fixture(t),a=await f.shop('托管店A'),b=await f.shop('托管店B');
  f.configure(a.aid,managedRelay);f.configure(b.aid,managedRelay,otherAppId);const before=f.snapshot();
  assert.throws(()=>f.configure(b.aid,managedRelay,appId),/AppID.*占用/);
  assert.throws(()=>f.wechat.setServerTokens(b.aid,{callbackToken:a.setup.callbackToken,relayToken:b.setup.relayToken}),/回调 Token.*重复/);
  assert.throws(()=>f.wechat.setServerTokens(b.aid,{callbackToken:b.setup.callbackToken,relayToken:a.setup.relayToken}),/中继访问令牌.*重复/);
  assert.deepEqual(f.snapshot(),before);
});

test('managed AppID comparison ignores case and includes external stores without restricting their existing save path',async t=>{
  for(const existingRelay of [managedRelay,externalRelay])await t.test(existingRelay,async child=>{
    const f=await fixture(child),a=await f.shop('原微信店'),b=await f.shop('待托管店');
    f.configure(a.aid,existingRelay);const upperAppId='wx'+appId.slice(2).toUpperCase();
    assert.equal(f.configure(b.aid,externalRelay,upperAppId).appId,upperAppId,'external saves remain allowed even for legacy duplicate AppIDs');
    const before=f.snapshot(),result=await f.request('/wechat/'+b.aid+'/managed-options');
    assert.equal(result.status,400);assert.match(result.data.error,/AppID.*占用/);
    assert.throws(()=>f.configure(b.aid,managedRelay,upperAppId),/AppID.*占用/);
    assert.deepEqual(f.snapshot(),before,'rejected new managed configuration never changes the external store');
  });
});

test('a registered WeChat AppID without connection settings is also reserved for its own store',async t=>{
  const f=await fixture(t),{aid}=await f.shop();
  const registered=await f.request('/accounts','POST',{name:'已登记未配置店',platform:'wechat',externalId:appId});
  assert.equal(registered.status,201);assert.equal(f.db.prepare('SELECT account_id FROM wechat_connections WHERE account_id=?').get(registered.data.id),undefined);
  f.configure(aid,externalRelay);const before=f.snapshot();
  assert.throws(()=>f.configure(aid,managedRelay),/AppID.*占用/);assert.deepEqual(f.snapshot(),before);
});

test('managed HTTP 401 identifies receiver token mismatch while other HTTP errors retain their status',async t=>{
  for(const [relayUrl,status,expected] of [[managedRelay,401,/HTTP 401.*新版多店接收服务/],[managedRelay,503,/HTTP 503/],[externalRelay,401,/HTTP 401.*访问令牌/]])await t.test(relayUrl+' '+status,async child=>{
    const f=await fixture(child,{relayResponse:()=>new Response('',{status})}),{aid}=await f.shop();f.configure(aid,relayUrl);
    const result=await f.request('/wechat/'+aid+'/relay-check');assert.equal(result.status,502);assert.match(result.data.error,expected);
    assert.doesNotMatch(result.data.error,/网络请求失败/);assert.equal(f.wechat.describe(aid).error,result.data.error);
  });
});
