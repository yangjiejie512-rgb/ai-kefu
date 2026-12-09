import { constants, closeSync, fstatSync, lstatSync, openSync, readFileSync, accessSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

function protectedFile(file, kind) {
  if (!file || !isAbsolute(file)) return false;
  let fd;
  try {
    const before = lstatSync(file);
    if (!before.isFile() || before.isSymbolicLink() || before.size > 128) return false;
    fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
    const stat = fstatSync(fd);
    if (stat.ino !== before.ino || stat.dev !== before.dev || (process.platform !== 'win32' && (stat.mode & 0o077))) return false;
    const raw = readFileSync(fd, 'utf8');
    if (kind === 'master') {
      if (!/^[A-Za-z0-9+/]{43}=(?:\r?\n)?$/.test(raw)) return false;
      const value = raw.replace(/\r?\n$/, '');
      return Buffer.from(value, 'base64').length === 32 && Buffer.from(value, 'base64').toString('base64') === value;
    }
    return /^[-_A-Za-z0-9]{43}$/.test(raw.trim());
  } catch { return false; }
  finally { if (fd !== undefined) closeSync(fd); }
}

export function preflight(env = process.env) {
  const checks = [];
  checks.push({ name: 'node-24-or-later', ok: Number(process.versions.node.split('.')[0]) >= 24 });
  checks.push({ name: 'linux-runtime', ok: process.platform === 'linux' });
  let origin;
  try { origin = new URL(env.SUPPORT_PUBLIC_ORIGIN); } catch {}
  checks.push({ name: 'public-https-origin', ok: !!origin && origin.protocol === 'https:' && !origin.username && !origin.password && origin.pathname === '/' && !origin.search && !origin.hash && !origin.port && !['localhost', '127.0.0.1', '[::1]', 'support.example.com'].includes(origin.hostname) && origin.hostname.includes('.') });
  checks.push({ name: 'demo-data-disabled', ok: env.SUPPORT_SEED_DEMO === '0' });
  checks.push({ name: 'internal-port', ok: env.PORT === '4317' });
  try {
    const dir = env.SUPPORT_DATA_DIR;
    const stat = lstatSync(dir);
    checks.push({ name: 'persistent-data-directory', ok: isAbsolute(dir) && stat.isDirectory() && !stat.isSymbolicLink() && (stat.mode & 0o077) === 0 });
    accessSync(dir, constants.R_OK | constants.W_OK);
    checks.push({ name: 'data-directory-writable', ok: true });
    checks.push({ name: 'no-windows-lan-config', ok: (() => { try { lstatSync(join(dir, 'lan-access.json')); return false; } catch (error) { return error.code === 'ENOENT'; } })() });
  } catch { checks.push({ name: 'persistent-data-directory', ok: false }); }
  try {
    const dist = env.SUPPORT_DIST_DIR;
    checks.push({ name: 'built-interface', ok: isAbsolute(dist) && lstatSync(join(dist, 'index.html')).isFile() });
  } catch { checks.push({ name: 'built-interface', ok: false }); }
  checks.push({ name: 'protected-master-key', ok: protectedFile(env.SUPPORT_MASTER_KEY_FILE, 'master') });
  checks.push({ name: 'protected-first-owner-code', ok: protectedFile(env.SUPPORT_BOOTSTRAP_TOKEN_FILE, 'bootstrap') });
  return { ok: checks.every(check => check.ok), checks };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const result = preflight();
  // Check names/status only: never echo environment variables, tokens or key data.
  console.log(JSON.stringify(result));
  process.exitCode = result.ok ? 0 : 1;
}
