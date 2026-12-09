import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve,sep,basename} from 'node:path';
import {randomBytes} from 'node:crypto';
import {lstat,open} from 'node:fs/promises';
import {createKeyStore} from '../server/key-store.mjs';
import {verifyMaintenanceRestore} from '../deploy/cloud/maintenance-restore-check.mjs';
import {createStorageHealth} from '../server/storage-health.mjs';

const modulePath=fileURLToPath(new URL('../deploy/cloud/maintenance-runner.py',import.meta.url));
const executable=process.platform==='win32'?'python':'python3';
const prelude=String.raw`
import sys,importlib.util,tempfile,json,uuid,hashlib,sqlite3,tarfile,io
from pathlib import Path
from types import SimpleNamespace
sys.dont_write_bytecode=True
spec=importlib.util.spec_from_file_location('maintenance_under_test',sys.argv[1]);m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
def paths(root):
    root=Path(root)
    p=m.Paths(root=root/'program',data=root/'data',state=root/'state',backups=root/'backups',config=root/'config/maintenance.json',master=root/'config/master.key',node=root/'node')
    for folder in [p.root,p.data,p.state,p.backups,p.staging,p.cache,p.config.parent]:folder.mkdir(parents=True,exist_ok=True,mode=0o700)
    return p
def make_snapshot(target):
    target.mkdir(parents=True,mode=0o700)
    db=sqlite3.connect(target/'store.sqlite');db.execute('CREATE TABLE fixture(value TEXT)');db.execute("INSERT INTO fixture VALUES ('synthetic-only')");db.commit();db.close()
    file=target/'store.sqlite';manifest={'format':1,'complete':True,'includesMasterKey':False,'files':[{'path':'store.sqlite','bytes':file.stat().st_size,'sha256':m.digest(file)}]}
    (target/'manifest.json').write_text(json.dumps(manifest))
    return target
def make_config(p):
    identity=p.config.parent/'backup-age.key';identity.write_text('synthetic-file-only')
    transport=p.config.parent/'backup-rclone.conf';transport.write_text('[testremote]\ntype = s3\nprovider = TencentCOS\nendpoint = cos.ap-guangzhou.myqcloud.com\naccess_key_id = synthetic-access-id\nsecret_access_key = synthetic-access-secret\n')
    config={'format':1,'enabled':True,'offsiteConfirmed':True,'recoveryKeySavedElsewhere':True,'remoteName':'testremote','remoteDirectory':'synthetic-bucket-123456/backup','ageRecipient':'age1'+'a'*58,'identityFile':str(identity),'rcloneConfigFile':str(transport)}
    p.config.write_text(json.dumps(config));return config
class FakeRunner:
    def __init__(self,main=True,receiver=True):
        self.calls=[];self.states={}
        for name,running,pid in [(m.MAIN,main,11),(m.RECEIVER,receiver,22)]:
            self.states[name]={'ActiveState':'active' if running else 'inactive','SubState':'running' if running else 'dead','MainPID':str(pid) if running else '0','InvocationID':str(pid),'ExecMainStartTimestampMonotonic':str(pid),'ExecMainExitTimestampMonotonic':'0','InactiveEnterTimestampMonotonic':'0','ExecMainStatus':'0','ExecMainCode':'1','ExecStart':'synthetic-exec','ExecStartPre':'synthetic-preflight','User':'ai-kefu','Group':'ai-kefu','WorkingDirectory':'synthetic-working-dir'}
    def unit(self,name):return dict(self.states[name])
    def schedule(self,clock=None):return {'state':'disabled','daily':False,'nextRunAt':None}
    def run(self,args,code,**options):
        args=list(map(str,args));self.calls.append(args)
        assert args[0]=='systemctl'
        state=self.states[args[2]]
        if args[1]=='stop':state.update(ActiveState='inactive',SubState='dead',MainPID='0',ExecMainExitTimestampMonotonic='50',InactiveEnterTimestampMonotonic='50')
        elif args[1]=='start':state.update(ActiveState='active',SubState='running',MainPID='101',InvocationID='101',ExecMainStartTimestampMonotonic='101')
        return ''
`;
function pythonCheck(body){
  const result=spawnSync(executable,['-c',prelude+'\n'+body,modulePath],{encoding:'utf8',timeout:15000,maxBuffer:1024*1024,windowsHide:true});
  assert.equal(result.error,undefined,result.error?.message);
  assert.equal(result.status,0,result.stderr||result.stdout);
  return result.stdout;
}

test('capacity checks are independent of remote configuration and preserve exact 80/90 boundaries',()=>{
  pythonCheck(String.raw`
p=SimpleNamespace(data=Path('/synthetic-data'))
for available,level in [(201,'normal'),(200,'warning'),(101,'warning'),(100,'critical'),(0,'critical')]:
    value=m.capacity(p,statvfs=lambda _:SimpleNamespace(f_blocks=1000,f_frsize=1,f_bfree=available,f_bavail=available),clock=lambda:0)
    assert value['level']==level and value['totalBytes']==1000 and value['availableBytes']==available
assert m.capacity(p,statvfs=lambda _:None)['errorCode']=='CAPACITY_CHECK_FAILED'
`);
});

test('capacity matches df reserved-block arithmetic and takes the highest inode risk',()=>{
  pythonCheck(String.raw`
p=SimpleNamespace(data=Path('/synthetic-data'))
for free,available,percent,level in [(240,200,79.17,'normal'),(180,100,89.13,'warning')]:
    value=m.capacity(p,statvfs=lambda _:SimpleNamespace(f_blocks=1000,f_frsize=1,f_bfree=free,f_bavail=available))
    assert value['usedPercent']==percent and value['level']==level and value['usedBytes']==1000-free
value=m.capacity(p,statvfs=lambda _:SimpleNamespace(f_blocks=1000,f_frsize=1,f_bfree=500,f_bavail=500,f_files=1000,f_ffree=50))
assert value['usedPercent']==50 and value['inodes']['usedPercent']==95 and value['level']=='critical'
`);
});

test('strict instance-file validator accepts the service UID but new maintenance secrets remain root-only',()=>{
  pythonCheck(String.raw`
from unittest.mock import patch
service_uid=991
m.pwd=SimpleNamespace(getpwnam=lambda _:SimpleNamespace(pw_uid=service_uid,pw_gid=service_uid))
with tempfile.TemporaryDirectory() as root:
    path=Path(root)/'synthetic-master'
    info=SimpleNamespace(st_mode=m.stat.S_IFREG|0o600,st_uid=service_uid,st_nlink=1,st_size=44)
    with patch.object(Path,'lstat',return_value=info):
        assert m.instance_private(path,strict=True,maximum=128) is info
        try:m.regular(path,private=True,strict=True);assert False
        except m.MaintenanceError as error:assert error.code=='PRIVATE_FILE_REQUIRED'
    for owner,mode,links,size in [(1001,0o600,1,44),(service_uid,0o640,1,44),(service_uid,0o600,2,44),(service_uid,0o600,1,129)]:
        bad=SimpleNamespace(st_mode=m.stat.S_IFREG|mode,st_uid=owner,st_nlink=links,st_size=size)
        with patch.object(Path,'lstat',return_value=bad):
            try:m.instance_private(path,strict=True,maximum=128);assert False
            except m.MaintenanceError as error:assert error.code=='PRIVATE_FILE_REQUIRED'
`);
});

test('missing offsite configuration remains pending and never stops a running service',()=>{
  pythonCheck(String.raw`
with tempfile.TemporaryDirectory() as root:
    p=paths(root);runner=FakeRunner();worker=m.Maintenance(p,runner,strict=False)
    result=worker.backup()
    assert result['complete'] is False and result['errorCode']=='CONFIG_NOT_CONFIGURED'
    assert result['remote']['state']=='not-configured' and runner.calls==[]
    assert all(x['ActiveState']=='active' for x in runner.states.values())
    assert list(p.staging.iterdir())==[]
`);
});

test('private remote config allows only confirmed private TencentCOS and separately saved recovery keys',()=>{
  pythonCheck(String.raw`
with tempfile.TemporaryDirectory() as root:
    p=paths(root);config=make_config(p);transport=Path(config['rcloneConfigFile'])
    def save():p.config.write_text(json.dumps(config))
    save();assert m.load_config(p,strict=False)['remoteName']=='testremote'
    for key,value,code in [('offsiteConfirmed',False,'OFFSITE_NOT_CONFIGURED'),('recoveryKeySavedElsewhere',False,'RECOVERY_KEY_NOT_CONFIRMED'),('enabled',False,'CONFIG_DISABLED'),('remoteDirectory','../escape','REMOTE_CONFIG_INVALID'),('identityFile',str(p.data/'key'),'CONFIG_INVALID')]:
        old=config[key];config[key]=value;save()
        try:m.load_config(p,strict=False);assert False
        except m.MaintenanceError as error:assert error.code==code
        config[key]=old
    save();valid=transport.read_text()
    for old,new in [('type = s3','type = local'),('provider = TencentCOS','provider = Other'),('cos.ap-guangzhou.myqcloud.com','https://[::1]:9000'),('cos.ap-guangzhou.myqcloud.com','cos.ap-guangzhou.myqcloud.com.evil.example')]:
        transport.write_text(valid.replace(old,new))
        try:m.load_config(p,strict=False);assert False
        except m.MaintenanceError as error:assert error.code=='REMOTE_CONFIG_INVALID'
    for extra in ['acl = public-read','proxy = http://127.0.0.1:9000','endpoint_url = https://other.example','env_auth = true']:
        transport.write_text(valid+extra+'\n')
        try:m.load_config(p,strict=False);assert False
        except m.MaintenanceError as error:assert error.code=='REMOTE_CONFIG_INVALID'
`);
});

test('cold snapshot resumes receiver and main before returning a completed snapshot',()=>{
  pythonCheck(String.raw`
runner=FakeRunner();cold=m.ColdSnapshot(runner,runtime_fingerprint=lambda:'generation-1')
def snapshot(budget):
    assert 0<budget<=120 and all(x['ActiveState']=='inactive' for x in runner.states.values())
    return 'verified-copy'
assert cold.run(snapshot)=='verified-copy'
assert runner.calls==[['systemctl','stop',m.MAIN],['systemctl','stop',m.RECEIVER],['systemctl','start',m.RECEIVER],['systemctl','start',m.MAIN]]
`);
});

test('snapshot failure restores both originally running services without hiding the failure',()=>{
  pythonCheck(String.raw`
runner=FakeRunner()
def fail(_):raise m.MaintenanceError('SNAPSHOT_FAILED')
try:m.ColdSnapshot(runner,runtime_fingerprint=lambda:'same').run(fail);assert False
except m.MaintenanceError as error:assert error.code=='SNAPSHOT_FAILED'
assert runner.calls[-2:]==[['systemctl','start',m.RECEIVER],['systemctl','start',m.MAIN]]
assert all(x['ActiveState']=='active' for x in runner.states.values())
`);
});

test('an originally inactive service is never started by backup recovery',()=>{
  pythonCheck(String.raw`
for main,receiver in [(True,False),(False,True),(False,False)]:
    runner=FakeRunner(main,receiver);m.ColdSnapshot(runner,runtime_fingerprint=lambda:'same').run(lambda _:'copy')
    expected=[name for name,running in [(m.MAIN,main),(m.RECEIVER,receiver)] if running]
    assert sorted(call[2] for call in runner.calls if call[1]=='start')==sorted(expected)
`);
});

test('manual stop/start generation changes are not undone by the backup finally block',()=>{
  pythonCheck(String.raw`
runner=FakeRunner()
def changed(_):
    runner.states[m.RECEIVER]['ExecMainStartTimestampMonotonic']='manual-new-generation'
    return 'copy'
try:m.ColdSnapshot(runner,runtime_fingerprint=lambda:'same').run(changed);assert False
except m.MaintenanceError as error:assert error.code=='SERVICE_RESTORE_FAILED'
assert ['systemctl','start',m.RECEIVER] not in runner.calls
assert ['systemctl','start',m.MAIN] in runner.calls
`);
});

test('service configuration or release changes block unsafe automatic restart',()=>{
  pythonCheck(String.raw`
runner=FakeRunner();generation=['old']
def changed(_):generation[0]='new';return 'copy'
try:m.ColdSnapshot(runner,runtime_fingerprint=lambda:generation[0]).run(changed);assert False
except m.MaintenanceError as error:assert error.code=='SERVICE_RESTORE_FAILED'
assert not any(call[1]=='start' for call in runner.calls)
runner=FakeRunner();original=runner.unit
runner.unit=lambda name:dict(original(name),InvocationID='manual') if runner.calls==[] and name==m.MAIN else original(name)
`);
});

test('a stop command that fails after stopping is still recovered for the same generation',()=>{
  pythonCheck(String.raw`
class FailedStop(FakeRunner):
    def run(self,args,code,**options):
        result=super().run(args,code,**options)
        if args[1]=='stop':raise m.MaintenanceError('SERVICE_STOP_FAILED')
        return result
runner=FailedStop()
try:m.ColdSnapshot(runner,runtime_fingerprint=lambda:'same').run(lambda _:'never');assert False
except m.MaintenanceError as error:assert error.code=='SERVICE_STOP_FAILED'
assert runner.calls==[['systemctl','stop',m.MAIN],['systemctl','start',m.MAIN]]
`);
});

test('transient post-stop inspection failure is retried by guarded finally recovery',()=>{
  pythonCheck(String.raw`
class ReadFailure(FakeRunner):
    def __init__(self):super().__init__();self.failed=False
    def unit(self,name):
        if self.calls==[['systemctl','stop',m.MAIN]] and not self.failed:
            self.failed=True;raise m.MaintenanceError('SERVICE_STATE_UNSAFE')
        return super().unit(name)
runner=ReadFailure()
try:m.ColdSnapshot(runner,runtime_fingerprint=lambda:'same').run(lambda _:'never');assert False
except m.MaintenanceError as error:assert error.code=='SERVICE_STATE_UNSAFE'
assert runner.states[m.MAIN]['ActiveState']=='active' and runner.calls[-1]==['systemctl','start',m.MAIN]
`);
});

test('runtime refuses an environment pointing at a different live data directory or master key',()=>{
  pythonCheck(String.raw`
with tempfile.TemporaryDirectory() as root:
    p=paths(root);release=p.root/'releases/fixture';release.mkdir(parents=True);(release/'package.json').write_text('{"version":"synthetic"}')
    p.current=SimpleNamespace(is_symlink=lambda:True,resolve=lambda strict:release)
    p.master.write_text('A'*43+'=\n');p.config.write_text('{}');environment=p.config.parent/'ai-kefu.env'
    worker=m.Maintenance(p,FakeRunner(),strict=False)
    for data,master in [(p.data/'old',p.master),(p.data,p.master.parent/'old-key')]:
        environment.write_text('SUPPORT_DATA_DIR='+str(data)+'\nSUPPORT_MASTER_KEY_FILE='+str(master)+'\n')
        try:worker.runtime();assert False
        except m.MaintenanceError as error:assert error.code=='RUNTIME_CHANGED'
    environment.write_text('SUPPORT_DATA_DIR='+str(p.data)+'\nSUPPORT_MASTER_KEY_FILE='+str(p.master)+'\n')
    assert worker.runtime()[0]==str(release)
`);
});

test('schedule uses actual systemd calendar and next-run value instead of inventing a daily date',()=>{
  pythonCheck(String.raw`
runner=m.Runner()
runner.run=lambda *args,**kw:'UnitFileState=enabled\nActiveState=active\nTimersCalendar={ OnCalendar=*-*-* 03:30:00 Asia/Shanghai ; next_elapse=Fri 2026-12-04 19:30:00 UTC }\nNextElapseUSecRealtime=Fri 2026-12-04 19:30:00 UTC'
value=runner.schedule(lambda:0);assert value=={'state':'enabled','daily':True,'nextRunAt':'2026-12-04T19:30:00.000Z'}
runner.run=lambda *args,**kw:'UnitFileState=enabled\nActiveState=active\nTimersCalendar={ OnCalendar=*-*-* 04:00:00 UTC ; }\nNextElapseUSecRealtime=Fri 2026-12-04 04:00:00 UTC'
value=runner.schedule();assert value['daily'] is False and value['nextRunAt']=='2026-12-04T04:00:00.000Z'
`);
});

test('preflight reserves seven simultaneous copies plus margin and rejects unresolved failed staging',()=>{
  pythonCheck(String.raw`
with tempfile.TemporaryDirectory() as root:
    p=paths(root);config=make_config(p);(p.data/'fixture').write_bytes(b'x'*100)
    m.regular=lambda *args,**kw:None
    runner=FakeRunner();runner.run=lambda *args,**kw:config['ageRecipient']
    need=7*100+64*1024**2+m.RESERVE
    worker=m.Maintenance(p,runner,strict=False,disk_usage=lambda _:SimpleNamespace(free=need-1));worker.runtime=lambda:'same'
    try:worker.preflight();assert False
    except m.MaintenanceError as error:assert error.code=='INSUFFICIENT_SPACE'
    worker.disk_usage=lambda _:SimpleNamespace(free=need);assert worker.preflight()['enabled']
    (p.staging/'failed-job-marker').write_text('synthetic')
    try:worker.preflight();assert False
    except m.MaintenanceError as error:assert error.code=='STAGING_REVIEW_REQUIRED'
    assert runner.calls==[]
`);
});

test('snapshots require manifest hashes, exact members and a healthy standalone SQLite database',()=>{
  pythonCheck(String.raw`
with tempfile.TemporaryDirectory() as root:
    snapshot=make_snapshot(Path(root)/'snapshot');assert m.verify_snapshot(snapshot)['complete']
    extra=snapshot/'unlisted';extra.write_text('synthetic')
    try:m.verify_snapshot(snapshot);assert False
    except m.MaintenanceError as error:assert error.code=='SNAPSHOT_INVALID'
    extra.unlink();(snapshot/'store.sqlite').write_bytes(b'corrupt synthetic database')
    try:m.verify_snapshot(snapshot);assert False
    except m.MaintenanceError as error:assert error.code=='SNAPSHOT_INVALID'
`);
});

test('isolated extraction rejects traversal, links, duplicates and unexpected sizes',()=>{
  pythonCheck(String.raw`
with tempfile.TemporaryDirectory() as root:
    root=Path(root);payload=b'synthetic';expected={'data/item':(len(payload),hashlib.sha256(payload).hexdigest())}
    for index,kind in enumerate(['traversal','link','duplicate','size']):
        archive=root/(str(index)+'.tar.gz')
        with tarfile.open(archive,'w:gz') as target:
            row=tarfile.TarInfo('../outside' if kind=='traversal' else 'data/item');row.size=len(payload)
            if kind=='link':row.type=tarfile.SYMTYPE;row.linkname='/outside';row.size=0;target.addfile(row)
            else:
                if kind=='size':row.size=1
                target.addfile(row,io.BytesIO(payload))
                if kind=='duplicate':target.addfile(row,io.BytesIO(payload))
        try:m.extract_verified(archive,root/('restore-'+str(index)),expected);assert False
        except m.MaintenanceError as error:assert error.code in ('SNAPSHOT_INVALID','RESTORE_INVALID')
    assert not (root.parent/'outside').exists()
`);
});

test('local cache rotation deletes only validated generated ciphertext pairs and keeps two',()=>{
  pythonCheck(String.raw`
with tempfile.TemporaryDirectory() as root:
    cache=Path(root);known=[]
    for index in range(3):
        identifier=str(uuid.uuid4());archive,meta=m.cache_pair(cache,identifier);archive.write_bytes(b'ENCRYPTED-SYNTHETIC-'+str(index).encode())
        meta.write_text(json.dumps({'format':1,'tool':m.TOOL,'backupId':identifier,'remoteVerified':True,'restoreVerified':True,'bytes':archive.stat().st_size,'sha256':m.digest(archive),'createdAt':'2026-12-0'+str(index+1)+'T00:00:00Z'}));known.append((archive,meta))
    unknown=cache/'customer-existing-backup.age';unknown.write_text('must remain')
    identifier=str(uuid.uuid4());unverified,meta=m.cache_pair(cache,identifier);unverified.write_text('unknown');meta.write_text('{}')
    assert m.rotate_cache(cache,strict=False)==2
    assert not known[0][0].exists() and not known[0][1].exists()
    assert all(p.exists() for pair in known[1:] for p in pair)
    assert unknown.exists() and unverified.exists() and meta.exists()
`);
});

test('generated staging cleanup refuses outside, incomplete and unknown jobs',()=>{
  pythonCheck(String.raw`
with tempfile.TemporaryDirectory() as root:
    p=paths(root);outside=Path(root)/('job-'+str(uuid.uuid4()));outside.mkdir()
    try:m.remove_owned_job(p.staging,outside,strict=False);assert False
    except m.MaintenanceError:pass
    assert outside.exists()
    identifier=str(uuid.uuid4());job=p.staging/('job-'+identifier);job.mkdir();marker=job/'maintenance-job.json'
    marker.write_text(json.dumps({'format':1,'tool':m.TOOL,'backupId':identifier,'complete':False}))
    try:m.remove_owned_job(p.staging,job,strict=False);assert False
    except m.MaintenanceError:pass
    assert job.exists()
    marker.write_text(json.dumps({'format':1,'tool':m.TOOL,'backupId':identifier,'complete':True}));m.remove_owned_job(p.staging,job,strict=False)
    assert not job.exists() and outside.exists()
`);
});

test('a complete workflow fences network work after resumption and links all receipts to one backup ID',()=>{
  pythonCheck(String.raw`
with tempfile.TemporaryDirectory() as root:
    p=paths(root);config=make_config(p);runner=FakeRunner();worker=m.Maintenance(p,runner,strict=False)
    worker.preflight=lambda:m.load_config(p,strict=False);worker.runtime=lambda:'same'
    worker.snapshot=lambda job,budget:make_snapshot(job/'snapshot')
    def transfer(job,snapshot,config,identifier):
        assert all(x['ActiveState']=='active' for x in runner.states.values())
        return {'encryptedBytes':123,'filesVerified':3,'encryptedStoresChecked':1}
    worker.transfer=transfer;result=worker.backup()
    assert result['complete'] is True and result['restoreVerification']['credentialsDecrypted'] is True
    ids=[result[key]['backupId'] for key in ('lastBackup','restoreVerification','remote')]
    assert len(set(ids))==1 and m.UUID.fullmatch(ids[0])
    assert list(p.staging.iterdir())==[]
    assert result['remote']['offsiteConfirmed'] is True
`);
});

test('a failed current attempt cannot inherit healthy state from an older success',()=>{
  pythonCheck(String.raw`
identifier=str(uuid.uuid4());old=m.receipt({'state':'enabled','daily':True,'nextRunAt':None},backup_id=identifier)
old['lastBackup'].update(state='complete',completedAt='2026-12-01T00:00:00Z');old['restoreVerification'].update(state='passed',credentialsDecrypted=True,checkedAt='2026-12-01T00:00:00Z');old['remote'].update(state='confirmed',offsiteConfirmed=True,uploadedAt='2026-12-01T00:00:00Z')
current=m.receipt(old['schedule'],previous=old,backup_id=str(uuid.uuid4()))
assert current['complete'] is False and current['lastBackup']['state']=='unknown'
assert current['remote']['offsiteConfirmed'] is False and current['previousSuccess']['backupId']==identifier
old['remote']['backupId']=str(uuid.uuid4());assert m.previous_success(old) is None
`);
});

test('five-minute probes refresh real timer status while preserving the original successful backup age and IDs',()=>{
  pythonCheck(String.raw`
with tempfile.TemporaryDirectory() as root:
    p=paths(root);config=make_config(p);identifier=str(uuid.uuid4());base=1760000000
    runner=FakeRunner();runner.schedule=lambda clock=None:{'state':'enabled','daily':True,'nextRunAt':'2026-12-05T19:30:00Z'}
    worker=m.Maintenance(p,runner,strict=False,clock=lambda:base)
    prior=m.receipt(runner.schedule(),clock=lambda:base,backup_id=identifier);prior['complete']=True;prior['configurationFingerprint']=m.configuration_fingerprint(p,m.load_config(p,strict=False))
    prior['lastBackup'].update(state='complete',completedAt=m.iso(lambda:base));prior['restoreVerification'].update(state='passed',credentialsDecrypted=True,checkedAt=m.iso(lambda:base));prior['remote'].update(state='confirmed',offsiteConfirmed=True,uploadedAt=m.iso(lambda:base))
    worker.write(prior)
    for hours in [24,37]:
        worker.clock=lambda:base+hours*3600;result=worker.probe();worker.write(result)
        assert result['generatedAt']==m.iso(worker.clock) and result['lastBackup']['completedAt']==m.iso(lambda:base)
        assert result['complete'] is True and result['remote']['backupId']==identifier and result['lastBackup']['backupId']==identifier
        age=worker.clock()-m.dt.datetime.fromisoformat(result['lastBackup']['completedAt'].replace('Z','+00:00')).timestamp()
        assert (age>36*3600)==(hours==37)
    p.config.unlink();result=worker.probe();assert result['complete'] is False and result['remote']['state']=='not-configured'
    assert result['lastBackup']['completedAt']==m.iso(lambda:base)
`);
});

test('real Python millisecond receipt survives a 24-hour probe and the JavaScript health projection',async t=>{
  const receipt=JSON.parse(pythonCheck(String.raw`
with tempfile.TemporaryDirectory() as root:
    p=paths(root);make_config(p);runner=FakeRunner();base=1760000000.123456;identifier=str(uuid.uuid4())
    runner.schedule=lambda clock=None:{'state':'enabled','daily':True,'nextRunAt':m.iso(lambda:base+25*3600)}
    worker=m.Maintenance(p,runner,strict=False,clock=lambda:base)
    value=m.receipt(runner.schedule(),clock=lambda:base,backup_id=identifier);value['complete']=True;value['configurationFingerprint']=m.configuration_fingerprint(p,m.load_config(p,strict=False))
    value['lastBackup'].update(state='complete',completedAt=m.iso(lambda:base));value['restoreVerification'].update(state='passed',credentialsDecrypted=True,checkedAt=m.iso(lambda:base));value['remote'].update(state='confirmed',offsiteConfirmed=True,uploadedAt=m.iso(lambda:base))
    worker.write(value);worker.clock=lambda:base+24*3600
    refreshed=worker.probe();worker.write(refreshed);print(json.dumps(refreshed))
`));
  const dir=mkdtempSync(join(tmpdir(),'cloud-maintenance-'));
  t.after(()=>{
    const absolute=resolve(dir);assert.ok(absolute.startsWith(resolve(tmpdir())+sep)&&basename(absolute).startsWith('cloud-maintenance-'));
    rmSync(absolute,{recursive:true,force:true});
  });
  const path=join(dir,'backup.json');writeFileSync(path,JSON.stringify(receipt),{mode:0o600});
  const api=createStorageHealth({dataRoot:dir,receiptPath:path,expectedReceiptUid:null,cacheMs:0,clock:()=>Date.parse(receipt.generatedAt),
    fsImpl:{lstat,open,statfs:async()=>({bsize:1n,blocks:1000n,bfree:500n,bavail:500n,files:1000n,ffree:500n})}});
  const health=await api.read();assert.equal(health.backup.state,'ok');
  assert.equal(health.backup.lastBackup.completedAt,receipt.lastBackup.completedAt);
  assert.match(receipt.generatedAt,/\.\d{3}Z$/u);
});

test('a busy operation lock never overwrites an in-flight backup receipt or probes its timer',()=>{
  pythonCheck(String.raw`
with tempfile.TemporaryDirectory() as root:
    p=paths(root);worker=m.Maintenance(p,FakeRunner(),strict=False);path=p.state/'backup.json';path.write_text('{"synthetic":"in-flight"}')
    @m.contextlib.contextmanager
    def locked(_):
        raise m.MaintenanceError('OPERATION_BUSY')
        yield
    worker.probe=lambda:(_ for _ in ()).throw(AssertionError('must not probe'))
    result=m.refresh_probe_with_lock(worker,locked)
    assert result=={'updated':False,'errorCode':'OPERATION_BUSY'} and path.read_text()=='{"synthetic":"in-flight"}'
`);
});

test('restrictive service umask does not hide group-readable receipts or expose private markers',()=>{
  pythonCheck(String.raw`
with tempfile.TemporaryDirectory() as root:
    p=paths(root);old=m.os.umask(0o077)
    try:
        m.atomic_json(p.state/'receipt.json',{'format':1},strict=False)
        m.atomic_json(p.state/'marker.json',{'format':1},strict=False,mode=0o600)
        if sys.platform!='win32':
            assert m.stat.S_IMODE((p.state/'receipt.json').stat().st_mode)==0o640
            assert m.stat.S_IMODE((p.state/'marker.json').stat().st_mode)==0o600
    finally:m.os.umask(old)
`);
});

test('provider or subprocess errors never expose raw output through maintenance exceptions',()=>{
  pythonCheck(String.raw`
runner=m.Runner()
try:runner.run([sys.executable,'-c','import sys;print("SYNTHETIC_SECRET_ONLY");sys.exit(1)'],'REMOTE_UPLOAD_FAILED');assert False
except m.MaintenanceError as error:
    assert str(error)=='REMOTE_UPLOAD_FAILED' and 'SYNTHETIC_SECRET_ONLY' not in str(error)
`);
});

test('restored master key actually unlocks portable stores without exposing their contents',t=>{
  const dir=mkdtempSync(join(tmpdir(),'cloud-maintenance-'));
  t.after(()=>{
    const absolute=resolve(dir);
    assert.ok(absolute.startsWith(resolve(tmpdir())+sep)&&basename(absolute).startsWith('cloud-maintenance-'));
    rmSync(absolute,{recursive:true,force:true});
  });
  const data=join(dir,'data'),recovery=join(dir,'recovery');mkdirSync(data,{mode:0o700});mkdirSync(recovery,{mode:0o700});
  const master=join(recovery,'master.key'),masterBytes=randomBytes(32).toString('base64')+'\n';writeFileSync(master,masterBytes,{mode:0o600});
  const secret='synthetic-provider-secret-must-never-appear';createKeyStore(join(data,'model-key.dpapi.json'),{masterKeyFile:master}).save(secret);
  const result=verifyMaintenanceRestore(dir);assert.equal(result.ok,true);assert.equal(result.encryptedStoresChecked,1);assert.equal(JSON.stringify(result).includes(secret),false);
  writeFileSync(master,randomBytes(32).toString('base64')+'\n');assert.throws(()=>verifyMaintenanceRestore(dir));
  writeFileSync(master,masterBytes);mkdirSync(join(data,'nested'),{mode:0o700});writeFileSync(join(data,'nested','unknown.dpapi.json'),'{}',{mode:0o600});
  assert.throws(()=>verifyMaintenanceRestore(dir),/CREDENTIAL_CHECK_FAILED/u);
});

test('timer units fix China backup time, isolate capacity from COS and never enable themselves',()=>{
  const directory=new URL('../deploy/cloud/',import.meta.url);
  const daily=readFileSync(new URL('maintenance-backup.timer',directory),'utf8');
  assert.match(daily,/OnCalendar=\*-\*-\* 03:30:00 Asia\/Shanghai/u);
  const capacity=readFileSync(new URL('maintenance-capacity.service',directory),'utf8');
  assert.match(capacity,/--mode capacity/u);assert.doesNotMatch(capacity,/EnvironmentFile|rclone|age/u);
  const python=readFileSync(modulePath,'utf8');assert.doesNotMatch(python,/\['systemctl',\s*'enable'/u);
});
