import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdtemp,writeFile,rm,open,lstat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createApp} from '../server/app.mjs';

async function fixture(t){
  const root=await mkdtemp(join(tmpdir(),'synthetic-storage-http-'));
  const receiptPath=join(root,'backup.json'),at=Date.parse('2026-12-04T09:00:00Z'),iso=offset=>new Date(at+offset).toISOString(),backupId='b8a77a82-5c87-4e1a-801d-41f427285a9a';
  const receipt={format:1,generatedAt:iso(0),privatePath:'PRIVATE_SERVER_PATH',secret:'PRIVATE_REMOTE_KEY',schedule:{state:'enabled',daily:true,nextRunAt:iso(3600000)},lastBackup:{state:'complete',completedAt:iso(-60000),backupId},restoreVerification:{state:'passed',checkedAt:iso(-50000),backupId},remote:{state:'confirmed',offsiteConfirmed:true,uploadedAt:iso(-40000),backupId}};
  await writeFile(receiptPath,JSON.stringify(receipt),{mode:0o600});
  let calls=0,hook=null;
  const app=createApp({dbPath:':memory:',seed:false,clock:()=>at,fetchImpl:async()=>assert.fail('Storage health must not call external or financial services'),storageHealthOptions:{dataRoot:root,receiptPath,expectedReceiptUid:null,cacheMs:0,fsImpl:{open,lstat,statfs:async()=>{calls++;await hook?.();return {bsize:1024n,blocks:100n,bfree:10n,bavail:10n,files:0n,ffree:0n};}}}});
  app.server.listen(0,'127.0.0.1');await once(app.server,'listening');
  t.after(async()=>{await app.close();await rm(root,{recursive:true,force:true});});
  const origin='http://127.0.0.1:'+app.server.address().port;
  const request=async(path,{body,cookie='',method=body===undefined?'GET':'POST'}={})=>{
    const response=await fetch(origin+'/api'+path,{method,headers:{'X-Local-Token':app.token,'Content-Type':'application/json',...(cookie?{Cookie:cookie}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});
    return {status:response.status,data:await response.json(),cookie:response.headers.get('set-cookie')?.split(';')[0]};
  };
  const setup=await request('/access/status');
  const owner=await request('/access/setup',{body:{setupToken:setup.data.setupToken,userId:'storage_owner',displayName:'容量店主',password:'synthetic-storage-owner-password'}});assert.equal(owner.status,201);
  assert.equal((await request('/access/users',{cookie:owner.cookie,body:{userId:'storage_staff',displayName:'容量客服',password:'synthetic-storage-staff-password'}})).status,201);
  const staff=await request('/access/login',{body:{userId:'storage_staff',password:'synthetic-storage-staff-password'}});assert.equal(staff.status,200);
  return {...app,request,owner:owner.cookie,staff:staff.cookie,calls:()=>calls,hold:fn=>{hook=fn;},receipt};
}

test('storage health requires login, exposes only owner metrics and gives staff a safe alert summary',async t=>{
  const f=await fixture(t);
  assert.equal((await f.request('/system/storage-health')).status,401);assert.equal(f.calls(),0);
  const owner=await f.request('/system/storage-health',{cookie:f.owner});assert.equal(owner.status,200);
  assert.equal(owner.data.disk.usedPercent,90);assert.equal(owner.data.disk.availableBytes,10240);assert.equal(owner.data.state,'critical');assert.equal(owner.data.backup.remote.offsiteConfirmed,true);
  assert.equal(JSON.stringify(owner.data).includes('PRIVATE_'),false);
  const staff=await f.request('/system/storage-health',{cookie:f.staff});assert.equal(staff.status,200);assert.deepEqual(staff.data.disk,{state:'critical'});
  assert.deepEqual(staff.data.backup,{state:'ok'});assert.equal('totalBytes' in staff.data.disk,false);assert.equal('remote' in staff.data.backup,false);
  assert.equal(f.db.prepare('SELECT count(*) n FROM messages').get().n,0);
  assert.equal(f.db.prepare('SELECT count(*) n FROM aftersales_plans').get().n,0);
  assert.ok((await f.request('/system/storage-health',{cookie:f.staff,method:'POST',body:{}})).status>=400);
});

test('logging out while the filesystem probe is pending prevents details from reaching the revoked session',async t=>{
  const f=await fixture(t);let started,release;
  const began=new Promise(resolve=>{started=resolve;}),held=new Promise(resolve=>{release=resolve;});
  f.hold(async()=>{started();await held;});
  const pending=f.request('/system/storage-health',{cookie:f.owner});await began;
  assert.equal((await f.request('/access/logout',{cookie:f.owner,body:{}})).status,200);release();
  const result=await pending;assert.equal(result.status,401);assert.equal('disk' in result.data,false);assert.equal('backup' in result.data,false);
});
