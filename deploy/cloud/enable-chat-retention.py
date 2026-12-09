#!/usr/bin/env python3
"""Install the owner-authorized retention schedule after a successful dry-run.

Never executes apply/compact during activation. No cloud provisioning or fees.
"""
import argparse
import hashlib
import importlib.util
import json
import os
from pathlib import Path, PurePosixPath
import re
import signal
import stat
import sys

ROOT = Path('/opt/ai-kefu')
CURRENT = ROOT / 'current'
CONFIG = Path('/etc/ai-kefu-retention/config.json')
UNITS = Path('/etc/systemd/system')
TIMER = 'ai-kefu-chat-retention.timer'
UNIT_FILES = {'ai-kefu-chat-retention.service': 'deploy/cloud/chat-retention.service',
              TIMER: 'deploy/cloud/chat-retention.timer'}
POLICY = {'format': 1, 'enabled': False, 'keepMonths': 2,
          'permanentDeletionAcknowledged': True, 'timezone': 'Asia/Shanghai', 'triggerDiskUsedPercent': 80}


def need(value, code):
    if not value:
        raise RuntimeError(code)


def protected_file(path, *, maximum=16 * 1024 * 1024):
    for parent in path.parents:
        info = parent.lstat()
        need(stat.S_ISDIR(info.st_mode) and not stat.S_ISLNK(info.st_mode) and info.st_uid == 0 and not info.st_mode & 0o022, 'UNSAFE_PARENT')
    info = path.lstat()
    need(stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and info.st_uid == 0 and not info.st_mode & 0o022 and
         0 <= info.st_size <= maximum, 'UNSAFE_PROGRAM_FILE')
    return info


def release_files(root=ROOT, current=CURRENT, *, validate=protected_file):
    for parent in current.parents:
        info = parent.lstat()
        need(stat.S_ISDIR(info.st_mode) and not stat.S_ISLNK(info.st_mode) and info.st_uid == 0 and not info.st_mode & 0o022, 'UNSAFE_PARENT')
    need(current.is_symlink() and current.lstat().st_uid == 0, 'REVIEWED_RELEASE_REQUIRED')
    release = current.resolve(strict=True)
    need(release.parent == root / 'releases', 'REVIEWED_RELEASE_REQUIRED')
    validate(release / 'MANIFEST.json')
    manifest = json.loads((release / 'MANIFEST.json').read_bytes())
    need(manifest.get('customerDataIncluded') is False and manifest.get('credentialsIncluded') is False and
         isinstance(manifest.get('files'), list) and 0 < len(manifest['files']) <= 10000, 'MANIFEST_INVALID')
    seen = set()
    for row in manifest['files']:
        name = row.get('path')
        need(isinstance(name, str) and name and '\\' not in name and ':' not in name and
             not PurePosixPath(name).is_absolute() and all(part not in ('', '.', '..') for part in name.split('/')) and
             name not in seen, 'MANIFEST_INVALID')
        seen.add(name)
        path = release / name
        info = validate(path)
        need(type(row.get('bytes')) is int and info.st_size == row['bytes'] and
             hashlib.sha256(path.read_bytes()).hexdigest() == row.get('sha256'), 'PROGRAM_HASH_MISMATCH')
    required = set(UNIT_FILES.values()) | {'deploy/cloud/chat-retention-runner.py', 'deploy/cloud/maintenance-runner.py',
        'deploy/cloud/chat-retention.mjs', 'server/chat-retention.mjs', 'deploy/cloud/enable-chat-retention.py'}
    need(required <= seen, 'REQUIRED_PROGRAM_MISSING')
    package = json.loads((release / 'package.json').read_bytes())
    need(re.fullmatch(r'0\.3\.\d+', manifest.get('version', '')) is not None and package.get('version') == manifest['version'], 'VERSION_MISMATCH')
    return release, manifest['version']


def load_worker(release):
    path = release / 'deploy/cloud/chat-retention-runner.py'
    protected_file(path)
    spec = importlib.util.spec_from_file_location('ai_kefu_chat_retention', path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def old_file(path, *, private=False, shared=None):
    if not path.exists() and not path.is_symlink():
        return None
    info = protected_file(path)
    if private:
        need(stat.S_IMODE(info.st_mode) == 0o600, 'PRIVATE_CONFIG_REQUIRED')
    return path.read_bytes()


def write_file(path, data, *, private=False):
    # Only fixed unit/config paths supplied by this program reach here.
    import uuid
    for parent in path.parents:
        info = parent.lstat()
        need(stat.S_ISDIR(info.st_mode) and not stat.S_ISLNK(info.st_mode) and info.st_uid == 0 and not info.st_mode & 0o022, 'UNSAFE_PARENT')
    if path.exists() or path.is_symlink():
        protected_file(path)
    temporary = path.with_name('.' + path.name + '-' + str(uuid.uuid4()))
    fd = os.open(temporary, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600 if private else 0o644)
    try:
        os.fchmod(fd, 0o600 if private else 0o644)
        os.fchown(fd, 0, 0)
        with os.fdopen(fd, 'wb') as stream:
            stream.write(data)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, path)
    finally:
        if temporary.exists():
            temporary.unlink()


class Activator:
    def __init__(self, module, release, *, runner=None, paths=None):
        self.module, self.release = module, release
        self.shared = module.load_shared()
        self.runner, self.paths = runner or module.RetentionRunner(self.shared), paths or module.RetentionPaths()

    def command(self, args):
        return self.runner.run(args, 'SERVICE_STATE_UNSAFE', timeout=180)

    def preflight(self):
        # Only identity/state checks; no stop, deletion or config mutation.
        for name in (self.shared.MAIN, self.shared.RECEIVER):
            unit = self.runner.unit(name)
            need(unit.get('User') == 'ai-kefu' and unit.get('Group') == 'ai-kefu' and
                 unit.get('ActiveState') == 'active' and unit.get('SubState') == 'running' and
                 int(unit.get('MainPID', '0')) > 1, 'BUSINESS_SERVICE_NOT_RUNNING')
        need(self.paths.root == ROOT and self.paths.current == CURRENT and self.paths.config == CONFIG, 'INSTANCE_PATH_MISMATCH')
        node = self.paths.node
        protected_file(node, maximum=256 * 1024 * 1024)
        protected_file(self.release / 'deploy/cloud/chat-retention-runner.py')
        return {'format': 1, 'tool': self.module.TOOL, 'configurationReady': True, 'dryRunComplete': False,
                'scheduled': False, 'immediateDeletionPerformed': False, 'keepMonths': 2, 'triggerDiskUsedPercent': 80}

    def apply(self):
        self.preflight()
        self.shared.directory(CONFIG.parent, mode=0o700)
        old_policy = old_file(CONFIG, private=True)
        if old_policy is not None:
            self.module.config(self.shared, self.paths)
        saved = {name: old_file(UNITS / name) for name in UNIT_FILES}
        original_schedule = self.module.schedule(self.runner)
        installed = False
        try:
            with self.module.operation_lock(self.shared, self.paths):
                self.command(['systemctl', 'disable', '--now', TIMER]) if saved[TIMER] is not None else None
                for name, source in UNIT_FILES.items():
                    write_file(UNITS / name, (self.release / source).read_bytes())
                write_file(CONFIG, (json.dumps(POLICY, separators=(',', ':')) + '\n').encode(), private=True)
                self.command(['systemctl', 'daemon-reload'])
                installed = True
            # Run the orchestrator in this process so interruption unwinds its
            # ColdSnapshot finally block. Killing an external Python worker
            # could strand stopped business services. This is plan-only.
            with self.module.operation_lock(self.shared, self.paths):
                result = self.module.Retention(self.paths, self.runner, shared=self.shared).run(applying=False)
            need(result.get('format') == 1 and result.get('tool') == self.module.TOOL and result.get('state') == 'preview' and
                 result.get('enabled') is False and result.get('permanentDeletionAcknowledged') is True and
                 result.get('triggerDiskUsedPercent') == 80, 'INITIAL_PREVIEW_FAILED')
            self.module.plan_projection(result)
            with self.module.operation_lock(self.shared, self.paths):
                current, _ = release_files()
                need(current == self.release and json.loads(CONFIG.read_bytes()) == POLICY, 'ACTIVATION_STATE_CHANGED')
                write_file(CONFIG, (json.dumps({**POLICY, 'enabled': True}, separators=(',', ':')) + '\n').encode(), private=True)
                self.command(['systemctl', 'enable', '--now', TIMER])
                schedule = self.module.schedule(self.runner)
                need(schedule['state'] == 'enabled' and schedule['nextRunAt'], 'TIMER_NOT_CONFIRMED')
                # Report actual installed timer after enable; the preview
                # remains a preview, never a fabricated cleanup success.
                result.update(enabled=True, schedule=schedule, generatedAt=self.module.stamp())
                self.module.Retention(self.paths, self.runner, shared=self.shared).write(result)
            return {'format': 1, 'tool': self.module.TOOL, 'configurationReady': True, 'dryRunComplete': True,
                    'scheduled': True, 'schedule': schedule, 'immediateDeletionPerformed': False, 'keepMonths': 2,
                    'triggerDiskUsedPercent': 80, 'capacity': result['capacity'],
                    'candidates': result['candidates'], 'protectedConversations': result['protectedConversations']}
        except BaseException:
            # Roll back only this program's unit/config changes. Never touch
            # the business DB, app mode, credentials or old backup timers.
            try:
                with self.module.operation_lock(self.shared, self.paths):
                    if installed:
                        try:
                            self.command(['systemctl', 'disable', '--now', TIMER])
                        except Exception:
                            pass
                    for name, body in saved.items():
                        path = UNITS / name
                        if body is None:
                            if path.exists():
                                protected_file(path)
                                path.unlink()
                        else:
                            write_file(path, body)
                    if old_policy is None:
                        if CONFIG.exists():
                            protected_file(CONFIG)
                            CONFIG.unlink()
                    else:
                        write_file(CONFIG, old_policy, private=True)
                    self.command(['systemctl', 'daemon-reload'])
                    if original_schedule['state'] == 'enabled':
                        self.command(['systemctl', 'enable', '--now', TIMER])
            except BaseException:
                raise RuntimeError('ACTIVATION_ROLLBACK_REQUIRES_REVIEW') from None
            raise


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--apply', action='store_true')
    args = parser.parse_args()
    need(sys.platform == 'linux' and os.geteuid() == 0, 'ROOT_LINUX_REQUIRED')
    protected_file(Path(__file__).resolve())
    release, version = release_files()
    worker = load_worker(release)
    activator = Activator(worker, release)
    result = activator.apply() if args.apply else activator.preflight()
    result['version'] = version
    print(json.dumps(result, separators=(',', ':')))


if __name__ == '__main__':
    sys.dont_write_bytecode = True
    def interrupted(signum, frame):
        raise RuntimeError('ACTIVATION_INTERRUPTED')
    signal.signal(signal.SIGTERM, interrupted)
    signal.signal(signal.SIGINT, interrupted)
    try:
        main()
    except Exception:
        # No provider output, paths, exception content or private config.
        print(json.dumps({'format': 1, 'complete': False, 'scheduled': False,
                          'errorCode': 'RETENTION_ACTIVATION_FAILED'}))
        sys.exit(2)
