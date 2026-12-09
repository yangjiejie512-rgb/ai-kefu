import { backup, DatabaseSync } from 'node:sqlite';
import { createHash, randomUUID } from 'node:crypto';
import { connect } from 'node:net';
import { createReadStream } from 'node:fs';
import { chmod, copyFile, lstat, mkdir, readdir, writeFile } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

async function portInUse(port) {
  return new Promise(resolvePort => {
    const socket = connect({ host: '127.0.0.1', port });
    const finish = value => { socket.destroy(); resolvePort(value); };
    socket.once('connect', () => finish(true));
    socket.once('error', error => finish(error.code !== 'ECONNREFUSED'));
    socket.setTimeout(1500, () => finish(true));
  });
}

async function walk(directory, prefix = '') {
  const result = [];
  for (const name of await readdir(join(directory, prefix))) {
    const nameInRoot = join(prefix, name);
    const entry = await lstat(join(directory, nameInRoot));
    if (entry.isSymbolicLink()) throw new Error('Data symlinks require a reviewed backup plan.');
    if (entry.isDirectory()) result.push(...await walk(directory, nameInRoot));
    else if (entry.isFile() && !/\.(?:sqlite|db)-(?:wal|shm)$/.test(name)) result.push(nameInRoot);
    else if (!entry.isFile()) throw new Error('Unsupported data entry.');
  }
  return result;
}

export async function backupInstance({ dataDirectory, backupDirectory, checkPort = portInUse }) {
  if (!isAbsolute(dataDirectory) || !isAbsolute(backupDirectory)) throw new Error('Absolute data and backup directories required.');
  dataDirectory = resolve(dataDirectory);
  backupDirectory = resolve(backupDirectory);
  const rel = relative(dataDirectory, backupDirectory);
  if (!rel || (!rel.startsWith('..' + sep) && rel !== '..' && !isAbsolute(rel))) throw new Error('Backups must be outside the live data directory.');
  const data = await lstat(dataDirectory), destination = await lstat(backupDirectory);
  if (!data.isDirectory() || data.isSymbolicLink() || !destination.isDirectory() || destination.isSymbolicLink()) throw new Error('Choose real existing directories.');
  if (process.platform !== 'win32' && ((destination.mode & 0o077) || (data.mode & 0o077))) throw new Error('Directories must have mode 0700.');
  // Stop both services first. This prevents state changes across the application
  // DB, encrypted credential files and the encrypted callback queue snapshot.
  if ((await Promise.all([checkPort(4317), checkPort(4318)])).some(Boolean)) throw new Error('Stop backend and WeChat receiver before a coordinated backup.');
  const files = await walk(dataDirectory);
  if (!files.includes('store.sqlite')) throw new Error('Application database missing.');
  if (files.some(file => /(?:^|[/\\])(?:master\.key|bootstrap\.token|\.env(?:\..*)?)$/.test(file))) throw new Error('Unencrypted server secret found in data directory.');
  const target = join(backupDirectory, new Date().toISOString().replace(/[:.]/g, '-') + '-' + randomUUID().slice(0, 8));
  await mkdir(target, { mode: 0o700 });
  const manifest = { format: 1, createdAt: new Date().toISOString(), complete: false, includesMasterKey: false, files: [] };
  await writeFile(join(target, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
  for (const file of files) {
    const source = join(dataDirectory, file), dest = join(target, file);
    const parent = resolve(dest, '..');
    await mkdir(parent, { recursive: true, mode: 0o700 });
    if (/\.(?:sqlite|db)$/.test(file)) {
      const db = new DatabaseSync(source, { readOnly: true });
      try { await backup(db, dest); } finally { db.close(); }
      await chmod(dest, 0o600);
      const copied = new DatabaseSync(dest);
      try {
        // Finalize the standalone snapshot so a later read does not create
        // untracked WAL/SHM files beside the manifest's database image.
        copied.exec('PRAGMA journal_mode=DELETE');
        if (copied.prepare('PRAGMA quick_check').get()?.quick_check !== 'ok') throw new Error('Database integrity check failed.');
      } finally { copied.close(); }
    } else {
      // The encryption master key lives under /etc, never in this data tree.
      if (/(?:^|[/\\])(?:master\.key|bootstrap\.token|\.env(?:\..*)?)$/.test(file)) throw new Error('Unencrypted server secret found in data directory.');
      await copyFile(source, dest, 1);
      await chmod(dest, 0o600);
    }
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(dest)) hash.update(chunk);
    manifest.files.push({ path: file.split(sep).join('/'), bytes: (await lstat(dest)).size, sha256: hash.digest('hex') });
  }
  manifest.complete = true;
  await writeFile(join(target, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', { mode: 0o600 });
  return { target, files: manifest.files.length, complete: true, includesMasterKey: false };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  if (args.length !== 4 || args[0] !== '--data' || args[2] !== '--backup-directory') {
    console.error('Usage: node deploy/cloud/backup.mjs --data /var/lib/ai-kefu --backup-directory /var/backups/ai-kefu');
    process.exitCode = 1;
  } else {
    try { console.log(JSON.stringify(await backupInstance({ dataDirectory: args[1], backupDirectory: args[3] }))); }
    catch {
      console.error('Backup incomplete. Check stopped services, directory permissions, disk space and database integrity. Keep the live data and master key unchanged.');
      process.exitCode = 1;
    }
  }
}
