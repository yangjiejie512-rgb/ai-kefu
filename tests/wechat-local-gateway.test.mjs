import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, readdirSync, unlinkSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startLocalWeChatGateway } from '../server/wechat/local-gateway.mjs';
import { signature } from '../server/wechat/protocol.mjs';

const appId = 'wx1234567890abcdef';
function fixture(t, rows = [['shopA', 'wxaaaaaaaaaaaaaaaa'], ['shopB', appId]]) {
  const dir = mkdtempSync(join(tmpdir(), 'wechat-local-')), dbPath = join(dir, 'store.sqlite');
  const db = new DatabaseSync(dbPath);
  db.exec('CREATE TABLE channel_accounts(id TEXT,platform TEXT);CREATE TABLE wechat_connections(account_id TEXT,app_id TEXT);');
  for (const [aid, app] of rows) {
    db.prepare('INSERT INTO channel_accounts VALUES (?,?)').run(aid, 'wechat');
    db.prepare('INSERT INTO wechat_connections VALUES (?,?)').run(aid, app);
  }
  db.close();
  const state = { dbPath, app: null };
  t.after(async () => { if (state.app) await state.app.close(); for (const name of readdirSync(dir)) unlinkSync(join(dir, name)); rmdirSync(dir); });
  return state;
}

test('local receiver binds loopback and selects only the requested shop protected tokens', { timeout: 15000 }, async t => {
  const state = fixture(t), { dbPath } = state;
  const secretStore = { available: true, load: () => ({ shopA: { callbackToken: 'shopA', relayToken: 'a'.repeat(40) }, shopB: { callbackToken: 'shopB', relayToken: 'b'.repeat(40) } }) };
  const app = state.app = await startLocalWeChatGateway({ appId, dbPath, secretStore, port: 0 });
  assert.equal(app.server.address().address, '127.0.0.1');
  const base = `http://127.0.0.1:${app.server.address().port}`;
  assert.equal((await fetch(base + '/api/bootstrap')).status, 404);
  const pull = relayToken => fetch(base + '/relay/pull', { method: 'POST', headers: { Authorization: 'Bearer ' + relayToken }, body: '{}' });
  assert.equal((await pull('a'.repeat(40))).status, 401);
  assert.equal((await pull('b'.repeat(40))).status, 200);
  const send = token => fetch(base + '/wechat/callback?' + new URLSearchParams({ timestamp: '1714112445', nonce: 'test', msg_signature: signature(token, '1714112445', 'test', 'QQ==') }), { method: 'POST', body: JSON.stringify({ Encrypt: 'QQ==' }) });
  assert.equal((await send('shopA')).status, 403);
  assert.equal((await send('shopB')).status, 200);
});

test('local receiver rejects ambiguous shop configuration instead of taking the first account', async t => {
  const { dbPath } = fixture(t, [['shopA', appId], ['shopB', appId]]);
  await assert.rejects(startLocalWeChatGateway({ appId, dbPath, secretStore: { available: true, load: () => ({}) }, port: 0 }), /重复/);
});

test('local receiver rejects unsafe identifiers and unavailable protected storage', async () => {
  await assert.rejects(startLocalWeChatGateway({ appId: '../outside' }), /AppID/);
  await assert.rejects(startLocalWeChatGateway({ appId, secretStore: { available: false }, port: 0 }), /Windows/);
});
