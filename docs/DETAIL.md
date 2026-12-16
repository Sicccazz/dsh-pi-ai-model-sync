# Pi-ai 模型订阅导入

在 DSH 设置里粘贴订阅链接，自动把模型和元数据接入 DSH。

DSH 自带的“获取可用模型”对自定义网关只导入模型名与容量：`input` 回退到默认的 `['text']`（图片关闭），`reasoningEfforts` 缺失（推理等级关闭），需要逐模型手工打开。本插件在导入时读取上游声明的输入模态与思考档位，缺失字段再用 models.dev 补齐，导入后即可直接使用。

## 用法

打开 **设置 → 模型导入**，粘贴一条或多条链接（每行一条），点 **导入**。插件会读取每个服务商的模型接口，并把模型写入 `llm-pi-ai` 配置、把 Key 写入 DSH 凭据库。页面只显示结果，不回显 Key。

支持的输入：

- `ccswitch://v1/import?...` 供应商深链接（`endpoint`、`apiKey`、`apiFormat`、`name`；`config` base64 JSON 仅补缺失字段）。
- `magpie://import?...` 或 `https://usemagpie.ai/import#...`（`chat` / `responses` / `anthropic` / `gemini`、`key`、`name`）。
- `https://host/v1|sk-...`、`https://host/v1 sk-...`、`https://host/v1#sk-...`、`https://host/v1?key=sk-...`。
- 供应商 JSON（含 New API 的 `newapi_channel_conn`）、`{providers: ...}`、模型对象数组。
- `OPENAI_BASE_URL=...` / `OPENAI_API_KEY=...` 等环境变量文本。
- 带标签的多行粘贴：`API 地址：` / `接口地址：` / `Base URL:` 等标签和链接、`Key：` / `API Key:` / `密钥：` / `令牌:` 等标签和 Key 可以分行；识别 URL 后把独立的连续 Key 字段（或标签后的 token、`sk-`/`tp-` 等 key 形态的 token）配对。
- 无 Key 的 http(s) 链接：先请求链接本身，识别其返回的供应商配置或模型清单；否则当匿名 OpenAI 兼容端点请求 `/models`。

地址不带 `/v1` 也能识别：OpenAI 协议先试 `<地址>/v1/models` 再试 `<地址>/models`（根路径优先带版本地址；自定义路径先原地址后追加 `/v1`；Gemini 追加 `/v1beta`），并把实际返回模型清单的地址写入配置。

## 映射

上游 `GET /models` 是主来源，按协议请求（OpenAI 兼容、Anthropic Messages、Gemini）。字段映射：

- `id` → `id`（Gemini 去 `models/` 前缀）
- `display_name` / `name` / `displayName` → `name`
- `context_length` / `contextWindow` / `context_window` / `limit.context` / `max_input_tokens` / `inputTokenLimit` → `contextWindow`
- `max_output_tokens` / `top_provider.max_completion_tokens` / `maxTokens` / `max_tokens` / `maxOutputTokens` / `limit.output` / `outputTokenLimit` → `maxTokens`
- `inputs` / `architecture.input_modalities` / `inputModalities` / `modalities.input` → `input`（只保留 `text`、`image`）
- `reasoning_levels` / `supported_reasoning_levels`（`{effort}`）/ `reasoning` 数组 → `reasoningEfforts`（`minimal`–`max`，不写 `off`）

上游没给的字段由 models.dev 目录补缺（只补缺、不覆盖、不阻断）；仍未识别到的字段留空。

## 写入

相同 baseURL + 协议的已有路由会被复用；否则按显示名或主机名生成路由 ID。已有模型只补缺失字段、并集扩展 `input` / `reasoningEfforts`，新模型追加，不删除任何已有模型。整批导入一次 `settings.mutate` 写入（带 revision），Key 写入凭据库，环境变量名 `apiKeyEnv` 由已有配置或路由 ID 推导。Key 不出现在配置和响应中。

## 限制

不改 DSH 核心；不做定时同步、dry-run、手动编辑、删除模型或备份文件；无法访问上游接口或上游不返回模型时导入失败并保留原配置。
