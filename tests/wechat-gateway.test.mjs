import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createGateway } from '../server/wechat/gateway.mjs';
import { signature, checkSignature, decryptEvent, publicRelayUrl, publicCallbackUrl } from '../server/wechat/protocol.mjs';

import { encrypt } from './helpers/wechat-fixture.mjs';

test('official published callback vector verifies and decrypts with AppID binding', () => {
  // Cross-check with Tencent's public message_push example, not a fixture produced by our encrypt helper.
  const cipher = '+qdx1OKCy+5JPCBFWw70tm0fJGb2Jmeia4FCB7kao+/Q5c/ohsOzQHi8khUOb05JCpj0JB4RvQMkUyus8TPxLKJGQqcvZqzDpVzazhZv6JsXUnnR8XGT740XgXZUXQ7vJVnAG+tE8NUd4yFyjPy7GgiaviNrlCTj+l5kdfMuFUPpRSrfMZuMcp3Fn2Pede2IuQrKEYwKSqFIZoNqJ4M8EajAsjLY2km32IIjdf8YL/P50F7mStwntrA2cPDrM1kb6mOcfBgRtWygb3VIYnSeOBrebufAlr7F9mFUPAJGj04=';
  const query = new URLSearchParams({ timestamp: '1714112445', nonce: '415670741', msg_signature: '046e02f8204d34f8ba5fa3b1db94908f3df2e9b3' });
  assert.equal(checkSignature(query, 'AAAAA', cipher), true);
  assert.equal(decryptEvent(cipher, 'A'.repeat(43), 'wxba5fad812f8e6fb9').debug_str, 'hello world');
  assert.throws(() => decryptEvent(cipher, 'A'.repeat(43), 'wxOTHER'), /AppID/);
  assert.equal(checkSignature(query, 'WRONG', cipher), false);
  assert.equal(signature('AAAAA', '1714036504', '1514711492'), 'f464b24fc39322e44b38aa78f5edd27bd1441696');
});

test('invalid padding, truncated ciphertext and unsafe relay URLs fail closed', () => {
  const aes = randomBytes(32).toString('base64').slice(0, 43), cipher = encrypt({ ok: true }, 'wx123', aes);
  assert.deepEqual(decryptEvent(cipher, aes, 'wx123'), { ok: true });
  assert.throws(() => decryptEvent(cipher.slice(4), aes, 'wx123'));
  assert.throws(() => decryptEvent(cipher, 'B'.repeat(43), 'wx123'));
  for (const url of ['http://kf.example.com', 'https://user:pass@kf.example.com', 'https://kf.example.com/path', 'https://kf.example.com?token=x']) assert.throws(() => publicRelayUrl(url));
  assert.equal(publicRelayUrl('https://kf.example.com/'), 'https://kf.example.com');
});

test('gateway authenticates callbacks and relay, persists envelopes across restarts, and acknowledges explicitly', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'wechat-gateway-')), dbPath = join(directory, 'queue.sqlite');
  const config = { dbPath, callbackToken: 'testToken', relayToken: 'z'.repeat(40) };
  let app;
  t.after(async () => { if (app) await app.close(); assert.ok(directory.startsWith(join(tmpdir(),'wechat-gateway-'))); rmSync(directory, { recursive: true, force: true }); });
  async function open() { app = createGateway(config); app.server.listen(0, '127.0.0.1'); await once(app.server, 'listening'); return `http://127.0.0.1:${app.server.address().port}`; }
  let base = await open();
  const ts = '1714036504', nonce = '1514711492';
  const query = new URLSearchParams({ timestamp: ts, nonce, echostr: 'challenge', signature: signature(config.callbackToken, ts, nonce) });
  assert.equal(await (await fetch(base + '/wechat/callback?' + query)).text(), 'challenge');
  assert.equal((await fetch(base + '/relay/pull', { method: 'POST' })).status, 401);
  assert.equal((await fetch(base + '/api/bootstrap')).status, 404);
  assert.equal((await fetch(base + '/wechat/callback', { method: 'POST', body: JSON.stringify({ Encrypt: 'fake' }) })).status, 403);
  const encrypted = encrypt({ Event: 'commkf_send_msg_to_kf', msg_id: '9223372036854775807' }, 'wxTEST', 'A'.repeat(43));
  const postQuery = new URLSearchParams({ timestamp: ts, nonce, msg_signature: signature(config.callbackToken, ts, nonce, encrypted) });
  for (let i = 0; i < 2; i++) assert.equal(await (await fetch(base + '/wechat/callback?' + postQuery, { method: 'POST', body: JSON.stringify({ Encrypt: encrypted }) })).text(), 'success');
  await app.close(); app = null; base = await open();
  const relay = async (path, body = {}) => fetch(base + path, { method: 'POST', headers: { Authorization: 'Bearer ' + config.relayToken }, body: JSON.stringify(body) });
  const pulled = await (await relay('/relay/pull')).json();
  assert.equal(pulled.items.length, 1); assert.equal(pulled.items[0].envelope.Encrypt, encrypted); assert.ok(pulled.verifiedAt);
  await relay('/relay/ack', { ids: [pulled.items[0].id] });
  assert.equal((await (await relay('/relay/pull')).json()).items.length, 0);
});

test('separate callback and TLS relay ports preserve the platform port restriction',()=>{
  assert.equal(publicRelayUrl('https://203.0.113.10:8443/'),'https://203.0.113.10:8443');
  assert.equal(publicCallbackUrl('http://203.0.113.10/wechat/callback'),'http://203.0.113.10/wechat/callback');
  assert.throws(()=>publicCallbackUrl('https://203.0.113.10:8443/wechat/callback'));
  assert.throws(()=>publicRelayUrl('http://203.0.113.10:8443'));
  assert.throws(()=>publicRelayUrl('https://kf.example.com:4318'));
});

test('same-computer relay allows only the fixed loopback HTTP endpoint',()=>{
  assert.equal(publicRelayUrl('http://127.0.0.1:4318/'),'http://127.0.0.1:4318');
  for(const url of ['http://127.0.0.1:4317','http://127.0.0.2:4318','http://localhost:4318','http://127.0.0.1:4318/api/bootstrap','http://user:pass@127.0.0.1:4318','http://127.0.0.1:4318/?key=x'])assert.throws(()=>publicRelayUrl(url));
});

test('low disk or full queue refuses new messages without acknowledging them, but accepts known retries',async t=>{
  let free=1024;const app=createGateway({dbPath:':memory:',callbackToken:'testToken',relayToken:'z'.repeat(40),maxRows:1,minFreeBytes:512,availableBytes:()=>free});
  app.server.listen(0,'127.0.0.1');await once(app.server,'listening');t.after(()=>app.close());
  const base='http://127.0.0.1:'+app.server.address().port;
  const ciphertext=encrypt({test:1},'wxTEST','A'.repeat(43));
  const post=async encrypted=>fetch(base+'/wechat/callback?'+new URLSearchParams({timestamp:'1714112445',nonce:'a',msg_signature:signature('testToken','1714112445','a',encrypted)}),{method:'POST',body:JSON.stringify({Encrypt:encrypted})});
  assert.equal((await post(ciphertext)).status,200);free=0;
  assert.equal((await post(ciphertext)).status,200);
  assert.equal((await post(encrypt({test:2},'wxTEST','A'.repeat(43)))).status,503);
  const state=await(await fetch(base+'/relay/pull',{method:'POST',headers:{Authorization:'Bearer '+'z'.repeat(40)},body:'{}'})).json();
  assert.equal(state.items.length,1);assert.equal(state.capacity.accepting,false);
  assert.equal(app.db.prepare('PRAGMA max_page_count').get().max_page_count,16384);
});
