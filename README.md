<div align="center">

<img src="./icon.svg" width="72" alt="dsh-pi-ai-model-sync" />

# dsh-pi-ai-model-sync

**粘贴一条订阅链接，把上游模型连同图片能力与思考档位一起接入 DSH。**

在 DSH 设置页粘贴订阅链接或供应商导入链接，自动读取上游模型列表，映射上下文窗口、输入模态与思考档位，写入 `llm-pi-ai` 配置，并把 API Key 存进 DSH 凭据库。

[![DSH](https://img.shields.io/badge/DSH-%5E0.3.0--rc.2-4c8dff)](https://github.com/Sicccazz/dsh-pi-ai-model-sync)
[![Version](https://img.shields.io/github/package-json/v/Sicccazz/dsh-pi-ai-model-sync)](https://github.com/Sicccazz/dsh-pi-ai-model-sync/blob/main/package.json)
[![License](https://img.shields.io/github/license/Sicccazz/dsh-pi-ai-model-sync)](./LICENSE)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-brightgreen)](https://github.com/Sicccazz/dsh-pi-ai-model-sync/pulls)

简体中文 | [English](./README_EN.md)

[为什么不用原版](#为什么不用原版) · [亮点](#亮点) · [快速开始](#快速开始) · [支持的输入](#支持的输入) · [字段映射](#字段映射) · [写入与合并](#写入与合并) · [限制](#限制)

</div>

## 为什么不用原版

DSH `0.3.0-rc.2` 自带的“获取可用模型”只是从端点拉一份模型名清单，并不会把模型能力一起导进来。对中转站、自建网关这类不在 pi-ai 内置目录里的自定义路由（以及目录里查不到的新模型 ID），审计结果如下：

| 模型信息 | DSH 原版导入的行为 | 导入后的结果 |
|---|---|---|
| 模型 id / 名称 / 上下文窗口 / 最大输出 | 从 `GET /models` 读取并采纳 | 正常 |
| 图片输入（`input`） | 网络解析不读取 `inputs`、`architecture.input_modalities`、`inputModalities`、`modalities.input`；采纳候选时没有值就不写，最终回退到路由的 `defaultInput`（默认 `['text']`） | 图片复选框默认关闭，模型不能读图，必须逐个模型手动勾选 |
| 思考档位（`reasoningEfforts`） | 发现模型的接口契约里根本没有推理能力字段；采纳候选时不写 `reasoningEfforts`；不在内置目录里的模型最终得到 `reasoning: false` | 推理等级开关默认关闭，模型选择器里没有思考档位，必须手动开启再手工添加档位 |
| 上游已声明的能力 | `readListing()` / `readGeminiListing()` 只解析 id、显示名、上下文和输出上限，丢弃上游返回的模态与推理字段 | 即使中转站已经返回能力信息，原版导入也带不进来 |
| 能力兜底 | 没有 models.dev 目录补缺 | 上游没写的字段只能停在保守默认值 |
| 导入入口 | 手填 endpoint 与 Key 后点“获取可用模型”，再在编辑行里逐个模型调整 | 不支持 `ccswitch://`、`magpie://`、订阅地址等一键导入 |

这不是配置错误，而是原版导入链路的数据结构和默认值决定的：**它导入的是模型名，不是模型能力**。本插件在导入时直接读取上游元数据，缺失字段再从 models.dev 补齐，把 `input` 与 `reasoningEfforts` 写进 `llm-pi-ai`，不用再事后让 AI 逐个模型补配置（上游与 models.dev 都没声明的字段仍不臆造）。

<details>
<summary><strong>源码审计依据（DSH 0.3.0-rc.2，commit 5cbf6b8d61）</strong></summary>

- `packages/llm/llm/src/types.ts` — `LlmDiscoveredModel` 只有 `id`、`name`、`contextWindow`、`maxTokens`、`inputModalities`，没有推理能力字段。
- `packages/llm/llm-pi-ai/src/discovery.ts` — `readListing()` / `readGeminiListing()` 只解析 id、显示名、上下文与输出上限；内置目录分支也只返回输入模态，不返回推理等级。
- `packages/client/ui-settings-models/src/client/ModelListEditor.tsx` — `adopt()` 只复制上述字段，不写 `reasoningEfforts`。
- `packages/client/ui-settings-models/src/client/ModelInputTypes.tsx`、`packages/llm/llm-pi-ai/src/config.ts` — 模型未声明 `input` 时回退到路由的 `defaultInput`，默认 `['text']`。
- `packages/llm/llm-pi-ai/src/catalog.ts` — `resolveModelReasoning()` 在未声明 `reasoningEfforts` 且无内置目录条目时返回 `reasoning: false`。
- `packages/client/ui-settings-models/src/client/ModelReasoningEfforts.tsx` — 只有模型已有 `reasoningEfforts` 时开关才打开，否则默认关闭。

</details>

## 亮点

- **链接即导入** — 一条 `ccswitch://`、`magpie://`、供应商 JSON、环境变量文本或 `URL|Key` 都行，不用再手写一大段 JSON。
- **元数据自动补全** — 从上游 `/models` 读取模型列表，识别 `contextWindow`、`maxTokens`、`input` 与 `reasoningEfforts`；缺失字段用 [models.dev](https://models.dev/) 目录补齐。
- **合并而非覆盖** — 相同 `baseURL` + 协议复用已有路由；已有模型只补缺失字段，新模型追加，绝不删除已有模型。
- **Key 不落配置文件** — API Key 写入 DSH 凭据库，配置里只保留 `apiKeyEnv` 名称；Key 不出现在日志、错误信息或接口响应里。
- **原生 DSH 插件** — 一个设置页入口，只写 `llm-pi-ai`，不改 DSH 核心，无额外运行时依赖、无构建步骤。

## 快速开始

**环境要求**：DSH `^0.3.0-rc.2`。

1. 克隆仓库：

   ```bash
   git clone https://github.com/Sicccazz/dsh-pi-ai-model-sync.git
   ```

2. 在 DSH 的 **插件 → 添加插件** 中选择克隆下来的目录，安装并启用 `pi-ai-model-sync`。
3. 打开 **设置 → 模型导入**。
4. 在文本框中粘贴一条或多条链接（每行一条），点 **导入**。

导入完成后，页面只显示结果：服务商、模型数量、新增/补全数量与错误信息，不回显 API Key。

```text
# 地址 + Key
http://127.0.0.1:18741|sk-xxxxxxxx

# 带标签的多行粘贴
API 地址：
https://api.example.com/v1
Key：sk-xxxxxxxx
```

## 支持的输入

| 输入 | 说明 |
|---|---|
| `ccswitch://v1/import?...` | CC Switch 供应商深链接；读取 `name`、`endpoint`（多个取第一个）、`apiKey`、`apiFormat`，`config`（base64 JSON）只在字段缺失时补充。非 `provider` 资源会被拒绝。 |
| `magpie://import?...` / `https://usemagpie.ai/import#...` | Magpie 导入链接；按 `chat` / `responses` / `anthropic` / `gemini` 映射协议，`key` 作 API Key，`name` 作显示名。 |
| `https://host/v1` + Key | 支持 `https://host/v1\|sk-...`、`https://host/v1 sk-...`、`https://host/v1#sk-...`、`https://host/v1?key=sk-...`、`https://sk-...@host/v1`。 |
| 供应商 JSON | 单个对象、数组或 `{providers: ...}`；识别 `url` / `baseURL` / `endpoint`、`key` / `apiKey` / `token`、`name`、`apiFormat` / `api`，兼容 New API 的 `{"_type":"newapi_channel_conn","key":"...","url":"..."}`。字段里的 `models` 为模型对象数组时直接当作清单。 |
| 环境变量格式 | `OPENAI_BASE_URL=...` 加 `OPENAI_API_KEY=...`（同样识别 `ANTHROPIC_`、`GEMINI_` / `GOOGLE_`、`*_RESPONSES` 前缀）。 |
| 带标签的多行粘贴 | 链接和 Key 可以分在 2～3 行，标签随意：`API 地址：`、`接口地址：`、`Base URL:`、`Key：`、`API Key:`、`密钥：`、`令牌:` 等。识别 URL 后，把其余独立的连续字段（或标签后的 token、`sk-` / `tp-` 等 Key 形态的 token）配对为 API Key。 |
| 没有 Key 的 http(s) 链接 | 先请求该链接：返回供应商 JSON / 环境变量文本就按上面解析；返回 JSON 模型清单（`data` / `models`）就把链接当作 OpenAI 兼容端点；否则把链接当匿名端点请求 `<链接>/models`。 |

协议缺省为 `openai-completions`。`apiFormat` 支持 `openai_chat`、`openai_responses`、`anthropic`、`gemini_native`（及其连字符写法）。

地址没带版本段也能识别：粘贴 `http://host:port` 这类没有 `/v1` 的地址时，OpenAI 协议会先试 `/v1/models`、再试原地址的 `/models`；根路径优先走带版本地址，自定义路径先试原地址再追加 `/v1`（Gemini 追加 `/v1beta`）。哪个地址返回了模型清单，就把哪个地址写入配置，例如粘贴 `http://127.0.0.1:18741` 最终写入 `http://127.0.0.1:18741/v1`。

## 字段映射

上游 `GET /models` 是主来源，按协议请求：

| DSH 协议 | `api` | 请求 |
|---|---|---|
| OpenAI 兼容 | `openai-completions` / `openai-responses` | `GET <baseURL>/models`，`Authorization: Bearer` |
| Anthropic | `anthropic-messages` | `GET <baseURL 去尾 /v1>/v1/models?limit=1000`，`x-api-key` + `anthropic-version` |
| Gemini | `google-generative-ai` | `GET <baseURL>/models?pageSize=1000`，`x-goog-api-key` |

| DSH 字段 | 上游来源 |
|---|---|
| `id` | `id`（富对象清单用映射键；Gemini 去掉 `models/` 前缀） |
| `name` | `display_name`、`name`、`displayName`（Gemini 的 `displayName`） |
| `contextWindow` | `context_length` / `contextWindow` / `context_window` / `limit.context` / `max_input_tokens` / `inputTokenLimit` |
| `maxTokens` | `max_output_tokens` / `top_provider.max_completion_tokens` / `maxTokens` / `max_tokens` / `maxOutputTokens` / `limit.output` / `outputTokenLimit` |
| `input` | `inputs`、`architecture.input_modalities`、`inputModalities`、`modalities.input`、`input`；只保留 `text` / `image` |
| `reasoningEfforts` | `reasoning_levels`、`supported_reasoning_levels`（`{effort}` 对象）、`reasoning` 数组；支持 `minimal` / `low` / `medium` / `high` / `xhigh` / `max`，不写入 `off` |

上游缺失的字段从 [models.dev](https://models.dev/) 的 `api.json` 补齐（`limit.context`、`limit.output`、`modalities.input`、`reasoning_options` 的 effort 档位、模型名）。目录只补缺，不覆盖上游值；进程内缓存 1 小时，拉取失败不影响导入。`pricing` 等契约外字段不写入。

## 写入与合并

- 读取 `llm-pi-ai` 当前配置（`settings.describe`），按 **相同 baseURL + 协议** 复用已有路由 ID；否则由显示名或主机名生成小写路由 ID，重名追加 `-2`、`-3`。
- 已有模型只补缺失字段，`input` / `reasoningEfforts` 并集扩展，名称不覆盖；新模型追加到末尾；原有模型不会删除。
- 整批导入通过一次 `settings.mutate` 写入（带 revision）；配置在导入期间被改动时拒绝写入并提示重试，由 DSH 校验并落盘。
- 链接带 Key 时写入 DSH 凭据库，环境变量名为 `apiKeyEnv`：已有路由保留现有名字，新路由由 ID 推导（如 `RELAY-NEWAPI` → `RELAY_NEWAPI_API_KEY`）。Key 不写入配置文件，也不出现在响应里。
- 链接里的 Key 不进入日志、错误文本或返回结果；错误信息会去掉 URL 的查询串。

## 限制

- 只写 `llm-pi-ai`，不改 DSH 核心，不处理 DeepSeek 原生路由。
- 只导入模型列表声明的模型；上游没给的字段不臆造。
- 每次导入需要能访问上游模型接口与（可选的）models.dev；超时 20 秒、响应上限 4 MiB。
- 不提供定时同步、dry-run、手动模型编辑、删除模型或 `.bak` 备份；这是有意的精简。

## 常见问题

<details>
<summary><strong>导入会覆盖我现有的模型和配置吗？</strong></summary>

不会。相同 `baseURL` + 协议的已有路由会被复用；已有模型只补缺失字段，`input` / `reasoningEfforts` 取并集，名称不被覆盖，也不会删除任何已有模型。

</details>

<details>
<summary><strong>导入中途失败会写入一半吗？</strong></summary>

不会。整批导入通过一次带 revision 的 `settings.mutate` 写入；配置在此期间被改动时会拒绝写入并提示重试，原配置保持不变。

</details>

<details>
<summary><strong>API Key 存在哪里？</strong></summary>

写入 DSH 凭据库，配置文件里只保存环境变量名 `apiKeyEnv`。Key 不会出现在配置文件、日志、错误文本或页面响应中。

</details>

<details>
<summary><strong>为什么没有定时同步？</strong></summary>

插件定位是“一次性导入”：把供应商当前声明的模型合并进 DSH。定时同步、手动编辑、删除模型和备份都不在范围内，保持实现精简。

</details>

## 项目结构

```text
dsh-pi-ai-model-sync/
├── index.js          # Host：Web 路由、拉取、映射、写配置与凭据
├── sync-core.js      # 纯逻辑：链接解析、清单映射、models.dev 目录、合并
├── client.js         # 设置页：订阅链接输入框 + 导入按钮 + 结果
├── cordis.patch.yml  # DSH bundle 入口
├── package.json
├── locale/           # 插件管理器文案（中 / 英）
├── docs/DETAIL.md    # 插件详情页文档
├── icon.svg
├── LICENSE
└── README_EN.md
```

## 贡献

欢迎提交 Issue 和 PR。功能改动请先开 Issue 讨论方案，说明使用场景与预期行为。

## License

[MIT](./LICENSE) © 2026 Siccazz
