#!/usr/bin/env python3
"""Explicitly opted-in, bounded, offline chat retention; never deletes orders."""
import argparse
import contextlib
import ctypes
import datetime as dt
import hashlib
import importlib.util
import json
import math
import os
from pathlib import Path
import re
import signal
import socket
import stat
import subprocess
import sys
import time

TOOL = 'ai-kefu-chat-retention-v1'
TIMER = 'ai-kefu-chat-retention.timer'
ERRORS = frozenset({'CONFIG_NOT_CONFIGURED', 'CONFIG_DISABLED', 'CONFIG_INVALID',
    'PERMANENT_DELETION_NOT_ACKNOWLEDGED', 'PRIVATE_FILE_REQUIRED', 'OPERATION_BUSY',
    'OPERATION_LOCK_CHANGED', 'RUNTIME_CHANGED', 'SERVICE_STATE_UNSAFE',
    'SERVICE_STOP_FAILED', 'SERVICE_RESTORE_FAILED', 'CLI_FAILED', 'CLI_RESULT_INVALID',
    'PORT_STILL_ACTIVE', 'SERVICE_PROCESS_STILL_ACTIVE', 'CLI_PROCESS_GROUP_STILL_ACTIVE',
    'DATABASE_INTEGRITY_FAILED', 'CAPACITY_UNAVAILABLE', 'INTERRUPTED', 'RETENTION_FAILED'})

# Even a mode=ro SQLite connection can create WAL/SHM files. Keep every file-
# backed SQLite open in this fixed, unprivileged helper, never the root worker.
INTEGRITY_PROGRAM = r'''
import contextlib,json,os,sqlite3,stat,sys
from pathlib import Path
try:
    expected=int(sys.argv[1])
    if hasattr(os,'geteuid'):
        assert os.geteuid()==expected
    else:
        assert expected==-1
    checked=0
    for value in sys.argv[2:]:
        path=Path(value)
        info=path.lstat()
        assert path.is_absolute() and stat.S_ISREG(info.st_mode) and not stat.S_ISLNK(info.st_mode) and info.st_nlink==1
        if expected>=0:assert info.st_uid==expected
        for suffix in ('-wal','-shm','-journal'):
            try:side=Path(str(path)+suffix).lstat()
            except FileNotFoundError:continue
            assert stat.S_ISREG(side.st_mode) and not stat.S_ISLNK(side.st_mode) and side.st_nlink==1
            if expected>=0:assert side.st_uid==expected and side.st_gid==info.st_gid
        with contextlib.closing(sqlite3.connect(path.as_uri()+'?mode=ro',uri=True,timeout=2)) as database:
            assert database.execute('PRAGMA quick_check').fetchall()==[('ok',)]
        for suffix in ('-wal','-shm','-journal'):
            try:side=Path(str(path)+suffix).lstat()
            except FileNotFoundError:continue
            assert stat.S_ISREG(side.st_mode) and not stat.S_ISLNK(side.st_mode) and side.st_nlink==1
            if expected>=0:assert side.st_uid==expected and side.st_gid==info.st_gid
        checked+=1
    print(json.dumps({'format':1,'ok':True,'databasesChecked':checked},separators=(',',':')))
except BaseException:
    sys.exit(2)
'''


class RetentionError(Exception):
    def __init__(self, code):
        self.code = code if code in ERRORS else 'RETENTION_FAILED'
        super().__init__(self.code)


def need(value, code):
    if not value:
        raise RetentionError(code)


def stamp(clock=time.time):
    return dt.datetime.fromtimestamp(clock(), dt.timezone.utc).isoformat(timespec='milliseconds').replace('+00:00', 'Z')


def timestamp(value):
    need(isinstance(value, str) and re.fullmatch(r'\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z', value), 'CLI_RESULT_INVALID')
    try:
        return dt.datetime.fromisoformat(value.replace('Z', '+00:00'))
    except ValueError:
        raise RetentionError('CLI_RESULT_INVALID') from None


def protected_parents(path, *, strict=True):
    for parent in Path(path).parents:
        info = parent.lstat()
        need(stat.S_ISDIR(info.st_mode) and not stat.S_ISLNK(info.st_mode), 'PRIVATE_FILE_REQUIRED')
        if strict:
            need(info.st_uid == 0 and not info.st_mode & 0o022, 'PRIVATE_FILE_REQUIRED')


def load_shared(*, strict=True):
    path = Path(__file__).with_name('maintenance-runner.py')
    protected_parents(path, strict=strict)
    info = path.lstat()
    need(stat.S_ISREG(info.st_mode) and info.st_nlink == 1, 'PRIVATE_FILE_REQUIRED')
    if strict:
        need(info.st_uid == 0 and not info.st_mode & 0o022, 'PRIVATE_FILE_REQUIRED')
    spec = importlib.util.spec_from_file_location('ai_kefu_retention_maintenance', path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class RetentionPaths:
    def __init__(self, *, root=Path('/opt/ai-kefu'), data=Path('/var/lib/ai-kefu'),
                 state=Path('/var/lib/ai-kefu-maintenance'), config=Path('/etc/ai-kefu-retention/config.json'),
                 environment=Path('/etc/ai-kefu/ai-kefu.env'), master=Path('/etc/ai-kefu/master.key'),
                 node=Path('/opt/ai-kefu-runtime/node-v24.22.3-linux-x64/bin/node')):
        self.root, self.data, self.state = root, data, state
        self.config, self.environment, self.master, self.node = config, environment, master, node
        self.current, self.lock, self.receipt = root / 'current', state / 'operation.lock', state / 'chat-retention.json'


def private_file(module, path, *, strict=True, maximum=65536, private=False):
    protected_parents(path, strict=strict)
    return module.regular(path, strict=strict, private=private, maximum=maximum)


def config(module, paths, *, strict=True, applying=False):
    if not paths.config.exists():
        raise RetentionError('CONFIG_NOT_CONFIGURED')
    private_file(module, paths.config, strict=strict, maximum=4096, private=True)
    if strict:
        need(stat.S_IMODE(paths.config.parent.stat().st_mode) == 0o700, 'PRIVATE_FILE_REQUIRED')
    try:
        value = json.loads(paths.config.read_bytes())
        need(isinstance(value, dict) and set(value) == {'format', 'enabled', 'keepMonths', 'permanentDeletionAcknowledged', 'timezone', 'triggerDiskUsedPercent'}, 'CONFIG_INVALID')
        need(value['format'] == 1 and type(value['enabled']) is bool and type(value['keepMonths']) is int and
             value['keepMonths'] == 2 and value['timezone'] == 'Asia/Shanghai' and
             type(value['triggerDiskUsedPercent']) is int and value['triggerDiskUsedPercent'] == 80, 'CONFIG_INVALID')
        need(value['permanentDeletionAcknowledged'] is True, 'PERMANENT_DELETION_NOT_ACKNOWLEDGED')
        if applying:
            need(value['enabled'], 'CONFIG_DISABLED')
        return value
    except (ValueError, TypeError):
        raise RetentionError('CONFIG_INVALID') from None


@contextlib.contextmanager
def operation_lock(module, paths, *, strict=True):
    module.directory(paths.state, strict=strict, mode=0o750, gid=module.pwd.getpwnam('ai-kefu').pw_gid if strict else 0)
    protected_parents(paths.lock, strict=strict)
    flags = os.O_RDWR | getattr(os, 'O_NOFOLLOW', 0)
    try:
        fd = os.open(paths.lock, flags | os.O_CREAT | os.O_EXCL, 0o600)
    except FileExistsError:
        fd = os.open(paths.lock, flags)
    else:
        if strict:
            os.fchown(fd, 0, 0)
        if hasattr(os, 'fchmod'):
            os.fchmod(fd, 0o600)
    try:
        info, named = os.fstat(fd), paths.lock.lstat()
        need(stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and not stat.S_ISLNK(named.st_mode) and
             (info.st_ino, info.st_dev) == (named.st_ino, named.st_dev), 'PRIVATE_FILE_REQUIRED')
        if strict:
            need(info.st_uid == 0 and info.st_gid == 0 and stat.S_IMODE(info.st_mode) == 0o600, 'PRIVATE_FILE_REQUIRED')
        try:
            module.fcntl.flock(fd, module.fcntl.LOCK_EX | module.fcntl.LOCK_NB)
        except BlockingIOError:
            raise RetentionError('OPERATION_BUSY') from None
        named = paths.lock.lstat()
        need(not stat.S_ISLNK(named.st_mode), 'OPERATION_LOCK_CHANGED')
        need((info.st_ino, info.st_dev) == (named.st_ino, named.st_dev), 'OPERATION_LOCK_CHANGED')
        yield
    finally:
        os.close(fd)


def schedule(runner, clock=time.time):
    value = {'state': 'unknown', 'daily': '05:00', 'nextRunAt': None, 'checkedAt': stamp(clock)}
    try:
        raw = runner.run(['systemctl', 'show', TIMER, '--property=UnitFileState,ActiveState,TimersCalendar,NextElapseUSecRealtime'], 'SERVICE_STATE_UNSAFE')
        fields = dict(row.split('=', 1) for row in raw.splitlines() if '=' in row)
        enabled = fields.get('UnitFileState') == 'enabled' and fields.get('ActiveState') == 'active'
        calendar = re.search(r'OnCalendar=\*-\*-\* 05:00:00 Asia/Shanghai(?:\s|;|\})', fields.get('TimersCalendar', ''))
        value['state'] = 'enabled' if enabled and calendar else 'disabled' if fields.get('UnitFileState') in ('disabled', 'static', 'masked') else 'unknown'
        future = fields.get('NextElapseUSecRealtime', '').strip()
        match = re.fullmatch(r'(?:[A-Za-z]{3} )?(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d)(?:\.\d+)? UTC', future)
        if enabled and calendar and match:
            parsed = dt.datetime.fromisoformat(match[1]).replace(tzinfo=dt.timezone.utc)
            if parsed.timestamp() > clock():
                value['nextRunAt'] = parsed.isoformat(timespec='milliseconds').replace('+00:00', 'Z')
        elif enabled and calendar and re.fullmatch(r'\d{13,17}', future):
            parsed = dt.datetime.fromtimestamp(int(future) / 1000000, dt.timezone.utc)
            if parsed.timestamp() > clock():
                value['nextRunAt'] = parsed.isoformat(timespec='milliseconds').replace('+00:00', 'Z')
    except Exception:
        pass
    return value


def integer(value):
    return type(value) is int and 0 <= value <= 9007199254740991


def group_alive(group):
    try:
        os.killpg(group, 0)
        return True
    except ProcessLookupError:
        return False


def reap_group(group):
    # PR_SET_CHILD_SUBREAPER makes orphaned grandchildren waitable by this
    # worker. Reap only this command's process group, never unrelated children.
    while True:
        try:
            pid, _ = os.waitpid(-group, os.WNOHANG)
        except ChildProcessError:
            return
        if pid == 0:
            return


def end_group(child):
    group = child.pid
    for signum, grace in ((signal.SIGTERM, 0.5), (signal.SIGKILL, 2.0)):
        if group_alive(group):
            try:
                os.killpg(group, signum)
            except ProcessLookupError:
                pass
        deadline = time.monotonic() + grace
        while True:
            # Popen owns/reaps the immediate child. waitpid then collects any
            # adopted descendants, including when their original leader exited.
            child.poll()
            reap_group(group)
            if not group_alive(group):
                return
            if time.monotonic() >= deadline:
                break
            time.sleep(0.01)
    need(not group_alive(group), 'CLI_PROCESS_GROUP_STILL_ACTIVE')


def supervised_cli(args, *, timeout=60):
    need(sys.platform == 'linux' and timeout > 0, 'CLI_FAILED')
    libc = ctypes.CDLL(None, use_errno=True)
    need(libc.prctl(36, 1, 0, 0, 0) == 0, 'CLI_FAILED')  # PR_SET_CHILD_SUBREAPER
    environment = {'PATH': '/usr/sbin:/usr/bin:/sbin:/bin', 'LANG': 'C.UTF-8', 'LC_ALL': 'C', 'TZ': 'UTC'}
    child = subprocess.Popen(list(map(str, args)), stdin=subprocess.DEVNULL,
                             stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                             start_new_session=True, env=environment)
    try:
        output, _ = child.communicate(timeout=timeout)
        need(child.returncode == 0 and len(output) <= 131072, 'CLI_FAILED')
        # A successful leader must not leave a detached grandchild behind.
        # In particular, poll()!=None is NOT evidence the process group ended.
        if group_alive(child.pid):
            end_group(child)
            raise RetentionError('CLI_FAILED')
        return output.decode('utf-8').strip()
    except BaseException as error:
        # Always address the group even if runuser/the immediate parent already
        # exited. No SQLite check or business restart happens before this wait.
        end_group(child)
        child.wait(timeout=2)
        if isinstance(error, RetentionError):
            raise
        raise RetentionError('CLI_FAILED') from None
    finally:
        for stream in (child.stdout, child.stderr):
            if stream is not None:
                stream.close()


def stable_exec(value):
    """Project systemd's command property onto configured identity only.

    ExecStart/ExecStartPre also contain the last PID, start/stop timestamps and
    exit status. Those legitimately change when THIS worker stops a service;
    separate ColdSnapshot generation/status fields still fence the process.
    """
    need(isinstance(value, str) and len(value) <= 32768 and '\n' not in value and '\r' not in value, 'SERVICE_STATE_UNSAFE')
    if value == '':
        return ()
    records, position = [], 0
    for match in re.finditer(r'\{\s*([^{}]*)\s*\}', value):
        need(not value[position:match.start()].strip(), 'SERVICE_STATE_UNSAFE')
        fields = {}
        for part in match[1].split(';'):
            part = part.strip()
            if not part:
                continue
            name, separator, text = part.partition('=')
            need(separator and name.strip() not in fields, 'SERVICE_STATE_UNSAFE')
            fields[name.strip()] = text.strip()
        need(set(fields) <= {'path', 'argv[]', 'ignore_errors', 'start_time', 'stop_time', 'pid', 'code', 'status'} and
             {'path', 'argv[]', 'ignore_errors'} <= set(fields), 'SERVICE_STATE_UNSAFE')
        path, arguments, ignore = fields['path'], fields['argv[]'], fields['ignore_errors']
        need(path.startswith('/') and len(path) <= 4096 and not re.search(r'[\x00-\x20;{}]', path) and
             0 < len(arguments) <= 16384 and not re.search(r'[\x00-\x1f;{}]', arguments) and
             arguments.split(' ', 1)[0] == path and ignore in ('yes', 'no'), 'SERVICE_STATE_UNSAFE')
        for name in ('start_time', 'stop_time'):
            if name in fields:
                need(re.fullmatch(r'\[[^\[\]{};\x00-\x1f]{1,256}\]', fields[name]) is not None, 'SERVICE_STATE_UNSAFE')
        if 'pid' in fields:
            need(re.fullmatch(r'\d+', fields['pid']) is not None, 'SERVICE_STATE_UNSAFE')
        if 'code' in fields:
            need(re.fullmatch(r'\(null\)|[a-zA-Z_-]+', fields['code']) is not None, 'SERVICE_STATE_UNSAFE')
        if 'status' in fields:
            need(re.fullmatch(r'-?\d+(?:/[a-zA-Z0-9_+\-]+)?', fields['status']) is not None, 'SERVICE_STATE_UNSAFE')
        records.append((path, arguments, ignore))
        position = match.end()
    need(records and not value[position:].strip(), 'SERVICE_STATE_UNSAFE')
    return tuple(records)


class RetentionRunner:
    def __init__(self, shared):
        self.system = shared.Runner()

    def run(self, *args, **kwargs):
        # The existing systemctl adapter already supplies TZ=UTC. Only the CLI
        # (which can mutate data) gets the stronger descendant supervision.
        return self.system.run(*args, **kwargs)

    def unit(self, name):
        value = self.system.unit(name)
        for field in ('ExecStart', 'ExecStartPre'):
            value[field] = stable_exec(value.get(field, ''))
        return value

    def cli_run(self, args, *, timeout=60):
        return supervised_cli(args, timeout=timeout)

    def integrity_run(self, args, *, timeout=30):
        return supervised_cli(args, timeout=timeout)


def critical_sources(shared, release, *, strict=True):
    release = Path(release).resolve(strict=True)
    pending = [release / name for name in ('deploy/cloud/chat-retention.mjs', 'deploy/cloud/chat-retention-compact.mjs',
        'server/chat-retention.mjs')]
    found = set()
    imports = re.compile(r'''(?:\bfrom\s*|\bimport\s*(?:\(\s*)?)(['"])(\.[^'"\r\n]+)\1''')
    while pending:
        candidate = pending.pop()
        shared.no_links(candidate)
        path = candidate.resolve(strict=True)
        need(path.is_relative_to(release) and len(found) < 2000, 'RUNTIME_CHANGED')
        if path in found:
            continue
        private_file(shared, path, strict=strict, maximum=16 * 1024 * 1024)
        found.add(path)
        if path.suffix == '.mjs':
            for match in imports.finditer(path.read_text(encoding='utf-8')):
                pending.append(path.parent / match[2])
    return sorted(found)


def plan_projection(value):
    need(isinstance(value, dict) and value.get('format') == 1, 'CLI_RESULT_INVALID')
    timestamp(value.get('cutoffAt'))
    need(re.fullmatch(r'[a-f0-9]{64}', value.get('planHash', '')) is not None, 'CLI_RESULT_INVALID')
    candidates = value.get('candidates')
    need(isinstance(candidates, dict) and all(integer(candidates.get(key)) for key in ('messages', 'attachments', 'conversations')) and
         integer(value.get('protectedConversations')), 'CLI_RESULT_INVALID')
    return {'cutoffAt': value['cutoffAt'], 'planHash': value['planHash'],
            'candidates': {key: candidates[key] for key in ('messages', 'attachments', 'conversations')},
            'protectedConversations': value['protectedConversations']}


class Retention:
    def __init__(self, paths=None, runner=None, *, shared=None, strict=True, clock=time.time, port_check=None, process_check=None, capacity_reader=None):
        self.shared = shared or load_shared(strict=strict)
        self.paths, self.runner = paths or RetentionPaths(), runner or RetentionRunner(self.shared)
        self.strict, self.clock = strict, clock
        self.gid = self.shared.pwd.getpwnam('ai-kefu').pw_gid if strict else 0
        self.port_check, self.process_check = port_check or self.assert_ports_closed, process_check or self.assert_processes_stopped
        self.capacity_reader = capacity_reader or (lambda: self.shared.capacity(self.paths, clock=self.clock))
        self.restore_blocked = False

    def write(self, value):
        self.shared.atomic_json(self.paths.receipt, value, strict=self.strict, gid=self.gid)

    def fingerprint(self):
        need(not self.restore_blocked, 'DATABASE_INTEGRITY_FAILED')
        paths = self.paths
        self.shared.no_links(paths.data)
        need(paths.current.is_symlink(), 'RUNTIME_CHANGED')
        protected_parents(paths.current, strict=self.strict)
        if self.strict:
            need(paths.current.lstat().st_uid == 0, 'PRIVATE_FILE_REQUIRED')
        release = paths.current.resolve(strict=True)
        need(release.parent == paths.root / 'releases', 'RUNTIME_CHANGED')
        files = [release / 'package.json', release / 'MANIFEST.json', release / 'deploy/cloud/chat-retention-runner.py',
                 release / 'deploy/cloud/maintenance-runner.py', paths.config]
        files.extend(critical_sources(self.shared, release, strict=self.strict))
        for path in files:
            private_file(self.shared, path, strict=self.strict, maximum=16 * 1024 * 1024)
        private_file(self.shared, paths.node, strict=self.strict, maximum=256 * 1024 * 1024)
        for path in (paths.environment, paths.master):
            self.shared.instance_private(path, strict=self.strict, maximum=65536)
        text = paths.environment.read_text(encoding='utf-8')
        need(re.findall(r'(?m)^SUPPORT_DATA_DIR=(.*)$', text) == [str(paths.data)] and
             re.findall(r'(?m)^SUPPORT_MASTER_KEY_FILE=(.*)$', text) == [str(paths.master)], 'RUNTIME_CHANGED')
        return (str(release), *(self.shared.digest(path) for path in files + [paths.node, paths.environment, paths.master]))

    def assert_ports_closed(self):
        for port in (4317, 4318):
            try:
                with socket.create_connection(('127.0.0.1', port), timeout=1):
                    raise RetentionError('PORT_STILL_ACTIVE')
            except ConnectionRefusedError:
                pass
            except OSError:
                raise RetentionError('PORT_STILL_ACTIVE') from None

    def assert_processes_stopped(self):
        if not self.strict:
            return
        uid = self.shared.pwd.getpwnam('ai-kefu').pw_uid
        for path in Path('/proc').iterdir():
            if not path.name.isdigit():
                continue
            try:
                need(path.stat().st_uid != uid, 'SERVICE_PROCESS_STILL_ACTIVE')
            except FileNotFoundError:
                pass

    def cli(self, mode, now, budget, expected=None):
        self.port_check()
        self.process_check()
        path = self.paths.current.resolve(strict=True) / 'deploy/cloud/chat-retention.mjs'
        args = ['runuser', '-u', 'ai-kefu', '--', self.paths.node, path, '--data', self.paths.data,
                '--mode', mode, '--keep-months', '2', '--permanent-delete-ack', '--now', now]
        if expected:
            args.extend(['--expected-plan-hash', expected])
        try:
            need(callable(getattr(self.runner, 'cli_run', None)), 'CLI_FAILED')
            raw = self.runner.cli_run(args, timeout=max(1, budget))
        except Exception:
            raise RetentionError('CLI_FAILED') from None
        try:
            return json.loads(raw)
        except (ValueError, TypeError):
            raise RetentionError('CLI_RESULT_INVALID') from None

    def data_fence(self):
        self.shared.no_links(self.paths.data)
        info = self.paths.data.lstat()
        need(stat.S_ISDIR(info.st_mode), 'DATABASE_INTEGRITY_FAILED')
        rows = {}
        for path in self.paths.data.glob('*.sqlite'):
            item = path.lstat()
            need(stat.S_ISREG(item.st_mode) and item.st_nlink == 1 and not stat.S_ISLNK(item.st_mode), 'DATABASE_INTEGRITY_FAILED')
            rows[path.name] = {'inode': (item.st_ino, item.st_dev), 'uid': item.st_uid, 'gid': item.st_gid,
                               'mode': stat.S_IMODE(item.st_mode), 'sha256': self.shared.digest(path) if path.name != 'store.sqlite' else None}
        need('store.sqlite' in rows and len(rows) <= 100, 'DATABASE_INTEGRITY_FAILED')
        return {'directory': (info.st_ino, info.st_dev), 'files': rows}

    def verify_databases(self, before):
        after = self.data_fence()
        need(after['directory'] == before['directory'] and after['files'].keys() == before['files'].keys(), 'DATABASE_INTEGRITY_FAILED')
        for name, entry in after['files'].items():
            prior = before['files'][name]
            need(all(prior[key] == entry[key] for key in ('uid', 'gid', 'mode')), 'DATABASE_INTEGRITY_FAILED')
            if name != 'store.sqlite':
                need(prior == entry, 'DATABASE_INTEGRITY_FAILED')
        expected = self.shared.pwd.getpwnam('ai-kefu').pw_uid if self.strict else os.geteuid() if hasattr(os, 'geteuid') else -1
        interpreter = '/usr/bin/python3' if self.strict else sys.executable
        args = [interpreter, '-c', INTEGRITY_PROGRAM, str(expected), *(self.paths.data / name for name in sorted(after['files']))]
        if self.strict:
            args = ['runuser', '-u', 'ai-kefu', '--', *args]
        try:
            need(callable(getattr(self.runner, 'integrity_run', None)), 'DATABASE_INTEGRITY_FAILED')
            result = json.loads(self.runner.integrity_run(args, timeout=30))
            need(isinstance(result, dict) and result.get('format') == 1 and result.get('ok') is True and
                 result.get('databasesChecked') == len(after['files']), 'DATABASE_INTEGRITY_FAILED')
        except BaseException:
            raise RetentionError('DATABASE_INTEGRITY_FAILED') from None

    def offline(self, applying, now, budget):
        before = self.data_fence()
        try:
            return self.mutate(applying, now, budget)
        finally:
            try:
                # Even an escaped process group or an interrupted subprocess
                # must not keep writing after services resume. Fail closed if
                # a service-user process or either business port remains.
                self.port_check()
                self.process_check()
                self.verify_databases(before)
            except BaseException:
                # A damaged/relocated DB must never be restarted merely because
                # the maintenance subprocess exited. ColdSnapshot's final
                # fingerprint fence leaves both services off for review.
                self.restore_blocked = True
                raise

    def mutate(self, applying, now, budget):
        deadline = time.monotonic() + budget
        def remain():
            left = deadline - time.monotonic()
            need(left > 0, 'CLI_FAILED')
            return left
        value = plan_projection(self.cli('plan', now, remain()))
        if not applying:
            return {**value, 'state': 'preview'}
        applied = self.cli('apply', now, remain(), value['planHash'])
        need(isinstance(applied, dict) and applied.get('format') == 1 and applied.get('planHash') == value['planHash'], 'CLI_RESULT_INVALID')
        for key in ('deletedMessages', 'deletedAttachments', 'reclaimedBlobBytes', 'protectedConversations'):
            need(integer(applied.get(key)), 'CLI_RESULT_INVALID')
        need(applied['deletedMessages'] <= value['candidates']['messages'] and
             applied['deletedAttachments'] <= value['candidates']['attachments'], 'CLI_RESULT_INVALID')
        value.update({key: applied[key] for key in ('deletedMessages', 'deletedAttachments', 'reclaimedBlobBytes', 'protectedConversations')})
        value['state'] = 'complete'
        self.progress = value
        if value['deletedMessages'] or value['deletedAttachments']:
            try:
                compact = self.cli('compact', now, remain())
                need(isinstance(compact, dict) and compact.get('format') == 1 and compact.get('state') in ('complete', 'skipped'), 'CLI_RESULT_INVALID')
                value['compaction'] = {'state': compact['state']}
                for key in ('databaseBytesBefore', 'databaseBytesAfter'):
                    if integer(compact.get(key)):
                        value['compaction'][key] = compact[key]
                # Only finite, predeclared codes reach the UI; never copy CLI errors or paths.
                if compact.get('reason') in ('insufficient-space', 'no-deletions', 'busy', 'already-small', 'no-free-pages'):
                    value['compaction']['reason'] = compact['reason']
            except Exception:
                value['compaction'] = {'state': 'failed', 'reason': 'compaction-failed'}
        else:
            value['compaction'] = {'state': 'skipped', 'reason': 'no-deletions'}
        return value

    def run(self, *, applying=False):
        now = stamp(self.clock)
        value = {'format': 1, 'tool': TOOL, 'generatedAt': now, 'state': 'pending', 'enabled': False,
                 'keepMonths': 2, 'triggerDiskUsedPercent': 80, 'permanentDeletionAcknowledged': False,
                 'capacity': {'usedPercent': None, 'triggerPercent': 80, 'checkedAt': now},
                 'schedule': schedule(self.runner, self.clock)}
        self.progress = None
        try:
            policy = config(self.shared, self.paths, strict=self.strict, applying=applying)
            value.update(enabled=policy['enabled'], permanentDeletionAcknowledged=True)
            self.fingerprint()
            try:
                capacity = self.capacity_reader()
                need(isinstance(capacity, dict) and capacity.get('format') == 1 and capacity.get('state') == 'ok', 'CAPACITY_UNAVAILABLE')
                usage = capacity.get('usedPercent')
                need(type(usage) in (int, float) and math.isfinite(usage) and 0 <= usage <= 100, 'CAPACITY_UNAVAILABLE')
                checked = timestamp(capacity.get('generatedAt'))
                need(0 <= self.clock() - checked.timestamp() <= 60, 'CAPACITY_UNAVAILABLE')
                value['capacity'] = {'usedPercent': usage, 'triggerPercent': 80, 'checkedAt': capacity['generatedAt']}
            except BaseException:
                raise RetentionError('CAPACITY_UNAVAILABLE') from None
            if applying and usage < policy['triggerDiskUsedPercent']:
                value.update(state='skipped', reason='BELOW_THRESHOLD')
            else:
                # Activation always gets a read-only preview, even when disk
                # use is low. Only scheduled destructive runs need the >=80%
                # trigger, and the trigger is checked before stopping services.
                result = self.shared.ColdSnapshot(self.runner, runtime_fingerprint=self.fingerprint, timeout=120).run(
                    lambda budget: self.offline(applying, now, budget))
                value.update(result)
        except BaseException as error:
            code = error.code if getattr(error, 'code', None) in ERRORS else 'RETENTION_FAILED'
            if self.progress:
                value.update(self.progress)
            value.update(state='disabled' if code == 'CONFIG_DISABLED' else 'pending' if code == 'CONFIG_NOT_CONFIGURED' else 'blocked' if code == 'CAPACITY_UNAVAILABLE' else 'failed', errorCode=code)
        value['generatedAt'] = stamp(self.clock)
        value['schedule'] = schedule(self.runner, self.clock)
        self.write(value)
        return value


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--mode', choices=['plan', 'apply'], required=True)
    args = parser.parse_args()
    need(sys.platform == 'linux' and os.geteuid() == 0, 'PRIVATE_FILE_REQUIRED')
    protected_parents(Path(__file__).resolve())
    shared = load_shared()
    paths, worker = RetentionPaths(), Retention(shared=shared)
    with operation_lock(shared, paths):
        value = worker.run(applying=args.mode == 'apply')
    print(json.dumps(value, separators=(',', ':')))
    return 0 if value['state'] in ('preview', 'complete', 'skipped') else 2


if __name__ == '__main__':
    sys.dont_write_bytecode = True
    def interrupted(signum, frame):
        raise RetentionError('INTERRUPTED')
    signal.signal(signal.SIGTERM, interrupted)
    signal.signal(signal.SIGINT, interrupted)
    try:
        sys.exit(main())
    except Exception as error:
        code = getattr(error, 'code', None)
        print(json.dumps({'format': 1, 'tool': TOOL, 'state': 'failed', 'errorCode': code if code in ERRORS else 'RETENTION_FAILED'}))
        sys.exit(2)
