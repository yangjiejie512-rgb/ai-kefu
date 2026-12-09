import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, readdirSync, unlinkSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { createApp } from '../server/app.mjs';
import { createKeyStore } from '../server/key-store.mjs';

const fakeKey = 'fake-key-only-for-persistence-tests-12345';
const windowsOnly = { skip: process.platform !== 'win32' };

function rig(t) {
  const directory = mkdtempSync(join(tmpdir(), 'zhiyu-key-test-'));
  const keyPath = join(directory, 'model-key.dpapi.json');
  const running = new Set();
  t.after(async () => {
    for (const app of running) await app.close();
    for (const name of readdirSync(directory)) unlinkSync(join(directory, name));
    rmdirSync(directory);
  });
  return {
    directory, keyPath,
    async start(options = {}) {
      let suppliedKey;
      const app = createApp({
        dbPath: join(directory, 'store.sqlite'), apiKey: '',
        fetchImpl: async (_url, request) => {
          suppliedKey = request.headers.Authorization;
          return new Response(JSON.stringify({choices:[{message:{content:JSON.stringify({action:'answer',reply:'测试衣长为 60 厘米。',reason:'参考测试资料。',sourceIds:['key-test-knowledge']})}}]}));
        }, ...options,
      });
      running.add(app);
      app.server.listen(0, '127.0.0.1');
      await once(app.server, 'listening');
      const base = `http://127.0.0.1:${app.server.address().port}`;
      const request = async (path, body) => {
        const response = await fetch(base + path, {
          method: body === undefined ? 'GET' : 'POST',
          headers: {'X-Local-Token':app.token, 'Content-Type':'application/json'},
          ...(body === undefined ? {} : {body:JSON.stringify(body)}),
        });
        return {status:response.status, data:await response.json()};
      };
      return {
        ...app, request,
        async close() { if (running.delete(app)) await app.close(); },
        async assertUsesKey(expected) {
          const timestamp = new Date().toISOString();
          app.db.prepare('INSERT OR IGNORE INTO knowledge VALUES (?,?,?,?,?,?,?,?)').run('key-test-knowledge',null,'测试衣长','测试衣长为 60 厘米。','尺码版型','approved',timestamp,timestamp);
          const result = await request('/api/preview', {question:'衣长多少'});
          assert.equal(result.status, 200);
          assert.equal(result.data.mode, 'model');
          assert.equal(suppliedKey, `Bearer ${expected}`);
        },
      };
    },
  };
}

test('Windows encrypted key survives service recreation without appearing in files or API state', windowsOnly, async t => {
  const r = rig(t);
  const first = await r.start();
  const saved = await first.request('/api/model/key', {apiKey:fakeKey, remember:true});
  assert.equal(saved.status, 200);
  assert.equal(saved.data.provider.keySource, 'encrypted');
  const protectedText = readFileSync(r.keyPath, 'utf8');
  assert.equal(protectedText.includes(fakeKey), false);
  assert.equal(protectedText.includes(Buffer.from(fakeKey).toString('base64')), false);
  assert.equal(JSON.stringify(saved).includes(fakeKey), false);
  await first.close();
  const restored = await r.start();
  const state = (await restored.request('/api/bootstrap')).data;
  assert.equal(state.provider.configured, true);
  assert.equal(state.provider.keySource, 'encrypted');
  assert.equal(JSON.stringify(state).includes(fakeKey), false);
  await restored.assertUsesKey(fakeKey);
  await restored.close();
  assert.equal(readFileSync(join(r.directory, 'store.sqlite')).includes(Buffer.from(fakeKey)), false);
});

test('disconnect removes saved ciphertext and prevents old environment key returning after restart', windowsOnly, async t => {
  const r = rig(t);
  const first = await r.start();
  await first.request('/api/model/key', {apiKey:fakeKey, remember:true});
  assert.equal((await first.request('/api/model/key', {apiKey:''})).status, 200);
  assert.equal((await first.request('/api/bootstrap')).data.provider.configured, false);
  assert.deepEqual(JSON.parse(readFileSync(r.keyPath, 'utf8')), {version:1, disabled:true});
  await first.close();
  const restarted = await r.start({apiKey:'old-environment-key-for-tests-only'});
  assert.equal((await restarted.request('/api/bootstrap')).data.provider.configured, false);
});

test('temporary replacement clears a remembered key and is not restored on restart', windowsOnly, async t => {
  const r = rig(t);
  const first = await r.start();
  await first.request('/api/model/key', {apiKey:fakeKey, remember:true});
  const replacement = fakeKey + '-temporary';
  const result = await first.request('/api/model/key', {apiKey:replacement, remember:false});
  assert.equal(result.status, 200);
  assert.equal(result.data.provider.keySource, 'session');
  await first.assertUsesKey(replacement);
  await first.close();
  const restarted = await r.start();
  assert.equal((await restarted.request('/api/bootstrap')).data.provider.configured, false);
});

test('damaged protected data produces a safe visible warning and cannot be replaced or cleared', windowsOnly, async t => {
  const r = rig(t);
  const damaged = JSON.stringify({version:1, encrypted:Buffer.from(fakeKey).toString('base64')});
  writeFileSync(r.keyPath, damaged);
  const app = await r.start();
  const state = (await app.request('/api/bootstrap')).data;
  assert.equal(state.provider.configured, false);
  assert.match(state.provider.keyStorageWarning, /无法读取/);
  assert.equal(JSON.stringify(state).includes(fakeKey), false);
  assert.equal(readFileSync(r.keyPath, 'utf8'), damaged);
  for(const body of [{apiKey:fakeKey,remember:true},{apiKey:'',remember:false},{apiKey:fakeKey,remember:false}]){
    const result=await app.request('/api/model/key',body);
    assert.equal(result.status,500);
    assert.equal(JSON.stringify(result).includes(fakeKey),false);
    assert.equal(readFileSync(r.keyPath,'utf8'),damaged);
    const after=(await app.request('/api/bootstrap')).data.provider;
    assert.equal(after.configured,false);assert.match(after.keyStorageWarning,/无法读取/);
  }
  assert.throws(()=>createKeyStore(r.keyPath).load(),/cannot be decrypted/);
});

test('save and clear failures leave the active connection intact and never expose error secrets', async t => {
  const r = rig(t);
  const keyStore = {available:true,load:()=>null,save:()=>{throw new Error(fakeKey);},clear:()=>{throw new Error(fakeKey);}};
  const app = await r.start({apiKey:fakeKey,keyStore});
  for (const body of [{apiKey:fakeKey+'-new',remember:true},{apiKey:'',remember:false}]) {
    const result = await app.request('/api/model/key', body);
    assert.equal(result.status, 500);
    assert.equal(JSON.stringify(result).includes(fakeKey), false);
    assert.equal((await app.request('/api/bootstrap')).data.provider.configured, true);
    await app.assertUsesKey(fakeKey);
  }
});

test('invalid or unsupported persistence requests cannot change the current connection', async t => {
  const r = rig(t);
  const keyStore = {available:false,load:()=>null,save:()=>assert.fail('must not persist'),clear:()=>{}};
  const app = await r.start({apiKey:fakeKey,keyStore});
  for (const body of [{apiKey:fakeKey,remember:'true'},{apiKey:fakeKey,remember:true},{apiKey:'short',remember:false}]) {
    assert.equal((await app.request('/api/model/key', body)).status, 400);
    await app.assertUsesKey(fakeKey);
  }
  assert.equal((await app.request('/api/model/key', {apiKey:fakeKey,remember:false})).status, 200);
});
