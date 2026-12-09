import { closeSync, constants, fchmodSync, lstatSync, openSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { isAbsolute, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

// New-instance provisioning only. Never call this to rotate an existing key.
export function prepareInstance(directory) {
  if (!isAbsolute(directory)) throw new Error('Choose an absolute secret directory.');
  const folder = lstatSync(directory);
  if (!folder.isDirectory() || folder.isSymbolicLink()) throw new Error('Secret directory must be a real directory.');
  if (process.platform !== 'win32' && (folder.mode & 0o022)) throw new Error('Secret directory cannot be group/world writable.');
  const targets = [join(directory, 'master.key'), join(directory, 'bootstrap.token')];
  for (const file of targets) {
    try { lstatSync(file); } catch (error) { if (error.code === 'ENOENT') continue; throw error; }
    throw new Error('An instance secret already exists; no file was replaced.');
  }
  const values = [randomBytes(32).toString('base64'), randomBytes(32).toString('base64url')];
  for (const [index, file] of targets.entries()) {
    let fd;
    try {
      fd = openSync(file, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW || 0), 0o600);
      writeFileSync(fd, values[index] + '\n', 'utf8');
      fchmodSync(fd, 0o600);
    } finally { if (fd !== undefined) closeSync(fd); }
  }
  // Return paths, never values. A provisioning failure never deletes/replaces keys.
  return { files: targets, created: true };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  if (args.length !== 2 || args[0] !== '--directory') {
    console.error('Usage: node deploy/cloud/prepare-instance.mjs --directory /etc/ai-kefu');
    process.exitCode = 1;
  } else {
    try {
      prepareInstance(args[1]);
      console.log('Created protected master.key and bootstrap.token; values are not displayed.');
    } catch {
      console.error('Instance preparation stopped. Check the absolute directory, permissions and existing files; existing keys are never replaced.');
      process.exitCode = 1;
    }
  }
}
