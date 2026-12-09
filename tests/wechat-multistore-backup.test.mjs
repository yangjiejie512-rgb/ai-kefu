import test from'node:test';
import assert from'node:assert/strict';
import{DatabaseSync}from'node:sqlite';
import{mkdtempSync,mkdirSync,rmSync,readFileSync}from'node:fs';
import{tmpdir}from'node:os';
import{join,resolve,sep}from'node:path';
import{once}from'node:events';
import{createGateway}from'../server/wechat/gateway.mjs';
import{signature}from'../server/wechat/protocol.mjs';
import{backupInstance}from'../deploy/cloud/backup.mjs';

test('coordinated backup restores both independent encrypted shop queues and their verification state',async t=>{
 const directory=mkdtempSync(join(tmpdir(),'wechat-multi-backup-')),data=join(directory,'data'),copies=join(directory,'backup');
 mkdirSync(data,{mode:0o700});mkdirSync(copies,{mode:0o700});
 const main=new DatabaseSync(join(data,'store.sqlite'));main.exec('CREATE TABLE sentinel(value TEXT);INSERT INTO sentinel VALUES (\'MAIN DATA\')');main.close();
 const active=[];
 t.after(async()=>{for(const app of active)await app.close();const absolute=resolve(directory);assert.ok(absolute.startsWith(resolve(tmpdir())+sep)&&absolute.split(sep).at(-1).startsWith('wechat-multi-backup-'));rmSync(absolute,{recursive:true,force:true});});
 const stores=[{appId:'wxaaaaaaaaaaaaaaaa',callbackToken:'shopAToken',relayToken:'a'.repeat(40),encrypted:'QQ=='},{appId:'wxbbbbbbbbbbbbbbbb',callbackToken:'shopBToken',relayToken:'b'.repeat(40),encrypted:'Qg=='}];
 for(const store of stores){
  const app=createGateway({...store,dbPath:join(data,'local-wechat-'+store.appId+'.sqlite')});active.push(app);
  app.server.listen(0,'127.0.0.1');await once(app.server,'listening');
  const root='http://127.0.0.1:'+app.server.address().port,timestamp='1714112445',nonce='backup-test';
  const verify=new URLSearchParams({timestamp,nonce,echostr:'known-'+store.appId,signature:signature(store.callbackToken,timestamp,nonce)});
  assert.equal((await fetch(root+'/wechat/callback?'+verify)).status,200);
  const query=new URLSearchParams({timestamp,nonce,msg_signature:signature(store.callbackToken,timestamp,nonce,store.encrypted)});
  assert.equal((await fetch(root+'/wechat/callback?'+query,{method:'POST',body:JSON.stringify({Encrypt:store.encrypted})})).status,200);
  await app.close();active.pop();
 }
 const result=await backupInstance({dataDirectory:data,backupDirectory:copies,checkPort:async()=>false});
 assert.equal(result.complete,true);
 const manifest=JSON.parse(readFileSync(join(result.target,'manifest.json'),'utf8'));
 assert.equal(manifest.includesMasterKey,false);
 assert.ok(manifest.files.some(row=>row.path==='store.sqlite'));
 for(const store of stores){
  const name='local-wechat-'+store.appId+'.sqlite';assert.ok(manifest.files.some(row=>row.path===name));
  const restored=new DatabaseSync(join(result.target,name),{readOnly:true});
  try{assert.equal(restored.prepare('PRAGMA quick_check').get().quick_check,'ok');assert.equal(restored.prepare('SELECT COUNT(*) n FROM inbox').get().n,1);assert.equal(JSON.parse(restored.prepare('SELECT envelope FROM inbox').get().envelope).Encrypt,store.encrypted);assert.ok(restored.prepare("SELECT value FROM metadata WHERE key='verified_at'").get().value);}finally{restored.close();}
 }
 assert.ok(manifest.files.every(row=>!/-wal$|-shm$|master\.key$/.test(row.path)));
});
