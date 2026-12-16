<div align="center">

<img src="./icon.svg" width="72" alt="dsh-pi-ai-model-sync" />

# dsh-pi-ai-model-sync

**Paste a subscription link and bring a provider's models — with image input and reasoning levels — into DSH.**

A DSH settings plugin: paste subscription / provider import links on the settings page, read the upstream model listing, map context window, input modalities and reasoning efforts into `llm-pi-ai`, and store the API key in the DSH credential store.

[![DSH](https://img.shields.io/badge/DSH-%5E0.3.0--rc.2-4c8dff)](https://github.com/Sicccazz/dsh-pi-ai-model-sync)
[![Version](https://img.shields.io/github/package-json/v/Sicccazz/dsh-pi-ai-model-sync)](https://github.com/Sicccazz/dsh-pi-ai-model-sync/blob/main/package.json)
[![License](https://img.shields.io/github/license/Sicccazz/dsh-pi-ai-model-sync)](./LICENSE)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-brightgreen)](https://github.com/Sicccazz/dsh-pi-ai-model-sync/pulls)

[简体中文](./README.md) | English

[Why not the built-in import](#why-not-the-built-in-import) · [Highlights](#highlights) · [Quick start](#quick-start) · [Supported inputs](#supported-inputs) · [Field mapping](#field-mapping) · [Merge behavior](#merge-behavior) · [Limitations](#limitations)

</div>

## Why not the built-in import

DSH `0.3.0-rc.2`'s built-in **Fetch available models** action only pulls a list of model names from an endpoint; it does not import the models' capabilities. For relay gateways, self-hosted gateways, and any other custom route outside the installed pi-ai catalog (including catalog providers' newer model IDs), the audit found:

| Model fact | What the built-in import does | Result after import |
|---|---|---|
| id / name / context window / max output | Reads from `GET /models` and adopts it | Works |
| Image input (`input`) | Network parsing ignores `inputs`, `architecture.input_modalities`, `inputModalities` and `modalities.input`; adoption writes nothing when absent, so resolution falls back to the route's `defaultInput` (default `['text']`) | The Image checkbox starts unchecked, the model cannot read images, and you must enable it per model |
| Reasoning levels (`reasoningEfforts`) | The discovery contract has no reasoning field at all; adoption never writes `reasoningEfforts`; a model outside the installed catalog resolves to `reasoning: false` | The Reasoning levels switch starts off, the model picker has no thinking levels, and you must turn it on and add levels by hand |
| Capabilities the provider already declares | `readListing()` / `readGeminiListing()` parse only id, display name, context and output cap and drop modality and reasoning fields | Even when the gateway returns them, the built-in import drops them |
| Capability fallback | No models.dev catalog fill | Fields the provider omits stay at conservative defaults |
| Import entry point | Type endpoint and key, click Fetch available models, then tweak every model row by hand | No `ccswitch://`, `magpie://`, subscription URL or one-step import |

This is not a misconfiguration; it follows from the data contract and defaults of the built-in import path: **it imports model names, not model capabilities**. This plugin reads upstream metadata during import and fills gaps from models.dev, writing `input` and `reasoningEfforts` into `llm-pi-ai` so you do not have to patch each model afterwards (fields declared by neither the provider nor models.dev are still never invented).

<details>
<summary><strong>Source audit references (DSH 0.3.0-rc.2, commit 5cbf6b8d61)</strong></summary>

- `packages/llm/llm/src/types.ts` — `LlmDiscoveredModel` has only `id`, `name`, `contextWindow`, `maxTokens` and `inputModalities`; there is no reasoning capability field.
- `packages/llm/llm-pi-ai/src/discovery.ts` — `readListing()` / `readGeminiListing()` parse only id, display name, context and output cap; the catalog branch returns input modalities only, never reasoning levels.
- `packages/client/ui-settings-models/src/client/ModelListEditor.tsx` — `adopt()` copies only the fields above and never writes `reasoningEfforts`.
- `packages/client/ui-settings-models/src/client/ModelInputTypes.tsx`, `packages/llm/llm-pi-ai/src/config.ts` — a model without `input` falls back to the route's `defaultInput`, which defaults to `['text']`.
- `packages/llm/llm-pi-ai/src/catalog.ts` — `resolveModelReasoning()` returns `reasoning: false` when `reasoningEfforts` is absent and no installed catalog entry exists.
- `packages/client/ui-settings-models/src/client/ModelReasoningEfforts.tsx` — the switch is on only when the model already has `reasoningEfforts`; otherwise it starts off.

</details>

## Highlights

- **Paste a link, import a provider** — Supports `ccswitch://`, `magpie://`, provider JSON, environment-variable text and `URL|Key` input, so you don't have to hand-write large config blocks.
- **Automatic model metadata** — Reads the upstream `/models` listing and maps `contextWindow`, `maxTokens`, `input` and `reasoningEfforts`; missing fields are filled from the [models.dev](https://models.dev/) catalog.
- **Merge, never overwrite** — Reuses an existing route with the same `baseURL` + protocol; existing models only get missing fields filled, new models are appended, and no existing model is deleted.
- **Keys stay out of config files** — API keys go into the DSH credential store; the config only keeps the `apiKeyEnv` name. Keys never appear in logs, errors or responses.
- **Native DSH plugin** — One settings page. Writes only to `llm-pi-ai`, leaves DSH core untouched, has no extra runtime dependencies and no build step.

## Quick start

**Requirements**: DSH `^0.3.0-rc.2`.

1. Clone the repository:

   ```bash
   git clone https://github.com/Sicccazz/dsh-pi-ai-model-sync.git
   ```

2. In DSH, open **Plugins → Add plugin**, select the cloned directory, install it and enable the `pi-ai-model-sync` row.
3. Open **Settings → Model import**.
4. Paste one or more links into the text box (one per line) and click **Import**.

After the import, the page only shows results: provider, model count, added / filled counts and errors. It never echoes the API key.

```text
# Address + key
http://127.0.0.1:18741|sk-xxxxxxxx

# Labeled multiline paste
API address:
https://api.example.com/v1
Key: sk-xxxxxxxx
```

## Supported inputs

| Input | Description |
|---|---|
| `ccswitch://v1/import?...` | CC Switch provider deep link; reads `name`, `endpoint` (first if multiple), `apiKey` and `apiFormat`; `config` (base64 JSON) only fills missing fields. Non-`provider` resources are rejected. |
| `magpie://import?...` / `https://usemagpie.ai/import#...` | Magpie import link; maps `chat` / `responses` / `anthropic` / `gemini` to protocols, `key` becomes the API key, `name` becomes the display name. |
| `https://host/v1` + key | Supports `https://host/v1\|sk-...`, `https://host/v1 sk-...`, `https://host/v1#sk-...`, `https://host/v1?key=sk-...` and `https://sk-...@host/v1`. |
| Provider JSON | A single object, an array or `{providers: ...}`; recognizes `url` / `baseURL` / `endpoint`, `key` / `apiKey` / `token`, `name`, `apiFormat` / `api`, including New API's `{"_type":"newapi_channel_conn","key":"...","url":"..."}`. If `models` is an array of model objects, it is used directly as the listing. |
| Environment variables | `OPENAI_BASE_URL=...` plus `OPENAI_API_KEY=...` (also recognizes `ANTHROPIC_`, `GEMINI_` / `GOOGLE_` and `*_RESPONSES` prefixes). |
| Labeled multiline paste | Address and key may span 2–3 lines with arbitrary labels such as `API 地址：`, `接口地址：`, `Base URL:`, `Key：`, `API Key:`, `密钥：`, `令牌:`. After finding the URL, the remaining standalone contiguous field (or a token after a label, or a token shaped like `sk-` / `tp-`) is paired as the API key. |
| http(s) link without a key | Requests the link first: provider JSON / env text is parsed as above; a JSON model listing (`data` / `models`) means the link is an OpenAI-compatible endpoint; otherwise the link is treated as an anonymous endpoint and `<link>/models` is requested. |

The default protocol is `openai-completions`. `apiFormat` accepts `openai_chat`, `openai_responses`, `anthropic`, `gemini_native` (and their hyphenated forms).

Addresses without a version segment are recognized too: for `http://host:port` without `/v1`, OpenAI protocols try `/v1/models` first and then `/models` at the original address; root paths prefer the versioned address, custom paths try the original address first and then append `/v1` (Gemini appends `/v1beta`). Whichever address returns the listing is written to the config — for example, pasting `http://127.0.0.1:18741` results in `http://127.0.0.1:18741/v1`.

## Field mapping

The upstream `GET /models` listing is the primary source, requested per protocol:

| DSH protocol | `api` | Request |
|---|---|---|
| OpenAI-compatible | `openai-completions` / `openai-responses` | `GET <baseURL>/models`, `Authorization: Bearer` |
| Anthropic | `anthropic-messages` | `GET <baseURL without trailing /v1>/v1/models?limit=1000`, `x-api-key` + `anthropic-version` |
| Gemini | `google-generative-ai` | `GET <baseURL>/models?pageSize=1000`, `x-goog-api-key` |

| DSH field | Upstream source |
|---|---|
| `id` | `id` (use the map key for rich-object listings; strip the `models/` prefix for Gemini) |
| `name` | `display_name`, `name`, `displayName` (Gemini's `displayName`) |
| `contextWindow` | `context_length` / `contextWindow` / `context_window` / `limit.context` / `max_input_tokens` / `inputTokenLimit` |
| `maxTokens` | `max_output_tokens` / `top_provider.max_completion_tokens` / `maxTokens` / `max_tokens` / `maxOutputTokens` / `limit.output` / `outputTokenLimit` |
| `input` | `inputs`, `architecture.input_modalities`, `inputModalities`, `modalities.input`, `input`; only `text` / `image` are kept |
| `reasoningEfforts` | `reasoning_levels`, `supported_reasoning_levels` (`{effort}` objects), `reasoning` arrays; supports `minimal` / `low` / `medium` / `high` / `xhigh` / `max` and skips `off` |

Missing fields are filled from the [models.dev](https://models.dev/) `api.json` catalog (`limit.context`, `limit.output`, `modalities.input`, effort levels from `reasoning_options`, model names). The catalog only fills gaps and never overrides upstream values; it is cached in-process for one hour and a fetch failure never blocks an import. Fields outside the contract such as `pricing` are not written.

## Merge behavior

- Reads the current `llm-pi-ai` config (`settings.describe`); reuses an existing route ID when the **baseURL + protocol** match, otherwise generates a lowercase route ID from the display name or hostname (appending `-2`, `-3` on collisions).
- Existing models only get missing fields filled; `input` / `reasoningEfforts` are extended by union; names are not overwritten; new models are appended; existing models are never deleted.
- The whole import is written in one revisioned `settings.mutate`; if the config changed in the meantime, the write is rejected and you are asked to retry. DSH validates and persists the result.
- When the link carries a key, it is stored in the DSH credential store under the `apiKeyEnv` name: existing routes keep their current name; new routes derive one from the ID (e.g. `RELAY-NEWAPI` → `RELAY_NEWAPI_API_KEY`). The key is never written to config files or returned in responses.
- Keys from links never enter logs, error text or results; error messages strip the URL query string.

## Limitations

- Writes only to `llm-pi-ai`; does not modify DSH core or handle native DeepSeek routes.
- Imports only models declared by the listing; never invents fields the upstream did not provide.
- Each import requires access to the upstream model endpoint and (optionally) models.dev; 20 s timeout, 4 MiB response cap.
- No scheduled sync, dry-run, manual model editing, model deletion or `.bak` backups — intentional minimal scope.

## FAQ

<details>
<summary><strong>Will importing overwrite my existing models and config?</strong></summary>

No. An existing route with the same `baseURL` + protocol is reused; existing models only get missing fields filled, `input` / `reasoningEfforts` are unioned, names are not overwritten, and no existing model is deleted.

</details>

<details>
<summary><strong>Can a failed import write half the data?</strong></summary>

No. The whole import is one revisioned `settings.mutate`; if the config changes in the meantime, the write is rejected and you are asked to retry, leaving the original config intact.

</details>

<details>
<summary><strong>Where is the API key stored?</strong></summary>

In the DSH credential store. The config file only holds the environment-variable name `apiKeyEnv`. Keys never appear in config files, logs, error text or page responses.

</details>

<details>
<summary><strong>Why is there no scheduled sync?</strong></summary>

The plugin is designed as a one-shot import: merge a provider's currently declared models into DSH. Scheduled sync, manual editing, model deletion and backups are out of scope to keep the implementation minimal.

</details>

## Project layout

```text
dsh-pi-ai-model-sync/
├── index.js          # Host: web route, fetching, mapping, config and credential writes
├── sync-core.js      # Pure logic: link parsing, listing mapping, models.dev catalog, merging
├── client.js         # Settings page: subscription input + import button + results
├── cordis.patch.yml  # DSH bundle entry
├── package.json
├── locale/           # Plugin manager copy (zh / en)
├── docs/DETAIL.md    # Plugin detail page document
├── icon.svg
├── LICENSE
└── README_EN.md
```

## Contributing

Issues and PRs are welcome. For feature changes, please open an issue first to discuss the use case and expected behavior.

## License

[MIT](./LICENSE) © 2026 Siccazz
