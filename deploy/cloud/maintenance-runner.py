#!/usr/bin/env python3
"""Root-only, opt-in maintenance. No account/cloud provisioning or live restore."""
import argparse
import configparser
import contextlib
import datetime as dt
import hashlib
import json
import math
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import signal
import sqlite3
import stat
import subprocess
import sys
import tarfile
import time
import uuid

try:
    import fcntl
    import pwd
except ImportError:
    fcntl = pwd = None

TOOL = 'ai-kefu-maintenance-v1'
MAIN, RECEIVER = 'ai-kefu.service', 'ai-kefu-receiver.service'
TIMER = 'ai-kefu-maintenance-backup.timer'
UUID = re.compile(r'[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}')
RESERVE = 5 * 1024 ** 3
ERRORS = frozenset({
    'CONFIG_NOT_CONFIGURED', 'CONFIG_DISABLED', 'CONFIG_INVALID', 'CONFIGURATION_CHANGED', 'PRIVATE_FILE_REQUIRED',
    'OFFSITE_NOT_CONFIGURED', 'RECOVERY_KEY_NOT_CONFIRMED', 'REMOTE_CONFIG_INVALID', 'DEPENDENCY_MISSING', 'KEY_CHECK_FAILED',
    'INSUFFICIENT_SPACE', 'STAGING_REVIEW_REQUIRED', 'OPERATION_BUSY', 'RUNTIME_CHANGED',
    'SERVICE_STATE_UNSAFE', 'SERVICE_STOP_FAILED', 'SERVICE_RESTORE_FAILED', 'SNAPSHOT_FAILED',
    'SNAPSHOT_INVALID', 'ENCRYPTION_FAILED', 'REMOTE_UPLOAD_FAILED', 'REMOTE_READBACK_FAILED',
    'REMOTE_HASH_MISMATCH', 'RESTORE_FAILED', 'RESTORE_INVALID', 'CREDENTIAL_CHECK_FAILED',
    'CACHE_INVALID', 'INTERRUPTED', 'CAPACITY_CHECK_FAILED', 'MAINTENANCE_FAILED',
})


class MaintenanceError(Exception):
    def __init__(self, code):
        self.code = code if code in ERRORS else 'MAINTENANCE_FAILED'
        super().__init__(self.code)


def require(value, code):
    if not value:
        raise MaintenanceError(code)


def iso(clock=time.time):
    return dt.datetime.fromtimestamp(clock(), dt.timezone.utc).isoformat(timespec='milliseconds').replace('+00:00', 'Z')


def digest(path):
    value = hashlib.sha256()
    with path.open('rb') as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b''):
            value.update(block)
    return value.hexdigest()


def no_links(path):
    path = Path(path)
    require(path.is_absolute(), 'PRIVATE_FILE_REQUIRED')
    for entry in [path, *path.parents]:
        require(not entry.is_symlink(), 'PRIVATE_FILE_REQUIRED')


def regular(path, *, private=False, strict=True, maximum=None, owners=(0,)):
    no_links(path)
    info = path.lstat()
    require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1, 'PRIVATE_FILE_REQUIRED')
    if strict:
        require(info.st_uid in owners and not info.st_mode & (0o077 if private else 0o022), 'PRIVATE_FILE_REQUIRED')
    if maximum is not None:
        require(0 < info.st_size <= maximum, 'PRIVATE_FILE_REQUIRED')
    return info


def instance_private(path, *, strict=True, maximum=65536):
    # Existing instance files are commonly owned by the ai-kefu service user;
    # the NEW maintenance config/AGE/transport files still require root ownership.
    owners = (0, pwd.getpwnam('ai-kefu').pw_uid) if strict else (0,)
    return regular(path, private=True, strict=strict, maximum=maximum, owners=owners)


def directory(path, *, strict=True, mode=0o700, gid=0):
    no_links(path)
    if not path.exists():
        path.mkdir(mode=mode)
        path.chmod(mode)
        if strict:
            os.chown(path, 0, gid)
    info = path.lstat()
    require(stat.S_ISDIR(info.st_mode), 'PRIVATE_FILE_REQUIRED')
    if strict:
        require(info.st_uid == 0 and not info.st_mode & 0o022, 'PRIVATE_FILE_REQUIRED')
        require(stat.S_IMODE(info.st_mode) == mode, 'PRIVATE_FILE_REQUIRED')


def atomic_json(path, value, *, gid=0, strict=True, mode=0o640):
    no_links(path)
    if path.exists():
        regular(path, strict=strict)
    temporary = path.with_name('.' + path.name + '-' + str(uuid.uuid4()))
    fd = os.open(temporary, os.O_CREAT | os.O_EXCL | os.O_WRONLY, mode)
    try:
        if hasattr(os, 'fchmod'):
            os.fchmod(fd, mode)
        else:
            temporary.chmod(mode)
        if strict:
            os.fchown(fd, 0, gid)
        with os.fdopen(fd, 'w', encoding='utf-8') as stream:
            json.dump(value, stream, ensure_ascii=False, separators=(',', ':'))
            stream.write('\n')
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, path)
    finally:
        if temporary.exists():
            temporary.unlink()


class Paths:
    def __init__(self, *, root=Path('/opt/ai-kefu'), data=Path('/var/lib/ai-kefu'),
                 state=Path('/var/lib/ai-kefu-maintenance'), backups=Path('/var/backups/ai-kefu-maintenance'),
                 config=Path('/etc/ai-kefu-maintenance/config.json'), master=Path('/etc/ai-kefu/master.key'),
                 node=Path('/opt/ai-kefu-runtime/node-v24.22.3-linux-x64/bin/node')):
        self.root, self.data, self.state, self.backups = root, data, state, backups
        self.config, self.master, self.node = config, master, node
        self.environment = master.parent / 'ai-kefu.env'
        self.staging, self.cache = backups / 'staging', backups / 'cache'
        self.current, self.lock = root / 'current', state / 'operation.lock'


class Runner:
    def run(self, args, code, *, timeout=60, env=None):
        clean_env = {'PATH': '/usr/sbin:/usr/bin:/sbin:/bin', 'LANG': 'C.UTF-8', 'LC_ALL': 'C', 'TZ': 'UTC'}
        if env:
            clean_env.update(env)
        child = subprocess.Popen(list(map(str, args)), stdin=subprocess.DEVNULL,
                                 stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                 env=clean_env, start_new_session=True)
        try:
            output, errors = child.communicate(timeout=timeout)
            require(child.returncode == 0 and len(output) <= 131072, code)
            return output.decode('utf-8').strip()
        except BaseException as error:
            if child.poll() is None:
                os.killpg(child.pid, signal.SIGKILL)
                child.communicate()
            if isinstance(error, MaintenanceError):
                raise
            raise MaintenanceError(code) from None

    def unit(self, name):
        fields = ('ActiveState,SubState,MainPID,InvocationID,ExecMainStartTimestampMonotonic,'
                  'ExecMainExitTimestampMonotonic,InactiveEnterTimestampMonotonic,ExecMainCode,'
                  'ExecMainStatus,ExecStart,ExecStartPre,User,Group,WorkingDirectory')
        raw = self.run(['systemctl', 'show', name, '--property=' + fields], 'SERVICE_STATE_UNSAFE')
        return dict(line.split('=', 1) for line in raw.splitlines() if '=' in line)

    def schedule(self, clock=time.time):
        try:
            raw = self.run(['systemctl', 'show', TIMER, '--property=UnitFileState,ActiveState,TimersCalendar,NextElapseUSecRealtime'], 'SERVICE_STATE_UNSAFE')
            values = dict(line.split('=', 1) for line in raw.splitlines() if '=' in line)
            enabled = values.get('UnitFileState') == 'enabled' and values.get('ActiveState') == 'active'
            state = 'enabled' if enabled else 'disabled' if values.get('UnitFileState') in ('disabled', 'static', 'masked') else 'unknown'
            calendar = values.get('TimersCalendar', '')
            daily = re.search(r'OnCalendar=\*-\*-\* 03:30:00 Asia/Shanghai(?:\s|;|\})', calendar) is not None
            raw_next = values.get('NextElapseUSecRealtime', '').strip()
            match = re.fullmatch(r'(?:[A-Za-z]{3} )?(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})(?:\.\d+)? UTC', raw_next)
            next_run = None
            if match:
                next_run = dt.datetime.fromisoformat(match[1]).replace(tzinfo=dt.timezone.utc).isoformat(timespec='milliseconds').replace('+00:00', 'Z')
            elif re.fullmatch(r'\d{13,17}', raw_next):
                next_run = dt.datetime.fromtimestamp(int(raw_next) / 1000000, dt.timezone.utc).isoformat(timespec='milliseconds').replace('+00:00', 'Z')
            return {'state': state, 'daily': enabled and daily, 'nextRunAt': next_run if enabled else None}
        except Exception:
            return {'state': 'unknown', 'daily': False, 'nextRunAt': None}


def previous_success(receipt):
    if not isinstance(receipt, dict):
        return None
    try:
        parts = [receipt[key] for key in ('lastBackup', 'restoreVerification', 'remote')]
        identifier = parts[0]['backupId']
        require(UUID.fullmatch(identifier) is not None and all(p['backupId'] == identifier for p in parts), 'CONFIG_INVALID')
        require(parts[0]['state'] == 'complete' and parts[1]['state'] == 'passed' and parts[2]['state'] == 'confirmed' and
                parts[2].get('offsiteConfirmed') is True and parts[1].get('credentialsDecrypted') is True, 'CONFIG_INVALID')
        return {'backupId': identifier, 'completedAt': parts[0]['completedAt'], 'checkedAt': parts[1]['checkedAt'],
                'uploadedAt': parts[2]['uploadedAt']}
    except (KeyError, TypeError, MaintenanceError):
        return None


def receipt(schedule, *, clock=time.time, previous=None, backup_id=None):
    value = {'format': 1, 'generatedAt': iso(clock), 'complete': False, 'schedule': schedule,
             'lastBackup': {'state': 'unknown', 'completedAt': None, 'backupId': backup_id},
             'restoreVerification': {'state': 'unknown', 'checkedAt': None, 'backupId': backup_id},
             'remote': {'state': 'unknown', 'offsiteConfirmed': False, 'uploadedAt': None, 'backupId': backup_id}}
    last = previous_success(previous)
    if last:
        value['previousSuccess'] = last
    elif isinstance(previous, dict) and isinstance(previous.get('previousSuccess'), dict):
        last = previous['previousSuccess']
        if isinstance(last.get('backupId'), str) and UUID.fullmatch(last['backupId']):
            value['previousSuccess'] = {k: last.get(k) for k in ('backupId', 'completedAt', 'checkedAt', 'uploadedAt')}
    return value


def configuration_fingerprint(paths, config):
    return hashlib.sha256(('|'.join(digest(path) for path in
        [paths.config, config['identityFile'], config['rcloneConfigFile']])).encode('ascii')).hexdigest()


def safe_prior_receipt(paths, *, strict=True):
    try:
        path = paths.state / 'backup.json'
        regular(path, strict=strict, maximum=16384)
        value = json.loads(path.read_bytes())
        require(value.get('format') == 1, 'CONFIG_INVALID')
        safe = {'format': 1, 'complete': value.get('complete') is True}
        specifications = {
            'lastBackup': ('complete', 'failed', 'unknown'),
            'restoreVerification': ('passed', 'failed', 'unknown'),
            'remote': ('confirmed', 'failed', 'not-configured', 'unknown'),
        }
        for name, states in specifications.items():
            original = value.get(name, {})
            part = {'state': original.get('state') if original.get('state') in states else 'unknown'}
            identifier = original.get('backupId')
            part['backupId'] = identifier if isinstance(identifier, str) and UUID.fullmatch(identifier) else None
            for key in ('completedAt', 'checkedAt', 'uploadedAt'):
                if key in original:
                    raw = original[key]
                    try:
                        stamp = dt.datetime.fromisoformat(raw.replace('Z', '+00:00'))
                        require(stamp.tzinfo is not None, 'CONFIG_INVALID')
                        part[key] = stamp.astimezone(dt.timezone.utc).isoformat(timespec='milliseconds').replace('+00:00', 'Z')
                    except (AttributeError, ValueError, MaintenanceError):
                        part[key] = None
            if name == 'remote':
                part['offsiteConfirmed'] = original.get('offsiteConfirmed') is True
            if name == 'restoreVerification':
                part['credentialsDecrypted'] = original.get('credentialsDecrypted') is True
            safe[name] = part
        fingerprint = value.get('configurationFingerprint', '')
        if isinstance(fingerprint, str) and re.fullmatch(r'[a-f0-9]{64}', fingerprint):
            safe['configurationFingerprint'] = fingerprint
        if value.get('errorCode') in ERRORS:
            safe['errorCode'] = value['errorCode']
        if value.get('phase') in ('snapshot', 'offsite-verification', 'complete', 'pending', 'failed', 'ready-not-backed-up'):
            safe['phase'] = value['phase']
        last = value.get('previousSuccess')
        if isinstance(last, dict) and isinstance(last.get('backupId'), str) and UUID.fullmatch(last['backupId']):
            candidate = {'backupId': last['backupId']}
            for key in ('completedAt', 'checkedAt', 'uploadedAt'):
                stamp = dt.datetime.fromisoformat(last[key].replace('Z', '+00:00'))
                require(stamp.tzinfo is not None, 'CONFIG_INVALID')
                candidate[key] = stamp.astimezone(dt.timezone.utc).isoformat(timespec='milliseconds').replace('+00:00', 'Z')
            safe['previousSuccess'] = candidate
        return safe
    except (OSError, ValueError, TypeError, KeyError, AttributeError, MaintenanceError):
        return None


def capacity(paths, *, statvfs=os.statvfs if hasattr(os, 'statvfs') else None, clock=time.time):
    try:
        stats = statvfs(paths.data)
        total, free, available = stats.f_blocks * stats.f_frsize, stats.f_bfree * stats.f_frsize, stats.f_bavail * stats.f_frsize
        require(total > 0 and 0 <= available <= free <= total, 'CAPACITY_CHECK_FAILED')
        used, usable = total - free, total - free + available
        percent = math.floor(used / usable * 10000 + 0.5) / 100 if usable else 100
        level = 'critical' if percent >= 90 else 'warning' if percent >= 80 else 'normal'
        inodes = None
        count, remaining = getattr(stats, 'f_files', 0), getattr(stats, 'f_ffree', 0)
        if isinstance(count, int) and count > 0:
            if isinstance(remaining, int) and 0 <= remaining <= count:
                inode_percent = math.floor((count - remaining) / count * 10000 + 0.5) / 100
                inode_level = 'critical' if inode_percent >= 90 else 'warning' if inode_percent >= 80 else 'normal'
                inodes = {'state': inode_level, 'total': count, 'free': remaining, 'usedPercent': inode_percent}
                if inode_level == 'critical' or inode_level == 'warning' and level != 'critical':
                    level = inode_level
            else:
                inodes = {'state': 'unknown', 'total': None, 'free': None, 'usedPercent': None}
                if level == 'normal':
                    level = 'unknown'
        return {'format': 1, 'generatedAt': iso(clock), 'state': 'ok',
                'level': level, 'totalBytes': total, 'freeBytes': free, 'availableBytes': available,
                'usedBytes': used, 'usedPercent': percent, 'inodes': inodes,
                'warningPercent': 80, 'criticalPercent': 90}
    except Exception:
        return {'format': 1, 'generatedAt': iso(clock), 'state': 'failed', 'level': 'unknown',
                'totalBytes': None, 'availableBytes': None, 'usedPercent': None,
                'warningPercent': 80, 'criticalPercent': 90, 'errorCode': 'CAPACITY_CHECK_FAILED'}


def load_config(paths, *, strict=True):
    if not paths.config.exists():
        raise MaintenanceError('CONFIG_NOT_CONFIGURED')
    directory(paths.config.parent, strict=strict)
    regular(paths.config, private=True, strict=strict, maximum=16384)
    try:
        value = json.loads(paths.config.read_bytes())
        require(isinstance(value, dict) and value.get('format') == 1 and type(value.get('enabled')) is bool, 'CONFIG_INVALID')
        require(value['enabled'], 'CONFIG_DISABLED')
        require(value.get('offsiteConfirmed') is True, 'OFFSITE_NOT_CONFIGURED')
        require(value.get('recoveryKeySavedElsewhere') is True, 'RECOVERY_KEY_NOT_CONFIRMED')
        require(re.fullmatch(r'[A-Za-z][A-Za-z0-9_-]{0,63}', value.get('remoteName', '')) is not None, 'REMOTE_CONFIG_INVALID')
        prefix = value.get('remoteDirectory', '')
        require(isinstance(prefix, str) and 0 < len(prefix) <= 512 and not prefix.startswith('/') and
                all(re.fullmatch(r'[A-Za-z0-9_.-]+', part) and part not in ('.', '..') for part in prefix.split('/')), 'REMOTE_CONFIG_INVALID')
        require(re.fullmatch(r'age1[0-9a-z]{40,4096}', value.get('ageRecipient', '')) is not None, 'CONFIG_INVALID')
        value['identityFile'] = Path(value.get('identityFile', '/etc/ai-kefu-maintenance/backup-age.key'))
        value['rcloneConfigFile'] = Path(value.get('rcloneConfigFile', '/etc/ai-kefu-maintenance/backup-rclone.conf'))
        # Config and transport secrets are administrator-owned files, never web inputs.
        for field in ('identityFile', 'rcloneConfigFile'):
            require(value[field].parent == paths.config.parent, 'CONFIG_INVALID')
            regular(value[field], private=True, strict=strict, maximum=65536)
        remote = configparser.ConfigParser(interpolation=None)
        remote.read(value['rcloneConfigFile'], encoding='utf-8')
        require(remote.sections() == [value['remoteName']] and not remote.defaults(), 'REMOTE_CONFIG_INVALID')
        section = remote[value['remoteName']]
        allowed = {'type', 'provider', 'access_key_id', 'secret_access_key', 'region', 'endpoint', 'acl', 'env_auth', 'no_check_bucket'}
        require(set(section) <= allowed and section.get('type') == 's3' and section.get('provider') == 'TencentCOS', 'REMOTE_CONFIG_INVALID')
        require(section.get('endpoint') == 'cos.ap-guangzhou.myqcloud.com' and section.get('region', '') in ('', 'ap-guangzhou') and
                section.get('acl', '') in ('', 'private') and section.get('env_auth', 'false').lower() == 'false' and
                section.get('no_check_bucket', 'true').lower() == 'true', 'REMOTE_CONFIG_INVALID')
        for field in ('access_key_id', 'secret_access_key'):
            credential = section.get(field, '')
            require(isinstance(credential, str) and 10 <= len(credential) <= 2048 and not re.search(r'\s', credential), 'REMOTE_CONFIG_INVALID')
        bucket = prefix.split('/', 1)[0]
        require(re.fullmatch(r'[a-z0-9][a-z0-9-]{0,48}-[0-9]{5,20}', bucket) is not None, 'REMOTE_CONFIG_INVALID')
        return value
    except MaintenanceError:
        raise
    except Exception:
        raise MaintenanceError('CONFIG_INVALID') from None


def safe_relative(name):
    require(isinstance(name, str) and 0 < len(name) <= 1024 and '\\' not in name and '\x00' not in name, 'SNAPSHOT_INVALID')
    value = PurePosixPath(name)
    require(not value.is_absolute() and all(part not in ('', '.', '..') for part in name.split('/')), 'SNAPSHOT_INVALID')
    return name


def file_inventory(root):
    result = {}
    def unreadable(error):
        raise MaintenanceError('SNAPSHOT_INVALID') from None
    for folder, dirs, names in os.walk(root, followlinks=False, onerror=unreadable):
        for name in dirs:
            require(not (Path(folder) / name).is_symlink(), 'SNAPSHOT_INVALID')
        for name in names:
            path = Path(folder) / name
            require(not path.is_symlink() and path.is_file() and path.stat().st_nlink == 1, 'SNAPSHOT_INVALID')
            result[path.relative_to(root).as_posix()] = path
    return result


def verify_snapshot(root):
    regular(root / 'manifest.json', maximum=16 * 1024 * 1024, strict=False)
    value = json.loads((root / 'manifest.json').read_bytes())
    require(value.get('format') == 1 and value.get('complete') is True and value.get('includesMasterKey') is False, 'SNAPSHOT_INVALID')
    rows = value.get('files')
    require(isinstance(rows, list) and 0 < len(rows) <= 100000, 'SNAPSHOT_INVALID')
    expected = {'manifest.json'}
    for row in rows:
        name = safe_relative(row.get('path'))
        require(name not in expected and not re.search(r'(^|/)(master\.key|bootstrap\.token|\.env(?:\..*)?)$', name), 'SNAPSHOT_INVALID')
        expected.add(name)
        path = root / name
        regular(path, strict=False)
        require(type(row.get('bytes')) is int and row['bytes'] >= 0 and path.stat().st_size == row['bytes'], 'SNAPSHOT_INVALID')
        require(re.fullmatch(r'[a-f0-9]{64}', row.get('sha256', '')) is not None and digest(path) == row['sha256'], 'SNAPSHOT_INVALID')
        if name.endswith(('.sqlite', '.db')):
            with contextlib.closing(sqlite3.connect(path.as_uri() + '?mode=ro&immutable=1', uri=True)) as database:
                require(database.execute('PRAGMA quick_check').fetchall() == [('ok',)], 'SNAPSHOT_INVALID')
    require(expected == set(file_inventory(root)), 'SNAPSHOT_INVALID')
    return value


def freeze_tree(root, *, strict=True):
    for path in [root, *root.rglob('*')]:
        require(not path.is_symlink(), 'SNAPSHOT_INVALID')
        if path.is_file():
            require(path.stat().st_nlink == 1, 'SNAPSHOT_INVALID')
        else:
            require(path.is_dir(), 'SNAPSHOT_INVALID')
        path.chmod(0o700 if path.is_dir() else 0o600)
        if strict:
            os.chown(path, 0, 0)


UNIT_GENERATION = ('MainPID', 'InvocationID', 'ExecMainStartTimestampMonotonic')
UNIT_CONFIG = ('ExecStart', 'ExecStartPre', 'User', 'Group', 'WorkingDirectory')
STOPPED_FENCE = UNIT_CONFIG + ('ActiveState', 'SubState', 'MainPID', 'ExecMainStartTimestampMonotonic',
                             'ExecMainExitTimestampMonotonic', 'InactiveEnterTimestampMonotonic')


def equal_fields(before, after, fields):
    return all(before.get(key) == after.get(key) for key in fields)


class ColdSnapshot:
    def __init__(self, runner, *, runtime_fingerprint, clock=time.monotonic, timeout=120):
        self.runner, self.fingerprint, self.clock, self.timeout = runner, runtime_fingerprint, clock, timeout

    def run(self, snapshot):
        baseline = self.fingerprint()
        original = {name: self.runner.unit(name) for name in (MAIN, RECEIVER)}
        for unit in original.values():
            require(unit.get('ActiveState') in ('active', 'inactive'), 'SERVICE_STATE_UNSAFE')
            if unit['ActiveState'] == 'active':
                require(unit.get('SubState') == 'running' and int(unit.get('MainPID', '0')) > 1, 'SERVICE_STATE_UNSAFE')
        stopped, attempted, failure, result = {}, {}, None, None
        deadline = self.clock() + self.timeout
        try:
            for name in (MAIN, RECEIVER):
                require(self.fingerprint() == baseline, 'RUNTIME_CHANGED')
                current = self.runner.unit(name)
                require(equal_fields(original[name], current, UNIT_GENERATION + UNIT_CONFIG + ('ActiveState', 'SubState')), 'SERVICE_STATE_UNSAFE')
                if current['ActiveState'] == 'inactive':
                    continue
                attempted[name] = current
                try:
                    self.runner.run(['systemctl', 'stop', name], 'SERVICE_STOP_FAILED', timeout=max(1, min(90, deadline - self.clock())))
                finally:
                    unit = self.runner.unit(name)
                    if unit.get('ActiveState') == 'inactive' and unit.get('MainPID') == '0' and equal_fields(current, unit, UNIT_CONFIG + ('ExecMainStartTimestampMonotonic',)):
                        stopped[name] = unit
                require(name in stopped and unit.get('ExecMainStatus') == '0', 'SERVICE_STOP_FAILED')
            require(self.clock() < deadline and self.fingerprint() == baseline, 'RUNTIME_CHANGED')
            for name in (MAIN, RECEIVER):
                require(self.runner.unit(name).get('ActiveState') == 'inactive', 'SERVICE_STATE_UNSAFE')
            result = snapshot(max(1, deadline - self.clock()))
        except BaseException as error:
            failure = error
        finally:
            restore_failed = False
            for name in (RECEIVER, MAIN):
                if name in attempted and name not in stopped:
                    # A transient inspection/stop error must not silently omit a
                    # service this run attempted to stop from recovery handling.
                    try:
                        current = self.runner.unit(name)
                        if current.get('ActiveState') == 'active' and equal_fields(attempted[name], current, UNIT_GENERATION + UNIT_CONFIG):
                            continue
                        require(current.get('ActiveState') == 'inactive' and current.get('MainPID') == '0' and
                                equal_fields(attempted[name], current, UNIT_CONFIG + ('ExecMainStartTimestampMonotonic',)), 'SERVICE_STATE_UNSAFE')
                        stopped[name] = current
                    except BaseException:
                        restore_failed = True
                if name not in stopped:
                    continue
                try:
                    require(self.fingerprint() == baseline, 'RUNTIME_CHANGED')
                    require(equal_fields(stopped[name], self.runner.unit(name), STOPPED_FENCE), 'SERVICE_STATE_UNSAFE')
                    self.runner.run(['systemctl', 'start', name], 'SERVICE_RESTORE_FAILED', timeout=60)
                    after = self.runner.unit(name)
                    require(after.get('ActiveState') == 'active' and after.get('SubState') == 'running' and
                            int(after.get('MainPID', '0')) > 1 and equal_fields(original[name], after, UNIT_CONFIG), 'SERVICE_RESTORE_FAILED')
                except BaseException:
                    restore_failed = True
            if restore_failed:
                raise MaintenanceError('SERVICE_RESTORE_FAILED') from None
        if failure:
            raise failure
        return result


def cache_pair(cache, identifier):
    require(UUID.fullmatch(identifier) is not None, 'CACHE_INVALID')
    return cache / (identifier + '.tar.gz.age'), cache / (identifier + '.json')


def rotate_cache(cache, *, keep=2, strict=True):
    no_links(cache)
    confirmed = []
    for metadata in cache.glob('*.json'):
        identifier = metadata.stem
        if UUID.fullmatch(identifier) is None:
            continue
        try:
            archive, expected_metadata = cache_pair(cache, identifier)
            regular(metadata, private=True, strict=strict, maximum=4096)
            regular(archive, private=True, strict=strict)
            record = json.loads(metadata.read_bytes())
            require(record.get('tool') == TOOL and record.get('format') == 1 and record.get('backupId') == identifier and
                    record.get('remoteVerified') is True and record.get('restoreVerified') is True and
                    type(record.get('bytes')) is int and archive.stat().st_size == record['bytes'] and
                    digest(archive) == record.get('sha256'), 'CACHE_INVALID')
            stamp = dt.datetime.fromisoformat(record['createdAt'].replace('Z', '+00:00'))
            confirmed.append((stamp, archive, expected_metadata))
        except (MaintenanceError, OSError, ValueError, KeyError, TypeError):
            # Unknown/invalid files are never candidates for deletion.
            continue
    for _, archive, metadata in sorted(confirmed, reverse=True)[keep:]:
        require(archive.parent == cache and metadata.parent == cache and archive.resolve().parent == cache.resolve(), 'CACHE_INVALID')
        archive.unlink()
        metadata.unlink()
    return min(len(confirmed), keep)


def remove_owned_job(staging, job, *, strict=True):
    no_links(staging)
    require(job.parent == staging and job.resolve().parent == staging.resolve() and
            job.name.startswith('job-') and UUID.fullmatch(job.name[4:]) is not None, 'STAGING_REVIEW_REQUIRED')
    marker = job / 'maintenance-job.json'
    regular(marker, private=True, maximum=4096, strict=strict)
    record = json.loads(marker.read_bytes())
    require(record.get('format') == 1 and record.get('tool') == TOOL and record.get('backupId') == job.name[4:] and record.get('complete') is True,
            'STAGING_REVIEW_REQUIRED')
    file_inventory(job)
    shutil.rmtree(job)


def extract_verified(archive, target, expected):
    target.mkdir(mode=0o700)
    seen = set()
    with tarfile.open(archive, 'r:gz') as source:
        for row in source:
            name = safe_relative(row.name)
            if row.isdir():
                require(any(entry.startswith(name + '/') for entry in expected), 'RESTORE_INVALID')
                continue
            require(row.isfile() and not row.issym() and not row.islnk() and name in expected and name not in seen,
                    'RESTORE_INVALID')
            size, checksum = expected[name]
            require(row.size == size, 'RESTORE_INVALID')
            destination = target / name
            destination.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
            with destination.open('xb') as output:
                os.chmod(destination, 0o600)
                stream = source.extractfile(row)
                shutil.copyfileobj(stream, output, length=1024 * 1024)
            require(digest(destination) == checksum, 'RESTORE_INVALID')
            seen.add(name)
    require(seen == set(expected), 'RESTORE_INVALID')


class Maintenance:
    def __init__(self, paths=None, runner=None, *, strict=True, clock=time.time, disk_usage=shutil.disk_usage):
        self.paths, self.runner = paths or Paths(), runner or Runner()
        self.strict, self.clock, self.disk_usage = strict, clock, disk_usage
        self.gid = pwd.getpwnam('ai-kefu').pw_gid if strict else os.getgid() if hasattr(os, 'getgid') else 0

    def write(self, value):
        directory(self.paths.state, strict=self.strict, mode=0o750, gid=self.gid)
        value['generatedAt'] = iso(self.clock)
        atomic_json(self.paths.state / 'backup.json', value, gid=self.gid, strict=self.strict)

    def probe(self):
        """Lightweight actual timer/config probe; never inventories data or stops services."""
        previous = safe_prior_receipt(self.paths, strict=self.strict)
        value = receipt(self.runner.schedule(self.clock), clock=self.clock, previous=previous)
        if previous:
            for key in ('lastBackup', 'restoreVerification', 'remote'):
                value[key].update(previous.get(key, {}))
        try:
            config = load_config(self.paths, strict=self.strict)
            fingerprint = configuration_fingerprint(self.paths, config)
            value['configurationFingerprint'] = fingerprint
            value['configurationReady'] = True
            if previous and previous.get('configurationFingerprint') == fingerprint:
                value['complete'] = previous.get('complete') is True and previous_success(previous) is not None
                value['phase'] = previous.get('phase', 'ready-not-backed-up')
                if previous.get('errorCode'):
                    value['errorCode'] = previous['errorCode']
                    value['complete'] = False
            else:
                value['phase'] = 'pending' if previous else 'ready-not-backed-up'
                if previous:
                    value['errorCode'] = 'CONFIGURATION_CHANGED'
                value['remote'] = {'state': 'unknown', 'offsiteConfirmed': False, 'uploadedAt': None, 'backupId': None}
        except MaintenanceError as error:
            value.update(complete=False, phase='pending', configurationReady=False, errorCode=error.code)
            value['remote'] = {'state': 'not-configured', 'offsiteConfirmed': False, 'uploadedAt': None, 'backupId': None}
        return value

    def runtime(self):
        path = self.paths.current
        require(path.is_symlink(), 'RUNTIME_CHANGED')
        release = path.resolve(strict=True)
        require(release.parent == self.paths.root / 'releases', 'RUNTIME_CHANGED')
        regular(release / 'package.json', strict=self.strict, maximum=65536)
        environment = self.paths.environment
        instance_private(environment, strict=self.strict, maximum=65536)
        instance_private(self.paths.master, strict=self.strict, maximum=128)
        text = environment.read_text(encoding='utf-8')
        require(re.findall(r'(?m)^SUPPORT_DATA_DIR=(.*)$', text) == [str(self.paths.data)] and
                re.findall(r'(?m)^SUPPORT_MASTER_KEY_FILE=(.*)$', text) == [str(self.paths.master)], 'RUNTIME_CHANGED')
        no_links(self.paths.data)
        result = (str(release), digest(release / 'package.json'), digest(environment), digest(self.paths.master), digest(self.paths.config))
        if getattr(self, 'active_config', None):
            result += (configuration_fingerprint(self.paths, self.active_config),)
        return result

    def preflight(self):
        config = load_config(self.paths, strict=self.strict)
        self.active_config = config
        for executable in (self.paths.node, Path('/usr/bin/age'), Path('/usr/bin/age-keygen'), Path('/usr/bin/rclone')):
            try:
                regular(executable, strict=self.strict)
            except (OSError, MaintenanceError):
                raise MaintenanceError('DEPENDENCY_MISSING') from None
        instance_private(self.paths.master, strict=self.strict, maximum=128)
        self.runtime()
        recipients = self.runner.run(['/usr/bin/age-keygen', '-y', config['identityFile']], 'KEY_CHECK_FAILED', timeout=15).splitlines()
        require(config['ageRecipient'] in recipients, 'KEY_CHECK_FAILED')
        # No live DB reads and no file contents enter the capacity estimate.
        total = sum(path.stat().st_size for path in file_inventory(self.paths.data).values())
        directory(self.paths.backups, strict=self.strict, mode=0o710, gid=self.gid)
        # Snapshot + tar + ciphertext + readback + restored tar + extracted data
        # + final encrypted cache can coexist. Keep the 5GiB reserve untouched.
        require(self.disk_usage(self.paths.backups).free >= 7 * total + max(64 * 1024 ** 2, total // 20) + RESERVE, 'INSUFFICIENT_SPACE')
        directory(self.paths.staging, strict=self.strict, mode=0o710, gid=self.gid)
        directory(self.paths.cache, strict=self.strict)
        require(not any(self.paths.staging.iterdir()), 'STAGING_REVIEW_REQUIRED')
        return config

    def snapshot(self, job, budget):
        account = pwd.getpwnam('ai-kefu') if self.strict else None
        snapshots = job / 'snapshots'
        snapshots.mkdir(mode=0o700)
        if self.strict:
            os.chown(job, account.pw_uid, account.pw_gid)
            os.chown(snapshots, account.pw_uid, account.pw_gid)
        release = self.paths.current.resolve(strict=True)
        args = ['runuser', '-u', 'ai-kefu', '--', self.paths.node, release / 'deploy/cloud/backup.mjs',
                '--data', self.paths.data, '--backup-directory', snapshots]
        result = json.loads(self.runner.run(args, 'SNAPSHOT_FAILED', timeout=budget))
        target = Path(result.get('target', ''))
        require(result.get('complete') is True and target.parent == snapshots and target.resolve().parent == snapshots.resolve(), 'SNAPSHOT_INVALID')
        freeze_tree(job, strict=self.strict)
        return target

    def transfer(self, job, snapshot, config, identifier):
        recovery = job / 'recovery'
        recovery.mkdir(mode=0o700)
        # The master is copied only into this private job and only leaves it inside age encryption.
        instance_private(self.paths.master, strict=self.strict, maximum=128)
        shutil.copyfile(self.paths.master, recovery / 'master.key')
        (recovery / 'master.key').chmod(0o600)
        metadata = {'format': 1, 'tool': TOOL, 'backupId': identifier, 'createdAt': iso(self.clock),
                    'scope': 'data-and-master-key', 'includesEnvironment': False, 'includesBootstrap': False}
        (recovery / 'manifest.json').write_text(json.dumps(metadata), encoding='utf-8')
        (recovery / 'manifest.json').chmod(0o600)
        expected = {'data/' + name: (path.stat().st_size, digest(path)) for name, path in file_inventory(snapshot).items()}
        expected.update({'recovery/' + name: (path.stat().st_size, digest(path)) for name, path in file_inventory(recovery).items()})
        required_payload = sum(size for size, _ in expected.values())
        require(self.disk_usage(self.paths.backups).free >= 6 * required_payload + max(64 * 1024 ** 2, required_payload // 20) + RESERVE, 'INSUFFICIENT_SPACE')
        archive, encrypted = job / 'archive.tar.gz', job / 'archive.tar.gz.age'
        with tarfile.open(archive, 'w:gz', compresslevel=1) as tar:
            for name in expected:
                origin = snapshot / name[5:] if name.startswith('data/') else recovery / name[len('recovery/'):]
                row = tar.gettarinfo(str(origin), arcname=name)
                row.uid = row.gid = 0
                row.uname = row.gname = ''
                row.mode = 0o600
                with origin.open('rb') as stream:
                    tar.addfile(row, stream)
        archive.chmod(0o600)
        self.runner.run(['/usr/bin/age', '-r', config['ageRecipient'], '-o', encrypted, archive], 'ENCRYPTION_FAILED', timeout=600)
        encrypted.chmod(0o600)
        checksum, size = digest(encrypted), encrypted.stat().st_size
        remote = config['remoteName'] + ':' + config['remoteDirectory'] + '/' + identifier + '.tar.gz.age'
        common = ['--config', config['rcloneConfigFile'], '--s3-provider', 'TencentCOS',
                  '--s3-endpoint', 'cos.ap-guangzhou.myqcloud.com', '--s3-acl', 'private', '--s3-no-check-bucket',
                  '--immutable', '--retries', '1', '--low-level-retries', '1',
                  '--contimeout', '15s', '--timeout', '60s', '--max-duration', '10m', '--stats', '0', '--log-level', 'ERROR']
        self.runner.run(['/usr/bin/rclone', 'copyto', encrypted, remote, *common], 'REMOTE_UPLOAD_FAILED', timeout=660)
        downloaded = job / 'readback.tar.gz.age'
        self.runner.run(['/usr/bin/rclone', 'copyto', remote, downloaded, *common], 'REMOTE_READBACK_FAILED', timeout=660)
        require(downloaded.stat().st_size == size and digest(downloaded) == checksum, 'REMOTE_HASH_MISMATCH')
        restored_archive = job / 'restored.tar.gz'
        self.runner.run(['/usr/bin/age', '--decrypt', '-i', config['identityFile'], '-o', restored_archive, downloaded], 'RESTORE_FAILED', timeout=600)
        restored_archive.chmod(0o600)
        restored = job / 'restore-validation'
        extract_verified(restored_archive, restored, expected)
        verify_snapshot(restored / 'data')
        release = self.paths.current.resolve(strict=True)
        verified = json.loads(self.runner.run([self.paths.node, release / 'deploy/cloud/maintenance-restore-check.mjs', restored], 'CREDENTIAL_CHECK_FAILED', timeout=60))
        require(verified.get('ok') is True and verified.get('credentialsDecrypted') is True, 'CREDENTIAL_CHECK_FAILED')
        target, sidecar = cache_pair(self.paths.cache, identifier)
        require(not target.exists() and not sidecar.exists(), 'CACHE_INVALID')
        require(self.disk_usage(self.paths.backups).free >= size + RESERVE, 'INSUFFICIENT_SPACE')
        shutil.copyfile(encrypted, target)
        target.chmod(0o600)
        atomic_json(sidecar, {'format': 1, 'tool': TOOL, 'backupId': identifier, 'createdAt': iso(self.clock),
                             'remoteVerified': True, 'restoreVerified': True, 'bytes': size, 'sha256': checksum}, strict=self.strict)
        sidecar.chmod(0o600)
        rotate_cache(self.paths.cache, strict=self.strict)
        return {'encryptedBytes': size, 'filesVerified': len(expected), 'encryptedStoresChecked': verified.get('encryptedStoresChecked', 0)}

    def backup(self):
        previous = safe_prior_receipt(self.paths, strict=self.strict)
        value = receipt(self.runner.schedule(self.clock), clock=self.clock, previous=previous)
        job = None
        try:
            config = self.preflight()
            fingerprint = configuration_fingerprint(self.paths, config)
            identifier = str(uuid.uuid4())
            value = receipt(value['schedule'], clock=self.clock, previous=previous, backup_id=identifier)
            value['configurationFingerprint'] = fingerprint
            value['phase'] = 'snapshot'
            self.write(value)
            job = self.paths.staging / ('job-' + identifier)
            job.mkdir(mode=0o700)
            atomic_json(job / 'maintenance-job.json', {'format': 1, 'tool': TOOL, 'backupId': identifier, 'complete': False}, strict=self.strict, mode=0o600)
            snapshot = ColdSnapshot(self.runner, runtime_fingerprint=self.runtime).run(lambda budget: self.snapshot(job, budget))
            # All stopped services have already been resumed before any network or age work.
            verify_snapshot(snapshot)
            value['phase'] = 'offsite-verification'
            self.write(value)
            extra = self.transfer(job, snapshot, config, identifier)
            require(configuration_fingerprint(self.paths, config) == fingerprint, 'CONFIGURATION_CHANGED')
            completed = iso(self.clock)
            value.update(complete=True, phase='complete', restoreScope='data-and-master-key', **extra)
            value['lastBackup'] = {'state': 'complete', 'completedAt': completed, 'backupId': identifier}
            value['restoreVerification'] = {'state': 'passed', 'checkedAt': completed, 'backupId': identifier, 'credentialsDecrypted': True}
            value['remote'] = {'state': 'confirmed', 'offsiteConfirmed': True, 'uploadedAt': completed, 'backupId': identifier}
            atomic_json(job / 'maintenance-job.json', {'format': 1, 'tool': TOOL, 'backupId': identifier, 'complete': True}, strict=self.strict, mode=0o600)
            remove_owned_job(self.paths.staging, job, strict=self.strict)
        except BaseException as error:
            code = error.code if isinstance(error, MaintenanceError) else 'MAINTENANCE_FAILED'
            value.update(complete=False, errorCode=code, phase='pending' if code in {
                'CONFIG_NOT_CONFIGURED', 'CONFIG_DISABLED', 'OFFSITE_NOT_CONFIGURED', 'RECOVERY_KEY_NOT_CONFIRMED', 'DEPENDENCY_MISSING'} else 'failed')
            if code in ('CONFIG_NOT_CONFIGURED', 'CONFIG_DISABLED', 'OFFSITE_NOT_CONFIGURED', 'RECOVERY_KEY_NOT_CONFIRMED'):
                value['remote']['state'] = 'not-configured'
            elif job is not None:
                value['lastBackup']['state'] = 'failed'
                value['restoreVerification']['state'] = 'failed'
                value['remote']['state'] = 'failed'
            if job is not None and job.exists():
                try:
                    freeze_tree(job, strict=self.strict)
                except Exception:
                    pass
                value['stagingReviewRequired'] = True
        self.write(value)
        return value


@contextlib.contextmanager
def operation_lock(paths):
    no_links(paths.lock)
    if paths.lock.exists():
        regular(paths.lock, private=True)
    fd = os.open(paths.lock, os.O_CREAT | os.O_RDWR | getattr(os, 'O_NOFOLLOW', 0), 0o600)
    try:
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise MaintenanceError('OPERATION_BUSY') from None
        yield
    finally:
        os.close(fd)


def refresh_probe_with_lock(maintenance, lock_factory=operation_lock):
    try:
        with lock_factory(maintenance.paths):
            maintenance.write(maintenance.probe())
        return {'updated': True}
    except MaintenanceError as error:
        # Never overwrite the in-flight owner's receipt with a busy marker.
        return {'updated': False, 'errorCode': error.code}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--mode', required=True, choices=['capacity', 'check', 'backup'])
    args = parser.parse_args()
    require(sys.platform == 'linux' and fcntl is not None and pwd is not None and os.geteuid() == 0, 'PRIVATE_FILE_REQUIRED')
    paths, runner = Paths(), Runner()
    maintenance = Maintenance(paths, runner)
    directory(paths.state, mode=0o750, gid=maintenance.gid)
    if args.mode == 'capacity':
        value = capacity(paths)
        atomic_json(paths.state / 'capacity.json', value, gid=maintenance.gid)
        probe = refresh_probe_with_lock(maintenance)
        if not probe['updated']:
            value['backupProbeSkipped'] = True
            value['backupProbeErrorCode'] = probe['errorCode']
    else:
        try:
            with operation_lock(paths):
                if args.mode == 'check':
                    maintenance.preflight()
                    value = maintenance.probe()
                    value['configurationReady'] = True
                    maintenance.write(value)
                else:
                    value = maintenance.backup()
        except MaintenanceError as error:
            value = receipt(runner.schedule())
            value.update(errorCode=error.code, phase='pending', configurationReady=False)
            value['remote']['state'] = 'not-configured' if error.code in ('CONFIG_NOT_CONFIGURED', 'CONFIG_DISABLED', 'OFFSITE_NOT_CONFIGURED') else 'unknown'
            if error.code != 'OPERATION_BUSY':
                maintenance.write(value)
    # Receipts only: no paths, credentials, provider output or customer file names.
    print(json.dumps(value, separators=(',', ':')))
    return 0 if args.mode == 'capacity' and value.get('state') == 'ok' or value.get('complete') or value.get('configurationReady') else 2


if __name__ == '__main__':
    def interrupted(signum, frame):
        raise MaintenanceError('INTERRUPTED')
    signal.signal(signal.SIGTERM, interrupted)
    signal.signal(signal.SIGINT, interrupted)
    try:
        sys.exit(main())
    except MaintenanceError as error:
        print(json.dumps({'format': 1, 'complete': False, 'errorCode': error.code}))
        sys.exit(2)
    except Exception:
        print(json.dumps({'format': 1, 'complete': False, 'errorCode': 'MAINTENANCE_FAILED'}))
        sys.exit(2)
