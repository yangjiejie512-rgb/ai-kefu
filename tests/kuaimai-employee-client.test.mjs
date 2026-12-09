import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync}from'node:fs';
import {tmpdir}from'node:os';
import {join,resolve,sep}from'node:path';
import {createCipheriv,createDecipheriv,randomBytes}from'node:crypto';
import {createKuaimaiEmployeeClient,normalizeKuaimaiErpUrl,KUAIMAI_EMPLOYEE_GATEWAY}from'../server/erp/kuaimai-employee-client.mjs';
import {createKuaimaiEmployeeSecretStore}from'../server/erp/kuaimai-employee-secrets.mjs';

const token='synthetic-employee-secret-token',erpUrl='https://erp1.superboss.cc/';
const identity={companyId:'1476',companyName:'合成公司',staffId:'136283493321216',name:'合成员工'};
const ok=()=>Response.json({result:1,data:identity});
const clean=error=>{assert.equal(JSON.stringify(Object.getOwnPropertyNames(error).map(key=>error[key])).includes(token),false);return true;};
const read=(client,extra={})=>client.readIdentity({accessToken:token,erpUrl,...extra});

test('official ERP dashboard URLs normalize only to allowlisted HTTPS origins',()=>{
  assert.equal(normalizeKuaimaiErpUrl('https://erp1.superboss.cc/index.html#/base/power/?page=operate'),erpUrl);
  assert.equal(normalizeKuaimaiErpUrl('https://erpa.superboss.cc/index.html#/index/'),'https://erpa.superboss.cc/');
  assert.equal(normalizeKuaimaiErpUrl('https://erpb.superboss.cc/index.html#/index/'),'https://erpb.superboss.cc/');
  assert.equal(normalizeKuaimaiErpUrl('https://viperp.superboss.cc/index.html#/index/'),'https://viperp.superboss.cc/');
  assert.equal(normalizeKuaimaiErpUrl(' https://ERP.superboss.cc/orders?x=1 '),'https://erp.superboss.cc/');
  for(const value of ['http://erp1.superboss.cc/','https://erp1.superboss.cc:443/','https://erp1.superboss.cc:8443/','https://erp1.superboss.cc.evil.example/','https://erp1.superboss.cc@evil.example/','https://a:b@erp1.superboss.cc/','https://erp.kuaimai.com/','https://scm.superboss.cc/','https://erp1.superboss.cc./','https://127.0.0.1/'])assert.throws(()=>normalizeKuaimaiErpUrl(value),error=>error.status===400&&clean(error));
});

test('the confirmed viperp origin uses the fixed identity gateway',async()=>{
  const calls=[];
  const client=createKuaimaiEmployeeClient({fetchImpl:async(url,init)=>{
    calls.push(url);
    assert.equal(new Headers(init.headers).get('accessToken'),token);
    assert.equal(init.credentials,'omit');assert.equal(init.redirect,'error');
    assert.equal(JSON.parse(init.body).targetHost,'https://viperp.superboss.cc/');
    return ok();
  }});
  for(const erpUrl of ['https://viperp1.superboss.cc/','https://viperp.superboss.example/']){
    await assert.rejects(read(client,{erpUrl}),error=>error.status===400&&clean(error));
  }
  assert.deepEqual(await read(client,{erpUrl:'https://viperp.superboss.cc/index.html#/index/'}),identity);
  assert.deepEqual(calls,[KUAIMAI_EMPLOYEE_GATEWAY]);
});

test('the confirmed erpa dashboard forwards only its canonical official origin and rejects lookalike hosts before network access',async()=>{
  const calls=[];const client=createKuaimaiEmployeeClient({fetchImpl:async(url,init)=>{
    calls.push({url,init});assert.equal(url,KUAIMAI_EMPLOYEE_GATEWAY);assert.equal(new Headers(init.headers).get('accessToken'),token);
    assert.deepEqual(JSON.parse(init.body),{targetHost:'https://erpa.superboss.cc/',method:'GET',path:'/user/info',queryParams:{api_name:'user_info'}});
    assert.equal(init.body.includes(token),false);return ok();
  }});
  assert.deepEqual(await read(client,{erpUrl:'https://erpa.superboss.cc/index.html#/index/'}),identity);assert.equal(calls.length,1);
  for(const erpUrl of ['https://erpa.superboss.cc.attacker.example/','https://erpa.superboss.cc@attacker.example/',
    'https://user:pass@erpa.superboss.cc/','http://erpa.superboss.cc/','https://erpa.superboss.cc:443/',
    'https://erpa.superboss.cc./','https://erpc.superboss.cc/']){
    await assert.rejects(read(client,{erpUrl}),error=>error.status===400&&clean(error));
  }
  assert.equal(calls.length,1,'Rejected ERP URLs must not send or expose the token anywhere');
});

test('the gateway-confirmed erpb environment is explicit and keeps all origin and credential boundaries',async()=>{
  let calls=0;const client=createKuaimaiEmployeeClient({fetchImpl:async(url,init)=>{
    calls++;assert.equal(url,KUAIMAI_EMPLOYEE_GATEWAY);assert.equal(init.redirect,'error');assert.equal(init.credentials,'omit');
    assert.deepEqual(JSON.parse(init.body),{targetHost:'https://erpb.superboss.cc/',method:'GET',path:'/user/info',queryParams:{api_name:'user_info'}});
    assert.equal(new Headers(init.headers).get('accessToken'),token);assert.equal(init.body.includes(token),false);return ok();
  }});
  assert.deepEqual(await read(client,{erpUrl:' https://ERPB.superboss.cc/index.html#/orders?page=1 '}),identity);
  for(const erpUrl of ['https://erpc.superboss.cc/','https://erpz.superboss.cc/','https://erpab.superboss.cc/',
    'https://erpb1.superboss.cc/','https://erpb.superboss.cc.evil.example/','https://erpb.superboss.com/',
    'https://erpb.superboss.cc@evil.example/','https://user:pass@erpb.superboss.cc/','http://erpb.superboss.cc/',
    'https://erpb.superboss.cc:443/','https://erpb.superboss.cc:8443/','https://erpb.superboss.cc./']){
    await assert.rejects(read(client,{erpUrl}),error=>error.status===400&&clean(error));
  }
  assert.equal(calls,1,'Only the explicitly selected official origin may reach the fixed gateway');
});

test('identity read uses the exact official forward protocol without cookies or token in body/URL',async()=>{
  let calls=0;
  const client=createKuaimaiEmployeeClient({fetchImpl:async(url,init)=>{calls++;assert.equal(url,KUAIMAI_EMPLOYEE_GATEWAY);assert.equal(init.method,'POST');assert.equal(init.redirect,'error');assert.equal(init.credentials,'omit');const headers=new Headers(init.headers);assert.equal(headers.get('accessToken'),token);assert.equal(headers.get('cookie'),null);assert.equal(headers.get('authorization'),null);assert.equal(headers.get('content-type'),'application/json');assert.deepEqual(JSON.parse(init.body),{targetHost:erpUrl,method:'GET',path:'/user/info',queryParams:{api_name:'user_info'}});assert.equal(init.body.includes(token),false);return Response.json({result:1,data:{...identity,accessToken:token},privateEcho:token});}});
  assert.deepEqual(await read(client),identity);assert.equal(calls,1);
});

for(const [result,code,status]of [[901,'KUAIMAI_AUTH_EXPIRED',401],[903,'KUAIMAI_WRONG_ENVIRONMENT',409]])test('official result '+result+' fails without echoing message or following another ERP host',async()=>{
  let calls=0;const client=createKuaimaiEmployeeClient({fetchImpl:async()=>{calls++;return Response.json({result,message:token+' https://erp2.superboss.cc/'});}});
  await assert.rejects(read(client),error=>error.code===code&&error.status===status&&clean(error));assert.equal(calls,1);
});

test('environment error provides only one canonical approved origin without performing a retry',async()=>{
  let calls=0;
  const client=createKuaimaiEmployeeClient({fetchImpl:async()=>{
    calls++;
    return Response.json({result:'903',message:'请切换到：https://viperp.superboss.cc。'+token,
      data:{otherUrl:'https://erpa.superboss.cc/'}});
  }});
  await assert.rejects(read(client),error=>{
    assert.equal(error.code,'KUAIMAI_WRONG_ENVIRONMENT');
    assert.equal(error.suggestedErpUrl,'https://viperp.superboss.cc/');
    return clean(error);
  });
  assert.equal(calls,1);
});

test('environment suggestions ignore unapproved, non-origin and ambiguous targets',async()=>{
  for(const message of [
    'https://viperp.superboss.cc.attacker.example',
    'http://viperp.superboss.cc',
    'https://viperp.superboss.cc:443/',
    'https://viperp.superboss.cc/config',
    'https://user@viperp.superboss.cc',
    'https://example.invalid/?next=https://viperp.superboss.cc',
    'https://viperp.superboss.cc https://erpa.superboss.cc',
    {url:'https://viperp.superboss.cc'},
  ]){
    const client=createKuaimaiEmployeeClient({fetchImpl:async()=>Response.json({result:903,message})});
    await assert.rejects(read(client),error=>error.code==='KUAIMAI_WRONG_ENVIRONMENT'&&error.suggestedErpUrl===undefined&&clean(error));
  }
});

for(const [status,code]of [[401,'KUAIMAI_AUTH_EXPIRED'],[403,'KUAIMAI_PERMISSION'],[429,'KUAIMAI_UNAVAILABLE'],[503,'KUAIMAI_UNAVAILABLE'],[302,'KUAIMAI_PROTOCOL']])test('HTTP '+status+' is classified without logging or retrying',async()=>{
  let calls=0;const client=createKuaimaiEmployeeClient({fetchImpl:async()=>{calls++;return new Response(token,{status,headers:{Location:'https://evil.example/'}});}});
  await assert.rejects(read(client),error=>error.code===code&&clean(error));assert.equal(calls,1);
});

test('only a complete successful employee identity can authorize the account',async()=>{
  for(const value of [{result:200,data:identity},{data:identity},{result:1,data:{...identity,companyId:0}},{result:1,data:{...identity,staffId:null}},{result:1,data:{...identity,companyName:''}},{result:1,data:{...identity,name:token}},{result:1,data:{...identity,name:'prefix '+token}},[]]){
    const client=createKuaimaiEmployeeClient({fetchImpl:async()=>Response.json(value)});await assert.rejects(read(client),error=>error.code==='KUAIMAI_PROTOCOL'&&clean(error));
  }
});

test('large unquoted identity IDs retain all digits and scientific unsafe IDs are rejected',async()=>{
  const client=createKuaimaiEmployeeClient({fetchImpl:async()=>new Response('{"result":1,"data":{"companyId":9007199254740993,"companyName":"合成公司","staffId":18446744073709551615,"name":"合成员工"}}')});
  assert.deepEqual(await read(client),{...identity,companyId:'9007199254740993',staffId:'18446744073709551615'});
  const bad=createKuaimaiEmployeeClient({fetchImpl:async()=>new Response('{"result":1,"data":{"companyId":9.007199254740993e15,"companyName":"合成公司","staffId":"123","name":"合成员工"}}')});await assert.rejects(read(bad),error=>error.code==='KUAIMAI_PROTOCOL');
});

test('missing/control-bearing/oversized tokens never reach the network',async()=>{
  const client=createKuaimaiEmployeeClient({fetchImpl:()=>assert.fail('invalid token cannot be sent')});
  for(const accessToken of ['',token+'\n',token+' x','x'.repeat(16385)])await assert.rejects(read(client,{accessToken}),error=>error.code==='KUAIMAI_PROTOCOL'&&clean(error));
});

test('network exceptions and malformed/oversized response bodies stay bounded and sanitized',async()=>{
  for(const fetchImpl of [async()=>{throw Error(token);},async()=>new Response(token),async()=>new Response('{"result":1,"padding":"'+'x'.repeat(2000)+'"}',{headers:{'Content-Length':'1'}})]){
    const client=createKuaimaiEmployeeClient({fetchImpl,maxResponseBytes:1024});await assert.rejects(read(client),error=>clean(error));
  }
});

test('a stalled fetch and a stalled body read obey the timeout without retries',async()=>{
  for(const body of [false,true]){
    let calls=0;const client=createKuaimaiEmployeeClient({timeoutMs:25,fetchImpl:async()=>{calls++;return body?new Response(new ReadableStream({pull(){return new Promise(()=>{});},cancel(){return new Promise(()=>{});}})):new Promise(()=>{});}});
    await assert.rejects(read(client),error=>error.code==='KUAIMAI_UNAVAILABLE'&&clean(error));assert.equal(calls,1);
  }
});

test('the employee store writes ciphertext only and returns no implicit connected status',t=>{
  const directory=mkdtempSync(join(tmpdir(),'kuaimai-employee-test-'));assert.ok(resolve(directory).startsWith(resolve(tmpdir())+sep));t.after(()=>rmSync(directory,{recursive:true,force:true}));
  const key=randomBytes(32),protectWithWindows=(value,decrypt=false)=>{if(decrypt){const d=createDecipheriv('aes-256-gcm',key,value.subarray(0,12));d.setAuthTag(value.subarray(12,28));return Buffer.concat([d.update(value.subarray(28)),d.final()]);}const iv=randomBytes(12),c=createCipheriv('aes-256-gcm',key,iv),bytes=Buffer.concat([c.update(value),c.final()]);return Buffer.concat([iv,c.getAuthTag(),bytes]);};
  const path=join(directory,'employee.json'),store=createKuaimaiEmployeeSecretStore(path,{platform:'win32',masterKeyFile:'',protectWithWindows});assert.equal(store.available,true);assert.equal(store.load(),null);
  const record={accessToken:token,erpUrl,identity,verifiedAt:'2026-11-30T06:00:00.000Z'};store.save(record);const ciphertext=readFileSync(path,'utf8');assert.equal(ciphertext.includes(token),false);assert.equal(ciphertext.includes(identity.companyName),false);assert.deepEqual(store.load(),record);assert.equal(store.status,undefined);
  assert.throws(()=>store.save({...record,identity:{...identity,staffId:'invalid'}}),error=>clean(error));assert.equal(readFileSync(path,'utf8'),ciphertext);
  const wrong=createKuaimaiEmployeeSecretStore(path,{platform:'win32',masterKeyFile:'',protectWithWindows:()=>{throw Error(token);}});assert.throws(()=>wrong.load(),error=>clean(error));assert.throws(()=>wrong.save(record),error=>clean(error));assert.equal(readFileSync(path,'utf8'),ciphertext);
});
