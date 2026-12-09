import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, statfsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomUUID, createHash } from 'node:crypto';
import { checkSignature, sameSecret } from './protocol.mjs';

const reply = (res, status, value, json = false) => {
  res.writeHead(status, { 'Content-Type': json ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(json ? JSON.stringify(value) : value);
};
async function readJson(req) {
  const chunks = []; let size = 0;
  for await (const chunk of req) { size += chunk.length; if (size > 262144) throw new Error('too large'); chunks.push(chunk); }
  const value = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
  if (!value || Array.isArray(value) || typeof value !== 'object') throw new Error('invalid body');
  return value;
}

// This listener intentionally serves no admin UI, model API, shop secret, or database download.
// The VPS stores encrypted WeChat envelopes; decryption and replies remain on the desktop.
export function createGateway({ dbPath, callbackToken, relayToken, maxRows=10000, minFreeBytes=256*1024*1024, availableBytes }) {
  if (!/^[A-Za-z0-9]{3,32}$/.test(callbackToken || '') || !/^[A-Za-z0-9_-]{32,128}$/.test(relayToken || '')) throw new Error('Callback/relay token missing or invalid');
  if (dbPath !== ':memory:') mkdirSync(dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; PRAGMA cache_size=-2048;
    PRAGMA max_page_count=16384; PRAGMA journal_size_limit=8388608;
    CREATE TABLE IF NOT EXISTS inbox (id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL UNIQUE, envelope TEXT NOT NULL, query TEXT NOT NULL, received_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL);`);
  const freeBytes=availableBytes||(()=>{if(dbPath===':memory:')return Infinity;const fs=statfsSync(dirname(dbPath));return fs.bavail*fs.bsize;});
  const capacity=()=>{const queued=db.prepare('SELECT COUNT(*) AS n FROM inbox').get().n;return {queued,accepting:queued<maxRows&&freeBytes()>=minFreeBytes};};
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://gateway.invalid');
      if (req.method === 'GET' && url.pathname === '/health') return reply(res, 200, 'ok');
      if (url.pathname === '/wechat/callback') {
        if (req.method === 'GET') {
          const echo = url.searchParams.get('echostr');
          if (!checkSignature(url.searchParams, callbackToken) || !echo || echo.length > 4096) return reply(res, 403, 'forbidden');
          db.prepare("INSERT INTO metadata VALUES ('verified_at',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(new Date().toISOString());
          return reply(res, 200, echo);
        }
        if (req.method !== 'POST') return reply(res, 405, 'method not allowed');
        const envelope = await readJson(req);
        if (typeof envelope.Encrypt !== 'string' || envelope.Encrypt.length > 240000 || !checkSignature(url.searchParams, callbackToken, envelope.Encrypt)) return reply(res, 403, 'forbidden');
        const fingerprint = createHash('sha256').update(envelope.Encrypt).digest('hex');
        if(db.prepare('SELECT 1 FROM inbox WHERE fingerprint=?').get(fingerprint))return reply(res,200,'success');
        if(!capacity().accepting)return reply(res,503,'queue capacity unavailable');
        const query = Object.fromEntries(['timestamp', 'nonce', 'msg_signature'].map(key => [key, url.searchParams.get(key)]));
        db.prepare('INSERT OR IGNORE INTO inbox VALUES (?,?,?,?,?)').run(randomUUID(), fingerprint, JSON.stringify({ Encrypt: envelope.Encrypt }), JSON.stringify(query), new Date().toISOString());
        return reply(res, 200, 'success');
      }
      if (['/relay/pull', '/relay/ack'].includes(url.pathname)) {
        if (!sameSecret(req.headers.authorization || '', 'Bearer ' + relayToken)) return reply(res, 401, 'unauthorized');
        if (req.method !== 'POST') return reply(res, 405, 'method not allowed');
        const body = await readJson(req);
        if (url.pathname === '/relay/pull') {
          const items = db.prepare('SELECT id,envelope,query,received_at FROM inbox ORDER BY rowid LIMIT 20').all().map(item => ({ ...item, envelope: JSON.parse(item.envelope), query: JSON.parse(item.query) }));
          return reply(res, 200, { items, capacity:capacity(), verifiedAt: db.prepare("SELECT value FROM metadata WHERE key='verified_at'").get()?.value || null }, true);
        }
        if (!Array.isArray(body.ids) || body.ids.length > 20 || body.ids.some(id => typeof id !== 'string' || id.length > 100)) return reply(res, 400, 'invalid IDs');
        db.exec('BEGIN IMMEDIATE');
        try { for (const id of body.ids) db.prepare('DELETE FROM inbox WHERE id=?').run(id); db.exec('COMMIT'); }
        catch (error) { db.exec('ROLLBACK'); throw error; }
        return reply(res, 200, { ok: true }, true);
      }
      return reply(res, 404, 'not found');
    } catch(error) { return reply(res, error?.code?.startsWith('ERR_SQLITE')?503:400, 'request not saved'); }
  });
  server.requestTimeout = 15000; server.headersTimeout = 10000;
  return { server, db, close: () => new Promise(resolve => { server.close(() => { db.close(); resolve(); }); server.closeAllConnections(); }) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (process.env.WECHAT_GATEWAY_ENV) process.loadEnvFile(process.env.WECHAT_GATEWAY_ENV);
  const port = Number(process.env.WECHAT_GATEWAY_PORT || 4318);
  const bind = process.env.WECHAT_GATEWAY_BIND || '127.0.0.1';
  if(!['127.0.0.1','0.0.0.0'].includes(bind))throw new Error('Invalid gateway bind address');
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Invalid gateway port');
  const app = createGateway({ dbPath: process.env.WECHAT_GATEWAY_DB || './data/wechat-gateway.sqlite', callbackToken: process.env.WECHAT_CALLBACK_TOKEN, relayToken: process.env.WECHAT_RELAY_TOKEN });
  app.server.listen(port, bind, () => console.log(`WeChat callback gateway listening on ${bind}:${port}`));
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, async () => { await app.close(); process.exit(0); });
}
