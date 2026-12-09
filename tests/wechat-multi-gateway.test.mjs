import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, rmdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { createMultiStoreGateway, inspectGatewayStores } from '../server/wechat/multi-gateway.mjs';
import { startManagedWeChatGateway } from '../server/wechat/local-gateway.mjs';
import { createGateway } from '../server/wechat/gateway.mjs';
import { createChannelSecretStore } from '../server/wechat/secrets.mjs';
import { signature } from '../server/wechat/protocol.mjs';
import { encrypt } from './helpers/wechat-fixture.mjs';

const appA = 'wxaaaaaaaaaaaaaaaa', appB = 'wxbbbbbbbbbbbbbbbb';
const credentials = (letter, appId) => ({ id: 'shop' + letter, appId, callbackToken: 'callback' + letter, relayToken: letter.repeat(40), aesKey: Buffer.alloc(32, letter.charCodeAt(0)).toString('base64').slice(0, 43), dbPath: ':memory:' });
const a = credentials('A', appA), b = credentials('B', appB);
const relay = (base, shop, path = '/relay/pull', body = {}) => fetch(base + path, { method: 'POST', headers: { Authorization: 'Bearer ' + shop.relayToken, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const pull = async (base, shop) => (await relay(base, shop)).json();
function signedQuery(shop, encrypted) {
  const timestamp = '1714112445', nonce = 'synthetic';
  return new URLSearchParams({ timestamp, nonce, ...(encrypted === undefined ? { echostr: 'verified', signature: signature(shop.callbackToken, timestamp, nonce) } : { msg_signature: signature(shop.callbackToken, timestamp, nonce, encrypted) }) });
}
function post(base, shop, value = { msg_id: 'same-id' }, override = {}) {
  const encrypted = override.encrypted || encrypt(value, override.appId || shop.appId, override.aesKey || shop.aesKey);
  return fetch(base + '/wechat/callback?' + signedQuery(shop, encrypted), { method: 'POST', body: JSON.stringify({ Encrypt: encrypted }) });
}
async function listen(app) { app.server.listen(0, '127.0.0.1'); await once(app.server, 'listening'); return `http://127.0.0.1:${app.server.address().port}`; }
const disposers = new WeakMap();
function disposeBeforeRemove(t, callback) { disposers.get(t).push(callback); }
function temporary(t) {
  const directory = mkdtempSync(join(tmpdir(), 'wechat-multi-'));
  const callbacks = []; disposers.set(t, callbacks);
  t.after(async () => { for (const callback of callbacks.reverse()) await callback(); assert.ok(directory.startsWith(join(tmpdir(), 'wechat-multi-'))); rmSync(directory, { recursive: true, force: true }); });
  return directory;
}

test('one listener authenticates each shop and isolates verification, pull, ACK, capacity and deduplication', async t => {
  const app = createMultiStoreGateway({ stores: [a, b], maxRows: 1 });
  t.after(() => app.close()); const base = await listen(app);
  assert.deepEqual(await (await fetch(base + '/capabilities')).json(), { format: 1, multiStore: true });
  assert.equal(await (await fetch(base + '/health')).text(), 'ok');
  assert.equal((await fetch(base + '/api/bootstrap')).status, 404);
  assert.equal((await fetch(base + '/wechat/callback?' + signedQuery(a))).status, 200);
  assert.ok((await pull(base, a)).verifiedAt); assert.equal((await pull(base, b)).verifiedAt, null);
  const encryptedA = encrypt({ msg_id: 'same-id' }, a.appId, a.aesKey);
  assert.equal((await post(base, a, {}, { encrypted: encryptedA })).status, 200);
  assert.equal((await post(base, a, {}, { encrypted: encryptedA })).status, 200);
  assert.equal((await post(base, a, { msg_id: 'full' })).status, 503);
  assert.equal((await post(base, b)).status, 200);
  const itemsA = (await pull(base, a)).items, itemsB = (await pull(base, b)).items;
  assert.equal(itemsA.length, 1); assert.equal(itemsB.length, 1);
  assert.notEqual(itemsA[0].id, itemsB[0].id);
  await relay(base, a, '/relay/ack', { ids: [itemsB[0].id], storeId: b.id });
  assert.equal((await pull(base, b)).items.length, 1);
  assert.equal((await pull(base, a)).items.length, 1);
  await relay(base, a, '/relay/ack', { ids: [itemsA[0].id] });
  assert.equal((await pull(base, a)).items.length, 0);
  assert.equal((await pull(base, b)).items.length, 1);
  assert.equal((await relay(base, { relayToken: 'unknown' })).status, 401);
});

test('wrong AppID, AES, signature and oversized bodies receive no successful ACK and create no queue row', async t => {
  const app = createMultiStoreGateway({ stores: [a, b] }); t.after(() => app.close()); const base = await listen(app);
  assert.equal((await post(base, a, {}, { appId: b.appId })).status, 403);
  assert.equal((await post(base, a, {}, { aesKey: b.aesKey })).status, 403);
  assert.equal((await fetch(base + '/wechat/callback?timestamp=1&nonce=n&msg_signature=' + '0'.repeat(40), { method: 'POST', body: JSON.stringify({ Encrypt: 'QQ==' }) })).status, 403);
  assert.equal((await fetch(base + '/wechat/callback', { method: 'POST', body: 'x'.repeat(262145) })).status, 400);
  assert.equal((await pull(base, a)).items.length, 0); assert.equal((await pull(base, b)).items.length, 0);
});

test('ambiguous new identities fail closed while established shops survive malformed additions and token rotations', async t => {
  const app = createMultiStoreGateway({ stores: [a] }); t.after(() => app.close()); const base = await listen(app);
  const duplicateCallback = { ...b, callbackToken: a.callbackToken };
  assert.deepEqual(app.refreshStores([a, duplicateCallback]), { count: 1, rejected: 1 });
  assert.equal((await post(base, duplicateCallback)).status, 403);
  assert.equal((await post(base, a)).status, 200);
  assert.equal((await pull(base, a)).items.length, 1);
  assert.equal((await relay(base, b)).status, 401);
  for (const bad of [{ ...b, relayToken: a.relayToken }, { ...b, appId: a.appId }, { ...b, aesKey: 'invalid' }]) {
    assert.deepEqual(app.refreshStores([a, bad]), { count: 1, rejected: 1 });
  }
  const rotated = { ...a, relayToken: 'C'.repeat(40), callbackToken: 'rotatedA' };
  assert.deepEqual(app.refreshStores([rotated, b]), { count: 2, rejected: 0 });
  assert.equal((await relay(base, a)).status, 401); assert.equal((await relay(base, rotated)).status, 200);
  assert.equal((await fetch(base + '/wechat/callback?' + signedQuery(a))).status, 403);
  assert.equal((await fetch(base + '/wechat/callback?' + signedQuery(rotated))).status, 200);
  assert.equal(inspectGatewayStores([a, { ...b, relayToken: a.relayToken }]).count, 0);
  assert.equal(inspectGatewayStores([a, { ...a }]).rejected, 2);
});

test('per-shop encrypted queues remain durable across a managed receiver restart', async t => {
  const directory = temporary(t), stores = [a, b].map(shop => ({ ...shop, dbPath: join(directory, `local-wechat-${shop.appId}.sqlite`) }));
  let app = createMultiStoreGateway({ stores }); disposeBeforeRemove(t, () => app.close()); let base = await listen(app);
  for (const shop of stores) assert.equal((await post(base, shop)).status, 200);
  await app.close(); app = createMultiStoreGateway({ stores }); base = await listen(app);
  for (const shop of stores) assert.equal((await pull(base, shop)).items.length, 1);
});

function managedFixture(t) {
  const directory = temporary(t), dbPath = join(directory, 'store.sqlite'), db = new DatabaseSync(dbPath);
  db.exec('CREATE TABLE channel_accounts(id TEXT PRIMARY KEY,platform TEXT);CREATE TABLE wechat_connections(account_id TEXT PRIMARY KEY,app_id TEXT,relay_url TEXT);');
  const add = (shop, relayUrl = 'http://127.0.0.1:4318') => {
    db.prepare('INSERT INTO channel_accounts VALUES (?,?)').run(shop.id, 'wechat');
    db.prepare('INSERT INTO wechat_connections VALUES (?,?,?)').run(shop.id, shop.appId, relayUrl);
  };
  const secrets = {}, secretStore = { available: true, load() { return { ...secrets }; } };
  let app;
  disposeBeforeRemove(t, async () => { if (app) await app.close(); db.close(); });
  return { directory, dbPath, db, add, secrets, secretStore, setApp: value => { app = value; } };
}

test('managed discovery preserves the legacy queue and hot-adds only exact local relay stores', async t => {
  const f = managedFixture(t); f.add(a, 'https://legacy.example.com'); f.secrets[a.id] = a;
  const external = { ...b, id: 'external' }; f.add(external, 'https://remote.example.com:8443'); f.secrets[external.id] = external;
  const legacy = createGateway({ dbPath: join(f.directory, `local-wechat-${a.appId}.sqlite`), callbackToken: a.callbackToken, relayToken: a.relayToken });
  let base = await listen(legacy); assert.equal((await post(base, a)).status, 200); await legacy.close();
  const app = await startManagedWeChatGateway({ legacyAppId: a.appId, dbPath: f.dbPath, secretStore: f.secretStore, port: 0, refreshMs: 0 }); f.setApp(app);
  base = `http://127.0.0.1:${app.server.address().port}`;
  assert.equal(app.server.address().address, '127.0.0.1'); assert.equal(app.count, 1);
  assert.equal((await pull(base, a)).items.length, 1); assert.equal((await relay(base, b)).status, 401);
  f.add(b); f.secrets[b.id] = b; assert.deepEqual(app.refresh(), { count: 2, rejected: 0 });
  assert.equal((await post(base, b)).status, 200); assert.equal((await pull(base, b)).items.length, 1);
  const broken = credentials('D', 'wxdddddddddddddddd'); f.add(broken); f.secrets[broken.id] = { ...broken, callbackToken: a.callbackToken };
  assert.deepEqual(app.refresh(), { count: 2, rejected: 1 });
  assert.equal((await relay(base, a)).status, 200); assert.equal((await relay(base, b)).status, 200);
  const duplicate = { ...credentials('E', a.appId) }; f.add(duplicate); f.secrets[duplicate.id] = duplicate;
  assert.equal(app.refresh().count, 2); assert.equal((await relay(base, a)).status, 200);
  f.db.prepare('DELETE FROM wechat_connections WHERE account_id=?').run(duplicate.id);
  f.secretStore.load = () => { throw new Error('synthetic unreadable key'); };
  assert.equal(app.refresh().count, 2); assert.equal((await relay(base, b)).status, 200);
});

test('a newly saved local shop becomes available through the scheduled registry refresh without restarting', async t => {
  const f = managedFixture(t); f.add(a); f.secrets[a.id] = a;
  const app = await startManagedWeChatGateway({ legacyAppId: a.appId, dbPath: f.dbPath, secretStore: f.secretStore, port: 0, refreshMs: 50 }); f.setApp(app);
  const base = `http://127.0.0.1:${app.server.address().port}`;
  f.add(b); f.secrets[b.id] = b;
  const deadline = Date.now() + 2000;
  while (app.count !== 2 && Date.now() < deadline) await new Promise(done => setTimeout(done, 20));
  assert.equal(app.count, 2); assert.equal((await post(base, b)).status, 200); assert.equal((await relay(base, a)).status, 200);
});

test('read-only check validates identities and persistence directory without listening or creating queues', async t => {
  const f = managedFixture(t); f.add(a); f.secrets[a.id] = a;
  const before = readdirSync(f.directory), bytes = readFileSync(f.dbPath);
  assert.deepEqual(await startManagedWeChatGateway({ legacyAppId: a.appId, dbPath: f.dbPath, secretStore: f.secretStore, checkOnly: true }), { checked: true, count: 1, rejected: 0 });
  assert.deepEqual(readdirSync(f.directory), before); assert.deepEqual(readFileSync(f.dbPath), bytes);
  f.add(b); f.secrets[b.id] = { ...b, relayToken: a.relayToken };
  await assert.rejects(startManagedWeChatGateway({ legacyAppId: a.appId, dbPath: f.dbPath, secretStore: f.secretStore, checkOnly: true }), /conflicting/);
  delete f.secrets[a.id];
  await assert.rejects(startManagedWeChatGateway({ legacyAppId: a.appId, dbPath: f.dbPath, secretStore: f.secretStore, checkOnly: true }), /credentials/);
});

test('managed queues reject hardlinks, symlinks, non-files and alternate filenames before opening SQLite', async t => {
  const f = managedFixture(t); f.add(a); f.secrets[a.id] = a;
  const queue = join(f.directory, `local-wechat-${a.appId}.sqlite`), source = join(f.directory, 'another-store.sqlite');
  const original = Buffer.from('synthetic protected database; never open or modify'); writeFileSync(source, original);
  linkSync(source, queue);
  const descriptor = { ...a, dbPath: queue };
  assert.equal(inspectGatewayStores([descriptor]).rejected, 1);
  await assert.rejects(startManagedWeChatGateway({ legacyAppId: a.appId, dbPath: f.dbPath, secretStore: f.secretStore, checkOnly: true }));
  await assert.rejects(startManagedWeChatGateway({ legacyAppId: a.appId, dbPath: f.dbPath, secretStore: f.secretStore, port: 0 }));
  assert.deepEqual(readFileSync(source), original); rmSync(queue);
  mkdirSync(queue); assert.equal(inspectGatewayStores([descriptor]).rejected, 1); rmdirSync(queue);
  const otherDirectory = join(f.directory, 'other-directory'); mkdirSync(otherDirectory);
  symlinkSync(otherDirectory, queue, process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal(inspectGatewayStores([descriptor]).rejected, 1); rmSync(queue);
  assert.equal(inspectGatewayStores([{ ...a, dbPath: source }]).rejected, 1);
  const app = createMultiStoreGateway({ stores: [{ ...a, dbPath: source }] });
  assert.equal(app.count, 0); await app.close(); assert.deepEqual(readFileSync(source), original);
});

test('managed data directories reject both direct and ancestor directory symlinks without reading the database', async t => {
  const directory = temporary(t), actual = join(directory, 'actual'), alias = join(directory, 'alias');
  mkdirSync(actual); mkdirSync(join(actual, 'child'));
  symlinkSync(actual, alias, process.platform === 'win32' ? 'junction' : 'dir');
  for (const dataDirectory of [alias, join(alias, 'child')]) {
    await assert.rejects(startManagedWeChatGateway({ legacyAppId: a.appId, dbPath: join(dataDirectory, 'store.sqlite'), secretStore: { available: true, load: () => { throw new Error('must not read credentials'); } }, checkOnly: true }), /directory is unsafe/);
  }
});

test('cloud runner check-only accepts path metadata, decrypts synthetic protected credentials and emits identity-free JSON', async t => {
  const f = managedFixture(t); f.add(a);
  const masterKeyFile = join(f.directory, 'master.key'); writeFileSync(masterKeyFile, randomBytes(32).toString('base64') + '\n', { mode: 0o600 });
  const protectedStore = createChannelSecretStore(join(f.directory, 'channel-secrets.dpapi.json'), { masterKeyFile });
  protectedStore.save({ [a.id]: { ...a, appSecret: 'SYNTHETIC-DO-NOT-PRINT' } });
  const before = readdirSync(f.directory);
  const result = spawnSync(process.execPath, [resolve(import.meta.dirname, '../deploy/cloud/wechat-gateway.mjs'), '--check-only', '--data-dir', f.directory, '--master-key-file', masterKeyFile, '--legacy-app-id', a.appId], { encoding: 'utf8', env: { ...process.env, SUPPORT_DATA_DIR: '', SUPPORT_MASTER_KEY_FILE: '', WECHAT_APP_ID: '', WECHAT_GATEWAY_PORT: '' } });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { ok: true, format: 1, readOnly: true, stores: 1, legacyValidated: true });
  assert.ok(!result.stdout.includes(a.appId)); assert.ok(!result.stdout.includes(a.relayToken)); assert.ok(!result.stdout.includes('SYNTHETIC-DO-NOT-PRINT'));
  assert.deepEqual(readdirSync(f.directory), before);
  protectedStore.save({ [a.id]: { ...a, aesKey: 'invalid', appSecret: 'SYNTHETIC-DO-NOT-PRINT' } });
  const failed = spawnSync(process.execPath, [resolve(import.meta.dirname, '../deploy/cloud/wechat-gateway.mjs'), '--check-only', '--data-dir', f.directory, '--master-key-file', masterKeyFile, '--legacy-app-id', a.appId], { encoding: 'utf8' });
  assert.equal(failed.status, 1); assert.equal(failed.stdout, '');
  assert.ok(!failed.stderr.includes(a.appId)); assert.ok(!failed.stderr.includes(a.relayToken)); assert.ok(!failed.stderr.includes('SYNTHETIC-DO-NOT-PRINT'));
});
