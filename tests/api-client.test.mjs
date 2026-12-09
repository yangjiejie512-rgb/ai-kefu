import test from 'node:test';
import assert from 'node:assert/strict';
import { createApiClient } from '../src/api-client.mjs';

const oldToken = 'a'.repeat(48), newToken = 'b'.repeat(48);
const json = (value, status = 200) => new Response(JSON.stringify(value), { status });

test('a hung request times out and the next read can recover', async () => {
  let calls = 0;
  const api = createApiClient({ token: oldToken, getTimeoutMs: 20, fetchImpl: async (_, init) => {
    if (calls++) return json({ ok: true });
    return new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted'))));
  } });
  await assert.rejects(api('/bootstrap'), /连接超时/);
  assert.deepEqual(await api('/bootstrap'), { ok: true });
});

test('a server restart refreshes the read token without reloading the page', async () => {
  const calls = [], tokens = [];
  const api = createApiClient({ token: oldToken, onToken: token => tokens.push(token), fetchImpl: async (url, init) => {
    calls.push([url, init.headers?.['X-Local-Token']]);
    if (url === '/') return new Response(`<meta name="local-token" content="${newToken}">`);
    return init.headers['X-Local-Token'] === oldToken ? json({ error: 'expired' }, 403) : json({ messages: [] });
  } });
  assert.deepEqual(await api('/bootstrap'), { messages: [] });
  assert.deepEqual(tokens, [newToken]);
  assert.deepEqual(calls, [['/api/bootstrap', oldToken], ['/', undefined], ['/api/bootstrap', newToken]]);
});

test('a rejected write updates the session but is never automatically sent again', async () => {
  let writes = 0;
  const api = createApiClient({ token: oldToken, fetchImpl: async (url, init) => {
    if (url === '/') return new Response(`<meta name="local-token" content="${newToken}">`);
    writes++;
    return init.headers['X-Local-Token'] === oldToken ? json({ error: 'expired' }, 403) : json({ ok: true });
  } });
  await assert.rejects(api('/messages', 'POST', { body: 'draft' }), /内容已保留/);
  assert.equal(writes, 1);
  assert.deepEqual(await api('/messages', 'POST', { body: 'draft' }), { ok: true });
  assert.equal(writes, 2);
});

test('an uncertain write timeout never retries the message', async () => {
  let writes = 0;
  const api = createApiClient({ token: oldToken, writeTimeoutMs: 20, fetchImpl: async (_, init) => {
    writes++;
    return new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted'))));
  } });
  await assert.rejects(api('/messages', 'POST', { body: 'draft' }), /核对消息发送状态/);
  assert.equal(writes, 1);
});

test('a second authorization failure stops instead of looping indefinitely', async () => {
  let calls = 0;
  const api = createApiClient({ token: oldToken, fetchImpl: async url => {
    calls++;
    return url === '/' ? new Response(`<meta name="local-token" content="${newToken}">`) : json({ error: 'still rejected' }, 403);
  } });
  await assert.rejects(api('/bootstrap'), /still rejected/);
  assert.equal(calls, 3);
});

test('raw uploads keep the file body and authenticated binary reads return a Blob',async()=>{
  const blob=new Blob(['original file bytes']),calls=[];
  const api=createApiClient({token:oldToken,fetchImpl:async(url,init)=>{
    calls.push({url,init});return init.method==='POST'?json({id:'asset'}):new Response(blob);
  }});
  assert.deepEqual(await api('/chat-assets/upload?kind=file','POST',blob,{raw:true}),{id:'asset'});
  assert.equal(calls[0].init.body,blob);assert.equal(calls[0].init.headers['Content-Type'],'application/octet-stream');
  const read=await api('/chat-assets/asset/content','GET',undefined,{responseFormat:'blob'});
  assert.ok(read instanceof Blob);assert.equal(await read.text(),'original file bytes');
});
