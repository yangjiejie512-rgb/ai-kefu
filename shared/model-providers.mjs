// Chat endpoints are a fixed allowlist. Model IDs never become URLs.
export const PROVIDERS = Object.freeze([
  Object.freeze({
    id: 'qwen', name: '通义千问 · 阿里云百炼', region: '中国内地 · 北京',
    url: 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions',
    consoleUrl: 'https://bailian.console.aliyun.com/',
    docsUrl: 'https://help.aliyun.com/zh/model-studio/models',
    defaultModel: 'qwen3.7-flash', customModels: false,
  }),
  Object.freeze({
    id: 'kimi', name: 'Kimi · 月之暗面', region: '中国内地 · 官方 API',
    url: 'https://api.moonshot.cn/v1/chat/completions',
    consoleUrl: 'https://platform.moonshot.cn/console/api-keys',
    docsUrl: 'https://platform.kimi.com/docs/models',
    defaultModel: 'kimi-k3.1-pro', customModels: true,
    customModelPlaceholder: '例如 kimi-k3.1-pro',
    customModelNote: '填写官方模型 ID；新版本的能力与账号权限以 Kimi 控制台为准。旧型号可能已下线。',
  }),
  Object.freeze({
    id: 'doubao', name: '豆包 · 火山方舟', region: '中国内地 · 北京',
    url: 'https://ark.cn-beijing.volces.com/api/v3/chat/completions',
    consoleUrl: 'https://ark.volcengine.com/region:cn-beijing/apikey',
    docsUrl: 'https://docs.volcengine.com/docs/ark/model-list?lang=zh',
    defaultModel: 'doubao-seed-2-1-lite-260915', customModels: true,
    customModelPlaceholder: '例如 ep-20261126123456-example 或官方文字模型 ID',
    customModelNote: '支持北京地域 ep-* 接入点；能力由其实际底模决定，需已开通该模型。',
  }),
]);

export const getProvider = id => PROVIDERS.find(provider => provider.id === id);

// Plain lower-case model identifiers only: no path, query, whitespace or URL syntax.
// The prefix also prevents sending a different vendor's model to the selected vendor.
export function isValidCustomModelId(id, provider) {
  if (typeof id !== 'string' || id.length > 128 || !/^[a-z0-9]+(?:[.-][a-z0-9]+)*$/.test(id)) return false;
  if (provider === 'kimi') return /^(?:kimi|moonshot)-/.test(id);
  if (provider === 'doubao') return /^(?:ep|doubao)-/.test(id) && !/^doubao-(?:seedream|seedance|embedding|vision|speech|tts|asr)(?:-|$)/.test(id);
  return false;
}

export function providerForModel(id, provider) {
  const inferred = typeof id === 'string' && (id.startsWith('qwen') ? 'qwen'
    : /^(?:kimi|moonshot)-/.test(id) ? 'kimi'
      : /^(?:doubao|ep)-/.test(id) ? 'doubao' : undefined);
  if (!inferred || (provider !== undefined && provider !== inferred)) return undefined;
  return getProvider(inferred);
}
