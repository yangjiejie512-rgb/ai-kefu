import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createApp } from '../server/app.mjs';
import { readSettings, now } from '../server/store.mjs';
import { supportRouteAllowed } from '../server/access.mjs';

// Synthetic credentials only. No vendor network request is made by these tests.
const keys = {
  qwen: 'synthetic-qwen-credential-for-http-tests',
  kimi: 'synthetic-kimi-credential-for-http-tests',
  doubao: 'synthetic-doubao-credential-for-http-tests',
};
const models = { qwen: 'qwen3.7-flash', kimi: 'kimi-k3.1-pro', doubao: 'doubao-seed-2-1-lite-260915' };
const urls = {
  qwen: 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions',
  kimi: 'https://api.moonshot.cn/v1/chat/completions',
  doubao: 'https://ark.cn-beijing.volces.com/api/v3/chat/completions',
};
const answer = { action: 'answer', answerScope: 'knowledge', knowledgeCoverage: 'complete', reply: '测试款衣长 60 厘米。', reason: '依据已审核资料。', sourceIds: ['provider-sizing'] };

function mockStore() {
  let saved = null;
  const calls = { save: 0, clear: 0 };
  const store = {
    available: true, failSave: false, failClear: false, calls,
    load: () => saved,
    save(apiKey) { calls.save++; if (store.failSave) throw new Error('synthetic storage failure'); saved = { apiKey }; },
    clear() { calls.clear++; if (store.failClear) throw new Error('synthetic storage failure'); saved = { disabled: true }; },
  };
  return store;
}

function completion(stream) {
  if (!stream) return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(answer) }, finish_reason: 'stop' }], usage: { prompt_tokens: 100, completion_tokens: 30 } }));
  const chunks = [
    { choices: [{ index: 0, delta: { reasoning_content: 'private-reasoning-must-not-be-returned' }, finish_reason: null }] },
    { choices: [{ index: 0, delta: { content: JSON.stringify(answer) }, finish_reason: null }] },
    { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
    { choices: [], usage: { prompt_tokens: 100, completion_tokens: 30, completion_tokens_details: { reasoning_tokens: 20 } } },
  ];
  return new Response(chunks.map(chunk => `data: ${JSON.stringify(chunk)}\n\n`).join('') + 'data: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
}

function wav() {
  const bytes = Buffer.alloc(48);
  bytes.write('RIFF'); bytes.writeUInt32LE(40, 4); bytes.write('WAVEfmt ', 8); bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22); bytes.writeUInt32LE(16000, 24);
  bytes.writeUInt32LE(32000, 28); bytes.writeUInt16LE(2, 32); bytes.writeUInt16LE(16, 34);
  bytes.write('data', 36); bytes.writeUInt32LE(4, 40);
  return bytes;
}

function noCredentials(value, extra = []) {
  const serialized = JSON.stringify(value);
  for (const secret of [...Object.values(keys), ...extra]) assert.ok(!serialized.includes(secret), 'public state must omit credentials');
}

async function fixture(t, { initialKeys = keys } = {}) {
  const stores = Object.fromEntries(Object.keys(keys).map(id => [id, mockStore()]));
  const outgoing = [];
  const app = createApp({
    dbPath: ':memory:', seed: false, apiKey: '', keyStore: stores.qwen,
    providerKeyStores: { kimi: stores.kimi, doubao: stores.doubao },
    // Explicit empty values also isolate this suite from host environment keys.
    providerApiKeys: { qwen: '', kimi: '', doubao: '', ...initialKeys },
    fetchImpl: async (url, init) => {
      const payload = JSON.parse(init.body);
      outgoing.push({ url: String(url), headers: init.headers, payload });
      if (payload.model === 'qwen3-tts-flash') return new Response(JSON.stringify({ output: { audio: { data: wav().toString('base64') } } }));
      if (payload.model === 'qwen3-asr-flash') return new Response(JSON.stringify({ choices: [{ message: { content: '测试语音内容。' } }] }));
      return completion(payload.stream);
    },
  });
  t.after(() => app.close());
  app.db.prepare('INSERT INTO knowledge VALUES (?,?,?,?,?,?,?,?)').run('provider-sizing', null, '测试衣长', '测试款衣长 60 厘米。', '尺码版型', 'approved', now(), now());
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  const base = `http://127.0.0.1:${app.server.address().port}`;
  async function request(path, method = 'GET', body, cookie) {
    const response = await fetch(base + path, {
      method, headers: { 'X-Local-Token': app.token, 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, data: await response.json(), cookie: response.headers.get('set-cookie')?.split(';')[0] };
  }
  const select = (provider, extra = {}) => request('/api/model-config', 'PUT', { provider, model: models[provider], ...extra });
  const preview = () => request('/api/preview', 'POST', { question: '测试款衣长是多少' });
  return { app, stores, outgoing, request, select, preview };
}

test('HTTP selection routes Qwen, Kimi and Doubao to their own official endpoint and credential', async t => {
  const f = await fixture(t);
  for (const provider of ['qwen', 'kimi', 'doubao']) {
    const selected = await f.select(provider);
    assert.equal(selected.status, 200);
    assert.equal(selected.data.settings.provider, provider);
    assert.equal(selected.data.provider.selectedProvider, provider);
    for (const id of Object.keys(keys)) assert.equal(selected.data.provider.providers[id].configured, true);
    noCredentials(selected.data);
    const before = f.outgoing.length;
    const result = await f.preview();
    assert.equal(result.status, 200);
    assert.equal(result.data.model, models[provider]);
    assert.equal(result.data.reply, answer.reply);
    assert.equal(f.outgoing.length, before + 1);
    const sent = f.outgoing.at(-1);
    assert.equal(sent.url, urls[provider]);
    assert.equal(sent.payload.model, models[provider]);
    assert.ok(sent.headers.Authorization === `Bearer ${keys[provider]}`, 'only the selected provider credential may be sent');
    assert.ok(!JSON.stringify(result.data).includes('private-reasoning'));
    noCredentials(result.data);
    if (provider === 'kimi') {
      assert.equal(sent.payload.reasoning_effort, 'low');
      assert.equal('thinking' in sent.payload, false);
      assert.equal('enable_thinking' in sent.payload, false);
    }
    if (provider === 'doubao') {
      assert.deepEqual(sent.payload.thinking, { type: 'enabled' });
      assert.equal('thinking_budget' in sent.payload, false);
    }
  }
  const state = await f.request('/api/bootstrap');
  noCredentials(state.data);
  noCredentials(readSettings(f.app.db));
});

test('an unconfigured Kimi selection never borrows the configured Qwen credential', async t => {
  const f = await fixture(t, { initialKeys: { qwen: keys.qwen } });
  assert.equal((await f.select('kimi')).status, 200);
  const result = await f.preview();
  assert.equal(result.status, 200);
  assert.equal(result.data.mode, 'local');
  assert.equal(result.data.model, null);
  assert.equal(f.outgoing.length, 0);
  const state = (await f.request('/api/bootstrap')).data.provider;
  assert.equal(state.selectedProvider, 'kimi');
  assert.equal(state.configured, false);
  assert.equal(state.providers.qwen.configured, true);
  assert.equal(state.providers.kimi.configured, false);
  noCredentials(state);
});

test('custom ep IDs use the fixed Beijing endpoint and cannot supply a private URL', async t => {
  const f = await fixture(t);
  const model = 'ep-20261126123456-mock';
  const selected = await f.select('doubao', { model, url: 'https://private.invalid/chat', baseUrl: 'http://127.0.0.1:1/private' });
  assert.equal(selected.status, 200);
  assert.equal(selected.data.settings.model, model);
  assert.equal('url' in selected.data.settings, false);
  assert.equal('baseUrl' in selected.data.settings, false);
  const result = await f.preview();
  assert.equal(result.status, 200);
  assert.equal(result.data.reply, answer.reply);
  const sent = f.outgoing.at(-1);
  assert.equal(sent.url, urls.doubao);
  assert.equal(sent.payload.model, model);
  assert.ok(sent.headers.Authorization === `Bearer ${keys.doubao}`);
  for (const parameter of ['url', 'baseUrl', 'response_format', 'thinking', 'thinking_budget', 'reasoning_effort']) assert.equal(parameter in sent.payload, false, parameter);
  const before = readSettings(f.app.db);
  for (const badModel of ['https://private.invalid/chat', 'ep-valid/../chat', 'ep-valid?host=private', 'ep-test\r\nAuthorization: bad']) {
    const invalid = await f.select('doubao', { model: badModel });
    assert.equal(invalid.status, 400);
    assert.deepEqual(readSettings(f.app.db), before);
  }
  assert.equal(f.outgoing.length, 1);
});

test('saving a model without a key preserves each connection; clearing affects only the named vendor', async t => {
  const f = await fixture(t);
  const replacement = 'synthetic-replacement-kimi-http-credential';
  const saved = await f.select('kimi', { reasoningEffort: 'high', apiKey: replacement, remember: true });
  assert.equal(saved.status, 200);
  assert.equal(saved.data.provider.providers.kimi.keySource, 'encrypted');
  assert.equal(f.stores.kimi.calls.save, 1);
  assert.equal(f.stores.qwen.calls.save, 0);
  assert.equal(f.stores.doubao.calls.save, 0);
  noCredentials(saved.data, [replacement]);
  assert.equal((await f.select('doubao')).status, 200);
  assert.equal((await f.select('kimi')).status, 200);
  assert.equal(f.stores.kimi.calls.clear, 0);
  assert.equal(f.stores.kimi.calls.save, 1);
  assert.equal((await f.preview()).status, 200);
  assert.ok(f.outgoing.at(-1).headers.Authorization === `Bearer ${replacement}`);
  const cleared = await f.request('/api/model/key', 'POST', { provider: 'doubao', apiKey: '' });
  assert.equal(cleared.status, 200);
  assert.equal(cleared.data.provider.selectedProvider, 'kimi');
  assert.equal(cleared.data.provider.providers.doubao.configured, false);
  assert.equal(cleared.data.provider.providers.kimi.configured, true);
  assert.equal(cleared.data.provider.providers.qwen.configured, true);
  assert.equal(f.stores.doubao.calls.clear, 1);
  assert.equal(f.stores.kimi.calls.clear, 0);
  noCredentials(cleared.data, [replacement]);
});

test('invalid provider, model, thinking and key input leave settings and active connections unchanged', async t => {
  const f = await fixture(t);
  const before = readSettings(f.app.db);
  for (const body of [
    { provider: 'other', model: models.kimi },
    { provider: 'kimi', model: models.qwen },
    { provider: 'qwen', model: 'qwen-unsupported' },
    { provider: 'kimi', model: models.kimi, enableThinking: false },
    { provider: 'kimi', model: models.kimi, reasoningEffort: 'medium' },
    { provider: 'kimi', model: models.kimi, apiKey: 'short', remember: true },
    { provider: 'kimi', model: models.kimi, apiKey: keys.kimi, remember: 'true' },
  ]) {
    const result = await f.request('/api/model-config', 'PUT', body);
    assert.equal(result.status, 400);
    assert.deepEqual(readSettings(f.app.db), before);
    noCredentials(result.data);
  }
  const badKeyProvider = await f.request('/api/model/key', 'POST', { provider: 'other', apiKey: '' });
  assert.equal(badKeyProvider.status, 400);
  for (const store of Object.values(f.stores)) assert.deepEqual(store.calls, { save: 0, clear: 0 });
  assert.equal((await f.preview()).status, 200);
  assert.ok(f.outgoing.at(-1).headers.Authorization === `Bearer ${keys.qwen}`);
});

test('key persistence failures roll back model selection and preserve the prior provider credential', async t => {
  const f = await fixture(t);
  f.stores.kimi.failSave = true;
  const before = readSettings(f.app.db);
  const replacement = 'synthetic-kimi-credential-that-is-not-saved';
  const failedSave = await f.select('kimi', { apiKey: replacement, remember: true });
  assert.equal(failedSave.status, 500);
  assert.deepEqual(readSettings(f.app.db), before);
  noCredentials(failedSave.data, [replacement]);
  const state = (await f.request('/api/bootstrap')).data.provider;
  assert.equal(state.selectedProvider, 'qwen');
  assert.equal(state.providers.kimi.keySource, 'environment');
  assert.equal((await f.preview()).status, 200);
  assert.ok(f.outgoing.at(-1).headers.Authorization === `Bearer ${keys.qwen}`);
  // No key field means no storage mutation, even if that provider's store fails.
  assert.equal((await f.select('kimi')).status, 200);
  assert.equal((await f.preview()).status, 200);
  assert.ok(f.outgoing.at(-1).headers.Authorization === `Bearer ${keys.kimi}`);
  f.stores.kimi.failClear = true;
  const failedClear = await f.request('/api/model/key', 'POST', { provider: 'kimi', apiKey: '' });
  assert.equal(failedClear.status, 500);
  assert.equal((await f.request('/api/bootstrap')).data.provider.providers.kimi.configured, true);
  assert.equal((await f.preview()).status, 200);
  assert.ok(f.outgoing.at(-1).headers.Authorization === `Bearer ${keys.kimi}`);
  noCredentials(failedClear.data);
});

test('switching vendors restores independent model reasoning profiles through HTTP', async t => {
  const f = await fixture(t);
  assert.equal((await f.select('qwen', { enableThinking: false, thinkingBudget: 512 })).status, 200);
  assert.equal((await f.select('kimi', { reasoningEffort: 'max' })).status, 200);
  assert.equal((await f.select('doubao', { enableThinking: false, reasoningEffort: 'high' })).status, 200);
  const qwen = await f.select('qwen');
  assert.equal(qwen.data.settings.enableThinking, false);
  assert.equal(qwen.data.settings.thinkingBudget, 512);
  const kimi = await f.select('kimi');
  assert.equal(kimi.data.settings.enableThinking, true);
  assert.equal(kimi.data.settings.reasoningEffort, 'max');
  const doubao = await f.select('doubao');
  assert.equal(doubao.data.settings.enableThinking, false);
  assert.equal(doubao.data.settings.reasoningEffort, 'high');
  const state = (await f.request('/api/bootstrap')).data;
  assert.equal(state.settings.modelProfiles[models.qwen].thinkingBudget, 512);
  assert.equal(state.settings.modelProfiles[models.kimi].reasoningEffort, 'max');
  assert.equal(state.settings.modelProfiles[models.doubao].enableThinking, false);
  noCredentials(state);
});

test('speech stays on Qwen after changing the text provider and refuses to borrow another key', async t => {
  const f = await fixture(t);
  assert.equal((await f.select('kimi')).status, 200);
  const generated = await f.request('/api/speech/synthesize', 'POST', { text: '测试语音回复。' });
  assert.equal(generated.status, 201);
  assert.equal(generated.data.kind, 'audio');
  const synthesis = f.outgoing.at(-1);
  assert.equal(new URL(synthesis.url).hostname, 'dashscope.aliyuncs.com');
  assert.equal(synthesis.payload.model, 'qwen3-tts-flash');
  assert.ok(synthesis.headers.Authorization === `Bearer ${keys.qwen}`);
  const transcribed = await f.request('/api/speech/transcribe', 'POST', { assetId: generated.data.id });
  assert.equal(transcribed.status, 200);
  assert.equal(transcribed.data.text, '测试语音内容。');
  const transcription = f.outgoing.at(-1);
  assert.equal(transcription.url, urls.qwen);
  assert.equal(transcription.payload.model, 'qwen3-asr-flash');
  assert.ok(transcription.headers.Authorization === `Bearer ${keys.qwen}`);
  assert.equal((await f.request('/api/model/key', 'POST', { provider: 'qwen', apiKey: '' })).status, 200);
  const before = f.outgoing.length;
  const refused = await f.request('/api/speech/synthesize', 'POST', { text: '不应发出请求。' });
  assert.equal(refused.status, 409);
  assert.equal(f.outgoing.length, before);
  const state = (await f.request('/api/bootstrap')).data.provider;
  assert.equal(state.selectedProvider, 'kimi');
  assert.equal(state.configured, true);
  assert.equal(state.speechProvider, 'qwen');
  assert.equal(state.speechConfigured, false);
  noCredentials(state);
});

test('only the owner may change model configuration or any provider credential', async t => {
  const f = await fixture(t);
  assert.equal(supportRouteAllowed('PUT', '/api/model-config'), false);
  assert.equal(supportRouteAllowed('POST', '/api/model/key'), false);
  const status = await f.request('/api/access/status');
  const owner = await f.request('/api/access/setup', 'POST', { username: 'provider_owner', password: 'synthetic-owner-password-for-http', setupToken: status.data.setupToken });
  assert.equal(owner.status, 201);
  const support = await f.request('/api/access/users', 'POST', { username: 'provider_support', displayName: '模型权限测试客服', password: 'synthetic-support-password-http' }, owner.cookie);
  assert.equal(support.status, 201);
  const login = await f.request('/api/access/login', 'POST', { username: 'provider_support', password: 'synthetic-support-password-http' });
  assert.equal(login.status, 200);
  const before = readSettings(f.app.db);
  for (const [path, method, body] of [
    ['/api/model-config', 'PUT', { provider: 'kimi', model: models.kimi }],
    ['/api/model/key', 'POST', { provider: 'qwen', apiKey: '' }],
    ['/api/model/key', 'POST', { provider: 'doubao', apiKey: keys.doubao, remember: true }],
  ]) {
    const denied = await f.request(path, method, body, login.cookie);
    assert.equal(denied.status, 403);
    assert.equal(denied.data.code, 'ACCESS_FORBIDDEN');
    assert.deepEqual(readSettings(f.app.db), before);
    noCredentials(denied.data);
  }
  for (const store of Object.values(f.stores)) assert.deepEqual(store.calls, { save: 0, clear: 0 });
  const allowed = await f.request('/api/model-config', 'PUT', { provider: 'kimi', model: models.kimi }, owner.cookie);
  assert.equal(allowed.status, 200);
  assert.equal(allowed.data.settings.provider, 'kimi');
  noCredentials(allowed.data);
  assert.equal(f.outgoing.length, 0);
});
