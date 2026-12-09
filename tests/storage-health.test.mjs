import test from 'node:test';
import assert from 'node:assert/strict';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {chmod,mkdtemp,rmdir,statfs,unlink,writeFile} from 'node:fs/promises';
import {createStorageHealth} from '../server/storage-health.mjs';

const at=Date.parse('2026-12-05T12:00:00Z'),iso=offset=>new Date(at+offset).toISOString();
const dataRoot=resolve('synthetic-private-data'),receiptPath=join(dataRoot,'synthetic-private-maintenance.json');
const currentId='00000000-0000-4000-8000-000000000001';
const healthyReceipt=()=>({format:1,generatedAt:iso(0),schedule:{state:'enabled',daily:true,nextRunAt:iso(3600000)},lastBackup:{state:'complete',completedAt:iso(-60000),backupId:currentId},restoreVerification:{state:'passed',checkedAt:iso(-50000),backupId:currentId},remote:{state:'confirmed',offsiteConfirmed:true,uploadedAt:iso(-40000),backupId:currentId}});
const capacity=(used=20,extra={})=>({bsize:1024n,blocks:100n,bfree:BigInt(100-used),bavail:BigInt(100-used),files:0n,ffree:0n,...extra});
function fixture({disk=capacity(),receipt=healthyReceipt(),mode=0o100600,uid=0,isFile=true,size,receiptError=false}={}){
  let time=at,statfsCount=0,openCount=0,closed=0,reads=0;const state={disk,receipt,mode,uid,isFile,size,receiptError,capacityError:false,statfsHook:null,symlink:false,replaced:false,changed:false};
  const bytes=()=>Buffer.from(typeof state.receipt==='string'?state.receipt:JSON.stringify(state.receipt));
  const metadata=(opened=false)=>({isFile:()=>state.isFile,isSymbolicLink:()=>state.symlink,size:state.size??bytes().length,mode:state.mode,uid:state.uid,mtimeMs:opened&&state.changed?2:1,dev:1,ino:opened&&state.replaced?2:1});
  const fsImpl={statfs:async(path,options)=>{statfsCount++;assert.equal(path,dataRoot);assert.equal(options.bigint,true);await state.statfsHook?.();if(state.capacityError)throw Error('PRIVATE_CAPACITY_PATH /var/private');return state.disk;},lstat:async path=>{assert.equal(path,receiptPath);if(state.receiptError)throw Error('PRIVATE_RECEIPT_PATH /etc/private');return metadata();},open:async path=>{
    openCount++;assert.equal(path,receiptPath);const content=bytes();
    return {stat:async()=>metadata(true),read:async(buffer,offset,length,position)=>{reads++;const count=Math.max(0,Math.min(length,content.length-position));content.copy(buffer,offset,position,position+count);return {bytesRead:count};},close:async()=>{closed++;}};
  }};
  const service=createStorageHealth({dataRoot,receiptPath,fsImpl,clock:()=>time,expectedReceiptUid:0});
  return {service,state,advance:ms=>{time+=ms;},counts:()=>({statfsCount,openCount,closed,reads})};
}

test('reports real statfs counters and only confirmed maintenance receipt fields without paths or secrets',async()=>{
  const receipt=healthyReceipt();Object.assign(receipt,{path:'PRIVATE_PATH',token:'PRIVATE_TOKEN',files:['PRIVATE_CUSTOMER']});receipt.remote.secret='PRIVATE_REMOTE_KEY';
  const f=fixture({receipt}),result=await f.service.read();assert.equal(result.state,'ok');assert.equal(result.disk.totalBytes,102400);assert.equal(result.disk.freeBytes,81920);assert.equal(result.disk.availableBytes,81920);assert.equal(result.disk.usedBytes,20480);assert.equal(result.disk.usedPercent,20);assert.equal(result.disk.inodes,null);
  assert.equal(result.backup.state,'ok');assert.equal(result.backup.remote.offsiteConfirmed,true);assert.equal(result.backup.schedule.daily,true);assert.deepEqual(result.warnings,[]);assert.equal(JSON.stringify(result).includes('PRIVATE_'),false);assert.equal(JSON.stringify(result).includes(dataRoot),false);assert.equal(f.counts().closed,1);
});

test('a recorded preflight failure is visible even before a new snapshot was created, without exposing raw errors',async()=>{
  for(const code of ['INSUFFICIENT_SPACE','DEPENDENCY_MISSING','SERVICE_RESTORE_FAILED']){
    const receipt=healthyReceipt();receipt.errorCode=code;
    const result=await fixture({receipt}).service.read();assert.equal(result.backup.state,'failed');assert.equal(result.state,'warning');assert.ok(result.warnings.length);
  }
  const receipt=healthyReceipt();receipt.errorCode='PRIVATE_SERVER_ERROR /etc/private';
  const result=await fixture({receipt}).service.read();assert.equal(result.backup.state,'failed');assert.equal(JSON.stringify(result).includes('PRIVATE_'),false);
});

test('native filesystem statfs and bounded receipt reading agree with the actual data volume',async t=>{
  const directory=await mkdtemp(join(tmpdir(),'storage-health-fixture-')),path=join(directory,'receipt.json');
  t.after(async()=>{await unlink(path).catch(error=>{if(error.code!=='ENOENT')throw error;});await rmdir(directory);});
  await chmod(directory,0o700);await writeFile(path,JSON.stringify(healthyReceipt()),{mode:0o600});
  const counters=await statfs(directory,{bigint:true});
  const result=await createStorageHealth({dataRoot:directory,receiptPath:path,clock:()=>at,expectedReceiptUid:process.platform==='win32'?null:process.getuid()}).read();
  assert.equal(result.disk.totalBytes,Number(counters.bsize*counters.blocks));assert.ok(result.disk.availableBytes>=0);assert.equal(result.backup.state,'ok');assert.equal(JSON.stringify(result).includes(directory),false);
});

test('disk warning and critical thresholds are exactly 80 and 90 percent',async()=>{
  for(const [used,expected]of [[79,'ok'],[80,'warning'],[89,'warning'],[90,'critical'],[100,'critical']]){
    const result=await fixture({disk:capacity(used)}).service.read();assert.equal(result.disk.state,expected);assert.equal(result.state,expected);assert.equal(result.disk.usedPercent,used);
  }
});

test('reserved blocks use the service available denominator rather than treating root reserved space as writable',async()=>{
  const result=await fixture({disk:capacity(72,{bavail:18n})}).service.read();assert.equal(result.disk.usedBytes,72*1024);assert.equal(result.disk.freeBytes,28*1024);assert.equal(result.disk.availableBytes,18*1024);assert.equal(result.disk.usedPercent,80);assert.equal(result.disk.state,'warning');
});

test('available inode exhaustion raises the highest disk level independently from byte usage',async()=>{
  for(const [free,expected]of [[21n,'ok'],[20n,'warning'],[10n,'critical'],[0n,'critical']]){
    const result=await fixture({disk:capacity(20,{files:100n,ffree:free})}).service.read();assert.equal(result.disk.state,expected);assert.equal(result.disk.inodes.state,expected);assert.equal(result.disk.inodes.free,Number(free));
  }
  const result=await fixture({disk:capacity(20,{files:100n,ffree:101n})}).service.read();assert.equal(result.disk.state,'unknown');assert.equal(result.disk.inodes.state,'unknown');
});

test('invalid, inconsistent or imprecise disk counters never report healthy capacity',async()=>{
  for(const disk of [capacity(20,{blocks:0n}),capacity(20,{bavail:90n}),capacity(20,{bsize:-1}),capacity(20,{bsize:2n**60n}),capacity(20,{bfree:NaN})]){
    const result=await fixture({disk}).service.read();assert.equal(result.disk.state,'unknown');assert.equal(result.disk.totalBytes,null);assert.equal(result.state,'unknown');assert.ok(result.warnings.length);
  }
});

test('missing or malformed receipts do not imply daily or offsite backups are configured',async()=>{
  for(const value of [{receiptError:true},{receipt:'{broken'},{receipt:null},{receipt:{format:2}},{receipt:{format:1,generatedAt:iso(0)}}]){
    const result=await fixture(value).service.read();assert.equal(result.backup.state,'unknown');assert.equal(result.state,'unknown');assert.equal(result.backup.remote.offsiteConfirmed,false);assert.ok(result.warnings.length);assert.equal(JSON.stringify(result).includes('PRIVATE_'),false);
  }
});

test('stale, missing or future maintenance probe timestamps cannot establish currently enabled timers',async()=>{
  for(const generatedAt of [undefined,iso(-15*60*1000-1),iso(61000),'PRIVATE_INVALID_DATE']){
    const receipt=healthyReceipt();receipt.generatedAt=generatedAt;const result=await fixture({receipt}).service.read();assert.equal(result.backup.state,'unknown');assert.equal(result.backup.schedule.state,'unknown');assert.ok(result.warnings.some(value=>value.includes('过期')));
  }
});

test('a lastCheckAt receipt timestamp is accepted only as a recent maintenance probe',async()=>{
  const receipt=healthyReceipt();delete receipt.generatedAt;receipt.lastCheckAt=iso(-60000);assert.equal((await fixture({receipt}).service.read()).backup.state,'ok');
});

test('backup older than 36 hours is overdue warning without relabeling a completed backup as failed',async()=>{
  const receipt=healthyReceipt();receipt.lastBackup.completedAt=iso(-36*60*60*1000-1);const result=await fixture({receipt}).service.read();assert.equal(result.backup.lastBackup.state,'complete');assert.equal(result.backup.state,'warning');assert.equal(result.state,'warning');assert.ok(result.warnings.some(value=>value.includes('36小时')));
});

test('same-server destinations and upload attempts never become confirmed offsite backups',async()=>{
  for(const patch of [{state:'confirmed',offsiteConfirmed:false},{state:'confirmed',offsiteConfirmed:undefined},{state:'uploading',offsiteConfirmed:true},{state:'complete',offsiteConfirmed:true},{state:'confirmed',uploadedAt:null}]){
    const receipt=healthyReceipt();Object.assign(receipt.remote,patch);const result=await fixture({receipt}).service.read();assert.equal(result.backup.remote.state,'unknown');assert.equal(result.backup.remote.offsiteConfirmed,false);assert.notEqual(result.backup.state,'ok');
  }
  const receipt=healthyReceipt();receipt.remote={state:'not-configured',offsiteConfirmed:false};const result=await fixture({receipt}).service.read();assert.equal(result.backup.state,'warning');assert.ok(result.warnings.some(value=>value.includes('同一服务器')));
});

test('restore and remote confirmations from an older backup cannot attest to the newest backup',async()=>{
  for(const key of ['restoreVerification','remote']){
    const receipt=healthyReceipt();receipt[key][key==='remote'?'uploadedAt':'checkedAt']=iso(-120000);const result=await fixture({receipt}).service.read();assert.equal(result.backup[key].state,'unknown');assert.notEqual(result.backup.state,'ok');
  }
});

test('restore and remote proofs must carry the same opaque backup UUID rather than combining unrelated successes',async()=>{
  for(const key of ['lastBackup','restoreVerification','remote'])for(const value of [undefined,'PRIVATE_CUSTOMER_FILENAME','00000000-0000-4000-8000-000000000002']){
    const receipt=healthyReceipt();receipt[key].backupId=value;const result=await fixture({receipt}).service.read();assert.notEqual(result.backup.state,'ok');assert.equal(JSON.stringify(result).includes('backupId'),false);assert.equal(JSON.stringify(result).includes('PRIVATE_'),false);
  }
});

test('explicit failed operations and disabled daily timers retain their precise reported state',async()=>{
  for(const key of ['lastBackup','restoreVerification','remote']){
    const receipt=healthyReceipt();receipt[key].state='failed';const result=await fixture({receipt}).service.read();assert.equal(result.backup.state,'failed');assert.equal(result.state,'warning');
  }
  const receipt=healthyReceipt();receipt.schedule.state='disabled';const result=await fixture({receipt}).service.read();assert.equal(result.backup.state,'not-configured');assert.equal(result.backup.schedule.state,'disabled');
});

test('configured timer intent without actual probe confirmation or next execution cannot show healthy daily backups',async()=>{
  for(const patch of [{state:'configured'},{state:'enabled',daily:false},{state:'enabled',nextRunAt:null},{state:'enabled',nextRunAt:iso(-1)}]){
    const receipt=healthyReceipt();Object.assign(receipt.schedule,patch);const result=await fixture({receipt}).service.read();assert.notEqual(result.backup.state,'ok');
  }
});

test('untrusted ownership, writable receipts, nonfiles and excessive size are rejected before parsing',async()=>{
  for(const patch of [{uid:999},{mode:0o100622},{isFile:false},{size:32769},{size:0}]){
    const f=fixture(patch),result=await f.service.read();assert.equal(result.backup.state,'unknown');assert.equal(f.counts().reads,0);assert.equal(f.counts().closed,f.counts().openCount);
  }
});

test('symlinks and a receipt replaced or changed between lstat and open are never read as trustworthy status',async()=>{
  for(const mode of ['symlink','replaced','changed']){
    const f=fixture();f.state[mode]=true;const result=await f.service.read();assert.equal(result.backup.state,'unknown');assert.equal(f.counts().reads,0);assert.equal(f.counts().closed,f.counts().openCount);if(mode==='symlink')assert.equal(f.counts().openCount,0);
  }
});

test('concurrent requests share one cached read and caller mutation cannot poison the cached result',async()=>{
  const f=fixture();let release;f.state.statfsHook=()=>new Promise(resolve=>{release=resolve;});
  const first=f.service.read(),second=f.service.read();await Promise.resolve();release();const [a,b]=await Promise.all([first,second]);assert.equal(f.counts().statfsCount,1);a.disk.state='critical';a.backup.remote.offsiteConfirmed=false;assert.equal(b.disk.state,'ok');assert.equal((await f.service.read()).backup.remote.offsiteConfirmed,true);
});

test('a later failed capacity check returns unknown rather than retaining a previous healthy snapshot',async()=>{
  const f=fixture();assert.equal((await f.service.read()).disk.state,'ok');f.advance(15001);f.state.capacityError=true;
  const result=await f.service.read();assert.equal(result.disk.state,'unknown');assert.equal(result.disk.totalBytes,null);assert.equal(JSON.stringify(result).includes('PRIVATE_'),false);assert.equal(f.counts().statfsCount,2);
});

test('an in-memory instance with no data root performs no filesystem calls and reports unknown',async()=>{
  const service=createStorageHealth({dataRoot:null,receiptPath,clock:()=>at,fsImpl:{statfs:()=>assert.fail('No disk probe'),lstat:()=>assert.fail('No receipt probe'),open:()=>assert.fail('No receipt probe')}}),result=await service.read();assert.equal(result.state,'unknown');assert.equal(result.disk.state,'unknown');assert.equal(result.backup.state,'unknown');
});

test('relative and missing data roots are rejected without exposing any supplied path',()=>{
  for(const options of [{dataRoot:'relative/private'},{dataRoot:undefined},{dataRoot,receiptPath:'relative/private'}])assert.throws(()=>createStorageHealth(options),error=>error instanceof TypeError&&!error.message.includes('private'));
});
