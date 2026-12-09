import test from 'node:test';
import assert from 'node:assert/strict';
import {request as httpRequest} from 'node:http';
import {once} from 'node:events';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {gzipSync,gunzipSync} from 'node:zlib';
import {createApp} from '../server/app.mjs';

async function fixture(t,options={}){
  const directory=mkdtempSync(join(tmpdir(),'support-response-performance-')),dist=join(directory,'dist');mkdirSync(join(dist,'assets'),{recursive:true});
  writeFileSync(join(dist,'index.html'),'<html><meta name="local-token" content="__LOCAL_TOKEN__"></html>');
  const js='console.log("synthetic build asset");\n'.repeat(200),css='.synthetic{color:#123456}\n'.repeat(200);
  writeFileSync(join(dist,'assets/index-abcdefgh.js'),js);writeFileSync(join(dist,'assets/index-abcdefgh.css'),css);writeFileSync(join(dist,'plain.js'),js);
  let externalCalls=0;
  const app=createApp({dbPath:':memory:',distPath:dist,apiKey:'',providerApiKeys:{qwen:'',kimi:'',doubao:''},fetchImpl:async()=>{externalCalls++;throw Error('Performance regression must not call external services');},codeRepairOptions:{jobsDir:join(directory,'jobs')},...options});
  app.server.listen(0,'127.0.0.1');await once(app.server,'listening');
  t.after(async()=>{await app.close();rmSync(directory,{recursive:true,force:true});assert.equal(externalCalls,0);});
  const address=app.server.address();
  const raw=(path,{encoding='identity',method='GET',data,cookie}={})=>new Promise((resolve,reject)=>{
    const request=httpRequest({hostname:'127.0.0.1',port:address.port,path,method,headers:{'X-Local-Token':app.token,'Accept-Encoding':encoding,'Content-Type':'application/json',...(cookie?{Cookie:cookie}:{})}},response=>{
      const chunks=[];response.on('data',chunk=>chunks.push(chunk));response.on('end',()=>resolve({status:response.statusCode,headers:response.headers,bytes:Buffer.concat(chunks)}));response.on('error',reject);
    });request.setTimeout(5000,()=>request.destroy(new Error('Synthetic HTTP request timed out')));request.on('error',reject);request.end(data===undefined?undefined:JSON.stringify(data));
  });
  const parse=result=>JSON.parse(result.headers['content-encoding']==='gzip'?gunzipSync(result.bytes):result.bytes);
  const add=app.db.prepare('INSERT INTO messages VALUES (?,?,?,?,?,?)');
  for(let n=0;n<30;n++)add.run('large-fixture-'+n,'demo-conversation','buyer','合成历史内容'.repeat(100),'{}','2026-12-04T00:00:00Z');
  return {app,raw,parse,js,css};
}

test('bootstrap JSON round-trips with actual HTTP gzip and honors identity and q-zero exclusions',async t=>{
  const f=await fixture(t),identity=await f.raw('/api/bootstrap'),compressed=await f.raw('/api/bootstrap',{encoding:'br,gzip'});
  assert.equal(compressed.status,200);assert.equal(compressed.headers['content-encoding'],'gzip');assert.equal(compressed.headers.vary,'Accept-Encoding');assert.equal(compressed.headers['cache-control'],'no-store');
  assert.equal(Number(compressed.headers['content-length']),compressed.bytes.length);assert.ok(compressed.bytes.length<identity.bytes.length/2);
  assert.deepEqual(f.parse(compressed),f.parse(identity));
  for(const encoding of ['identity','gzip;q=0','gzip;q=0,*;q=1','br']){
    const value=await f.raw('/api/bootstrap',{encoding});assert.equal(value.headers['content-encoding'],undefined);assert.equal(value.status,200);assert.deepEqual(f.parse(value),f.parse(identity));
  }
});

test('a takeover receipt matches the confirmed bootstrap projection and only includes its new system message',async t=>{
  const f=await fixture(t);
  for(const mode of ['human','ai']){
    const result=await f.raw('/api/conversations/demo-conversation/takeover',{method:'POST',data:{mode}}),value=f.parse(result);assert.equal(result.status,200);assert.equal(value.ok,true);
    const receipt=value.conversationReceipt;assert.deepEqual(Object.keys(receipt).sort(),['conversation','message']);assert.equal(receipt.conversation.id,'demo-conversation');assert.equal(receipt.conversation.mode,mode);
    const snapshot=f.parse(await f.raw('/api/bootstrap'));
    assert.deepEqual(receipt.conversation,snapshot.conversations.find(c=>c.id==='demo-conversation'));
    assert.deepEqual(receipt.message,snapshot.messages.find(m=>m.id===receipt.message.id));assert.equal(receipt.message.role,'system');assert.equal(receipt.message.conversation_id,'demo-conversation');
    assert.ok(result.bytes.length<Buffer.byteLength(JSON.stringify(snapshot))/10);assert.equal(result.headers['content-encoding'],undefined);
  }
});

test('public fingerprinted assets gzip and cache immutably while HTML tokens and ordinary assets stay no-store',async t=>{
  const f=await fixture(t);
  for(const [path,expected]of [['/assets/index-abcdefgh.js',f.js],['/assets/index-abcdefgh.css',f.css]]){
    const value=await f.raw(path,{encoding:'gzip'});assert.equal(value.status,200);assert.equal(value.headers['content-encoding'],'gzip');assert.equal(value.headers['cache-control'],'public, max-age=31536000, immutable');assert.equal(gunzipSync(value.bytes).toString(),expected);
    const plain=await f.raw(path,{encoding:'gzip;q=0'});assert.equal(plain.headers['content-encoding'],undefined);assert.equal(plain.bytes.toString(),expected);assert.equal(plain.headers.vary,'Accept-Encoding');
  }
  const html=await f.raw('/',{encoding:'gzip'});assert.equal(html.headers['cache-control'],'no-store');assert.equal(html.headers['content-encoding'],undefined);assert.match(html.bytes.toString(),new RegExp(f.app.token));assert.equal(html.bytes.includes(Buffer.from('__LOCAL_TOKEN__')),false);
  const ordinary=await f.raw('/plain.js',{encoding:'gzip'});assert.equal(ordinary.headers['cache-control'],'no-store');assert.equal(gunzipSync(ordinary.bytes).toString(),f.js);
  const missing=await f.raw('/assets/missing-abcdefgh.js',{encoding:'gzip'});assert.equal(missing.status,404);assert.equal(missing.headers['cache-control'],'no-store');
});

for(const change of ['disabled','membership-revoked','session-expired','actor-changed'])test('private bootstrap authorization is rechecked after gzip: '+change,async t=>{
  let release,start;const began=new Promise(resolve=>start=resolve),gate=new Promise(resolve=>release=resolve);
  const f=await fixture(t,{httpResponseOptions:{gzipImpl:async bytes=>{start();await gate;return gzipSync(bytes);}}});
  const status=f.parse(await f.raw('/api/access/status'));
  const setup=await f.raw('/api/access/setup',{method:'POST',data:{username:'synthetic_owner',displayName:'合成管理员',password:'synthetic-performance-password',setupToken:status.setupToken}});
  assert.equal(setup.status,201);const actor=f.parse(setup).user,cookie=setup.headers['set-cookie'][0].split(';')[0];
  const anonymous=await f.raw('/api/bootstrap',{encoding:'gzip'});assert.equal(anonymous.status,401);assert.equal(anonymous.headers['content-encoding'],undefined);
  let otherId;
  if(change==='actor-changed'){
    const other=await f.raw('/api/access/users',{method:'POST',cookie,data:{username:'synthetic_support',displayName:'合成客服',password:'synthetic-support-performance-password'}});
    assert.equal(other.status,201);otherId=f.parse(other).id;
  }
  const pending=f.raw('/api/bootstrap',{encoding:'gzip',cookie});await began;
  if(change==='disabled')f.app.db.prepare('UPDATE access_users SET disabled=1 WHERE id=?').run(actor.id);
  else if(change==='membership-revoked')f.app.db.prepare("UPDATE access_memberships SET status='revoked' WHERE user_id=?").run(actor.id);
  else if(change==='session-expired')f.app.db.prepare('UPDATE access_sessions SET expires_at=0 WHERE user_id=?').run(actor.id);
  else f.app.db.prepare('UPDATE access_sessions SET user_id=? WHERE user_id=?').run(otherId,actor.id);
  release();const value=await pending;
  assert.ok((change==='actor-changed'?[409]:[401,403]).includes(value.status));assert.equal(value.headers['content-encoding'],undefined);assert.equal(value.headers['cache-control'],'no-store');
  const error=f.parse(value);assert.ok(error.error);assert.equal(error.messages,undefined);assert.equal(value.bytes.includes(Buffer.from('合成历史内容')),false);
});
