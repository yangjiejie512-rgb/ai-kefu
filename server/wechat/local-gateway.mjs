import { DatabaseSync } from 'node:sqlite';
import { once } from 'node:events';
import { accessSync, constants, existsSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createGateway } from './gateway.mjs';
import { assertManagedDataDirectory, createMultiStoreGateway, inspectGatewayStores } from './multi-gateway.mjs';
import { createChannelSecretStore } from './secrets.mjs';

const root = resolve(import.meta.dirname, '../..');

// The tunnel exposes this encrypted-envelope receiver, never the desktop admin port.
// Load the existing Windows-protected tokens without writing plaintext env files.
export async function startLocalWeChatGateway({ appId, dbPath = resolve(root, 'data/store.sqlite'), secretStore, port = 4318 } = {}) {
  if (!/^wx[a-f0-9]{16}$/i.test(appId || '')) throw new Error('请指定已配置店铺的 AppID。');
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('本地回调端口无效。');
  const store = secretStore || createChannelSecretStore(resolve(dirname(dbPath), 'channel-secrets.dpapi.json'));
  if (!store.available) throw new Error('请使用保存店铺密钥的 Windows 用户启动本地回调。');
  const db = new DatabaseSync(dbPath, { readOnly: true });
  let rows;
  try {
    rows = db.prepare("SELECT c.account_id FROM wechat_connections c JOIN channel_accounts a ON a.id=c.account_id WHERE a.platform='wechat' AND c.app_id=?").all(appId);
  } finally { db.close(); }
  if (rows.length !== 1) throw new Error('店铺连接不存在或重复，请先核对本地渠道配置。');
  const secret = store.load()[rows[0].account_id];
  if (!secret) throw new Error('此店铺尚未保存本地渠道密钥。');
  const app = createGateway({
    dbPath: resolve(dirname(dbPath), `local-wechat-${appId}.sqlite`),
    callbackToken: secret.callbackToken, relayToken: secret.relayToken,
  });
  try {
    app.server.listen(port, '127.0.0.1');
    await once(app.server, 'listening');
    return app;
  } catch (error) { await app.close(); throw error; }
}

// The managed receiver reads the same protected configuration as the backend.
// It never writes store.sqlite, never accepts AppSecret, and never registers an
// external relay. legacyAppId preserves the pre-existing receiver and queue.
export async function startManagedWeChatGateway({ legacyAppId, dbPath = resolve(root, 'data/store.sqlite'), secretStore, port = 4318, refreshMs = 1000, checkOnly = false,
  maxRows, minFreeBytes, availableBytes } = {}) {
  if (legacyAppId !== undefined && !/^wx[a-f0-9]{16}$/i.test(legacyAppId || '')) throw new Error('Invalid legacy WeChat AppID');
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('Invalid managed gateway port');
  if (!Number.isInteger(refreshMs) || refreshMs < 0 || (refreshMs > 0 && refreshMs < 50)) throw new Error('Invalid managed gateway refresh interval');
  const directory = dirname(resolve(dbPath));
  assertManagedDataDirectory(directory);
  // This is an access check, not a probe file. --check-only creates no queues.
  accessSync(directory, constants.R_OK | constants.W_OK | constants.X_OK);
  const store = secretStore || createChannelSecretStore(resolve(directory, 'channel-secrets.dpapi.json'));
  if (!store.available) throw new Error('Protected channel credentials are unavailable');
  function registry() {
    const db = new DatabaseSync(dbPath, { readOnly: true });
    let rows;
    try {
      rows = db.prepare(`SELECT c.account_id,c.app_id,c.relay_url FROM wechat_connections c
        JOIN channel_accounts a ON a.id=c.account_id WHERE a.platform='wechat'
        AND (c.relay_url='http://127.0.0.1:4318' OR (?!='' AND lower(c.app_id)=lower(?)))`).all(legacyAppId || '', legacyAppId || '');
    } finally { db.close(); }
    const legacyRows = legacyAppId ? rows.filter(row => row.app_id.toLowerCase() === legacyAppId.toLowerCase()) : [];
    if (legacyAppId && legacyRows.length !== 1) throw new Error('Legacy WeChat connection is missing or ambiguous');
    const secrets = store.load();
    if (!secrets || typeof secrets !== 'object' || Array.isArray(secrets)) throw new Error('Invalid protected channel registry');
    const stores = rows.map(row => {
      const secret = secrets[row.account_id], isLegacy = legacyRows[0] === row;
      const appId = isLegacy ? legacyAppId : row.app_id;
      return { id: row.account_id, appId, dbPath: /^wx[a-f0-9]{16}$/i.test(appId || '') ? resolve(directory, `local-wechat-${appId}.sqlite`) : '',
        callbackToken: secret?.callbackToken, relayToken: secret?.relayToken, aesKey: secret?.aesKey };
    });
    const legacy = legacyRows.length ? stores[rows.indexOf(legacyRows[0])] : null;
    if (legacy && inspectGatewayStores([legacy]).count !== 1) throw new Error('Legacy protected callback credentials are invalid');
    return { stores, legacy };
  }
  const snapshot = registry();
  if (checkOnly) {
    const inspected = inspectGatewayStores(snapshot.stores);
    if (inspected.rejected) throw new Error('Managed gateway registry has invalid or conflicting identities');
    for (const item of inspected.stores) if (existsSync(item.dbPath)) {
      if (!statSync(item.dbPath).isFile()) throw new Error('Managed gateway queue path is invalid');
      accessSync(item.dbPath, constants.R_OK | constants.W_OK);
    }
    return { checked: true, count: inspected.count, rejected: 0 };
  }
  const app = createMultiStoreGateway({ stores: snapshot.legacy ? [snapshot.legacy] : [], maxRows, minFreeBytes, availableBytes });
  if (snapshot.legacy && !app.hasStore(snapshot.legacy.id)) { await app.close(); throw new Error('Legacy WeChat queue could not open'); }
  let status = app.refreshStores(snapshot.stores), interval;
  function refresh() {
    try { status = app.refreshStores(registry().stores); }
    catch { status = { count: app.count, rejected: 1 }; }
    return { ...status };
  }
  try {
    app.server.listen(port, '127.0.0.1');
    await once(app.server, 'listening');
    if (refreshMs) { interval = setInterval(refresh, refreshMs); interval.unref(); }
  } catch (error) { await app.close(); throw error; }
  return { server: app.server, refresh, get count() { return app.count; }, get status() { return { ...status }; },
    async close() { clearInterval(interval); await app.close(); } };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const app = await startLocalWeChatGateway({ appId: process.argv[2] });
    console.log('本地微信加密回调已启动：127.0.0.1:4318。公网隧道仅映射4318端口。');
    for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, async () => { await app.close(); process.exit(0); });
  } catch (error) {
    console.error(error.code === 'EADDRINUSE' ? '4318端口已被占用，请先核对现有回调进程。' : '本地回调启动失败，请检查店铺AppID、配置及Windows登录用户。');
    process.exitCode = 1;
  }
}
