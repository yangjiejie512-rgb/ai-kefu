import test from 'node:test';
import assert from 'node:assert/strict';
import {KUAIMAI_GATEWAY,signKuaimaiParams,kuaimaiTimestamp,createKuaimaiClient} from '../server/erp/kuaimai-client.mjs';

const readMethod='erp.trade.list.query',writeMethod='erp.trade.seller.memo.upload';
const epoch=Date.parse('2026-11-29T20:03:04.000Z');
const credentials={appKey:'synthetic-company-app-key',appSecret:'synthetic-company-signing-secret',session:'synthetic-company-session'};
const response=(extra={})=>Response.json({success:true,list:[],trace_id:'382576054573568',...extra});
const nextTurn=()=>new Promise(resolve=>setImmediate(resolve));
async function until(predicate){for(let i=0;i<100;i++){if(predicate())return;await nextTurn();}assert.fail('Synthetic request did not reach the expected stage');}
const secretText=Object.values(credentials).join(' ');
function noSecret(error,auth=credentials){
  const serialized=[String(error),...Object.getOwnPropertyNames(error).map(key=>{try{return JSON.stringify(error[key]);}catch{return '';}})].join('\n');
  for(const value of Object.values(auth))assert.equal(serialized.includes(value),false,'Errors must not expose credentials');
  return true;
}
async function bounded(promise,ms=750){
  let timer;try{return await Promise.race([promise,new Promise((_resolve,reject)=>{timer=setTimeout(()=>reject(Error('Synthetic deadline exceeded')),ms);})]);}
  finally{clearTimeout(timer);}
}
function rig(t,options={}){
  const calls=[],credentialReads=[];
  const state={credentials:new Map([['shop-a',{...credentials}],['shop-b',{appKey:'synthetic-other-company-app-key',appSecret:'synthetic-other-signing-secret',accessToken:'synthetic-other-session'}]]),
    fetch:async()=>response()};
  const client=createKuaimaiClient({clock:()=>epoch,retryDelayMs:0,
    getCredentials:async aid=>{credentialReads.push(aid);return state.credentials.get(aid);},
    fetchImpl:async(url,init={})=>{calls.push({url:String(url),init,form:new URLSearchParams(String(init.body))});return state.fetch(url,init,calls.length);},...options});
  t.after(()=>client.close());
  const call=extra=>client.call({accountId:'shop-a',method:readMethod,params:{tid:'3700000000000000001',userIds:'25'},...extra});
  return {client,state,calls,credentialReads,call};
}

// Published source and literal canonical input were independently checked with
// Python hashlib/hmac; expectations do not call the implementation under test.
// https://open.kuaimai.com/docs/api/API对接说明/API调用方法详解/
for(const [method,expected]of [
  ['hmac-sha256','7905D5EF37CA177B9219DBFA603F773A7616F424D545E731AAFBB992408F6CEE'],
  ['hmac','33F8A0DBB3DB1E60E210A7307DD15075'],
  ['md5','F1D3BB43123A50C78EBCB84CD301A340'],
])test('official example parameters produce the independently checked '+method+' signature',()=>{
  const input={version:'1.0',timestamp:'2020-09-21 16:58:00',sign_method:method,session:'test',method:'open.system.time.get',format:'json',appKey:'123456'};
  assert.equal(signKuaimaiParams(input,'helloworld',method),expected);
});

test('ASCII name ordering excludes sign, null and binary values without mutating the input',()=>{
  const input={foobar:'4',foo_bar:'3',foo:'1',bar:'2',sign:'ignored-sign',missing:null,binary:Buffer.from('ignored bytes')};
  assert.equal(signKuaimaiParams(input,'testsecret','hmac'),'A68CBA142641C42D3BD97D462B5D1ACE');
  assert.equal(input.sign,'ignored-sign');assert.equal(input.missing,null);assert.equal(input.binary.toString(),'ignored bytes');
});

test('signature values use original UTF-8 text before form escaping',()=>{
  // Literal canonical message: a0b含中文 & + =fooabc
  assert.equal(signKuaimaiParams({foo:'abc',b:'含中文 & + =',a:'0'},'合成密钥','hmac-sha256'),
    '63684C1B02E834C5B6B7D6AC2046933CB1AD10C9F1903F195C311CBA5E1069B8');
});

test('timestamps use GMT+8 across UTC date boundaries and seasons',()=>{
  assert.equal(kuaimaiTimestamp(epoch),'2026-11-30 04:03:04');
  assert.equal(kuaimaiTimestamp(Date.parse('2026-07-01T00:00:00.000Z')),'2026-07-01 08:00:00');
  assert.equal(kuaimaiTimestamp(Date.parse('2026-01-01T23:59:59.999Z')),'2026-01-02 07:59:59');
});

test('transport uses only the official HTTPS gateway and signed UTF-8 form fields without browser cookies',async t=>{
  const f=rig(t),result=await f.call({params:{userIds:'25',tid:'3700000000000000001',sellerMemo:'含中文 & + =🙂'}});
  assert.equal(KUAIMAI_GATEWAY,'https://gw.superboss.cc/router');assert.equal(f.calls.length,1);
  const {url,init,form}=f.calls[0],headers=new Headers(init.headers);
  assert.equal(url,KUAIMAI_GATEWAY);assert.equal(init.method,'POST');assert.equal(init.redirect,'error');
  assert.match(headers.get('content-type'),/^application\/x-www-form-urlencoded\s*;\s*charset=utf-8$/i);
  assert.equal(headers.get('cookie'),null);assert.equal(headers.get('authorization'),null);assert.equal(init.credentials,'omit');
  assert.equal(form.get('appKey'),credentials.appKey);assert.equal(form.get('session'),credentials.session);assert.equal(form.get('appSecret'),null);
  assert.equal(form.get('timestamp'),'2026-11-30 04:03:04');assert.equal(form.get('version'),'1.0');assert.equal(form.get('format'),'json');
  assert.equal(form.get('sellerMemo'),'含中文 & + =🙂');assert.equal(form.get('tid'),'3700000000000000001');
  const unsigned=Object.fromEntries(form);delete unsigned.sign;
  assert.equal(form.get('sign'),signKuaimaiParams(unsigned,credentials.appSecret));
  assert.equal(result.accountId,'shop-a');assert.equal(result.method,readMethod);assert.equal(result.traceId,'382576054573568');assert.equal(result.attempts,1);
  assert.equal(result.data.success,true);assert.ok(init.signal instanceof AbortSignal);assert.equal(String(init.body).includes(credentials.appSecret),false);
});

test('parallel account calls and later credential changes never borrow another account session',async t=>{
  const f=rig(t),[a,b]=await Promise.all([f.call(),f.call({accountId:'shop-b'})]);
  assert.equal(a.accountId,'shop-a');assert.equal(b.accountId,'shop-b');
  const own=f.calls.find(value=>value.form.get('appKey')===credentials.appKey),other=f.calls.find(value=>value.form.get('appKey')==='synthetic-other-company-app-key');
  assert.equal(own.form.get('session'),credentials.session);assert.equal(other.form.get('session'),'synthetic-other-session');
  f.state.credentials.set('shop-a',{...credentials,session:'synthetic-rotated-session'});await f.call();
  assert.equal(f.calls.at(-1).form.get('session'),'synthetic-rotated-session');
  assert.deepEqual(f.credentialReads.slice().sort(),['shop-a','shop-a','shop-b']);
});

for(const key of ['appKey','appSecret','session','accessToken','refreshToken','sign','timestamp','method','version','sign_method','format']){
  test('business parameters cannot override reserved credential or signing field '+key,async t=>{
    const f=rig(t);await assert.rejects(f.call({params:{[key]:'synthetic-foreign-value'}}),error=>error.kind==='invalid-request'&&noSecret(error));
    assert.equal(f.calls.length,0);
  });
}

test('unknown account credentials and conflicting session aliases fail without another account fallback',async t=>{
  const f=rig(t);await assert.rejects(f.call({accountId:'unconfigured-shop'}),error=>error.kind==='credentials'&&noSecret(error));
  f.state.credentials.set('shop-a',{...credentials,accessToken:'conflicting-other-token'});
  await assert.rejects(f.call(),error=>error.kind==='credentials'&&noSecret(error));assert.equal(f.calls.length,0);
});

test('credential-provider failures are sanitized before reaching callers',async t=>{
  const f=rig(t,{getCredentials:()=>{throw Error(secretText);}});
  await assert.rejects(f.call(),error=>error.kind==='credentials'&&noSecret(error));assert.equal(f.calls.length,0);
});

for(const params of [{nested:{sid:'42'}},{userIds:['25','26']},{sid:9007199254740992}])test('noncanonical business parameters are rejected instead of silently coercing or rounding: '+JSON.stringify(params),async t=>{
  const f=rig(t);await assert.rejects(f.call({params}),error=>error.kind==='invalid-request'&&noSecret(error));assert.equal(f.calls.length,0);
});

test('deprecated refresh and nonallowlisted methods cannot be called through the adapter',async t=>{
  const f=rig(t);for(const method of ['open.token.refresh','purchase.order.get','https://attacker.example/collect']){
    await assert.rejects(f.call({method,allowWrite:true}),error=>error.kind==='unsupported-method'&&noSecret(error));
  }assert.equal(f.calls.length,0);
});

test('remark writes require the explicit write flag and success acknowledgement remains transport-only',async t=>{
  const f=rig(t),request={method:writeMethod,params:{tid:'3700000000000000001',sellerMemo:'核对后备注'}};
  await assert.rejects(f.call(request),error=>error.kind==='write-not-authorized');assert.equal(f.calls.length,0);
  const result=await f.call({...request,allowWrite:true});assert.equal(f.calls.length,1);assert.equal(result.data.success,true);
  assert.equal(result.verified,undefined,'A transport acknowledgement cannot verify warehouse receipt or note readback');
});

test('the documented multipart remark method preserves literal UTF-8 fields and signs without leaking the secret',async t=>{
  const f=rig(t),memo='备注含中文 & + =🙂';
  f.state.fetch=async(url,init)=>{
    assert.equal(url,KUAIMAI_GATEWAY);assert.match(new Headers(init.headers).get('content-type'),/^multipart\/form-data; boundary=/);
    const fields=await new Request(url,init).formData(),unsigned=Object.fromEntries(fields);delete unsigned.sign;
    assert.equal(fields.get('method'),writeMethod);assert.equal(fields.get('sellerMemo'),memo);assert.equal(fields.get('session'),credentials.session);
    assert.equal(fields.get('sign'),signKuaimaiParams(unsigned,credentials.appSecret));assert.equal(fields.get('appSecret'),null);
    assert.equal(Buffer.from(init.body).toString('utf8').includes(credentials.appSecret),false);
    return Response.json({success:true,trace_id:'382576054573568'});
  };
  const result=await f.call({method:writeMethod,allowWrite:true,params:{tid:'3700000000000000001',sellerMemo:memo}});
  assert.equal(result.data.success,true);assert.equal(f.calls.length,1);
});

for(const [code,msg,kind]of [
  ['invalid_session','用户未启用，请联系管理员启用','auth-revoked'],['23','应用键参数无效','credentials'],['25','签名无效','signature'],
])test('documented '+code+' errors are safe, never retried and never trigger a refresh method',async t=>{
  const f=rig(t);f.state.fetch=async()=>response({success:false,code,msg:msg+' '+secretText});
  await assert.rejects(f.call(),error=>error.kind===kind&&error.retryable===false&&noSecret(error));assert.equal(f.calls.length,1);
  assert.equal(f.calls[0].form.get('method'),readMethod);
});

test('HTTP permission failures are not retried or exposed as current data',async t=>{
  const f=rig(t);f.state.fetch=async()=>new Response(secretText,{status:403});
  await assert.rejects(f.call(),error=>error.kind==='permission'&&error.retryable===false&&noSecret(error));assert.equal(f.calls.length,1);
});

test('malicious provider error metadata cannot echo credentials through code, message or trace ID',async t=>{
  const f=rig(t);f.state.fetch=async()=>Response.json({success:false,code:credentials.session,msg:secretText,trace_id:credentials.appSecret});
  await assert.rejects(f.call(),error=>noSecret(error));assert.equal(f.calls.length,1);
});

const numericAuth={appKey:'123456',appSecret:'88888888888888888888888888888888',session:'777777777777777777777777'};
for(const [field,key]of [['code','appKey'],['trace_id','appKey'],['trace_id','appSecret'],['trace_id','session']]){
  test('numeric-looking '+key+' credentials cannot escape through vendor '+field+' metadata',async t=>{
    const f=rig(t,{getCredentials:()=>numericAuth});
    f.state.fetch=async()=>Response.json({success:false,code:'50',msg:Object.values(numericAuth).join(' '),trace_id:'382576054573568',[field]:numericAuth[key]});
    await assert.rejects(f.call(),error=>noSecret(error,numericAuth));assert.equal(f.calls.length,1);
  });
}

for(const [label,makePayload]of [
  ['credential trace ID',auth=>({success:true,list:[],trace_id:auth.session})],
  ['nested app key',auth=>({success:true,list:[{sid:'101',metadata:{auth:{appKey:auth.appKey}}}]})],
  ['nested signing secret',auth=>({success:true,list:[{sid:'101',metadata:{auth:{appSecret:auth.appSecret}}}]})],
  ['nested access token',auth=>({success:true,list:[{sid:'101',metadata:{auth:{accessToken:auth.session}}}]})],
  ['private refresh field',()=>({success:true,list:[{sid:'101',metadata:{refreshToken:'synthetic-unexpected-refresh-value'}}]})],
  ['credential hidden in business text',auth=>({success:true,list:[{sid:'101',sellerMemo:'debug value: '+auth.session}]})],
])test('a successful payload containing '+label+' is rejected safely rather than returned or silently rewritten',async t=>{
  const f=rig(t);f.state.fetch=async()=>Response.json(makePayload(credentials));
  await assert.rejects(f.call(),error=>error.kind==='protocol'&&noSecret(error));assert.equal(f.calls.length,1);
});

test('ordinary business notes are preserved exactly when they contain no credentials or private auth fields',async t=>{
  const f=rig(t),list=[{sid:'101',sellerMemo:'仓库核对腰带，保留原备注。',tokenCount:3}];f.state.fetch=async()=>Response.json({success:true,list});
  assert.deepEqual((await f.call()).data.list,list);
});

test('a transient read retries once with the same scope, then returns the official successful payload',async t=>{
  const f=rig(t);f.state.fetch=async(_url,_init,attempt)=>attempt===1?response({success:false,code:'1',msg:'服务不可用'}):response();
  const result=await f.call();assert.equal(result.attempts,2);assert.equal(f.calls.length,2);
  assert.ok(f.calls.every(value=>value.form.get('appKey')===credentials.appKey&&value.form.get('session')===credentials.session&&value.form.get('method')===readMethod));
});

test('repeated transient read failures stop after two total attempts',async t=>{
  const f=rig(t);f.state.fetch=async()=>new Response(secretText,{status:503});
  await assert.rejects(f.call(),error=>error.kind==='transient'&&noSecret(error));assert.equal(f.calls.length,2);
});

test('a documented list-only read response is accepted without pretending missing success is a write acknowledgement',async t=>{
  const f=rig(t);f.state.fetch=async()=>Response.json({list:[],trace_id:'382576054573568'});
  const read=await f.call();assert.deepEqual(read.data.list,[]);assert.equal(f.calls.length,1);
  await assert.rejects(f.call({method:writeMethod,allowWrite:true,params:{tid:'3700000000000000001',sellerMemo:'备注'}}),
    error=>error.kind==='protocol'&&error.uncertain===true&&noSecret(error));assert.equal(f.calls.length,2);
});

for(const [method,shape]of [
  ['erp.shop.list.query','list'],['erp.warehouse.list.query','list'],['stock.api.status.query','stockStatusVoList'],
  ['erp.item.warehouse.list.get','skus'],['erp.item.warehouse.list.get','stockStatusVoList'],['erp.trade.trace.list','list'],
])test('the documented '+shape+' response shape is accepted for '+method,async t=>{
  const f=rig(t);f.state.fetch=async()=>Response.json({[shape]:[],trace_id:'382576054573568'});
  const result=await f.call({method,params:{}});assert.deepEqual(result.data[shape],[]);assert.equal(f.calls.length,1);
});

for(const value of [{},{success:'true',list:[]},{success:1,list:[]},{success:null,list:[]},[]])test('malformed success envelopes are rejected: '+JSON.stringify(value),async t=>{
  const f=rig(t);f.state.fetch=async()=>Response.json(value);
  await assert.rejects(f.call(),error=>error.kind==='protocol'&&noSecret(error));assert.equal(f.calls.length,1);
});

test('large numeric ERP identifiers retain exact digits while ordinary numeric quantities stay numeric',async t=>{
  const f=rig(t);f.state.fetch=async()=>new Response('{"success":true,"list":[{"sid":9007199254740993,"orderId":18446744073709551615,"userId":9007199254740995,"tid":"3700000000000000001","quantity":2}],"trace_id":"382576054573568"}',{headers:{'Content-Type':'application/json'}});
  const row=(await f.call()).data.list[0];assert.equal(row.sid,'9007199254740993');assert.equal(row.orderId,'18446744073709551615');
  assert.equal(row.userId,'9007199254740995');assert.equal(row.tid,'3700000000000000001');assert.equal(row.quantity,2);
});

test('an unsafe exponent-form identifier is rejected instead of being returned with rounded digits',async t=>{
  const f=rig(t);f.state.fetch=async()=>new Response('{"success":true,"list":[{"sid":9.007199254740993e15}]}');
  await assert.rejects(f.call(),error=>error.kind==='protocol'&&noSecret(error));assert.equal(f.calls.length,1);
});

for(const mode of ['network','http','malformed','oversized'])test('a remark write with '+mode+' uncertainty is never automatically replayed or reported as verified',async t=>{
  const f=rig(t,{maxResponseBytes:1024});f.state.fetch=async()=>{
    if(mode==='network')throw Error(secretText);
    if(mode==='http')return new Response(secretText,{status:503});
    if(mode==='malformed')return new Response('not JSON '+secretText);
    return new Response(JSON.stringify({success:true,trace_id:'382576054573568',extra:'x'.repeat(2048)}));
  };
  await assert.rejects(f.call({method:writeMethod,allowWrite:true,params:{tid:'3700000000000000001',sellerMemo:'核对备注'}}),
    error=>error.uncertain===true&&noSecret(error));assert.equal(f.calls.length,1);
});

test('streamed oversized reads cannot bypass the body limit with a false Content-Length',async t=>{
  const f=rig(t,{maxResponseBytes:1024});f.state.fetch=async()=>new Response('{"list":[],"extra":"'+'x'.repeat(2048)+'"}',{headers:{'Content-Length':'8'}});
  await assert.rejects(f.call(),error=>error.kind==='protocol'&&noSecret(error));assert.equal(f.calls.length,1);
});

test('a timed-out write aborts its transport and remains uncertain without replay',async t=>{
  const f=rig(t,{timeoutMs:100});f.state.fetch=async(_url,init)=>new Promise((_resolve,reject)=>{
    init.signal.addEventListener('abort',()=>reject(Object.assign(Error(secretText),{name:'AbortError'})),{once:true});
  });
  await assert.rejects(f.call({method:writeMethod,allowWrite:true,params:{tid:'3700000000000000001',sellerMemo:'备注'}}),
    error=>error.uncertain===true&&noSecret(error));assert.equal(f.calls.length,1);assert.equal(f.calls[0].init.signal.aborted,true);
});

test('a stalled credential provider is bounded without sending an unauthenticated request',async t=>{
  const f=rig(t,{timeoutMs:40,getCredentials:()=>new Promise(()=>{})});
  await assert.rejects(bounded(f.call()),error=>error.kind==='credentials'&&noSecret(error));assert.equal(f.calls.length,0);
});

test('a stalled HTTP error body cancellation cannot keep an uncertain write pending forever',async t=>{
  const f=rig(t,{timeoutMs:40});f.state.fetch=async()=>({ok:false,status:503,body:{cancel:()=>new Promise(()=>{})}});
  await assert.rejects(bounded(f.call({method:writeMethod,allowWrite:true,params:{tid:'3700000000000000001',sellerMemo:'备注'}})),
    error=>error.uncertain===true&&noSecret(error));assert.equal(f.calls.length,1);
});

test('a stalled streamed-body cleanup cannot hide an oversized read failure',async t=>{
  const f=rig(t,{timeoutMs:40,maxResponseBytes:64});
  f.state.fetch=async()=>new Response(new ReadableStream({start(controller){controller.enqueue(new TextEncoder().encode('x'.repeat(100)));},cancel(){return new Promise(()=>{});}}));
  await assert.rejects(bounded(f.call()),error=>error.kind==='protocol'&&noSecret(error));assert.equal(f.calls.length,1);
});

test('a pre-aborted caller signal performs no request and does not retry',async t=>{
  const f=rig(t),controller=new AbortController();controller.abort();
  await assert.rejects(f.call({signal:controller.signal}),error=>error.kind==='cancelled'&&noSecret(error));assert.equal(f.calls.length,0);
});

test('cancelling an active caller aborts that request without a transient read retry',async t=>{
  const f=rig(t),controller=new AbortController();
  f.state.fetch=async(_url,init)=>new Promise((_resolve,reject)=>init.signal.addEventListener('abort',()=>reject(Error(secretText)),{once:true}));
  const pending=f.call({signal:controller.signal}),checked=assert.rejects(pending,error=>error.kind==='cancelled'&&noSecret(error));
  await until(()=>f.calls.length===1);controller.abort();await checked;assert.equal(f.calls.length,1);assert.equal(f.calls[0].init.signal.aborted,true);
});

test('the concurrency and queue limits bound active transports and reject overflow without losing accepted calls',async t=>{
  const f=rig(t,{maxConcurrent:2,maxQueue:2}),releases=[];let active=0,maxActive=0;
  f.state.fetch=async()=>new Promise(resolve=>{active++;maxActive=Math.max(maxActive,active);releases.push(()=>{active--;resolve(response());});});
  const pending=[f.call(),f.call(),f.call(),f.call()];await until(()=>releases.length===2);
  await assert.rejects(f.call(),error=>error.kind==='queue-full'&&noSecret(error));assert.equal(f.calls.length,2);
  releases[0]();releases[1]();await until(()=>releases.length===4);releases[2]();releases[3]();
  assert.equal((await Promise.all(pending)).length,4);assert.equal(maxActive,2);assert.equal(f.calls.length,4);
});

test('closing aborts the active read, rejects queued work and prevents future calls',async t=>{
  const f=rig(t,{maxConcurrent:1,maxQueue:1});f.state.fetch=async(_url,init)=>new Promise((_resolve,reject)=>{
    init.signal.addEventListener('abort',()=>reject(Object.assign(Error(secretText),{name:'AbortError'})),{once:true});
  });
  const outcomes=Promise.allSettled([f.call(),f.call()]);await until(()=>f.calls.length===1);await f.client.close();
  const settled=await outcomes;assert.ok(settled.every(value=>value.status==='rejected'&&['closed','cancelled'].includes(value.reason.kind)&&noSecret(value.reason)));
  assert.equal(f.calls.length,1);await assert.rejects(f.call(),error=>error.kind==='closed');
});
