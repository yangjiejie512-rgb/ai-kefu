import test from 'node:test';
import assert from 'node:assert/strict';
import {STORAGE_HEALTH_POLL_MS,formatStorageBytes,formatStoragePercent,storageHealthView,storageAlert,createStorageHealthResource,storageHealthResource} from '../src/storage-health-view.mjs';

const now=Date.parse('2026-12-04T10:00:00Z'),stamp=new Date(now).toISOString(),gb=1024**3;
const data=(extra={})=>({checkedAt:stamp,state:'ok',disk:{state:'ok',totalBytes:100*gb,freeBytes:40*gb,availableBytes:35*gb,usedBytes:60*gb,usedPercent:60,inodes:{state:'ok',total:10000,free:9000,usedPercent:10}},backup:{state:'ok',schedule:{state:'enabled',daily:true,nextRunAt:'2026-12-04T19:30:00Z'},lastBackup:{state:'complete',completedAt:'2026-12-04T08:00:00Z'},restoreVerification:{state:'passed',checkedAt:'2026-12-04T08:02:00Z'},remote:{state:'confirmed',offsiteConfirmed:true,uploadedAt:'2026-12-04T08:01:00Z'}},warnings:[],...extra});
const view=value=>storageHealthView(value,{owner:true,now});

test('capacity warnings use the actual 80/90 boundaries and inode pressure, not an overall backup warning',()=>{
  for(const [usedPercent,expected]of [[79.99,'ok'],[80,'warning'],[89.99,'warning'],[90,'critical'],[100,'critical']])assert.equal(view(data({disk:{...data().disk,usedPercent}})).state,expected);
  const inode=view(data({disk:{...data().disk,inodes:{state:'critical',total:10000,free:500,usedPercent:95}}}));assert.equal(inode.state,'critical');assert.equal(storageAlert(inode,{owner:true}).tone,'critical');
  const mixed=data({state:'warning',backup:{state:'not-configured',schedule:{state:'disabled'},remote:{state:'not-configured'}}}),result=view(mixed),alert=storageAlert(result,{owner:true});
  assert.equal(result.state,'ok');assert.equal(alert.tone,'warning');assert.doesNotMatch(alert.message,/达到80%|达到90%/);assert.match(alert.message,/尚未启用独立离机备份/);
});

test('missing, stale and invalid numbers never become a healthy zero, and service available bytes stay distinct from free bytes',()=>{
  const value=view(data());assert.equal(value.disk.freeBytes,40*gb);assert.equal(value.disk.availableBytes,35*gb);assert.equal(formatStorageBytes(value.disk.availableBytes),'35 GB');assert.equal(formatStoragePercent(79.99),'79.99%');
  for(const input of [null,undefined,NaN,-1,'100',Number.MAX_SAFE_INTEGER+1])assert.equal(formatStorageBytes(input),'未取得');
  for(const input of [null,undefined,NaN,-1,101,'80'])assert.equal(formatStoragePercent(input),'未取得');
  assert.equal(view(data({checkedAt:new Date(now-3*60000-1).toISOString()})).state,'unknown');assert.equal(view(data({checkedAt:new Date(now+6*60000).toISOString()})).state,'unknown');
  assert.throws(()=>view({state:'ok'}),/未取得/);assert.equal(view(data({disk:undefined})).state,'unknown');
});

test('offsite and whole-chain success require real remote confirmation and the backend same-backup verdict',()=>{
  const healthy=view(data());assert.equal(healthy.backup.chainConfirmed,true);assert.equal(storageAlert(healthy,{owner:true}),null);
  for(const remote of [{state:'not-configured'},{state:'confirmed',offsiteConfirmed:false,uploadedAt:stamp},{state:'confirmed',offsiteConfirmed:true},{state:'failed',offsiteConfirmed:true,uploadedAt:stamp}]){
    const result=view(data({backup:{...data().backup,remote}}));assert.equal(result.backup.chainConfirmed,false);assert.equal(result.backup.remoteCurrent,false);assert.notEqual(storageAlert(result,{owner:true}),null);
  }
  const mismatched=view(data({backup:{...data().backup,state:'warning'}}));assert.equal(mismatched.backup.chainConfirmed,false);assert.match(mismatched.backupIssues.join(' '),/同一次/);
  const failed=view(data({backup:{...data().backup,state:'failed'}}));assert.match(failed.backupIssues.join(' '),/失败/);assert.equal(failed.backup.chainConfirmed,false);
});

test('backup, restore verification and schedule uncertainty remain separate, including overdue success records',()=>{
  const old=new Date(now-36*60*60000-1).toISOString(),result=view(data({backup:{...data().backup,state:'warning',lastBackup:{state:'complete',completedAt:old},restoreVerification:{state:'failed',checkedAt:stamp},schedule:{state:'unknown',daily:true}}}));
  assert.match(result.backup.backupLabel,/超过36小时/);assert.match(result.backup.restoreLabel,/失败/);assert.equal(result.backup.scheduleState,'unknown');assert.equal(result.backup.backupFresh,false);assert.equal(result.backup.restoreFresh,false);assert.ok(result.backupIssues.length>=3);
  assert.equal(view(data({backup:{...data().backup,remote:{state:'confirmed',offsiteConfirmed:true,uploadedAt:'2026-12-04T07:00:00Z'}}})).backup.remoteCurrent,false);
});

test('staff gets only a generic notice and owner diagnostics suppress credentials, URLs and server paths',()=>{
  const basic={checkedAt:stamp,state:'warning',disk:{state:'ok'},backup:{state:'warning'},warnings:['PRIVATE_INTERNAL']},staff=storageHealthView(basic,{owner:false,now});
  assert.equal(staff.disk,null);assert.equal(staff.backup,null);assert.deepEqual(staff.warnings,[]);assert.equal(staff.state,'ok');const alert=storageAlert(staff);assert.match(alert.message,/备份状态需要店主/);assert.doesNotMatch(JSON.stringify(alert),/PRIVATE_INTERNAL|80%|90%/);
  const owner=view(data({warnings:['磁盘即将达到预警线','/var/lib/ai-kefu/private','C:\\private\\backup','Token=synthetic-do-not-display','https://private.invalid/download']}));
  assert.equal(owner.warnings[0],'磁盘即将达到预警线');assert.doesNotMatch(owner.warnings.slice(1).join(' '),/private|synthetic|Token|https/);
});

const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};};
const tick=()=>new Promise(resolve=>setImmediate(resolve));
function clock(){let callback=null,started=0,stopped=0;return {setIntervalImpl(fn,ms){assert.equal(ms,STORAGE_HEALTH_POLL_MS);callback=fn;started++;return started;},clearIntervalImpl(){stopped++;callback=null;},fire:()=>callback?.(),counts:()=>({started,stopped})};}

test('banner and owner panel share an in-flight GET and one polling timer, with a failed poll clearing old healthy data',async()=>{
  const requests=[],timing=clock(),first=deferred(),second=deferred(),seen=[],resource=createStorageHealthResource((...args)=>{requests.push(args);return requests.length===1?first.promise:second.promise;},timing);
  const a=resource.subscribe(value=>seen.push(value)),b=resource.subscribe(()=>{}),one=resource.refresh(),two=resource.refresh();assert.equal(one,two);await tick();assert.equal(requests.length,1);assert.equal(requests[0][0],'/system/storage-health');assert.equal(requests[0][1],'GET');assert.deepEqual(timing.counts(),{started:1,stopped:0});
  first.resolve(data());await one;assert.equal(resource.getSnapshot().data.state,'ok');timing.fire();await tick();assert.equal(requests.length,2);second.reject(Error('PRIVATE_NETWORK_DETAIL'));await tick();
  assert.equal(resource.getSnapshot().data,null);assert.match(resource.getSnapshot().error,/不能确认状态正常/);assert.doesNotMatch(resource.getSnapshot().error,/PRIVATE/);assert.equal(resource.getSnapshot().loading,false);a();b();assert.deepEqual(timing.counts(),{started:1,stopped:1});
});

test('last unmount aborts the observation and late responses cannot update or poll an old session',async()=>{
  const timing=clock(),old=deferred(),next=deferred(),calls=[],seen=[],resource=createStorageHealthResource((...args)=>{calls.push(args);return calls.length===1?old.promise:next.promise;},timing);
  const stop=resource.subscribe(value=>seen.push(value));await tick();const signal=calls[0][3].signal,count=seen.length;stop();assert.equal(signal.aborted,true);old.resolve(data());await tick();assert.equal(seen.length,count);assert.equal(resource.getSnapshot().data,null);assert.equal(resource.getSnapshot().loading,false);
  const close=resource.subscribe(value=>seen.push(value));await tick();assert.equal(calls.length,2);next.resolve(data({state:'unknown',disk:{state:'unknown'}}));await tick();assert.equal(resource.getSnapshot().data.state,'unknown');close();
});

test('synchronous transport failure recovers on retry and owner/staff caches never share detailed responses',async()=>{
  const timing=clock();let attempts=0;const resource=createStorageHealthResource(()=>{if(++attempts===1)throw Error('synthetic failure');return data();},timing),stop=resource.subscribe(()=>{});
  await tick();assert.equal(resource.getSnapshot().data,null);await resource.refresh();assert.equal(attempts,2);assert.equal(resource.getSnapshot().data.state,'ok');stop();
  const api=()=>{};assert.equal(storageHealthResource(api,'owner'),storageHealthResource(api,'owner'));assert.notEqual(storageHealthResource(api,'owner'),storageHealthResource(api,'staff'));
});
