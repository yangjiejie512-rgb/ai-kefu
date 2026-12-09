import test from 'node:test';
import assert from 'node:assert/strict';
import { PROVIDERS, getProvider, providerForModel, isValidCustomModelId } from '../shared/model-providers.mjs';
import { MODEL_CATALOG, getModel, effortsForModel, modelProfile, modelRequestOptions, resolveModelRequest } from '../shared/model-catalog.mjs';

test('each catalog model has an explicit vendor, version and fixed official endpoint', () => {
  assert.deepEqual(PROVIDERS.map(p => p.id), ['qwen', 'kimi', 'doubao']);
  assert.equal(MODEL_CATALOG.filter(m => m.provider === 'qwen').length, 17);
  for (const info of MODEL_CATALOG) {
    assert.ok(info.label && info.version && info.note, info.id);
    assert.equal(getModel(info.id, info.provider), info);
    assert.equal(providerForModel(info.id)?.id, info.provider);
    const request = resolveModelRequest({ provider: info.provider, model: info.id });
    assert.equal(request.provider, info.provider);
    assert.equal(request.id, info.id);
    assert.equal(request.params.model, info.id);
    assert.equal(request.url, getProvider(info.provider).url);
  }
  assert.deepEqual(MODEL_CATALOG.filter(m => m.provider === 'kimi').map(m => m.id), [
    'kimi-k3.1-pro', 'kimi-k3.1-pro-highspeed', 'kimi-k3',
  ]);
});

test('Qwen request options preserve previous token budget and effort behavior', () => {
  assert.deepEqual(modelRequestOptions({ model: 'qwen3.7-flash', enableThinking: true, thinkingBudget: 512 }), {
    params: { model: 'qwen3.7-flash', temperature: 0.2, enable_thinking: true, thinking_budget: 512, max_completion_tokens: 1212, response_format: { type: 'json_object' } },
    thinking: true,
  });
  const omni = resolveModelRequest({ model: 'qwen3.8-omni-flash', enableThinking: false });
  assert.equal(omni.params.reasoning_effort, 'none');
  assert.deepEqual(omni.params.modalities, ['text']);
  assert.equal(omni.params.max_tokens, 700);
  assert.equal(omni.timeoutMs, 25000);
  const legacy = modelRequestOptions({ model: 'qwen-plus', enableThinking: true });
  assert.equal('response_format' in legacy.params, false);
  assert.equal(legacy.params.max_tokens, 700);
});

test('current Kimi models always think and use K3 parameters without Qwen controls', () => {
  for (const model of ['kimi-k3.1-pro', 'kimi-k3.1-pro-highspeed', 'kimi-k3']) {
    for (const reasoningEffort of ['low', 'high', 'max']) {
      const request = resolveModelRequest({ provider: 'kimi', model, enableThinking: false, reasoningEffort, thinkingBudget: 512 });
      assert.equal(request.url, 'https://api.moonshot.cn/v1/chat/completions');
      assert.equal(request.thinking, true);
      assert.equal(request.params.reasoning_effort, reasoningEffort);
      assert.equal(request.params.max_tokens, 16384);
      assert.equal(request.params.stream_options.include_usage, true);
      assert.deepEqual(request.params.response_format, { type: 'json_object' });
      for (const field of ['temperature', 'thinking', 'enable_thinking', 'thinking_budget', 'max_completion_tokens', 'modalities']) assert.equal(field in request.params, false, field);
    }
  }
  assert.deepEqual(effortsForModel('kimi-k3.1-pro'), ['low', 'high', 'max']);
  assert.equal(modelProfile({ model: 'kimi-k3.1-pro', reasoningEffort: 'medium' }).reasoningEffort, 'low');
});

test('Doubao uses thinking.type and the documented combined completion limit', () => {
  for (const info of MODEL_CATALOG.filter(m => m.provider === 'doubao')) {
    const request = resolveModelRequest({ provider: 'doubao', model: info.id, enableThinking: true, reasoningEffort: 'high', thinkingBudget: 512 });
    assert.equal(request.url, 'https://ark.cn-beijing.volces.com/api/v3/chat/completions');
    assert.equal(request.thinking, true);
    assert.deepEqual(request.params.thinking, { type: 'enabled' });
    assert.equal(request.params.reasoning_effort, 'high');
    assert.equal(request.params.max_completion_tokens, 16384);
    assert.equal(request.params.stream_options.include_usage, true);
    assert.deepEqual(request.params.response_format, { type: 'json_object' });
    for (const field of ['enable_thinking', 'thinking_budget', 'temperature', 'max_tokens', 'modalities']) assert.equal(field in request.params, false, field);
    const fast = resolveModelRequest({ provider: 'doubao', model: info.id, enableThinking: false });
    assert.equal(fast.thinking, false);
    assert.deepEqual(fast.params.thinking, { type: 'disabled' });
    assert.equal(fast.params.max_completion_tokens, 700);
    assert.equal('reasoning_effort' in fast.params, false);
  }
});

test('custom endpoint and official model IDs preserve their value without assuming capabilities', () => {
  for (const [provider, model] of [
    ['doubao', 'ep-20261126123456-example'],
    ['doubao', 'doubao-seed-2-1-lite-261126'],
    ['kimi', 'kimi-k3.2-pro-261126'],
  ]) {
    assert.equal(isValidCustomModelId(model, provider), true);
    const info = getModel(model, provider);
    assert.equal(info.thinking, 'unknown');
    assert.equal(info.thinkingControl, 'none');
    assert.equal(info.custom, true);
    const request = resolveModelRequest({ provider, model, enableThinking: true, url: 'https://evil.invalid', baseUrl: 'https://evil.invalid' });
    assert.equal(request.url, getProvider(provider).url);
    assert.equal(request.thinking, null);
    assert.deepEqual(request.params, { model, max_tokens: 16384 });
  }
  const request = resolveModelRequest({ provider: 'doubao', model: 'custom', customModelId: 'ep-test-123' });
  assert.equal(request.params.model, 'ep-test-123');
});

test('invalid IDs and vendor mismatches are rejected before an outgoing request is possible', () => {
  for (const model of [
    '', 'https://evil.invalid/v1', '//evil.invalid', 'ep-abc/../../v1', 'ep-abc?token=1', 'ep-abc#fragment',
    'ep-abc\r\nAuthorization: key', ' ep-valid', 'ep-valid ', 'ep-a_b', 'ep-', 'ep-abc.',
    'EP-test', 'kimi-test@evil.invalid', 'kimi-test:443', `kimi-${'a'.repeat(129)}`,
    'doubao-seedream-5-0-261128', 'doubao-seedance-2-0', 'qwen3.8-plus',
  ]) {
    assert.equal(getModel(model), undefined, JSON.stringify(model));
    assert.throws(() => resolveModelRequest({ model }), /Unsupported model/);
  }
  for (const [provider, model] of [['qwen', 'kimi-k3'], ['kimi', 'ep-abc'], ['doubao', 'qwen3.7-flash'], ['untrusted', 'qwen3.7-flash']]) {
    assert.equal(getModel(model, provider), undefined);
    assert.throws(() => resolveModelRequest({ provider, model }), /Unsupported model/);
  }
});

test('profiles restore vendor-specific reasoning values without changing Qwen profiles', () => {
  const settings = { model: 'qwen3.7-flash', enableThinking: false, thinkingBudget: 512, modelProfiles: {
    'kimi-k3.1-pro': { enableThinking: false, reasoningEffort: 'max' },
    'doubao-seed-2-1-lite-260915': { enableThinking: false, reasoningEffort: 'high' },
  } };
  assert.deepEqual(modelProfile(settings), { enableThinking: false, thinkingBudget: 512, reasoningEffort: 'low' });
  assert.deepEqual(modelProfile(settings, 'kimi-k3.1-pro'), { enableThinking: true, thinkingBudget: 1024, reasoningEffort: 'max' });
  assert.deepEqual(modelProfile(settings, 'doubao-seed-2-1-lite-260915'), { enableThinking: false, thinkingBudget: 1024, reasoningEffort: 'high' });
});
