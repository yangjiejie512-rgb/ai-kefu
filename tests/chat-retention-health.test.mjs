import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm,open,lstat} from 'node:fs/promises';
import {join,resolve,sep} from 'node:path';
import {tmpdir} from 'node:os';
import {once} from 'node:events';
import {projectChatRetentionHealth,createChatRetentionHealth} from '../server/chat-retention-health.mjs';
import {createApp} from '../server/app.mjs';

const at=Date.parse('2026-12-05T04:00:00.000Z'),iso=n=>new Date(at+n).toISOString();
const receipt=patch=>({format:1,tool:'ai-kefu-chat-retention-v1',generatedAt:iso(0),enabled:true,keepMonths:2,permanentDeletionAcknowledged:true,triggerDiskUsedPercent:80,
  capacity:{usedPercent:80,triggerPercent:80,checkedAt:iso(0)},
  state:'complete',completedAt:iso(-1000),cutoffAt:'2026-10-05T04:00:00.000Z',deletedMessages:40,deletedAttachments:3,protectedConversations:6,
  candidates:{messages:40,attachments:3,conversations:4},schedule:{state:'enabled',daily:'05:00',nextRunAt:iso(86400000),checkedAt:iso(0)},
  compaction:{state:'complete',databaseBytesBefore:4000000,databaseBytesAfter:2000000},secret:'DO_NOT_EXPOSE',path:'DO_NOT_EXPOSE',...patch});
const view=value=>projectChatRetentionHealth(value,{now:at});

test('retention status requires matching permanent two-month policy, fresh server probe and a real future timer',()=>{
  const value=view(receipt());assert.equal(value.state,'enabled');assert.equal(value.lastRun.deletedMessages,40);assert.equal(value.lastRun.diskReclaimedBytes,2000000);
  assert.equal(JSON.stringify(value).includes('DO_NOT_EXPOSE'),false);
  for(const patch of [{keepMonths:1},{permanentDeletionAcknowledged:false},{triggerDiskUsedPercent:90},{capacity:undefined},{capacity:{usedPercent:NaN,triggerPercent:80,checkedAt:iso(0)}},{tool:'other'},{generatedAt:iso(-36*3600000-1)},
    {schedule:{state:'enabled',checkedAt:iso(-36*3600000-1),nextRunAt:iso(86400000)}},
    {schedule:{state:'enabled',checkedAt:iso(0),nextRunAt:iso(-1)}},
    {schedule:{state:'unknown',checkedAt:iso(0),nextRunAt:iso(86400000)}}])assert.notEqual(view(receipt(patch)).state,'enabled');
});

test('a verified sub-threshold check is a scheduled no-deletion result and invalid capacity never appears as zero',()=>{
  const below=view(receipt({state:'skipped',reason:'BELOW_THRESHOLD',capacity:{usedPercent:79.99,triggerPercent:80,checkedAt:iso(0)}}));
  assert.equal(below.state,'enabled');assert.equal(below.lastRun.state,'skipped');assert.equal(below.lastRun.reason,'BELOW_THRESHOLD');assert.equal(below.lastRun.deletedMessages,0);assert.equal(below.capacity.usedPercent,79.99);
  for(const usedPercent of [undefined,null,'79.9',Infinity,-1,101]){
    const result=view(receipt({capacity:{usedPercent,triggerPercent:80,checkedAt:iso(0)}}));assert.equal(result.state,'unknown');assert.equal(result.capacity,undefined);
  }
});

test('a preview is not a deletion result and only verified physical sizes can claim freed disk',()=>{
  const preview=view(receipt({state:'preview'}));assert.equal(preview.lastRun.state,'skipped');assert.equal(preview.lastRun.deletedMessages,0);
  for(const compaction of [{state:'skipped',databaseBytesBefore:4000000,databaseBytesAfter:1000},{state:'complete',databaseBytesBefore:1000,databaseBytesAfter:4000000}])assert.equal(view(receipt({compaction})).lastRun.diskReclaimedBytes,undefined);
  const blocked=view(receipt({state:'failed',errorCode:'DO_NOT_EXPOSE'}));assert.equal(blocked.state,'blocked');assert.equal(blocked.reasonCode,'RETENTION_FAILED');
  assert.equal(JSON.stringify(blocked).includes('DO_NOT_EXPOSE'),false);
});

async function fixture(t){
  const root=await mkdtemp(join(tmpdir(),'synthetic-chat-retention-http-')),path=join(root,'chat-retention.json');
  await writeFile(path,JSON.stringify(receipt()),{mode:0o600});let hold=null,calls=0;
  const app=createApp({dbPath:':memory:',seed:false,clock:()=>at,fetchImpl:()=>assert.fail('Health routes cannot call a platform or financial API'),
    chatRetentionOptions:{receiptPath:path,expectedReceiptUid:null,cacheMs:0,fsImpl:{open,lstat:async file=>{calls++;await hold?.();return lstat(file);}}}});
  app.server.listen(0,'127.0.0.1');await once(app.server,'listening');
  t.after(async()=>{await app.close();assert.ok(resolve(root).startsWith(resolve(tmpdir())+sep));await rm(root,{recursive:true,force:true});});
  const origin='http://127.0.0.1:'+app.server.address().port;
  const request=async(path,{cookie='',body,method=body===undefined?'GET':'POST'}={})=>{
    const response=await fetch(origin+'/api'+path,{method,headers:{'X-Local-Token':app.token,'Content-Type':'application/json',...(cookie?{Cookie:cookie}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});
    return {status:response.status,data:await response.json(),cookie:response.headers.get('set-cookie')?.split(';')[0]};
  };
  const setup=await request('/access/status'),owner=await request('/access/setup',{body:{setupToken:setup.data.setupToken,userId:'retention_owner',displayName:'合成清理店主',password:'synthetic-retention-owner-password'}});
  assert.equal(owner.status,201);
  assert.equal((await request('/access/users',{cookie:owner.cookie,body:{userId:'retention_staff',displayName:'合成客服',password:'synthetic-retention-staff-password'}})).status,201);
  const staff=await request('/access/login',{body:{userId:'retention_staff',password:'synthetic-retention-staff-password'}});
  return {app,root,path,request,owner:owner.cookie,staff:staff.cookie,calls:()=>calls,hold:fn=>{hold=fn;}};
}

test('only an authenticated owner can read cleanup status, and this endpoint cannot delete or enable anything',async t=>{
  const f=await fixture(t);assert.equal((await f.request('/system/chat-retention-health')).status,401);
  assert.equal((await f.request('/system/chat-retention-health',{cookie:f.staff})).status,403);assert.equal(f.calls(),0);
  const owner=await f.request('/system/chat-retention-health',{cookie:f.owner});assert.equal(owner.status,200);assert.equal(owner.data.state,'enabled');
  assert.equal(JSON.stringify(owner.data).includes('DO_NOT_EXPOSE'),false);
  assert.ok((await f.request('/system/chat-retention-health',{cookie:f.owner,method:'POST',body:{enabled:true}})).status>=400);
  assert.equal(f.app.db.prepare('SELECT COUNT(*) n FROM messages').get().n,0);assert.equal(f.app.db.prepare('SELECT COUNT(*) n FROM aftersales_plans').get().n,0);
});

test('owner logout during a receipt read prevents status from reaching the revoked session',async t=>{
  const f=await fixture(t);let started,release;
  const began=new Promise(done=>{started=done;}),held=new Promise(done=>{release=done;});f.hold(async()=>{started();await held;});
  const pending=f.request('/system/chat-retention-health',{cookie:f.owner});await began;
  assert.equal((await f.request('/access/logout',{cookie:f.owner,body:{}})).status,200);release();
  const response=await pending;assert.equal(response.status,401);assert.equal(response.data.schedule,undefined);
});

test('missing or oversized protected receipts are unknown rather than an enabled empty policy',async t=>{
  const root=await mkdtemp(join(tmpdir(),'synthetic-retention-receipt-')),path=join(root,'status.json');
  t.after(async()=>{assert.ok(resolve(root).startsWith(resolve(tmpdir())+sep));await rm(root,{recursive:true,force:true});});
  const read=createChatRetentionHealth({receiptPath:path,expectedReceiptUid:null,clock:()=>at,cacheMs:0});assert.equal((await read.read()).state,'unknown');
  await writeFile(path,'x'.repeat(32769));assert.equal((await read.read()).state,'unknown');
});
