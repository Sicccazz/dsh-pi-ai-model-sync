/**
 * Pure logic for model subscription import.
 *
 * - parseImport(text): read pasted subscription / import links, JSON provider
 *   objects, env-style pairs or "base-url|key" lines into provider candidates.
 *   Plain http(s) links without a key are returned as `urls` for the Host to
 *   resolve (a subscription address that answers with JSON config or a listing).
 * - readListingEntries / buildModelCatalog / mapEntry: map an upstream model
 *   listing (and the models.dev fallback catalog) to DSH llm-pi-ai model rows.
 * - mergeModels: fill missing fields and union-expand inputs / reasoning
 *   efforts on an existing route, append unknown ids, never delete.
 */

export const VALID_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']
export const VALID_INPUT = ['text', 'image']

const KEY_PARAMS = new Set(['apikey', 'api_key', 'api-key', 'key', 'token', 'access_token', 'accesstoken', 'auth_token', 'authtoken', 'secret'])
const KEY_STOPWORDS = new Set(['api', 'apikey', 'api-key', 'key', 'token', 'secret', 'bearer', 'authorization', 'baseurl', 'base-url', 'base_url', 'apiurl', 'endpoint', 'openai', 'anthropic', 'gemini', 'google', 'models', 'model', 'claude', 'chat', 'completions', 'responses', 'messages', 'https', 'http'])
const PROTOCOLS = new Map([
  ['openai', 'openai-completions'], ['openai-chat', 'openai-completions'], ['openai-completions', 'openai-completions'], ['chat', 'openai-completions'],
  ['openai-responses', 'openai-responses'], ['responses', 'openai-responses'],
  ['anthropic', 'anthropic-messages'], ['anthropic-messages', 'anthropic-messages'],
  ['gemini', 'google-generative-ai'], ['gemini-native', 'google-generative-ai'], ['google', 'google-generative-ai'], ['google-generative-ai', 'google-generative-ai'],
])
const APP_PROTOCOL = {
  claude: 'anthropic-messages', 'claude-desktop': 'anthropic-messages',
  codex: 'openai-responses',
  gemini: 'google-generative-ai', agy: 'google-generative-ai',
}

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const asString = (v) => (typeof v === 'string' && v.trim() !== '' ? v.trim() : undefined)
const pickString = (obj, keys) => {
  for (const key of keys) {
    const value = asString(obj[key])
    if (value !== undefined) return value
  }
  return undefined
}
const errWhere = (raw) => {
  try { const u = new URL(raw); return `${u.origin}${u.pathname}` } catch { return String(raw).split('?')[0] }
}
const isHttp = (raw) => {
  try { return /^https?:$/.test(new URL(raw).protocol) } catch { return false }
}
const firstHttp = (value) => {
  for (const part of String(value ?? '').split(',')) {
    const candidate = part.trim()
    if (isHttp(candidate)) return candidate
  }
  return undefined
}

/** Normalize a provider base URL; undefined when it is not an http(s) URL. */
export function normalizeBaseURL(raw) {
  let u
  try { u = new URL(String(raw).trim()) } catch { return undefined }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return undefined
  u.username = ''; u.password = ''; u.hash = ''
  u.pathname = u.pathname.replace(/\/+$/, '').replace(/\/models$/i, '')
  return u.toString().replace(/\/+$/, '')
}

export function normalizeProtocol(value) {
  if (typeof value !== 'string') return undefined
  return PROTOCOLS.get(value.trim().toLowerCase().replace(/_/g, '-'))
}

/**
 * Parse pasted links / config text into provider candidates.
 * @returns {{providers: Array<{baseURL, api, apiKey?, label?, entries?}>, urls: string[], errors: string[]}}
 */
export function parseImport(text) {
  const providers = []
  const urls = []
  const errors = []
  const seen = new Set()
  const note = (message) => { if (!errors.includes(message)) errors.push(message) }

  const addProvider = (item) => {
    const base = normalizeBaseURL(item.baseURL)
    if (base === undefined) { note(`${errWhere(item.baseURL ?? '')}：地址无效`); return }
    let key = typeof item.apiKey === 'string' ? item.apiKey.trim().replace(/^Bearer\s+/i, '').trim() : undefined
    if (key !== undefined && !/^[\x21-\x7e]+$/.test(key)) { note(`${errWhere(base)}：API Key 含不可用字符，已跳过`); return }
    if (key === '') key = undefined
    const api = normalizeProtocol(item.api) ?? 'openai-completions'
    const id = `${base}\n${api}`
    if (seen.has(id)) return
    seen.add(id)
    providers.push({
      baseURL: base, api,
      ...(key === undefined ? {} : { apiKey: key }),
      ...(asString(item.label) === undefined ? {} : { label: asString(item.label) }),
      ...(Array.isArray(item.entries) && item.entries.length > 0 ? { entries: item.entries } : {}),
    })
  }
  const addUrl = (raw) => {
    const base = normalizeBaseURL(raw)
    if (base === undefined) { note(`${errWhere(raw)}：链接无效`); return }
    if (!urls.includes(base)) urls.push(base)
  }

  const addProviderObject = (value) => {
    const urlRaw = pickString(value, ['baseURL', 'baseUrl', 'base_url', 'endpoint', 'url', 'apiBase', 'api_base'])
    if (urlRaw === undefined) return false
    const keyRaw = pickString(value, ['apiKey', 'api_key', 'apikey', 'key', 'token', 'accessToken', 'access_token', 'secret', 'authToken', 'auth_token'])
    const label = pickString(value, ['displayName', 'display_name', 'name', 'label', 'providerName', 'provider_name', 'title', 'provider'])
    const api = pickString(value, ['api', 'protocol', 'apiFormat', 'api_format', 'format'])
    const models = value.models
    const entries = Array.isArray(models) && models.length > 0 && models.every(m => isPlainObject(m) && (typeof m.id === 'string' || typeof m.__key === 'string'))
      ? models : undefined
    addProvider({ baseURL: firstHttp(urlRaw) ?? urlRaw, apiKey: keyRaw, label, api, entries })
    return true
  }
  const walkJson = (value, depth = 0) => {
    if (depth > 6 || value === null) return
    if (Array.isArray(value)) { for (const item of value) walkJson(item, depth + 1); return }
    if (!isPlainObject(value)) return
    for (const key of ['providers', 'provider', 'subscriptions', 'items', 'list']) {
      const inner = value[key]
      if (Array.isArray(inner) || isPlainObject(inner)) walkJson(inner, depth + 1)
    }
    if (addProviderObject(value)) return
    for (const inner of Object.values(value)) if (Array.isArray(inner) || isPlainObject(inner)) walkJson(inner, depth + 1)
  }

  const takeHttp = (raw) => {
    let token = raw.trim().replace(/[),.;，。；）]+$/, '')
    let inlineKey
    const pipe = token.indexOf('|')
    if (pipe !== -1) { inlineKey = token.slice(pipe + 1).trim(); token = token.slice(0, pipe) }
    let u
    try { u = new URL(token) } catch { note('有一条链接格式无效'); return }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') { note(`不支持的链接协议：${u.protocol}`); return }
    let key = inlineKey === '' ? undefined : inlineKey
    if (u.username !== '' || u.password !== '') {
      if (u.password !== '') { note(`${u.origin}：不支持带密码的 Basic Auth 链接`); return }
      if (key === undefined) key = decodeURIComponent(u.username)
      u.username = ''
    }
    for (const [name, value] of [...u.searchParams]) {
      if (KEY_PARAMS.has(name.toLowerCase())) {
        if (key === undefined && value.trim() !== '') key = value
        u.searchParams.delete(name)
      }
    }
    if (u.hash.length > 1) {
      const hash = u.hash.slice(1)
      if (hash.includes('=')) {
        const hp = new URLSearchParams(hash)
        for (const [name, value] of [...hp]) {
          if (KEY_PARAMS.has(name.toLowerCase())) {
            if (key === undefined && value.trim() !== '') key = value
            hp.delete(name)
          }
        }
        if ([...hp.keys()].length === 0) u.hash = ''
      } else if (key === undefined && /^[A-Za-z0-9._\-]{8,}$/.test(hash)) {
        key = decodeURIComponent(hash); u.hash = ''
      } else { u.hash = '' }
    }
    if (key !== undefined) addProvider({ baseURL: u.toString(), apiKey: key, label: u.hostname })
    else addUrl(u.toString())
  }

  const takeCswitch = (raw) => {
    let u
    try { u = new URL(raw) } catch { note('ccswitch 链接无效'); return }
    if (u.hostname !== 'v1' || !u.pathname.startsWith('/import')) { note('ccswitch 链接格式不支持（需要 v1/import）'); return }
    const p = u.searchParams
    const resource = p.get('resource') ?? 'provider'
    if (resource !== 'provider') { note(`ccswitch 链接是 ${resource}，这里只导入模型供应商`); return }
    const app = (p.get('app') ?? '').toLowerCase()
    let endpoint = p.get('endpoint') ?? ''
    let apiKey = p.get('apiKey') ?? undefined
    let api = p.get('apiFormat') ?? (APP_PROTOCOL[app] === undefined ? undefined : APP_PROTOCOL[app])
    const config = p.get('config')
    if (config && (endpoint === '' || apiKey === undefined)) {
      try {
        const cfg = JSON.parse(Buffer.from(config, 'base64').toString('utf8'))
        if (isPlainObject(cfg)) {
          if (endpoint === '') endpoint = pickString(cfg, ['endpoint', 'url', 'baseURL', 'baseUrl', 'base_url']) ?? ''
          apiKey ??= pickString(cfg, ['apiKey', 'api_key', 'key', 'token'])
          api ??= pickString(cfg, ['apiFormat', 'api_format', 'api', 'protocol'])
        }
      } catch {}
    }
    const endpointUrl = firstHttp(endpoint)
    if (endpointUrl === undefined) { note('ccswitch 供应商链接缺少可用的 endpoint'); return }
    addProvider({ baseURL: endpointUrl, apiKey, label: p.get('name') ?? undefined, api })
  }

  const takeMagpie = (raw) => {
    let params
    try {
      if (raw.toLowerCase().startsWith('magpie://')) {
        const u = new URL(raw)
        if (u.hostname !== 'import') { note('magpie 链接格式不支持（需要 magpie://import?...）'); return }
        params = u.searchParams
      } else {
        const u = new URL(raw)
        if (u.hostname !== 'usemagpie.ai' || u.pathname.replace(/\/+$/, '') !== '/import') return false
        params = new URLSearchParams(u.hash.replace(/^#/, ''))
      }
    } catch { note('magpie 链接无效'); return }
    const pick = (name) => firstHttp(params.get(name) ?? '')
    let baseURL; let api
    if (pick('chat') !== undefined) { baseURL = pick('chat'); api = 'openai-completions' }
    else if (pick('responses') !== undefined) { baseURL = pick('responses'); api = 'openai-responses' }
    else if (pick('anthropic') !== undefined) { baseURL = pick('anthropic'); api = 'anthropic-messages' }
    else if (pick('gemini') !== undefined || pick('google') !== undefined) { baseURL = pick('gemini') ?? pick('google'); api = 'google-generative-ai' }
    if (baseURL === undefined) { note('magpie 链接缺少可用的 API 地址'); return }
    addProvider({ baseURL, apiKey: params.get('key') ?? undefined, label: params.get('name') ?? undefined, api })
  }

  const source = String(text ?? '').trim()
  if (source === '') { note('没有内容'); return { providers, urls, errors } }

  // Whole-document JSON (a provider object, array, or {providers: ...}).
  if (source.startsWith('{') || source.startsWith('[')) {
    try {
      const parsed = JSON.parse(source)
      walkJson(parsed)
      const bases = new Set(providers.map(p => p.baseURL))
      return { providers, urls: urls.filter(u => !bases.has(u)), errors }
    } catch {}
  }

  const lines = source.split(/\r?\n/)
  const env = new Map()
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim()
    if (line === '') continue
    if (line.startsWith('{') || line.startsWith('[')) {
      try { walkJson(JSON.parse(line)); continue } catch {}
    }
    const envMatch = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.+)$/.exec(line)
    if (envMatch !== null) { env.set(envMatch[1], envMatch[2].trim().replace(/^['"]|['"]$/g, '')); continue }
    // A bare URL followed by a bare key line: `https://host/v1` then `sk-...`.
    if (/^https?:\/\/\S+$/i.test(line) && !line.includes('|')) {
      let next = i + 1
      while (next < lines.length && lines[next].trim() === '') next++
      const keyLine = next < lines.length ? lines[next].trim() : ''
      if (/^[A-Za-z0-9][A-Za-z0-9._~+/=\-]{7,}$/.test(keyLine) && !keyLine.includes('://')) {
        takeHttp(`${line}|${keyLine}`)
        i = next
        continue
      }
    }
    let remainder = line
    const tokens = line.match(/(?:ccswitch|magpie):\/\/[^\s]+|https?:\/\/[^\s]+/gi) ?? []
    if (tokens.length === 0) {
      if (/^[a-z][a-z0-9+.-]*:\/\//i.test(line)) note(`不支持的链接协议：${line.split(':')[0]}`)
      continue
    }
    for (const token of tokens) {
      remainder = remainder.replace(token, ' ')
      if (/^https?:\/\/[^#]*usemagpie\.ai\/import(?:[\/#?]|$)/i.test(token) && takeMagpie(token) !== false) continue
      if (/^ccswitch:\/\//i.test(token)) takeCswitch(token)
      else if (/^magpie:\/\//i.test(token)) takeMagpie(token)
      else takeHttp(token)
    }
    const leftover = remainder.trim()
    if (tokens.length === 1 && /^[A-Za-z0-9][A-Za-z0-9._~+/=\-]{7,}$/.test(leftover)) {
      const last = tokens[0]
      if (/^ccswitch:\/\//i.test(last)) takeCswitch(`${last.replace(/[?&]apiKey=[^&]*/i, '')}&apiKey=${encodeURIComponent(leftover)}`)
      else if (/^https?:\/\//i.test(last)) takeHttp(`${last}|${leftover}`)
    }
  }

  // KEY=VALUE pairs (OPENAI_BASE_URL + OPENAI_API_KEY, or any *URL* + *KEY* pair).
  const envUrl = [...env.entries()].filter(([, value]) => isHttp(value))
  const envKey = [...env.entries()].filter(([name, value]) => /(API_KEY|_KEY|TOKEN|SECRET)$/i.test(name) && !isHttp(value) && value !== '')
  for (const [urlName, urlValue] of envUrl) {
    const [keyName, keyValue] = envKey.find(([name]) => {
      const prefix = /^([A-Z]+)_/.exec(name)?.[1]
      return prefix !== undefined && urlName.startsWith(`${prefix}_`)
    }) ?? envKey.find(([name]) => !/BASE|URL|HOST/.test(name)) ?? []
    if (keyName === undefined || keyValue === undefined) continue
    const api = /ANTHROPIC/i.test(urlName) ? 'anthropic-messages'
      : /GEMINI|GOOGLE/i.test(urlName) ? 'google-generative-ai'
        : /RESPONSES/i.test(urlName) ? 'openai-responses' : undefined
    addProvider({ baseURL: urlValue, apiKey: keyValue, label: /ANTHROPIC/i.test(urlName) ? 'anthropic' : /OPENAI/i.test(urlName) ? 'openai' : undefined, api })
  }

  // Multi-line paste with labels on other lines, e.g.
  //   API 地址：\n http://host/v1 \n Key：sk-...
  // The key is the remaining contiguous token; pair it with plain URLs that
  // got no key from their own line.
  {
    const plain = urls.filter(u => !providers.some(p => p.baseURL === u))
    if (plain.length > 0) {
      const found = []
      const seenTokens = new Set()
      const addToken = (token, index) => {
        const lower = token.toLowerCase()
        if (seenTokens.has(lower) || KEY_STOPWORDS.has(lower)) return
        seenTokens.add(lower)
        found.push({ token, index })
      }
      const tokenClass = '[A-Za-z0-9._~+/=\\-]'
      const labeledRe = new RegExp(`(?:api[\\s_-]*key|apikey|api[\\s_-]*token|access[\\s_-]*token|auth[\\s_-]*token|secret|token|key|密钥|秘钥|令牌|访问密钥)\\s*[:：=]?\\s*([A-Za-z0-9]${tokenClass}{7,})`, 'gi')
      for (const match of source.matchAll(labeledRe)) addToken(match[1], match.index + match[0].length - match[1].length)
      const shapedRe = /(?:^|[^A-Za-z0-9._\-])((?:sk|tp|pk|ak|key|tok|gsk|xai)[-_][A-Za-z0-9._\-]{6,}|AIza[A-Za-z0-9._\-]{10,})/gi
      for (const match of source.matchAll(shapedRe)) addToken(match[1], match.index + match[0].lastIndexOf(match[1]))
      if (found.length === 0) {
        // Last resort: a contiguous token left after removing links, with both
        // letters and digits (so plain English words and model names stay out
        // unless they carry digits too — labeled links above win first).
        const stripped = source.replace(/(?:ccswitch|magpie):\/\/[^\s]+|https?:\/\/[^\s]+/gi, ' ')
        for (const match of stripped.matchAll(/[A-Za-z0-9][A-Za-z0-9._~+/=\-]{11,}/g)) {
          const token = match[0]
          if (!/[A-Za-z]/.test(token) || !/\d/.test(token)) continue
          addToken(token, match.index)
        }
      }
      found.sort((a, b) => a.index - b.index)
      for (let i = 0; i < plain.length && i < found.length; i++) {
        let label
        try { label = new URL(plain[i]).hostname } catch {}
        addProvider({ baseURL: plain[i], apiKey: found[i].token, label })
      }
    }
  }

  const bases = new Set(providers.map(p => p.baseURL))
  return { providers, urls: urls.filter(u => !bases.has(u)), errors }
}

/** Read a listing body (`data` array, `models` array, or enriched `models` map). */
export function readListingEntries(body) {
  if (body === null || typeof body !== 'object') throw new Error('listing body is not an object')
  if (Array.isArray(body.data)) return body.data
  if (Array.isArray(body.models)) return body.models
  if (isPlainObject(body.models)) {
    return Object.entries(body.models)
      .filter(([, value]) => isPlainObject(value))
      .map(([key, value]) => ({ ...value, __key: key }))
  }
  throw new Error('listing has neither a "data" array nor a "models" array/object')
}

/** Index a models.dev api.json body by full and bare model id. */
export function buildModelCatalog(body) {
  const byId = new Map()
  const add = (key, cand) => {
    if (!key) return
    const list = byId.get(key) ?? []
    list.push(cand)
    byId.set(key, list)
  }
  if (!isPlainObject(body)) return byId
  for (const [providerId, provider] of Object.entries(body)) {
    for (const [modelId, model] of Object.entries(provider?.models ?? {})) {
      if (!isPlainObject(model)) continue
      const cand = { providerId: providerId.toLowerCase(), model }
      add(modelId.toLowerCase(), cand)
      add(`${providerId}/${modelId}`.toLowerCase(), cand)
      add(modelId.split('/').pop().toLowerCase(), cand)
    }
  }
  return byId
}

function catalogFor(catalog, id, hints) {
  if (!catalog) return undefined
  const seen = new Set()
  const candidates = []
  for (const key of [id, id.split('/').pop(), id.split('/').pop().split(':')[0]]) {
    for (const cand of catalog.get(key.toLowerCase()) ?? []) {
      if (!seen.has(cand)) { seen.add(cand); candidates.push(cand) }
    }
  }
  const hintSet = new Set(hints.filter(Boolean).map(h => String(h).toLowerCase()))
  return (candidates.find(c => hintSet.has(c.providerId) || id.toLowerCase().startsWith(`${c.providerId}/`))
    ?? candidates.find(c => c.model.reasoning_options !== undefined || c.model.limit !== undefined || c.model.modalities !== undefined)
    ?? candidates[0])?.model
}

function catalogEfforts(model) {
  const levels = []
  for (const option of Array.isArray(model?.reasoning_options) ? model.reasoning_options : []) {
    if (option?.type !== 'effort' || !Array.isArray(option.values)) continue
    for (const value of option.values) {
      const name = typeof value === 'string' ? value.trim().toLowerCase() : ''
      if (VALID_LEVELS.includes(name) && name !== 'off' && !levels.includes(name)) levels.push(name)
    }
  }
  return levels.length > 0 ? Object.fromEntries(levels.map(level => [level, level])) : undefined
}

const label = (...candidates) => {
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim() !== '') return candidate.trim()
  }
  return undefined
}
const strList = (value) => (Array.isArray(value) ? value.filter(v => typeof v === 'string') : [])
const capacity = (...candidates) => {
  for (const candidate of candidates) {
    const n = typeof candidate === 'string' && candidate.trim() !== '' ? Number(candidate) : candidate
    if (typeof n === 'number' && Number.isSafeInteger(n) && n > 0) return n
  }
  return undefined
}

/** Map one upstream entry to a DSH model row, filling gaps from the catalog. */
export function mapEntry(raw, route = {}, catalog) {
  const entry = raw ?? {}
  const id = label(entry.__key, entry.id)
  if (id === undefined || /\p{Cc}/u.test(id)) return null
  const ownedBy = label(entry.owned_by)
  const cat = catalogFor(catalog, id, [route.provider, ownedBy])

  const rawInputs = [
    ...strList(entry.inputs),
    ...strList(entry.architecture?.input_modalities),
    ...strList(entry.inputModalities),
    ...strList(entry.modalities?.input),
    ...strList(Array.isArray(entry.input) ? entry.input : undefined),
  ].map(value => value.trim().toLowerCase())
  const input = []
  for (const modality of rawInputs) if (VALID_INPUT.includes(modality) && !input.includes(modality)) input.push(modality)
  if (input.length === 0) {
    for (const modality of strList(cat?.modalities?.input)) {
      const m = modality.trim().toLowerCase()
      if (VALID_INPUT.includes(m) && !input.includes(m)) input.push(m)
    }
  }

  let efforts
  const levelSources = [entry.reasoning_levels, entry.supported_reasoning_levels, Array.isArray(entry.reasoning) ? entry.reasoning : undefined].filter(Array.isArray)
  if (levelSources.length > 0) {
    const levels = []
    for (const rawLevel of levelSources.flat()) {
      const name = typeof rawLevel === 'string'
        ? rawLevel.trim().toLowerCase()
        : isPlainObject(rawLevel)
          ? label(rawLevel.level, rawLevel.effort, rawLevel.name, rawLevel.id)?.toLowerCase()
          : undefined
      if (name !== undefined && VALID_LEVELS.includes(name) && name !== 'off' && !levels.includes(name)) levels.push(name)
    }
    if (levels.length > 0) efforts = Object.fromEntries(levels.map(level => [level, level]))
  }
  if (efforts === undefined) efforts = catalogEfforts(cat)

  const contextWindow = capacity(entry.context_length, entry.contextWindow, entry.context_window, entry.limit?.context, entry.max_input_tokens, entry.inputTokenLimit, cat?.limit?.context)
  const maxTokens = capacity(entry.max_output_tokens, entry.top_provider?.max_completion_tokens, entry.maxTokens, entry.max_tokens, entry.maxOutputTokens, entry.limit?.output, entry.outputTokenLimit, cat?.limit?.output)
  const name = label(entry.display_name, entry.name, entry.displayName, cat?.name)

  return {
    id,
    ...(name === undefined ? {} : { name }),
    ...(contextWindow === undefined ? {} : { contextWindow }),
    ...(maxTokens === undefined ? {} : { maxTokens }),
    ...(input.length === 0 ? {} : { input }),
    ...(efforts === undefined ? {} : { reasoningEfforts: efforts }),
  }
}

/**
 * Merge mapped candidates into a route's existing models.
 * Existing rows keep their values; missing fields are filled and inputs /
 * reasoning efforts are union-expanded. New ids are appended in listing order.
 */
export function mergeModels(existing, mapped) {
  const models = []
  const index = new Map()
  for (const model of Array.isArray(existing) ? existing : []) {
    if (isPlainObject(model) && typeof model.id === 'string' && model.id !== '' && !index.has(model.id)) index.set(model.id, models.length)
    models.push(structuredClone(model))
  }
  const seen = new Set()
  let added = 0
  let filled = 0
  for (const cand of mapped) {
    if (!isPlainObject(cand) || typeof cand.id !== 'string' || cand.id === '' || seen.has(cand.id)) continue
    seen.add(cand.id)
    const at = index.get(cand.id)
    if (at === undefined) {
      const row = { id: cand.id }
      if (cand.name !== undefined) row.name = cand.name
      if (capacity(cand.contextWindow) !== undefined) row.contextWindow = capacity(cand.contextWindow)
      if (capacity(cand.maxTokens) !== undefined) row.maxTokens = capacity(cand.maxTokens)
      if (Array.isArray(cand.input) && cand.input.some(v => VALID_INPUT.includes(v))) row.input = [...new Set(cand.input.filter(v => VALID_INPUT.includes(v)))]
      if (isPlainObject(cand.reasoningEfforts)) {
        const levels = {}
        for (const [level, value] of Object.entries(cand.reasoningEfforts)) {
          if (VALID_LEVELS.includes(level) && level !== 'off' && value === level) levels[level] = value
        }
        if (Object.keys(levels).length > 0) row.reasoningEfforts = levels
      }
      index.set(row.id, models.length)
      models.push(row)
      added++
      continue
    }
    const current = models[at]
    if (!isPlainObject(current)) continue
    let changed = false
    if (current.name === undefined && cand.name !== undefined) { current.name = cand.name; changed = true }
    for (const field of ['contextWindow', 'maxTokens']) {
      const cur = capacity(current[field])
      const next = capacity(cand[field])
      if (cur === undefined) {
        if (next !== undefined) { current[field] = next; changed = true }
        else if (current[field] !== undefined) { delete current[field]; changed = true }
      } else if (current[field] !== cur) { current[field] = cur; changed = true }
    }
    if (Array.isArray(cand.input) && cand.input.length > 0) {
      const kept = (Array.isArray(current.input) ? current.input : []).filter(v => VALID_INPUT.includes(v))
      const union = [...new Set([...kept, ...cand.input.filter(v => VALID_INPUT.includes(v))])]
      if (JSON.stringify(union) !== JSON.stringify(current.input)) { current.input = union; changed = true }
    }
    if (isPlainObject(cand.reasoningEfforts) && current.reasoningEfforts !== false) {
      const base = {}
      if (isPlainObject(current.reasoningEfforts)) {
        for (const [level, value] of Object.entries(current.reasoningEfforts)) {
          if (VALID_LEVELS.includes(level) && level !== 'off' && value === level) base[level] = value
        }
      }
      const union = { ...base }
      for (const [level, value] of Object.entries(cand.reasoningEfforts)) {
        if (union[level] === undefined && VALID_LEVELS.includes(level) && level !== 'off' && value === level) union[level] = value
      }
      if (Object.keys(union).length > 0) {
        if (JSON.stringify(union) !== JSON.stringify(current.reasoningEfforts ?? {})) { current.reasoningEfforts = union; changed = true }
      }
    }
    if (changed) filled++
  }
  return { models, added, filled }
}
