# 文字模型供应商目录核实记录

核实日期：2026-11-26（Asia/Taipei）。只读官方文档，没有设置真实密钥、请求付费推理或更改当前默认模型。

## 官方接口与来源

| 供应商 ID | 固定 Chat Completions 地址 | 官方来源 |
| --- | --- | --- |
| `qwen` | `https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions` | [阿里云百炼模型目录](https://help.aliyun.com/zh/model-studio/models)，沿用项目于 2026-11-24 核实的 17 款及参数行为 |
| `kimi` | `https://api.moonshot.cn/v1/chat/completions` | [Kimi Chat Completions](https://platform.kimi.com/docs/api/chat) |
| `doubao` | `https://ark.cn-beijing.volces.com/api/v3/chat/completions` | [火山方舟 Chat API](https://ark.volcengine.com/region:cn-beijing/docs/chat-api) |

Kimi 旧文档站 `platform.moonshot.cn` 会跳转到 `platform.kimi.com`；国内推理地址仍按官方请求示例使用 `api.moonshot.cn`。三个地址在代码中固定，模型 ID 和设置中的 URL 不参与地址拼接。

## 本次新增的下拉型号

| 供应商 | model ID | 版本 |
| --- | --- | --- |
| Kimi | `kimi-k3.1-pro` | K3.1 Pro |
| Kimi | `kimi-k3.1-pro-highspeed` | K3.1 Pro 高速版 |
| Kimi | `kimi-k3` | K3 |
| 豆包 | `doubao-seed-2-1-lite-260915` | 2.1 Lite / 2026-09-15 |
| 豆包 | `doubao-seed-2-1-pro-260915` | 2.1 Pro / 2026-09-15 |
| 豆包 | `doubao-seed-2-1-turbo-260628` | 2.1 Turbo / 2026-06-28 |
| 豆包 | `doubao-seed-evolving` | 滚动更新，非固定快照 |
| 豆包 | `doubao-seed-2-1-pro-260628` | 2.1 Pro / 2026-06-28 |
| 豆包 | `doubao-seed-2-0-lite-260428` | 2.0 Lite / 2026-04-28 / LTS |
| 豆包 | `doubao-seed-2-0-mini-260428` | 2.0 Mini / 2026-04-28 / LTS |

型号依据：[Kimi 当前模型列表](https://platform.kimi.com/docs/models)、[火山方舟模型列表](https://docs.volcengine.com/docs/ark/model-list?lang=zh)。未把搜索结果中的其他版本推测为“最新”。账号是否已开通、限流和价格仍由供应商控制台决定。

Kimi 官方已把 `kimi-k2.5`、`kimi-k2-thinking`、`moonshot-v1-*` 等列为已下线；`kimi-k2.6`、`kimi-k2.7-code` 仅对 2026-11-01 前注册的用户继续过渡开放，预计 2026 年 12 月底全面下线。因此下拉只列现行 K3 三款。[下线说明](https://platform.kimi.com/docs/models)

火山模型目录标注 `doubao-seed-2-0-pro-260215` 即将下线，本次不加入推荐下拉。[官方型号状态](https://docs.volcengine.com/docs/ark/model-list?lang=zh)

## 请求差异与实现选择

Kimi K3 系列始终思考，不接受 `thinking`；`reasoning_effort` 使用 `low` / `high` / `max`。固定采样参数采用不显式发送的方式。`max_tokens` 含推理和回答，项目采用 16384 的总输出上限，以满足官方建议为思考留出至少 16000 Token；它是上限，不代表每次实际用量。Kimi 使用 JSON Object 与 SSE，并请求最终 usage。[参数参考](https://platform.kimi.com/docs/api/models-overview)、[思考模型](https://platform.kimi.com/docs/guide/use-thinking-models)、[JSON Mode](https://platform.kimi.com/docs/guide/use-json-mode-feature-of-kimi-api)、[流式请求参数](https://platform.kimi.com/docs/api/chat)

豆包列表中的模型用 `thinking.type = enabled / disabled`，思考强度展示 `low` / `medium` / `high` 三档。项目使用 `max_completion_tokens` 对思考和回答合计设上限：思考 16384、快速 700；不同时发送 `max_tokens`，也不发送千问的 `enable_thinking` / `thinking_budget`。结构化输出使用 JSON Object，SSE 请求 `stream_options.include_usage`。[深度思考及总输出上限](https://ark.volcengine.com/region:cn-beijing/docs/deep-thinking)、[结构化输出](https://ark.volcengine.com/region:cn-beijing/docs/structured-output-beta)

这些模型虽然可能支持图片、视频或工具，当前客服路径只发送文字。客服历史放在本次 user 消息中的结构化资料里，不重建供应商的 assistant 推理历史，也不进行工具调用；不会持久化或展示供应商的私有推理内容。Kimi / 豆包的请求超时上限为 120 秒。

## 自定义 ID 与安全边界

- `settings.provider` 为 `qwen` / `kimi` / `doubao`，`settings.model` 为实际 model ID；兼容 `model: custom` + `customModelId` 的解析输入。
- 豆包允许北京地域 `ep-*` 接入点 ID 或官方文字型号；Kimi 允许 `kimi-*` / `moonshot-*` 官方型号。ID 仅允许小写 ASCII 字母、数字及分隔片段的 `-` / `.`，最多 128 字符；拒绝 URL、路径、空白、查询串、控制字符及已知图像/视频/语音模型前缀。千问继续只接受已有目录。
- 手填 ID 不等于核实了可用性。尤其 `ep-*` 不包含底模能力，代码将其标为 `thinking: unknown`、`thinkingControl: none`，不提供思考选项，也不强行发送 `response_format`、思考控制或流式控制。只发送通用 `model` / `max_tokens` 和调用方的文字 messages；回答仍必须通过现有 JSON 解析与业务校验。新的已核实型号应加入目录后再启用其专属参数。
- 指定供应商与型号前缀冲突时直接拒绝；任何自定义 URL 都不能改变固定供应商接口。保存密钥与按供应商隔离由服务端负责。

## 代码契约与验证

`shared/model-providers.mjs` 提供 `PROVIDERS`、`getProvider(id)`、`providerForModel(id, provider?)`、`isValidCustomModelId(id, provider)`。

`shared/model-catalog.mjs` 保留旧导出，并增加 `effortsForModel(id, provider?)` 及 `resolveModelRequest(settings)`，返回 `{provider, id, url, params, thinking, info, timeoutMs}`；自定义能力未知时 `thinking` 为 `null`。旧 `modelRequestOptions(settings)` 仍返回原来的 `{params, thinking}` 形状。

`tests/model-providers.test.mjs` 只做离线参数/路由/校验测试：覆盖原千问行为、所有新增型号、供应商冲突、未知接入点能力、URL 注入、参数隔离和独立配置恢复，不请求真实供应商接口。
