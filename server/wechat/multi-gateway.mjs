import { createServer } from 'node:http';
import { Readable } from 'node:stream';
import { lstatSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { createGateway } from './gateway.mjs';
import { checkSignature, decryptEvent, sameSecret } from './protocol.mjs';

const reply = (res, status, value, json = false) => {
  res.writeHead(status, { 'Content-Type': json ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(json ? JSON.stringify(value) : value);
};

export function assertManagedDataDirectory(directory) {
  let current = resolve(directory);
  // Reject aliases at every directory component, including Windows junctions.
  // The receiver must not reach a second store's database through a parent alias.
  for (;;) {
    const stat = lstatSync(current);
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error('Managed gateway data directory is unsafe');
    const parent = dirname(current);
    if (parent === current) return;
    current = parent;
  }
}

function assertQueuePath(dbPath, appId) {
  if (dbPath === ':memory:') return;
  const directory = dirname(dbPath);
  if (dbPath !== resolve(directory, `local-wechat-${appId}.sqlite`)) throw new Error('Managed gateway queue filename is invalid');
  assertManagedDataDirectory(directory);
  // SQLite may write both the database and existing journal sidecars. None may
  // alias a different file, even if the main database itself looks ordinary.
  for (const path of [dbPath, dbPath + '-wal', dbPath + '-shm', dbPath + '-journal']) {
    let stat;
    try { stat = lstatSync(path); } catch (error) { if (error.code === 'ENOENT') continue; throw error; }
    if (stat.isSymbolicLink() || !stat.isFile() || stat.nlink !== 1) throw new Error('Managed gateway queue file is unsafe');
  }
}

function validStore(value) {
  if (!value || typeof value.id !== 'string' || !value.id || value.id.length > 200 ||
    !/^wx[a-f0-9]{16}$/i.test(value.appId || '') || typeof value.dbPath !== 'string' || !value.dbPath ||
    !/^[A-Za-z0-9]{3,32}$/.test(value.callbackToken || '') || !/^[A-Za-z0-9_-]{32,128}$/.test(value.relayToken || '') || !/^[A-Za-z0-9+/]{43}$/.test(value.aesKey || '')) return null;
  // AppSecret never enters this receiver. AES is used only to validate the signed
  // envelope's AppID binding; plaintext is neither retained nor forwarded.
  const config = { id: value.id, appId: value.appId, dbPath: value.dbPath === ':memory:' ? value.dbPath : resolve(value.dbPath), callbackToken: value.callbackToken, relayToken: value.relayToken, aesKey: value.aesKey };
  try { assertQueuePath(config.dbPath, config.appId); } catch { return null; }
  return config;
}

const conflicts = (a, b) => a.appId.toLowerCase() === b.appId.toLowerCase() || sameSecret(a.callbackToken, b.callbackToken) || sameSecret(a.relayToken, b.relayToken) || (a.dbPath !== ':memory:' && a.dbPath === b.dbPath);
const equal = (a, b) => a.appId === b.appId && a.dbPath === b.dbPath && sameSecret(a.callbackToken, b.callbackToken) && sameSecret(a.relayToken, b.relayToken) && sameSecret(a.aesKey, b.aesKey);

// A read-only preflight can use the exact same identity validation without opening queues.
export function inspectGatewayStores(stores) {
  if (!Array.isArray(stores)) throw new Error('Invalid managed gateway registry');
  const accepted = [], invalid = new Set(), counts = new Map();
  for (const value of stores) {
    const id = typeof value?.id === 'string' ? value.id : null;
    if (id !== null) counts.set(id, (counts.get(id) || 0) + 1);
  }
  const values = stores.map(validStore);
  for (let i = 0; i < values.length; i++) {
    if (!values[i] || counts.get(values[i].id) !== 1) invalid.add(i);
    if (!values[i]) continue;
    for (let j = 0; j < i; j++) if (values[j] && conflicts(values[i], values[j])) { invalid.add(i); invalid.add(j); }
  }
  for (let i = 0; i < values.length; i++) if (!invalid.has(i)) accepted.push(values[i]);
  return { stores: accepted, count: accepted.length, rejected: invalid.size };
}

async function callbackBody(req) {
  const chunks = []; let bytes = 0;
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > 262144) throw new Error('Callback body too large');
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks), envelope = JSON.parse(raw.toString('utf8') || '{}');
  if (!envelope || Array.isArray(envelope) || typeof envelope !== 'object' || typeof envelope.Encrypt !== 'string' || envelope.Encrypt.length > 240000) throw new Error('Invalid callback envelope');
  return { raw, encrypted: envelope.Encrypt };
}

// Each child retains the unchanged single-store gateway and its own SQLite queue.
// Only the outer HTTP server listens; authenticated requests select exactly one child.
export function createMultiStoreGateway({ stores = [], maxRows, minFreeBytes, availableBytes } = {}) {
  let active = new Map(), closed = false;
  const children = new Set(), closing = new Set();
  const retire = record => {
    record.retired = true;
    if (record.inFlight || record.closing) return;
    record.closing = true;
    const work = record.gateway.close().finally(() => { children.delete(record); closing.delete(work); });
    closing.add(work);
  };
  const open = config => {
    assertQueuePath(config.dbPath, config.appId);
    const record = { ...config, gateway: createGateway({ dbPath: config.dbPath, callbackToken: config.callbackToken, relayToken: config.relayToken,
      ...(maxRows === undefined ? {} : { maxRows }), ...(minFreeBytes === undefined ? {} : { minFreeBytes }), ...(availableBytes === undefined ? {} : { availableBytes }) }), inFlight: 0, retired: false, closing: false };
    children.add(record); return record;
  };
  function refreshStores(values) {
    if (closed || !Array.isArray(values)) throw new Error('Managed gateway is closed or registry is invalid');
    const input = new Map(), rejected = new Set();
    for (let i = 0; i < values.length; i++) {
      const value = values[i], id = typeof value?.id === 'string' ? value.id : null;
      if (id === null) { rejected.add(i); continue; }
      if (input.has(id)) { rejected.add(input.get(id).index); rejected.add(i); input.get(id).duplicate = true; }
      else input.set(id, { config: validStore(value), index: i, duplicate: false });
    }
    // Keep a known identity when its replacement is malformed. Removing a store from
    // the registry explicitly retires it; a bad addition cannot remove another store.
    const next = new Map([...active].filter(([id]) => input.has(id)));
    for (const [id, item] of input) {
      if (!item.config || item.duplicate) { rejected.add(item.index); continue; }
      const previous = active.get(id);
      if (!previous || equal(previous, item.config)) continue;
      if ([...next].some(([otherId, other]) => otherId !== id && conflicts(item.config, other))) { rejected.add(item.index); continue; }
      try { next.set(id, open(item.config)); } catch { rejected.add(item.index); }
    }
    const additions = [...input].filter(([id, item]) => !active.has(id) && item.config && !item.duplicate);
    for (const [id, item] of additions) {
      if ([...next.values()].some(other => conflicts(item.config, other)) || additions.some(([otherId, other]) => otherId !== id && conflicts(item.config, other.config))) { rejected.add(item.index); continue; }
      try { next.set(id, open(item.config)); } catch { rejected.add(item.index); }
    }
    const previous = active; active = next;
    for (const [id, record] of previous) if (next.get(id) !== record) retire(record);
    return { count: active.size, rejected: rejected.size };
  }
  const initial = inspectGatewayStores(stores);
  // With no established snapshot there is no safe first identity to prefer.
  refreshStores(initial.stores);

  function dispatch(record, req, res) {
    try { assertQueuePath(record.dbPath, record.appId); }
    catch { return reply(res, 503, 'queue unavailable'); }
    record.inFlight++;
    let released = false;
    const release = () => {
      if (released) return; released = true;
      record.inFlight--;
      if (record.retired) retire(record);
    };
    res.once('finish', release); res.once('close', release);
    record.gateway.server.emit('request', req, res);
  }
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://gateway.invalid');
      if (req.method === 'GET' && url.pathname === '/health') return reply(res, 200, 'ok');
      if (req.method === 'GET' && url.pathname === '/capabilities') return reply(res, 200, { format: 1, multiStore: true }, true);
      if (url.pathname === '/wechat/callback') {
        if (!['GET', 'POST'].includes(req.method)) return reply(res, 405, 'method not allowed');
        const body = req.method === 'POST' ? await callbackBody(req) : null;
        const matches = [...active.values()].filter(record => checkSignature(url.searchParams, record.callbackToken, body?.encrypted));
        if (matches.length !== 1) return reply(res, 403, 'forbidden');
        if (!body) return dispatch(matches[0], req, res);
        try { decryptEvent(body.encrypted, matches[0].aesKey, matches[0].appId); }
        catch { return reply(res, 403, 'forbidden'); }
        const replay = Readable.from([body.raw]);
        Object.assign(replay, { method: req.method, url: req.url, headers: req.headers });
        return dispatch(matches[0], replay, res);
      }
      if (['/relay/pull', '/relay/ack'].includes(url.pathname)) {
        const matches = [...active.values()].filter(record => sameSecret(req.headers.authorization || '', 'Bearer ' + record.relayToken));
        if (matches.length !== 1) return reply(res, 401, 'unauthorized');
        return dispatch(matches[0], req, res);
      }
      return reply(res, 404, 'not found');
    } catch { if (!res.headersSent) return reply(res, 400, 'request not saved'); }
  });
  server.requestTimeout = 15000; server.headersTimeout = 10000;
  return { server, refreshStores, hasStore: id => active.has(id), get count() { return active.size; }, initialRejected: initial.rejected,
    async close() {
      if (closed) return; closed = true;
      await new Promise(resolveClose => { server.close(resolveClose); server.closeAllConnections(); });
      active = new Map();
      for (const record of children) retire(record);
      while (closing.size) await Promise.all([...closing]);
    } };
}
