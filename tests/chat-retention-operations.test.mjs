import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {readFileSync,existsSync} from 'node:fs';

const script=fileURLToPath(new URL('../deploy/cloud/chat-retention-runner.py',import.meta.url));
const prelude=String.raw`
import sys,json,tempfile,sqlite3,importlib.util,hashlib,os,contextlib,subprocess
from pathlib import Path
from types import SimpleNamespace
sys.dont_write_bytecode=True
spec=importlib.util.spec_from_file_location('retention_ops_under_test',sys.argv[1]);m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
shared=m.load_shared(strict=False)
clock=lambda:1796428800.0
digest='a'*64
planned={'format':1,'cutoffAt':'2026-10-05T00:00:00.000Z','planHash':digest,'candidates':{'messages':2,'attachments':1,'conversations':1},'protectedConversations':3}
applied={'format':1,'planHash':digest,'deletedMessages':2,'deletedAttachments':1,'reclaimedBlobBytes':1024,'protectedConversations':3}
class FakeRunner:
    def __init__(self,main=True,receiver=True):
        self.calls=[];self.hook=None;self.states={}
        for name,running,pid in [(shared.MAIN,main,11),(shared.RECEIVER,receiver,22)]:
            self.states[name]={'ActiveState':'active' if running else 'inactive','SubState':'running' if running else 'dead','MainPID':str(pid) if running else '0','InvocationID':str(pid),'ExecMainStartTimestampMonotonic':str(pid),'ExecMainExitTimestampMonotonic':'0','InactiveEnterTimestampMonotonic':'0','ExecMainStatus':'0','ExecMainCode':'1','ExecStart':'synthetic-exec','ExecStartPre':'synthetic-preflight','User':'ai-kefu','Group':'ai-kefu','WorkingDirectory':'synthetic-program'}
    def unit(self,name):return dict(self.states[name])
    def cli_run(self,args,**options):return self.run(args,'synthetic-cli',**options)
    def integrity_run(self,args,**options):
        result=subprocess.run(list(map(str,args)),capture_output=True,text=True,timeout=options.get('timeout',30))
        if result.returncode:raise RuntimeError('synthetic-integrity-failed')
        return result.stdout
    def run(self,args,code,**options):
        args=list(map(str,args));self.calls.append(args)
        if args[:2]==['systemctl','show']:
            return 'UnitFileState=enabled\nActiveState=active\nTimersCalendar={ OnCalendar=*-*-* 05:00:00 Asia/Shanghai ; next_elapse=Sun }\nNextElapseUSecRealtime=Sun 2026-12-06 21:00:00 UTC'
        if args[0]=='systemctl':
            state=self.states[args[2]]
            if args[1]=='stop':state.update(ActiveState='inactive',SubState='dead',MainPID='0',ExecMainExitTimestampMonotonic='50',InactiveEnterTimestampMonotonic='50')
            if args[1]=='start':state.update(ActiveState='active',SubState='running',MainPID='101',InvocationID='101',ExecMainStartTimestampMonotonic='101')
            return ''
        assert args[:4]==['runuser','-u','ai-kefu','--']
        assert all(value['ActiveState']=='inactive' for value in self.states.values())
        assert '--permanent-delete-ack' in args and args[args.index('--keep-months')+1]=='2'
        assert args[args.index('--now')+1]=='2026-12-05T00:00:00.000Z'
        mode=args[args.index('--mode')+1]
        if self.hook:
            value=self.hook(mode,args)
            if value is not None:return json.dumps(value)
        if mode=='plan':return json.dumps(planned)
        if mode=='apply':
            assert args[args.index('--expected-plan-hash')+1]==digest
            return json.dumps(applied)
        assert mode=='compact';return json.dumps({'format':1,'state':'skipped','reason':'insufficient-space','secret':'must-not-copy'})
def fixture(root,main=True,receiver=True):
    root=Path(root);p=m.RetentionPaths(root=root/'program',data=root/'data',state=root/'state',config=root/'config/config.json',environment=root/'instance.env',master=root/'master.key',node=root/'node')
    for folder in [p.root,p.current,p.data,p.state,p.config.parent]:folder.mkdir(parents=True,exist_ok=True,mode=0o700)
    for name in ['store.sqlite','local-wechat-synthetic.sqlite']:
        with contextlib.closing(sqlite3.connect(p.data/name)) as db:db.execute('CREATE TABLE synthetic(value TEXT)');db.execute("INSERT INTO synthetic VALUES ('synthetic-only')");db.commit()
    cfg={'format':1,'enabled':True,'keepMonths':2,'permanentDeletionAcknowledged':True,'timezone':'Asia/Shanghai','triggerDiskUsedPercent':80}
    p.config.write_text(json.dumps(cfg),encoding='utf-8')
    r=FakeRunner(main,receiver);w=m.Retention(p,r,shared=shared,strict=False,clock=clock,port_check=lambda:None,process_check=lambda:None,
        capacity_reader=lambda:{'format':1,'state':'ok','usedPercent':90,'generatedAt':'2026-12-05T00:00:00.000Z'})
    def fingerprint():
        if w.restore_blocked:raise m.RetentionError('DATABASE_INTEGRITY_FAILED')
        return ('fixed-runtime',)
    w.fingerprint=fingerprint
    return p,r,w,cfg
`;
function check(body){
  const result=spawnSync(process.platform==='win32'?'python':'python3',['-c',prelude+'\n'+body,script],{encoding:'utf8',timeout:15000,windowsHide:true,maxBuffer:1024*1024});
  assert.equal(result.error,undefined,result.error?.message);assert.equal(result.status,0,result.stderr||result.stdout);
}

test('retention requires explicit permanent-delete policy and a fixed two-calendar-month scope before stopping services',()=>check(String.raw`
for patch,expected in [({'permanentDeletionAcknowledged':False},'PERMANENT_DELETION_NOT_ACKNOWLEDGED'),({'keepMonths':1},'CONFIG_INVALID'),({'data':'/foreign'},'CONFIG_INVALID'),({'timezone':'UTC'},'CONFIG_INVALID'),({'enabled':False},'CONFIG_DISABLED')]:
    with tempfile.TemporaryDirectory() as root:
        p,r,w,cfg=fixture(root);cfg.update(patch);p.config.write_text(json.dumps(cfg));value=w.run(applying=True)
        assert value['errorCode']==expected and not any(args[0]=='runuser' or args[:2]==['systemctl','stop'] for args in r.calls)
with tempfile.TemporaryDirectory() as root:
    p,r,w,cfg=fixture(root);p.config.unlink();assert w.run(applying=True)['state']=='pending'
`));

test('a disabled policy still supports the initial dry-run and never invokes an apply or compaction',()=>check(String.raw`
with tempfile.TemporaryDirectory() as root:
    p,r,w,cfg=fixture(root);cfg['enabled']=False;p.config.write_text(json.dumps(cfg));before={file.name:shared.digest(file) for file in p.data.glob('*.sqlite')}
    value=w.run(applying=False)
    assert value['state']=='preview' and value['candidates']['messages']==2 and value['enabled'] is False
    assert [args[args.index('--mode')+1] for args in r.calls if args[0]=='runuser']==['plan']
    assert before=={file.name:shared.digest(file) for file in p.data.glob('*.sqlite')}
    assert all(unit['ActiveState']=='active' for unit in r.states.values())
`));

test('disk use below 80 percent records a skipped check without stopping either service or invoking any CLI',()=>check(String.raw`
for usage in [0,30,79.99]:
    with tempfile.TemporaryDirectory() as root:
        p,r,w,cfg=fixture(root)
        w.capacity_reader=lambda:{'format':1,'state':'ok','usedPercent':usage,'generatedAt':'2026-12-05T00:00:00.000Z'}
        before={file.name:shared.digest(file) for file in p.data.glob('*.sqlite')}
        value=w.run(applying=True)
        assert value['state']=='skipped' and value['reason']=='BELOW_THRESHOLD' and value['enabled'] is True
        assert value['triggerDiskUsedPercent']==80 and value['capacity']=={'usedPercent':usage,'triggerPercent':80,'checkedAt':'2026-12-05T00:00:00.000Z'}
        assert not any(args[0]=='runuser' or args[:2]==['systemctl','stop'] for args in r.calls)
        assert all(unit['ActiveState']=='active' for unit in r.states.values())
        assert before=={file.name:shared.digest(file) for file in p.data.glob('*.sqlite')}
`));

test('disk use at exactly 80 percent enters the normal bounded plan/apply path',()=>check(String.raw`
with tempfile.TemporaryDirectory() as root:
    p,r,w,cfg=fixture(root);w.capacity_reader=lambda:{'format':1,'state':'ok','usedPercent':80,'generatedAt':'2026-12-05T00:00:00.000Z'}
    value=w.run(applying=True)
    assert value['state']=='complete' and value['deletedMessages']==2 and value['capacity']['usedPercent']==80
    assert any(args[:2]==['systemctl','stop'] for args in r.calls)
    assert [args[args.index('--mode')+1] for args in r.calls if args[0]=='runuser']==['plan','apply','compact']
`));

test('unknown, failed, invalid or stale capacity blocks cleanup without inventing zero use or stopping services',()=>check(String.raw`
cases=[None,{}, {'format':1,'state':'failed','usedPercent':95}, {'format':1,'state':'unknown','usedPercent':None}]
for usage in [None,True,float('nan'),float('inf'),-1,101,'95']:
    cases.append({'format':1,'state':'ok','usedPercent':usage,'generatedAt':'2026-12-05T00:00:00.000Z'})
cases.append({'format':1,'state':'ok','usedPercent':95,'generatedAt':'2026-12-04T00:00:00.000Z'})
cases.append({'format':1,'state':'ok','usedPercent':95,'generatedAt':'2026-12-06T00:00:00.000Z'})
for reading in cases:
    with tempfile.TemporaryDirectory() as root:
        p,r,w,cfg=fixture(root);w.capacity_reader=lambda:reading;value=w.run(applying=True)
        assert value['state']=='blocked' and value['errorCode']=='CAPACITY_UNAVAILABLE' and value['capacity']['usedPercent'] is None
        assert not any(args[0]=='runuser' or args[:2]==['systemctl','stop'] for args in r.calls)
        assert all(unit['ActiveState']=='active' for unit in r.states.values())
`));

test('initial activation can still obtain a read-only preview below the cleanup threshold',()=>check(String.raw`
with tempfile.TemporaryDirectory() as root:
    p,r,w,cfg=fixture(root);cfg['enabled']=False;p.config.write_text(json.dumps(cfg))
    w.capacity_reader=lambda:{'format':1,'state':'ok','usedPercent':40,'generatedAt':'2026-12-05T00:00:00.000Z'}
    value=w.run(applying=False)
    assert value['state']=='preview' and value['enabled'] is False and value['capacity']['usedPercent']==40
    assert [args[args.index('--mode')+1] for args in r.calls if args[0]=='runuser']==['plan']
`));

test('apply plans and deletes with one frozen clock and plan hash while both services are stopped, then restores their original states',()=>check(String.raw`
for main,receiver in [(True,True),(False,True),(True,False),(False,False)]:
    with tempfile.TemporaryDirectory() as root:
        p,r,w,cfg=fixture(root,main,receiver);value=w.run(applying=True)
        assert value['state']=='complete' and value['deletedMessages']==2 and value['deletedAttachments']==1 and value['reclaimedBlobBytes']==1024
        assert value['compaction']=={'state':'skipped','reason':'insufficient-space'}
        assert (r.states[shared.MAIN]['ActiveState']=='active')==main
        assert (r.states[shared.RECEIVER]['ActiveState']=='active')==receiver
        assert [args[args.index('--mode')+1] for args in r.calls if args[0]=='runuser']==['plan','apply','compact']
        assert json.loads(p.receipt.read_text())==value
`));

test('CLI timeout, malformed result and rejected plan restore healthy services without leaking subprocess details',()=>check(String.raw`
for failure in ['timeout','malformed','hash']:
    with tempfile.TemporaryDirectory() as root:
        p,r,w,cfg=fixture(root)
        def hook(mode,args):
            if mode=='plan' and failure=='malformed':return {'format':1,'cutoffAt':'bad','password':'private-value'}
            if mode=='apply' and failure=='hash':return {**applied,'planHash':'b'*64}
            if mode=='apply' and failure=='timeout':raise TimeoutError('private-api-key-and-customer-body')
        r.hook=hook;value=w.run(applying=True)
        assert value['state']=='failed' and all(unit['ActiveState']=='active' for unit in r.states.values())
        assert 'private-' not in json.dumps(value) and 'password' not in json.dumps(value)
`));

test('compaction failure preserves committed deletion counters and resumes healthy services',()=>check(String.raw`
with tempfile.TemporaryDirectory() as root:
    p,r,w,cfg=fixture(root)
    def hook(mode,args):
        if mode=='compact':raise TimeoutError('synthetic compact timeout')
    r.hook=hook;value=w.run(applying=True)
    assert value['state']=='complete' and value['deletedMessages']==2 and value['reclaimedBlobBytes']==1024
    assert value['compaction']=={'state':'failed','reason':'compaction-failed'}
    assert all(unit['ActiveState']=='active' for unit in r.states.values())
`));

test('a receiver DB mutation blocks restart and retains the committed deletion counters for review',()=>check(String.raw`
with tempfile.TemporaryDirectory() as root:
    p,r,w,cfg=fixture(root)
    def hook(mode,args):
        if mode=='apply':
            with contextlib.closing(sqlite3.connect(p.data/'local-wechat-synthetic.sqlite')) as db:db.execute("INSERT INTO synthetic VALUES ('unexpected-write')");db.commit()
    r.hook=hook;value=w.run(applying=True)
    assert value['state']=='failed' and value['errorCode']=='SERVICE_RESTORE_FAILED'
    assert value['deletedMessages']==2 and all(unit['ActiveState']=='inactive' for unit in r.states.values())
    assert not any(args[:2]==['systemctl','start'] for args in r.calls)
`));

test('a corrupt application database after a failed child cannot be restarted as a working app',()=>check(String.raw`
with tempfile.TemporaryDirectory() as root:
    p,r,w,cfg=fixture(root)
    def hook(mode,args):
        if mode=='apply':
            (p.data/'store.sqlite').write_bytes(b'synthetic invalid sqlite')
            raise TimeoutError('synthetic failure')
    r.hook=hook;value=w.run(applying=True)
    assert value['state']=='failed' and value['errorCode']=='SERVICE_RESTORE_FAILED'
    assert all(unit['ActiveState']=='inactive' for unit in r.states.values())
`));

test('a lingering worker port or service-user process prevents CLI and fails closed while the unexpected writer remains',()=>check(String.raw`
for field,code in [('port_check','PORT_STILL_ACTIVE'),('process_check','SERVICE_PROCESS_STILL_ACTIVE')]:
    with tempfile.TemporaryDirectory() as root:
        p,r,w,cfg=fixture(root)
        def fail():raise m.RetentionError(code)
        setattr(w,field,fail);value=w.run(applying=True)
        assert value['state']=='failed' and value['errorCode']=='SERVICE_RESTORE_FAILED'
        assert not any(args[0]=='runuser' for args in r.calls)
        assert all(unit['ActiveState']=='inactive' for unit in r.states.values())
`));

test('a post-CLI orphan service process blocks restart even when both databases are healthy',()=>check(String.raw`
with tempfile.TemporaryDirectory() as root:
    p,r,w,cfg=fixture(root);orphan=[False]
    def process_check():
        if orphan[0]:raise m.RetentionError('SERVICE_PROCESS_STILL_ACTIVE')
    def hook(mode,args):
        if mode=='apply':orphan[0]=True;raise TimeoutError('synthetic parent timeout')
    r.hook=hook;w.process_check=process_check;value=w.run(applying=True)
    assert value['errorCode']=='SERVICE_RESTORE_FAILED' and all(unit['ActiveState']=='inactive' for unit in r.states.values())
    assert not any(args[:2]==['systemctl','start'] for args in r.calls)
`));

test('runtime fingerprints include compaction and every transitive local JavaScript helper',()=>check(String.raw`
with tempfile.TemporaryDirectory() as root:
    release=Path(root).resolve()
    for directory in ['deploy/cloud','server','shared']:(release/directory).mkdir(parents=True)
    (release/'deploy/cloud/chat-retention.mjs').write_text("import {plan} from '../../server/chat-retention.mjs';")
    (release/'deploy/cloud/chat-retention-compact.mjs').write_text("import {x} from '../../shared/compact-helper.mjs';")
    (release/'server/chat-retention.mjs').write_text("import {x} from '../shared/product-stock-context.mjs';")
    (release/'shared/product-stock-context.mjs').write_text("import './shopping-helper.mjs';")
    (release/'shared/shopping-helper.mjs').write_text('export const x=1;')
    (release/'shared/compact-helper.mjs').write_text('export const x=1;')
    names={path.relative_to(release).as_posix() for path in m.critical_sources(shared,release,strict=False)}
    assert {'shared/product-stock-context.mjs','shared/shopping-helper.mjs','shared/compact-helper.mjs','deploy/cloud/chat-retention-compact.mjs'}<=names
`));

test('the existing systemctl adapter always parses timer timestamps under an explicit UTC environment',()=>check(String.raw`
from unittest.mock import patch
captured=[]
class Child:
    returncode=0
    def __init__(self,*args,**kwargs):captured.append(kwargs)
    def communicate(self,timeout=None):return b'synthetic',b''
with patch.object(shared.subprocess,'Popen',Child):
    assert m.RetentionRunner(shared).run(['systemctl','show',m.TIMER],'SERVICE_STATE_UNSAFE')=='synthetic'
assert captured[0]['env']['TZ']=='UTC' and captured[0]['env']['LANG']=='C.UTF-8'
`));

test('production integrity verification delegates every SQLite open to the supervised ai-kefu user helper',()=>check(String.raw`
from unittest.mock import patch
with tempfile.TemporaryDirectory() as root:
    p,r,w,cfg=fixture(root);before=w.data_fence();captured=[]
    w.strict=True
    w.shared=SimpleNamespace(pwd=SimpleNamespace(getpwnam=lambda name:SimpleNamespace(pw_uid=12345)),no_links=shared.no_links,digest=shared.digest)
    def integrity(args,**options):
        captured.append((list(map(str,args)),options))
        return json.dumps({'format':1,'ok':True,'databasesChecked':2})
    r.integrity_run=integrity
    w.verify_databases(before)
    args,options=captured[0]
    assert args[:6]==['runuser','-u','ai-kefu','--','/usr/bin/python3','-c']
    assert args[6]==m.INTEGRITY_PROGRAM and args[7]=='12345'
    assert set(args[8:])=={str(p.data/name) for name in before['files']}
    assert options['timeout']==30 and not hasattr(m,'sqlite3')
    calls=[]
    with patch.object(m,'supervised_cli',lambda args,**options:calls.append((args,options)) or 'safe'):
        assert m.RetentionRunner(shared).integrity_run(['synthetic-check'],timeout=9)=='safe'
    assert calls==[(['synthetic-check'],{'timeout':9})]
`));

test('stable command identity ignores systemd runtime command fields but preserves executable, arguments and ignore policy',()=>check(String.raw`
before='{ path=/usr/bin/synthetic-node ; argv[]=/usr/bin/synthetic-node /opt/example/main.mjs ; ignore_errors=no ; start_time=[Sat 2026-12-05 10:00:00 UTC] ; stop_time=[n/a] ; pid=123 ; code=(null) ; status=0/0 }'
after=before.replace('stop_time=[n/a]','stop_time=[Sat 2026-12-05 10:05:00 UTC]').replace('pid=123','pid=0').replace('code=(null)','code=exited').replace('status=0/0','status=0/SUCCESS')
assert before!=after and m.stable_exec(before)==m.stable_exec(after)
for changed in [after.replace('/usr/bin/synthetic-node','/usr/bin/other-node'),after.replace('main.mjs','different.mjs'),after.replace('ignore_errors=no','ignore_errors=yes')]:
    assert m.stable_exec(before)!=m.stable_exec(changed)
assert m.stable_exec('')==()
for invalid in [None,'synthetic-command',before+' unexpected',before.replace('ignore_errors=no','unreviewed_flags=full'),before.replace('code=(null)','code=invalid/value'),before.replace('pid=123','pid=invalid'),before.replace('path=/usr/bin/synthetic-node','path=relative'),before.replace('status=0/0','unknown_field=1'),before+'\n']:
    try:m.stable_exec(invalid);assert False,invalid
    except m.RetentionError as error:assert error.code=='SERVICE_STATE_UNSAFE'
`));

test('realistic ExecStart stop metadata restores both services, while changed command configuration still fails closed',()=>check(String.raw`
for changed in [False,True]:
    with tempfile.TemporaryDirectory() as root:
        p,r,w,cfg=fixture(root)
        original_unit=r.unit
        def dynamic_unit(name):
            value=original_unit(name)
            path='/usr/bin/synthetic-node'
            script='/opt/example/changed.mjs' if changed and value['ActiveState']=='inactive' else '/opt/example/main.mjs'
            stop='[Sat 2026-12-05 10:05:00 UTC]' if value['ActiveState']=='inactive' else '[n/a]'
            value['ExecStart']='{ path='+path+' ; argv[]='+path+' '+script+' ; ignore_errors=no ; start_time=[Sat 2026-12-05 10:00:00 UTC] ; stop_time='+stop+' ; pid='+value['MainPID']+' ; code=exited ; status=0 }'
            if name==shared.MAIN:
                value['ExecStartPre']='{ path=/usr/bin/test ; argv[]=/usr/bin/test -f /opt/example/main.mjs ; ignore_errors=no ; start_time=[Sat 2026-12-05 09:59:59 UTC] ; stop_time=[Sat 2026-12-05 09:59:59 UTC] ; pid=10 ; code=exited ; status=0 }'
            else:
                # systemctl show omits empty command properties entirely.
                value.pop('ExecStartPre')
            return value
        r.unit=dynamic_unit
        adapter=m.RetentionRunner(shared);adapter.system=r
        w.runner=adapter
        adapter.cli_run=r.cli_run;adapter.integrity_run=r.integrity_run
        result=w.run(applying=False)
        if not changed:
            assert result['state']=='preview' and all(unit['ActiveState']=='active' for unit in r.states.values())
            assert [args[2] for args in r.calls if args[:2]==['systemctl','start']]==[shared.RECEIVER,shared.MAIN]
        else:
            assert result['errorCode']=='SERVICE_RESTORE_FAILED'
            assert not any(args[:2]==['systemctl','start'] for args in r.calls)
`));

test('the actual service adapter accepts an omitted empty pre-start command but rejects an explicitly malformed property',()=>check(String.raw`
command='{ path=/usr/bin/synthetic-node ; argv[]=/usr/bin/synthetic-node /opt/example/main.mjs ; ignore_errors=no ; start_time=[n/a] ; stop_time=[n/a] ; pid=0 ; code=(null) ; status=0/0 }'
adapter=m.RetentionRunner(shared)
for state in [{'ExecStart':command},{'ExecStart':command,'ExecStartPre':''}]:
    adapter.system=SimpleNamespace(unit=lambda name:dict(state))
    value=adapter.unit(shared.RECEIVER)
    assert value['ExecStart']==m.stable_exec(command) and value['ExecStartPre']==()
for invalid in [None,0,[],{},'malformed']:
    adapter.system=SimpleNamespace(unit=lambda name:{'ExecStart':command,'ExecStartPre':invalid})
    try:adapter.unit(shared.RECEIVER);assert False,'Explicit malformed properties must still fail closed.'
    except m.RetentionError as error:assert error.code=='SERVICE_STATE_UNSAFE'
`));

if(process.platform==='linux'){
  test('real Linux unprivileged integrity checks create only service-user WAL sidecars and permit the next service-user writer',{skip:process.getuid?.()!==0},()=>check(String.raw`
import shutil,pwd,stat
assert os.geteuid()==0 and shutil.which('runuser'),'This deployment regression is run in the isolated root Linux validation environment.'
account=pwd.getpwnam('nobody')
with tempfile.TemporaryDirectory() as directory:
    root=Path(directory);os.chown(root,account.pw_uid,account.pw_gid);root.chmod(0o700)
    create="import sqlite3,contextlib,sys;from pathlib import Path\nwith contextlib.closing(sqlite3.connect(sys.argv[1])) as db:\n db.execute('PRAGMA journal_mode=WAL');db.execute('CREATE TABLE synthetic(value TEXT)');db.execute(\"INSERT INTO synthetic VALUES ('before')\");db.commit()\n"
    old=root/'old.sqlite';fixed=root/'fixed.sqlite'
    for path in (old,fixed):
        output=m.supervised_cli([shutil.which('runuser'),'-u','nobody','--',sys.executable,'-c',create,path],timeout=5)
        assert path.stat().st_uid==account.pw_uid
        assert not Path(str(path)+'-wal').exists() and not Path(str(path)+'-shm').exists()
    # Root readonly SQLite may create sidecars, with ownership behavior varying
    # by SQLite build. Explicitly model a privileged leftover rather than claim
    # that every SQLite build necessarily leaves those files owned by root.
    with contextlib.closing(sqlite3.connect(old.as_uri()+'?mode=ro',uri=True)) as db:
        assert db.execute('PRAGMA quick_check').fetchall()==[('ok',)]
    old_sidecars=[Path(str(old)+suffix) for suffix in ('-wal','-shm') if Path(str(old)+suffix).exists()]
    assert old_sidecars
    for path in old_sidecars:os.chown(path,0,0)
    result=json.loads(m.supervised_cli([shutil.which('runuser'),'-u','nobody','--',sys.executable,'-c',m.INTEGRITY_PROGRAM,str(account.pw_uid),fixed],timeout=5))
    assert result=={'format':1,'ok':True,'databasesChecked':1}
    for suffix in ('-wal','-shm','-journal'):
        side=Path(str(fixed)+suffix)
        if side.exists():assert side.stat().st_uid==account.pw_uid and side.stat().st_gid==account.pw_gid
    write="import sqlite3,contextlib,sys\nwith contextlib.closing(sqlite3.connect(sys.argv[1])) as db:\n db.execute(\"INSERT INTO synthetic VALUES ('service-resumed')\");db.commit();assert db.execute('SELECT COUNT(*) FROM synthetic').fetchone()[0]==2\n"
    m.supervised_cli([shutil.which('runuser'),'-u','nobody','--',sys.executable,'-c',write,fixed],timeout=5)
    try:
        m.supervised_cli([shutil.which('runuser'),'-u','nobody','--',sys.executable,'-c',m.INTEGRITY_PROGRAM,str(account.pw_uid),old],timeout=5)
        assert False,'Root-owned legacy sidecars must fail closed, never be opened as root again.'
    except m.RetentionError as error:assert error.code=='CLI_FAILED'
`));

  test('a disposable real systemd unit has changing raw execution metadata but stable normalized command identity',{skip:process.getuid?.()!==0||!existsSync('/run/systemd/system')},()=>check(String.raw`
import uuid,time,shutil
unit='retention-command-identity-'+uuid.uuid4().hex+'.service'
def run(args,check=True):
    value=subprocess.run(args,capture_output=True,text=True,timeout=5)
    if check:assert value.returncode==0,value.stderr
    return value.stdout.strip()
def raw():
    return dict(row.split('=',1) for row in run(['systemctl','show',unit,'--property=LoadState,ExecStart,ExecStartPre,ActiveState,SubState,MainPID']).splitlines() if '=' in row)
assert raw().get('LoadState')=='not-found'
def start():run(['systemd-run','--quiet','--unit='+unit,'--property=User=nobody','--property=Type=simple','/usr/bin/sleep','60'])
try:
    start();before=raw();assert before['ActiveState']=='active' and int(before['MainPID'])>1
    assert 'ExecStartPre' not in before,'The deployment regression requires real systemd omission, not an invented empty string.'
    adapter=m.RetentionRunner(shared)
    identity=adapter.unit(unit)
    assert identity['ExecStartPre']==() and identity['ExecStart']==m.stable_exec(before['ExecStart'])
    stable=m.stable_exec(before['ExecStart'])
    run(['systemctl','stop',unit]);stopped=raw()
    if stopped.get('LoadState')!='not-found':
        assert before['ExecStart']!=stopped['ExecStart'] and stable==m.stable_exec(stopped['ExecStart'])
        run(['systemctl','start',unit])
    else:start()
    after=raw();assert after['ActiveState']=='active' and int(after['MainPID'])>1
    assert before['ExecStart']!=after['ExecStart']
    assert stable==m.stable_exec(after['ExecStart'])
    normalized=adapter.unit(unit)
    assert normalized['ExecStartPre']==() and normalized['ExecStart']==identity['ExecStart']
finally:
    run(['systemctl','stop',unit],check=False)
    run(['systemctl','reset-failed',unit],check=False)
`));

  test('real Linux supervision kills forked grandchildren after a timeout or an early-exited parent before any later write',()=>check(String.raw`
import time,signal,shutil
with tempfile.TemporaryDirectory() as root:
    root=Path(root)
    script=root/'forker.py'
    script.write_text("import os,time,signal,sys\nfrom pathlib import Path\nchild=os.fork()\nif child==0:\n signal.signal(signal.SIGTERM,signal.SIG_IGN)\n if sys.argv[3]=='closed-pipes':\n  os.close(1);os.close(2)\n time.sleep(1.0)\n Path(sys.argv[1]).write_text('unsafe-later-write')\n time.sleep(5)\nelse:\n Path(sys.argv[2]).write_text(str(child))\n if sys.argv[3]!='leader-live':os._exit(0)\n time.sleep(5)\n")
    prefixes=[[sys.executable]]
    if os.geteuid()==0 and shutil.which('runuser'):prefixes.append([shutil.which('runuser'),'-u','root','--',sys.executable])
    for index,prefix in enumerate(prefixes):
        for mode in ['leader-live','leader-exits','closed-pipes']:
            marker=root/(str(index)+mode+'.marker');pidfile=root/(str(index)+mode+'.pid')
            try:m.supervised_cli([*prefix,script,marker,pidfile,mode],timeout=0.15);assert False
            except m.RetentionError as error:assert error.code=='CLI_FAILED'
            assert pidfile.exists() and not marker.exists()
            pid=int(pidfile.read_text())
            try:os.kill(pid,0);assert False,'Grandchild survived supervision'
            except ProcessLookupError:pass
            time.sleep(1.1)
            assert not marker.exists(),'A descendant wrote after the orchestrator returned'
`));
}else{
  test('the production CLI supervisor cannot be accidentally run on a non-Linux host',()=>check(String.raw`
try:m.supervised_cli([sys.executable,'-c','raise Exception()'],timeout=0.01);assert False
except m.RetentionError as error:assert error.code=='CLI_FAILED'
`));
}

test('receipt projection excludes unknown CLI fields, private IDs, paths and source prose',()=>check(String.raw`
with tempfile.TemporaryDirectory() as root:
    p,r,w,cfg=fixture(root)
    r.hook=lambda mode,args: {**planned,'messageIds':['private-id'],'raw':'/private/path/customer-body','token':'synthetic-secret'} if mode=='plan' else None
    value=w.run(applying=False);text=json.dumps(value)
    assert value['state']=='preview' and all(term not in text for term in ['private-id','private/path','customer-body','synthetic-secret','token'])
    assert value['schedule']['checkedAt']=='2026-12-05T00:00:00.000Z' and value['schedule']['state']=='enabled'
    assert value['schedule']['daily']=='05:00' and value['schedule']['nextRunAt']=='2026-12-06T21:00:00.000Z'
`));

test('the shared operation lock rejects busy and replaced inodes before entering retention',()=>check(String.raw`
from unittest.mock import patch
for replaced in [False,True]:
    with tempfile.TemporaryDirectory() as root:
        p,r,w,cfg=fixture(root);entered=[];changed=[False]
        original_lstat=Path.lstat
        def lstat(path):
            info=original_lstat(path)
            if path==p.lock and changed[0]:return SimpleNamespace(st_mode=info.st_mode,st_dev=info.st_dev,st_ino=info.st_ino+1)
            return info
        def flock(fd,flags):
            if replaced:changed[0]=True
            else:raise BlockingIOError()
        fake=SimpleNamespace(LOCK_EX=1,LOCK_NB=2,flock=flock)
        with patch.object(shared,'fcntl',fake),patch.object(Path,'lstat',lstat):
            try:
                with m.operation_lock(shared,p,strict=False):entered.append(True)
                assert False
            except m.RetentionError as error:assert error.code==('OPERATION_LOCK_CHANGED' if replaced else 'OPERATION_BUSY')
        assert entered==[]
`));

test('configuration rejects symlinked paths even outside strict Unix-owner checks',()=>check(String.raw`
from unittest.mock import patch
with tempfile.TemporaryDirectory() as root:
    p,r,w,cfg=fixture(root)
    with patch.object(Path,'is_symlink',lambda path:path==p.config):
        try:m.config(shared,p,strict=False);assert False
        except shared.MaintenanceError as error:assert error.code=='PRIVATE_FILE_REQUIRED'
`));

const activationPrelude=String.raw`
aspec=importlib.util.spec_from_file_location('retention_activation_under_test',Path(sys.argv[1]).with_name('enable-chat-retention.py'));a=importlib.util.module_from_spec(aspec);aspec.loader.exec_module(a)
class ActivationRunner:
    def __init__(self,bad=False,enabled=False):self.calls=[];self.bad=bad;self.enabled=enabled
    def run(self,args,code,**kwargs):
        args=list(map(str,args));self.calls.append(args)
        if args[0]=='systemctl':
            if args[1]=='enable':self.enabled=True
            if args[1]=='disable':self.enabled=False
            return ''
        assert args[0]=='/usr/bin/python3' and args[-2:]==['--mode','plan']
        return json.dumps({**planned,'format':1,'tool':m.TOOL,'state':'failed' if self.bad else 'preview','enabled':False,'permanentDeletionAcknowledged':True})
def activation_fixture(root,bad=False,enabled=False):
    from contextlib import contextmanager
    root=Path(root);p=m.RetentionPaths(root=root/'program',data=root/'data',state=root/'state',config=root/'config/config.json',environment=root/'instance.env',master=root/'master.key',node=root/'node')
    units=root/'units';release=p.root/'releases/reviewed'
    for folder in [p.root,p.data,p.state,units,p.config.parent,release/'deploy/cloud']:folder.mkdir(parents=True,exist_ok=True)
    for name,source in a.UNIT_FILES.items():(release/source).write_text('synthetic-reviewed-'+name)
    a.ROOT,a.CURRENT,a.CONFIG,a.UNITS=p.root,p.current,p.config,units
    @contextmanager
    def lock(*args,**kwargs):yield
    def write(path,body,**kwargs):path.write_bytes(body)
    def schedule(runner):return {'state':'enabled' if runner.enabled else 'disabled','daily':'05:00','nextRunAt':'2026-12-06T21:00:00.000Z' if runner.enabled else None,'checkedAt':'2026-12-05T00:00:00.000Z'}
    class Receipt:
        def __init__(self,*args,**kwargs):pass
        def write(self,value):p.receipt.write_text(json.dumps(value))
        def run(self,*,applying=False):
            assert applying is False
            runner.calls.append(['synthetic-inline-worker','plan'])
            return {**planned,'format':1,'tool':m.TOOL,'state':'failed' if runner.bad else 'preview','enabled':False,'permanentDeletionAcknowledged':True,
                'triggerDiskUsedPercent':80,'capacity':{'usedPercent':30,'triggerPercent':80,'checkedAt':'2026-12-05T00:00:00.000Z'}}
    module=SimpleNamespace(TOOL=m.TOOL,operation_lock=lock,plan_projection=m.plan_projection,Retention=Receipt,
        schedule=schedule,stamp=lambda:'2026-12-05T00:00:00.000Z',config=lambda *args,**kwargs:json.loads(p.config.read_text()))
    runner=ActivationRunner(bad,enabled)
    worker=a.Activator.__new__(a.Activator);worker.module,worker.release,worker.paths,worker.runner=module,release,p,runner
    worker.shared=SimpleNamespace(directory=lambda folder,**kwargs:folder.mkdir(parents=True,exist_ok=True))
    worker.preflight=lambda:None
    a.old_file=lambda path,**kwargs:path.read_bytes() if path.exists() else None
    a.write_file=write
    a.protected_file=lambda path,**kwargs:path.stat()
    a.release_files=lambda:(release,'0.3.79')
    return p,units,worker,runner
`;
test('activation validates an initial dry-run before enabling the timer and never executes apply/compact',()=>check(activationPrelude+String.raw`
with tempfile.TemporaryDirectory() as root:
    p,units,worker,runner=activation_fixture(root)
    result=worker.apply()
    assert result['scheduled'] is True and result['dryRunComplete'] is True and result['immediateDeletionPerformed'] is False
    assert json.loads(p.config.read_text())=={**a.POLICY,'enabled':True}
    assert json.loads(p.receipt.read_text())['state']=='preview'
    assert [args[-1] for args in runner.calls if args[0]=='synthetic-inline-worker']==['plan']
    preview=next(i for i,args in enumerate(runner.calls) if args[0]=='synthetic-inline-worker')
    enabled=next(i for i,args in enumerate(runner.calls) if args[:2]==['systemctl','enable'])
    assert preview<enabled
`));

test('failed activation removes only its own new unit/config files and leaves unrelated state untouched',()=>check(activationPrelude+String.raw`
with tempfile.TemporaryDirectory() as root:
    p,units,worker,runner=activation_fixture(root,bad=True)
    untouched=units/'unrelated.service';untouched.write_text('preserve')
    (p.data/'synthetic-business').write_text('preserve')
    try:worker.apply();assert False
    except RuntimeError as error:assert str(error)=='INITIAL_PREVIEW_FAILED'
    assert not p.config.exists() and all(not (units/name).exists() for name in a.UNIT_FILES)
    assert untouched.read_text()=='preserve' and (p.data/'synthetic-business').read_text()=='preserve'
    assert runner.enabled is False
`));

test('failed reactivation restores the previous enabled policy and exact unit bytes without a cleanup run',()=>check(activationPrelude+String.raw`
with tempfile.TemporaryDirectory() as root:
    p,units,worker,runner=activation_fixture(root,bad=True,enabled=True)
    old={**a.POLICY,'enabled':True};p.config.write_text(json.dumps(old))
    saved={name:('previous-'+name).encode() for name in a.UNIT_FILES}
    for name,body in saved.items():(units/name).write_bytes(body)
    try:worker.apply();assert False
    except RuntimeError as error:assert str(error)=='INITIAL_PREVIEW_FAILED'
    assert json.loads(p.config.read_text())==old and runner.enabled is True
    assert all((units/name).read_bytes()==body for name,body in saved.items())
    assert [args[-1] for args in runner.calls if args[0]=='synthetic-inline-worker']==['plan']
`));

test('systemd retention is daily on the server with no destructive missed-run catch-up and bounded process cleanup',()=>{
  const service=readFileSync(new URL('../deploy/cloud/chat-retention.service',import.meta.url),'utf8');
  const timer=readFileSync(new URL('../deploy/cloud/chat-retention.timer',import.meta.url),'utf8');
  assert.match(service,/User=root/);assert.match(service,/chat-retention-runner\.py --mode apply/);
  assert.match(service,/TimeoutStartSec=5min/);assert.match(service,/KillMode=control-group/);
  assert.match(timer,/OnCalendar=\*-\*-\* 05:00:00 Asia\/Shanghai/);assert.match(timer,/Persistent=false/);
});
