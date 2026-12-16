/**
 * Pi-ai model subscription import — Host half.
 *
 * Registers one Web route for the settings page. The page posts pasted
 * subscription / import link text; the Host resolves provider endpoints and
 * keys, reads each provider's model listing, maps context, input modalities
 * and reasoning efforts (models.dev fills gaps), then merges the models into
 * the llm-pi-ai provider config and stores each key in the credential store.
 */
import { buildModelCatalog, mapEntry, mergeModels, normalizeBaseURL, parseImport, readListingEntries } from './sync-core.js'

export const inject = ['webServer']

const NS = 'llm-pi-ai'
export const IMPORT_PATH = '/api/pi-ai-model-sync/import'
const CATALOG_URL = 'https://models.dev/api.json'
const CATALOG_TTL_MS = 3600000
const MAX_BODY = 64 * 1024
const MAX_RESPONSE = 4 * 1024 * 1024
const MAX_CATALOG = 32 * 1024 * 1024
const LISTING_TIMEOUT = 20000

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const errMessage = (error) => String(error?.message ?? error)
const where = (raw) => {
  try { const u = new URL(raw); return `${u.origin}${u.pathname}` } catch { return String(raw).split('?')[0] }
}
const hostname = (raw) => { try { return new URL(raw).hostname } catch { return '' } }

/** Bounded text GET. Errors never include the query string (which may carry a token). */
async function fetchText(url, headers, timeoutMs = LISTING_TIMEOUT, maxBytes = MAX_RESPONSE) {
  let response
  try {
    response = await fetch(url, { headers, redirect: 'follow', signal: AbortSignal.timeout(timeoutMs) })
  } catch (error) {
    throw new Error(`无法访问 ${where(url)}（${error?.cause?.code ?? error?.name ?? 'network error'}）`)
  }
  const cancel = async () => { try { await response.body?.cancel?.() } catch {} }
  if (!response.ok) {
    await cancel()
    const hint = response.status === 401 || response.status === 403 ? '（检查 API Key）' : ''
    throw new Error(`${where(url)} 返回 ${response.status}${hint}`)
  }
  const declared = Number(response.headers?.get?.('content-length'))
  if (Number.isFinite(declared) && declared > maxBytes) {
    await cancel()
    throw new Error(`${where(url)} 响应过大`)
  }
  if (response.body?.getReader) {
    const reader = response.body.getReader()
    const chunks = []
    let total = 0
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > maxBytes) {
        try { await reader.cancel() } catch {}
        throw new Error(`${where(url)} 响应过大`)
      }
      chunks.push(value)
    }
    return Buffer.concat(chunks).toString('utf8')
  }
  const text = await response.text()
  if (Buffer.byteLength(text) > maxBytes) throw new Error(`${where(url)} 响应过大`)
  return text
}

let catalogCache = null
/** models.dev fallback index, cached for an hour; failures only mean "no fallback". */
async function loadCatalog(url) {
  if (!url) return null
  if (catalogCache?.url === url && Date.now() - catalogCache.at < CATALOG_TTL_MS) return catalogCache.map
  try {
    const map = buildModelCatalog(JSON.parse(await fetchText(url, { accept: 'application/json' }, 20000, MAX_CATALOG)))
    catalogCache = { url, at: Date.now(), map }
    return map
  } catch {
    return null
  }
}

function geminiEntries(body) {
  const list = body?.models
  if (!Array.isArray(list)) throw new Error('Gemini 接口没有返回 models 数组')
  return list.filter(isPlainObject).filter((m) => !Array.isArray(m.supportedGenerationMethods) || m.supportedGenerationMethods.includes('generateContent')).map((m) => ({
    id: typeof m.name === 'string' ? m.name.replace(/^models\//, '') : '',
    ...(typeof m.displayName === 'string' ? { display_name: m.displayName } : {}),
    ...(m.inputTokenLimit === undefined ? {} : { inputTokenLimit: m.inputTokenLimit }),
    ...(m.outputTokenLimit === undefined ? {} : { outputTokenLimit: m.outputTokenLimit }),
  })).filter(m => m.id !== '')
}

function entriesFromListing(body) {
  const models = Array.isArray(body?.models) ? body.models : []
  if (models.some(m => isPlainObject(m) && typeof m.name === 'string' && m.name.startsWith('models/'))) return geminiEntries(body)
  return readListingEntries(body)
}

/**
 * Base URLs to try for a listing. A pasted link may omit the version segment
 * (`http://host:port` instead of `http://host:port/v1`): for OpenAI protocols
 * try `/v1` too, for Gemini `/v1beta`, and use the base that answers.
 */
function listingBases(provider) {
  const api = provider.api ?? 'openai-completions'
  const base = provider.baseURL.replace(/\/+$/, '')
  if (api === 'anthropic-messages') return [base]
  let path = ''
  try { path = new URL(base).pathname.replace(/\/+$/, '') } catch {}
  if (/\/(?:v\d+[a-z0-9.]*|api\/v\d+[a-z0-9.]*)$/i.test(path)) return [base]
  const suffix = api === 'google-generative-ai' ? '/v1beta' : '/v1'
  return path === '' ? [`${base}${suffix}`, base] : [base, `${base}${suffix}`]
}

/** One GET /models attempt against an exact base URL. */
async function fetchListingAt(provider) {
  const api = provider.api ?? 'openai-completions'
  const base = provider.baseURL.replace(/\/+$/, '')
  const headers = { accept: 'application/json' }
  let url
  if (api === 'anthropic-messages') {
    const root = base.endsWith('/v1') ? base.slice(0, -3) : base
    url = `${root}/v1/models?limit=1000`
    headers['anthropic-version'] = '2023-06-01'
    if (provider.apiKey !== undefined) headers['x-api-key'] = provider.apiKey
  } else if (api === 'google-generative-ai') {
    url = `${base}/models?pageSize=1000`
    if (provider.apiKey !== undefined) headers['x-goog-api-key'] = provider.apiKey
  } else {
    url = base.endsWith('/models') ? base : `${base}/models`
    if (provider.apiKey !== undefined) headers.authorization = `Bearer ${provider.apiKey}`
  }
  const text = await fetchText(url, headers)
  let body
  try { body = JSON.parse(text) } catch { throw new Error(`${where(url)} 返回的不是 JSON`) }
  let entries
  if (api === 'anthropic-messages') {
    if (!Array.isArray(body?.data)) throw new Error(`${where(url)} 没有返回模型列表`)
    entries = body.data
  } else if (api === 'google-generative-ai') {
    entries = geminiEntries(body)
  } else {
    entries = readListingEntries(body)
  }
  if (entries.length === 0) throw new Error(`${where(url)} 没有返回模型`)
  return entries
}

/**
 * GET the provider's own model listing for the protocol it speaks.
 * @returns {Promise<{entries: object[], baseURL: string}>} the listing and the base URL that answered
 */
async function fetchListing(provider) {
  let firstError
  for (const baseURL of listingBases(provider)) {
    try {
      const entries = await fetchListingAt({ ...provider, baseURL })
      return { entries, baseURL }
    } catch (error) {
      firstError ??= error
    }
  }
  throw firstError
}

/** A plain http(s) link without a key: fetch it and read provider config or a model listing. */
async function resolveSubscriptionLink(url) {
  let text
  try {
    text = await fetchText(url, { accept: 'application/json, text/plain' })
  } catch (firstError) {
    const provider = { baseURL: normalizeBaseURL(url), api: 'openai-completions', label: hostname(url) }
    try {
      const got = await fetchListing(provider)
      return [{ ...provider, baseURL: got.baseURL, entries: got.entries }]
    } catch {
      throw firstError
    }
  }
  let json
  try { json = JSON.parse(text) } catch {}
  if (json !== undefined) {
    const hasProviderFields = isPlainObject(json) && ['baseURL', 'baseUrl', 'base_url', 'endpoint', 'url', 'apiBase', 'api_base'].some(key => typeof json[key] === 'string')
    if (isPlainObject(json) && !hasProviderFields && (Array.isArray(json.data) || json.models !== undefined)) {
      const provider = { baseURL: normalizeBaseURL(url), api: 'openai-completions', label: hostname(url) }
      return [{ ...provider, entries: entriesFromListing(json) }]
    }
    const parsed = parseImport(text)
    if (parsed.providers.length > 0) return parsed.providers
    throw new Error('订阅返回的 JSON 中没有供应商配置或模型列表')
  }
  const parsed = parseImport(text)
  if (parsed.providers.length > 0) return parsed.providers
  // The URL itself may be an anonymous OpenAI-compatible endpoint.
  const provider = { baseURL: normalizeBaseURL(url), api: 'openai-completions', label: hostname(url) }
  const got = await fetchListing(provider)
  return [{ ...provider, baseURL: got.baseURL, entries: got.entries }]
}

function sameOrigin(req) {
  const site = req.headers?.['sec-fetch-site']
  if (typeof site === 'string' && site !== 'same-origin' && site !== 'none') return false
  const origin = req.headers?.origin
  if (typeof origin !== 'string') return true
  const host = req.headers?.host
  if (typeof host !== 'string') return false
  try { return new URL(origin).host.toLowerCase() === host.toLowerCase() } catch { return false }
}

async function readJsonBody(req, limit) {
  const chunks = []
  let total = 0
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    total += buf.length
    if (total > limit) throw new Error('请求体过大')
    chunks.push(buf)
  }
  const text = Buffer.concat(chunks).toString('utf8')
  if (text.trim() === '') throw new Error('请求体为空')
  try { return JSON.parse(text) } catch { throw new Error('请求体不是 JSON') }
}

const slugify = (value) => String(value ?? '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40)
const deriveRef = (id) => `${id.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}_API_KEY`
const compareBase = (value) => {
  try { const u = new URL(value); return `${u.origin}${u.pathname.replace(/\/+$/, '').replace(/\/models$/i, '')}` } catch { return String(value ?? '').replace(/\/+$/, '') }
}

/** Merge prepared providers into llm-pi-ai and store their keys. */
async function writeImport(ctx, prepared, errors) {
  const settings = ctx.get?.('settings')
  if (settings === undefined) return { imported: [], errors: [...errors, '设置服务不可用，无法写入 llm-pi-ai'] }
  let descriptor
  try { descriptor = settings.describe({ redactSecrets: true }).find(d => d.ns === NS) } catch (error) {
    return { imported: [], errors: [...errors, `读取 DSH 配置失败：${errMessage(error)}`] }
  }
  if (descriptor === undefined) return { imported: [], errors: [...errors, '未找到 llm-pi-ai 配置'] }
  const existing = isPlainObject(descriptor.value?.providers) ? descriptor.value.providers : {}
  const used = new Set(Object.keys(existing))
  const plan = new Map()
  for (const item of prepared) {
    const api = item.api ?? 'openai-completions'
    const baseURL = item.baseURL.replace(/\/+$/, '')
    let id
    for (const [pid, profile] of Object.entries(existing)) {
      if (isPlainObject(profile) && compareBase(profile.baseURL) === compareBase(baseURL) && (profile.api ?? 'openai-completions') === api) { id = pid; break }
    }
    if (id === undefined) {
      const base = slugify(item.label) || slugify(hostname(baseURL)) || 'provider'
      const stem = /^[a-z]/.test(base) ? base : `p-${base}`
      id = stem
      let n = 2
      while (used.has(id)) id = `${stem}-${n++}`
      used.add(id)
    }
    const prior = plan.get(id)
    if (prior === undefined) plan.set(id, { ...item, api, baseURL, mapped: item.mapped })
    else {
      prior.mapped = mergeModels([], [...prior.mapped, ...item.mapped]).models
      if (prior.apiKey === undefined) prior.apiKey = item.apiKey
    }
  }

  const ops = []
  const summaries = []
  for (const [id, item] of plan) {
    const current = isPlainObject(existing[id]) ? existing[id] : {}
    const merged = mergeModels(Array.isArray(current.models) ? current.models : [], item.mapped)
    const profile = { ...current, api: item.api, baseURL: item.baseURL, models: merged.models }
    if (typeof profile.displayName !== 'string' || profile.displayName === '') profile.displayName = item.label || hostname(item.baseURL) || id
    const apiKeyEnv = typeof current.apiKeyEnv === 'string' && current.apiKeyEnv !== '' ? current.apiKeyEnv : deriveRef(id)
    if (item.apiKey !== undefined) profile.apiKeyEnv = apiKeyEnv
    ops.push({ op: 'set', path: ['providers', id], value: profile })
    summaries.push({ id, displayName: profile.displayName, api: item.api, baseURL: item.baseURL, models: merged.models.length, added: merged.added, filled: merged.filled, apiKeyEnv, apiKey: item.apiKey })
  }
  if (ops.length === 0) return { imported: [], errors: [...errors, '没有可写入的模型'] }

  try {
    await settings.mutate(NS, ops, descriptor.revision)
  } catch (error) {
    return { imported: [], errors: [...errors, `写入 DSH 配置失败（配置未改动）：${errMessage(error)}`] }
  }

  const credentials = ctx.get?.('credentials')
  const imported = []
  for (const summary of summaries) {
    let keyError
    if (summary.apiKey !== undefined) {
      if (credentials === undefined) keyError = '凭据服务不可用，API Key 未保存'
      else {
        try { await credentials.set(summary.apiKeyEnv, summary.apiKey) } catch (error) { keyError = `API Key 保存失败：${errMessage(error)}` }
      }
    }
    imported.push({
      provider: summary.id, displayName: summary.displayName, api: summary.api, baseURL: summary.baseURL,
      models: summary.models, added: summary.added, filled: summary.filled,
      ...(keyError === undefined ? {} : { keyError }),
    })
  }
  return { imported, errors }
}

/**
 * Parse pasted link text, read upstream listings and write the result.
 * @returns {Promise<{imported: object[], errors: string[]}>}
 */
export async function importFromText(ctx, text, options = {}) {
  const parsed = parseImport(text)
  const errors = [...parsed.errors]
  const candidates = [...parsed.providers]
  const seen = new Set(candidates.map(c => `${c.baseURL}\n${c.api ?? 'openai-completions'}`))
  for (const url of parsed.urls) {
    if (seen.has(`${url}\nopenai-completions`)) continue
    try {
      const resolved = await resolveSubscriptionLink(url)
      for (const provider of resolved) {
        const key = `${provider.baseURL}\n${provider.api ?? 'openai-completions'}`
        if (seen.has(key)) continue
        seen.add(key)
        candidates.push(provider)
      }
    } catch (error) {
      errors.push(`${where(url)}：${errMessage(error)}`)
    }
  }
  if (candidates.length === 0) return { imported: [], errors: errors.length > 0 ? errors : ['没有识别到订阅链接'] }

  const catalogUrl = options.catalogUrl === undefined ? CATALOG_URL : options.catalogUrl
  const catalog = await loadCatalog(catalogUrl)
  const fetched = await Promise.all(candidates.map(async (candidate) => {
    if (Array.isArray(candidate.entries) && candidate.entries.length > 0) return { candidate, entries: candidate.entries }
    try {
      const got = await fetchListing(candidate)
      return { candidate: { ...candidate, baseURL: got.baseURL }, entries: got.entries }
    } catch (error) {
      return { candidate, error: errMessage(error) }
    }
  }))

  const prepared = []
  for (const item of fetched) {
    if (item.error !== undefined) { errors.push(`${where(item.candidate.baseURL)}：${item.error}`); continue }
    const mapped = []
    const seenIds = new Set()
    for (const entry of item.entries) {
      let model = null
      try { model = mapEntry(entry, { provider: item.candidate.label ?? hostname(item.candidate.baseURL) }, catalog) } catch {}
      if (model !== null && !seenIds.has(model.id)) { seenIds.add(model.id); mapped.push(model) }
    }
    if (mapped.length === 0) { errors.push(`${where(item.candidate.baseURL)}：没有可导入的模型`); continue }
    prepared.push({ ...item.candidate, mapped })
  }
  if (prepared.length === 0) return { imported: [], errors }
  return writeImport(ctx, prepared, errors)
}

function makeHandler(ctx) {
  return async (req, res) => {
    const send = (status, value) => {
      if (res.headersSent) return
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
      res.end(JSON.stringify(value))
    }
    if (req.method !== 'POST') { res.setHeader?.('allow', 'POST'); send(405, { ok: false, error: '只支持 POST' }); return }
    if (!sameOrigin(req)) { send(403, { ok: false, error: '跨站请求被拒绝' }); return }
    let body
    try { body = await readJsonBody(req, MAX_BODY) } catch (error) { send(400, { ok: false, error: errMessage(error) }); return }
    const text = typeof body?.text === 'string' ? body.text : ''
    if (text.trim() === '') { send(400, { ok: false, error: '先粘贴订阅链接' }); return }
    try {
      send(200, { ok: true, ...(await importFromText(ctx, text)) })
    } catch (error) {
      send(500, { ok: false, error: errMessage(error) })
    }
  }
}

export function apply(ctx) {
  ctx.effect(() => ctx.webServer.register({ kind: 'exact', path: IMPORT_PATH, handler: makeHandler(ctx) }))
}
