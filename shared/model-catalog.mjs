import { getProvider, providerForModel, isValidCustomModelId } from './model-providers.mjs';

// Qwen entries retain the previously verified 2026-11-24 behavior.
// Kimi / Doubao checked against their official catalogs on 2026-11-26; see docs/provider-catalog-20261126.md.
export const CATALOG_CHECKED_AT = '2026-11-26';
export const THINKING_BUDGETS = [512, 1024, 2048];
export const THINKING_EFFORTS = ['low', 'medium', 'xhigh'];
const model = (id, group, note, extra = {}) => ({
  id, provider: 'qwen', label: id, version: id.replace(/^qwen-?/, ''), group, note, thinking: 'optional', thinkingControl: 'budget',
  stream: false, tokenLimit: 'total', jsonThinking: true, ...extra,
});
const kimi = (id, label, version, note) => ({
  id, provider: 'kimi', label, version, group: 'Kimi · 官方文字问答', note,
  thinking: 'required', thinkingControl: 'effort', reasoningEfforts: ['low', 'high', 'max'],
  stream: true, tokenLimit: 'total', jsonThinking: true, maxOutputTokens: 16384,
});
const doubao = (id, label, version, note) => ({
  id, provider: 'doubao', label, version, group: '豆包 · 官方文字问答', note,
  thinking: 'optional', thinkingControl: 'effort', reasoningEfforts: ['low', 'medium', 'high'],
  stream: true, tokenLimit: 'total', jsonThinking: true, maxOutputTokens: 16384,
});
export const MODEL_CATALOG = [
  model('qwen3.7-flash', '日常客服 · Flash', '建议起步：开启思考，先用 1024 Token 预算。'),
  model('qwen3.8-flash', '日常客服 · Flash', '新版 Flash，可与 3.7 Flash 用相同问题比较效果和用量。'),
  model('qwen3.7-plus', '综合能力 · Plus', '适合尝试更复杂的问题，建议与 Flash 对比后选用。'),
  model('qwen4-max', '复杂问题 · Max', '旗舰模型，费用较高；日常固定问答通常不需要。'),
  model('qwen3.8-max', '复杂问题 · Max', '3.8 Max 常用名称，思考可开关。'),
  model('qwen3.7-max', '复杂问题 · Max', '3.7 Max 常用名称，思考可开关。'),
  model('qwen3.8-27b', '开源模型 · 官方 API', '通过百炼调用，本机无需安装模型；使用流式接收。', { stream: true, tokenLimit: 'answer' }),
  model('qwen3.8-2.4t-a95b', '开源模型 · 官方 API', '官方思考文档标为仅思考模型，不能关闭思考。', { thinking: 'required', stream: true, tokenLimit: 'answer' }),
  model('qwen3.8-omni-flash', 'Omni · 当前仅文字问答', '本系统目前只接入文字；选择此型号不会自动开启图片或语音接待。思考力度不是 Token 或费用上限。', { thinkingControl: 'effort', stream: true, tokenLimit: 'answer', textOnly: true }),
  model('qwen3.7-flash-2026-07-15', '固定快照与预览版本', '3.7 Flash 的指定日期快照。'),
  model('qwen3.7-plus-2026-05-26', '固定快照与预览版本', '3.7 Plus 的指定日期快照。'),
  model('qwen3.8-max-0902', '固定快照与预览版本', '3.8 Max 的指定快照。'),
  model('qwen3.7-max-2026-06-08', '固定快照与预览版本', '3.7 Max 的指定日期快照。'),
  model('qwen3.7-max-2026-05-20', '固定快照与预览版本', '3.7 Max 的指定日期快照。'),
  model('qwen3.7-max-2026-05-17', '固定快照与预览版本', '较早的仅思考快照，不能关闭思考。', { thinking: 'required' }),
  model('qwen3.7-max-preview', '固定快照与预览版本', '较早的仅思考预览版本，不能关闭思考。', { thinking: 'required' }),
  model('qwen-plus', '保留的旧型号', '兼容已有配置。需要明确的 3.7 版本时请选择 qwen3.7-plus。', { tokenLimit: 'answer', jsonThinking: false }),
  kimi('kimi-k3.1-pro', 'Kimi K3.1 Pro', 'K3.1 Pro', '官方现行旗舰，始终思考；可选低、高、最高推理强度。本系统仅调用文字能力，总输出上限 16384 Token，并非每次实际用量。'),
  kimi('kimi-k3.1-pro-highspeed', 'Kimi K3.1 Pro 高速版', 'K3.1 Pro Highspeed', 'K3.1 Pro 的高速版本，始终思考；实际开通和费用以官方账号为准。'),
  kimi('kimi-k3', 'Kimi K3', 'K3', '上一代旗舰，始终思考；支持 low / high / max 推理强度。'),
  doubao('doubao-seed-2-1-lite-260915', 'Doubao Seed 2.1 Lite', '2.1 Lite · 2026-09-15', '官方推荐列表中的 Lite 版本，支持关闭思考和 JSON 输出；需在北京地域开通。'),
  doubao('doubao-seed-2-1-pro-260915', 'Doubao Seed 2.1 Pro', '2.1 Pro · 2026-09-15', '官方推荐列表中的 Pro 固定版本；可调推理强度。'),
  doubao('doubao-seed-2-1-turbo-260628', 'Doubao Seed 2.1 Turbo', '2.1 Turbo · 2026-06-28', '官方推荐列表中的 Turbo 固定版本；支持思考开关。'),
  doubao('doubao-seed-evolving', 'Doubao Seed Evolving', 'Evolving · 滚动更新', '官方快速迭代型号，底层版本会更新；需要固定结果比较时请选日期版本。'),
  doubao('doubao-seed-2-1-pro-260628', 'Doubao Seed 2.1 Pro · 06-28', '2.1 Pro · 2026-06-28', '保留的 2.1 Pro 日期版本，官方建议结构化输出优先使用 JSON Schema；本系统使用 JSON Object。'),
  doubao('doubao-seed-2-0-lite-260428', 'Doubao Seed 2.0 Lite · LTS', '2.0 Lite · 2026-04-28', '官方 LTS 版本；支持思考开关与结构化输出。'),
  doubao('doubao-seed-2-0-mini-260428', 'Doubao Seed 2.0 Mini · LTS', '2.0 Mini · 2026-04-28', '官方 LTS 版本；支持思考开关与结构化输出。'),
];
export const MODELS = MODEL_CATALOG.map(m => m.id);
export const NON_CHAT_MODELS = [
  { id: 'qwen3.7-text-embedding', reason: '知识检索向量模型，不生成客服回复' },
  { id: 'qwen3.7-text-embedding-flash', reason: '知识检索向量模型，不生成客服回复' },
  { id: 'qwen3.7-text-rerank', reason: '检索排序模型，不生成客服回复' },
  { id: 'qwen3.8-livetranslate-flash-realtime', reason: '实时翻译，需单独接入音视频接口' },
  { id: 'qwen3.8-omni-flash-realtime', reason: '实时音视频，需单独接入实时接口' },
];
export function getModel(id, provider) {
  const vendor = providerForModel(id, provider);
  if (!vendor) return undefined;
  const listed = MODEL_CATALOG.find(m => m.id === id && m.provider === vendor.id);
  if (listed) return listed;
  if (!isValidCustomModelId(id, vendor.id)) return undefined;
  return {
    id, provider: vendor.id, label: id, version: '手动指定', custom: true,
    group: vendor.id === 'doubao' ? '豆包 · 自定义模型或接入点' : 'Kimi · 自定义官方模型',
    note: vendor.customModelNote,
    // An ep-* ID does not reveal the underlying model or its feature support.
    // New official IDs may introduce different controls; omit unverified options.
    thinking: 'unknown', thinkingControl: 'none', stream: false, tokenLimit: 'total', jsonThinking: false,
  };
}

export function effortsForModel(id, provider) {
  return getModel(id, provider)?.reasoningEfforts || THINKING_EFFORTS;
}

export function modelProfile(settings, id = settings.model) {
  const info = getModel(id);
  const saved = id === settings.model ? settings : settings.modelProfiles?.[id];
  return {
    enableThinking: info?.thinking === 'required' || (info?.thinking === 'none' ? false : (saved?.enableThinking ?? true)),
    thinkingBudget: THINKING_BUDGETS.includes(saved?.thinkingBudget) ? saved.thinkingBudget : 1024,
    reasoningEffort: effortsForModel(id).includes(saved?.reasoningEffort) ? saved.reasoningEffort : 'low',
  };
}

export function resolveModelRequest(settings) {
  const id = settings.model === 'custom' ? settings.customModelId : settings.model;
  const info = getModel(id, settings.provider);
  if (!info) throw new Error('Unsupported model');
  const provider = getProvider(info.provider);
  const profileSettings = id === settings.model ? settings : { ...settings, model: id };
  const profile = modelProfile(profileSettings);
  if (info.provider !== 'qwen') {
    const thinking = info.thinking === 'unknown' ? null : profile.enableThinking;
    const params = { model: info.id };
    if (info.custom) {
      // OpenAI-compatible baseline only; no assumed JSON or thinking capability.
      params.max_tokens = 16384;
    } else {
      if (info.provider === 'kimi') {
        params.reasoning_effort = profile.reasoningEffort;
        params.max_tokens = info.maxOutputTokens;
      } else {
        params.thinking = { type: thinking ? 'enabled' : 'disabled' };
        if (thinking) params.reasoning_effort = profile.reasoningEffort;
        params.max_completion_tokens = thinking ? info.maxOutputTokens : 700;
      }
      params.response_format = { type: 'json_object' };
      Object.assign(params, { stream: true, stream_options: { include_usage: true } });
    }
    return { provider: info.provider, id: info.id, url: provider.url, params, thinking, info, timeoutMs: 120000 };
  }
  const thinking = profile.enableThinking;
  const params = { model: info.id, temperature: 0.2 };
  if (info.thinkingControl === 'effort') {
    params.reasoning_effort = thinking ? profile.reasoningEffort : 'none';
  } else {
    if (info.thinking !== 'required') params.enable_thinking = thinking;
    if (thinking) params.thinking_budget = profile.thinkingBudget;
  }
  if (info.tokenLimit === 'total') params.max_completion_tokens = 700 + (thinking ? profile.thinkingBudget : 0);
  else params.max_tokens = 700;
  if (!thinking || info.jsonThinking) params.response_format = { type: 'json_object' };
  if (info.stream) Object.assign(params, { stream: true, stream_options: { include_usage: true } });
  if (info.textOnly) params.modalities = ['text'];
  return { provider: info.provider, id: info.id, url: provider.url, params, thinking, info, timeoutMs: thinking ? 60000 : 25000 };
}

export function modelRequestOptions(settings) {
  const { params, thinking } = resolveModelRequest(settings);
  return { params, thinking };
}
