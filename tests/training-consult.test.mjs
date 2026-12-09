import test from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../server/store.mjs';
import { createTrainingConsult } from '../server/training-consult.mjs';

const proposal = { type: 'guidance', title: '简短回答', content: '先回答问题，不反复称呼亲', keywords: [], question: '', answer: '' };
const answer = { reply: '我整理了一条草案，请核对后确认启用。', proposals: [proposal] };
const endpoints = {
  qwen: 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions',
  kimi: 'https://api.moonshot.cn/v1/chat/completions',
  doubao: 'https://ark.cn-beijing.volces.com/api/v3/chat/completions',
};
function fixture(t) {
  const db = openStore(':memory:', false); t.after(() => db.close());
  const model = (provider, id, extra = {}) => db.prepare('UPDATE settings SET value=? WHERE id=1').run(JSON.stringify({ provider, model: id, enableThinking: false, thinkingBudget: 1024, ...extra }));
  model('qwen', 'qwen3.7-flash');
  return { db, model };
}
const jsonResponse = (content = JSON.stringify(answer), finish = 'stop') => new Response(JSON.stringify({ choices: [{ message: { content, reasoning_content: 'PRIVATE-REASONING-NEVER-EXPOSE' }, finish_reason: finish }] }), { headers: { 'Content-Type': 'application/json' } });
function sseResponse({ finish = 'stop', done = true, content = JSON.stringify(answer) } = {}) {
  const events = [
    { choices: [{ index: 0, delta: { reasoning_content: 'PRIVATE-REASONING-NEVER-EXPOSE' } }] },
    { choices: [{ index: 0, delta: { content: content.slice(0, 9) } }] },
    { choices: [{ index: 0, delta: { content: content.slice(9) }, finish_reason: finish }] },
  ];
  const bytes = new TextEncoder().encode(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join('') + (done ? 'data: [DONE]\n\n' : ''));
  let index = 0;
  return new Response(new ReadableStream({ pull(controller) {
    if (index >= bytes.length) return controller.close();
    controller.enqueue(bytes.slice(index, index + 7)); index += 7;
  } }), { headers: { 'Content-Type': 'text/event-stream' } });
}

test('training consult follows the current Qwen/Kimi/Doubao model and fixed provider endpoint on each request', async t => {
  const { db, model } = fixture(t), calls = [], keys = [];
  const consult = createTrainingConsult({ db, getKey: provider => { keys.push(provider); return 'secret-' + provider; }, fetchImpl: async (url, options) => {
    calls.push({ url, options, body: JSON.parse(options.body) });
    return JSON.parse(options.body).stream ? sseResponse() : jsonResponse();
  } });
  const cases = [
    ['qwen', 'qwen3.7-flash'], ['kimi', 'kimi-k3.1-pro'], ['doubao', 'doubao-seed-2-1-lite-260915'], ['doubao', 'ep-20261127-example'],
  ];
  for (const [provider, id] of cases) {
    model(provider, id, { endpoint: 'https://untrusted.invalid/chat', baseUrl: 'https://untrusted.invalid', modelProfiles: { [id]: { endpoint: 'https://untrusted.invalid/profile' } } });
    const result = await consult({ messages: [{ role: 'user', content: '回复尽量简短' }] });
    const call = calls.at(-1);
    assert.equal(call.url, endpoints[provider]); assert.equal(call.body.model, id);
    assert.equal(call.options.headers.Authorization, 'Bearer secret-' + provider);
    assert.equal(call.options.method, 'POST'); assert.equal(call.options.redirect, 'error');
    assert.equal(call.options.signal.aborted, false); assert.ok((call.body.max_tokens || call.body.max_completion_tokens) >= 2600);
    assert.equal(result.model, id); assert.equal(result.provider, provider); assert.deepEqual(result.proposals, [proposal]);
    assert.doesNotMatch(JSON.stringify(result), /secret-|PRIVATE-REASONING/);
  }
  assert.deepEqual(keys, cases.map(([provider]) => provider));
});

test('training consult sends draft-only instructions and whitelists owner history/rule fields', async t => {
  const { db } = fixture(t); let request;
  const consult = createTrainingConsult({ db, getKey: () => 'PRIVATE-HEADER-KEY', fetchImpl: async (_url, options) => { request = JSON.parse(options.body); return jsonResponse(); } });
  const messages = Array.from({ length: 28 }, (_, i) => ({ role: i === 10 ? 'system' : i % 2 ? 'assistant' : 'user', content: '消息' + i, password: 'PRIVATE-MESSAGE-FIELD' }));
  await consult({ scope: { accountId: 'shop-a', productId: 'product-a' }, messages,
    approvedRules: [{ ...proposal, id: 'PRIVATE-RAW-ID', apiKey: 'PRIVATE-RULE-KEY', createdBy: 'PRIVATE-CREATOR' }] });
  assert.equal(request.messages.length, 2); assert.equal(request.messages[0].role, 'system');
  const instruction = request.messages[0].content;
  assert.match(instruction, /只提出规则草案/); assert.match(instruction, /确认启用/); assert.match(instruction, /禁止声称已训练成功/);
  assert.match(instruction, /不访问商家后台、不联系买家、不执行退款/); assert.match(instruction, /23:00到08:00/);
  const data = JSON.parse(request.messages[1].content);
  assert.deepEqual(data.scope, { accountId: 'shop-a', productId: 'product-a' });
  assert.equal(data.history[0].content, '消息4'); assert.equal(data.history.length, 23);
  assert.ok(data.history.every(row => ['user', 'assistant'].includes(row.role)));
  assert.deepEqual(data.approvedRules, [proposal]);
  assert.doesNotMatch(JSON.stringify(request), /PRIVATE-HEADER-KEY|PRIVATE-MESSAGE-FIELD|PRIVATE-RULE-KEY|PRIVATE-RAW-ID|PRIVATE-CREATOR/);
});

test('training consult drops SSE reasoning while correctly joining split UTF-8 JSON and accepting fenced final JSON', async t => {
  const { db, model } = fixture(t); model('kimi', 'kimi-k3.1-pro');
  const consult = createTrainingConsult({ db, getKey: () => 'PRIVATE-KEY', fetchImpl: async () => sseResponse({ content: '```json\n' + JSON.stringify(answer) + '\n```' }) });
  const result = await consult();
  assert.equal(result.reply, answer.reply); assert.deepEqual(result.proposals, [proposal]);
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE-REASONING|PRIVATE-KEY|reasoning_content/);
});

test('training consult missing credentials and invalid models fail before contacting a provider', async t => {
  const { db, model } = fixture(t); let fetches = 0;
  const consult = createTrainingConsult({ db, getKey: () => null, fetchImpl: async () => { fetches++; throw Error('must not fetch'); } });
  await assert.rejects(consult(), error => error.status === 409 && /先在模型设置连接/.test(error.message));
  model('doubao', 'https://untrusted.invalid/model');
  await assert.rejects(consult(), error => error.status === 409 && /模型配置不可用/.test(error.message));
  assert.equal(fetches, 0);
});

test('training consult malformed JSON, truncated replies and provider errors expose only safe generic failures', async t => {
  const { db, model } = fixture(t);
  const cases = [
    { label: 'bad JSON', response: () => jsonResponse('PRIVATE-SECRET malformed JSON'), message: /格式无法核对/ },
    { label: 'truncated JSON', response: () => jsonResponse('{"reply":"PRIVATE-SECRET', 'length'), message: /没有完整结束/ },
    { label: 'HTTP error', response: () => new Response('PRIVATE-SECRET provider stack trace', { status: 401 }), message: /暂时未正常返回/ },
    { label: 'network error', response: () => { throw Error('PRIVATE-SECRET TLS failure https://private-host'); }, message: /暂时未正常返回/ },
    { label: 'invalid schema', response: () => jsonResponse(JSON.stringify({ reply: 'PRIVATE-SECRET', proposals: 'bad' })), message: /内容不完整/ },
  ];
  for (const row of cases) {
    const consult = createTrainingConsult({ db, getKey: () => 'PRIVATE-SECRET-KEY', fetchImpl: async () => row.response() });
    await assert.rejects(consult(), error => { assert.equal(error.status, 502, row.label); assert.match(error.message, row.message); assert.doesNotMatch(error.message, /PRIVATE-|private-host|stack trace/); return true; });
  }
  model('kimi', 'kimi-k3.1-pro');
  for (const options of [{ done: false }, { finish: 'length' }]) {
    const consult = createTrainingConsult({ db, getKey: () => 'PRIVATE-KEY', fetchImpl: async () => sseResponse(options) });
    await assert.rejects(consult(), error => error.status === 502 && !/PRIVATE-/.test(error.message) && /未启用任何新约定/.test(error.message));
  }
});
