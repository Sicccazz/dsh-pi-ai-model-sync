/**
 * Pi-ai 模型订阅导入 — Client settings page.
 *
 * One box: paste subscription / import links, press 导入. The Host route
 * parses the links, reads each provider's /models listing, maps context,
 * input modalities and reasoning efforts, and writes the provider + models
 * into llm-pi-ai (keys go to the DSH credential store). This page only sends
 * the text and renders the result; it never handles or displays keys.
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-pi-ai-model-sync',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useRef, useState } = React

    const IMPORT_URL = '/api/pi-ai-model-sync/import'

    const CSS = `
.pmi-section{display:flex;flex-direction:column;gap:20px;max-width:720px;color:var(--dsw-alias-label-primary,#e8e8e8)}
.pmi-head{display:flex;flex-direction:column;gap:6px}
.pmi-title{margin:0;font-size:16px;line-height:24px;font-weight:500;color:var(--dsw-alias-label-primary,#e8e8e8)}
.pmi-sub{margin:0;font-size:13px;line-height:20px;color:var(--dsw-alias-label-tertiary,#9a9da3)}
.pmi-card{border:0.5px solid var(--dsw-alias-settings-card-stroke,var(--dsw-alias-border-l2,#3a3d42));background:var(--dsw-alias-settings-card-fill,var(--dsw-alias-bg-layer-1,#26282c));border-radius:var(--dsw-radius-xl,16px);padding:14px 16px;display:flex;flex-direction:column;gap:10px}
.pmi-input{box-sizing:border-box;width:100%;min-height:120px;resize:vertical;padding:10px 12px;border:0.5px solid var(--dsw-alias-border-l4,var(--dsw-alias-border-l2,#3a3d42));border-radius:var(--dsw-radius-md,8px);font:inherit;font-size:13px;line-height:20px;white-space:pre;overflow:auto;background:var(--dsw-alias-bg-layer-1,#26282c);color:var(--dsw-alias-label-primary,#e8e8e8)}
.pmi-input:focus{outline:none;border-color:var(--dsw-alias-state-business-primary,var(--dsw-alias-brand-primary,#4c8dff))}
.pmi-input::placeholder{color:var(--dsw-alias-label-tertiary,#9a9da3)}
.pmi-row{display:flex;align-items:center;justify-content:flex-end;gap:10px}
.pmi-btn{box-sizing:border-box;height:32px;padding:0 14px;border:0.5px solid transparent;border-radius:var(--dsw-radius-md,8px);background:#3861c9;color:#fff;font:inherit;font-size:13px;line-height:18px;cursor:pointer}
.pmi-btn:hover:not(:disabled){filter:brightness(1.12)}
.pmi-btn:disabled{opacity:0.55;cursor:default}
.pmi-hint{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary,#9a9da3)}
.pmi-error{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-state-error-primary,#ff5c5c)}
.pmi-list{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:8px}
.pmi-item{border:0.5px solid var(--dsw-alias-border-l2,#3a3d42);border-radius:var(--dsw-radius-md,8px);padding:8px 10px;display:flex;flex-direction:column;gap:3px}
.pmi-itemTitle{font-size:13px;line-height:20px;font-weight:500}
.pmi-itemMeta{font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary,#9a9da3);word-break:break-all}
`

    function SyncIcon({ size }) {
      return h('svg', {
        width: size ?? 16, height: size ?? 16, viewBox: '0 0 24 24', fill: 'none',
        stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': true, style: { flex: 'none' },
      },
        h('path', { d: 'M23 4v6h-6' }),
        h('path', { d: 'M1 20v-6h6' }),
        h('path', { d: 'M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15' }))
    }

    function ImportResult({ result }) {
      const { imported, errors } = result
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: '10px' } },
        imported.length > 0
          ? h('ul', { className: 'pmi-list' }, imported.map(p => h('li', { key: p.provider, className: 'pmi-item' },
            h('span', { className: 'pmi-itemTitle' }, `已导入 ${p.displayName}（${p.provider}）`),
            h('span', { className: 'pmi-itemMeta' }, `${p.api} · ${p.baseURL} · 共 ${p.models} 个模型（新增 ${p.added}，补全 ${p.filled}）`),
            p.keyError === undefined ? null : h('span', { className: 'pmi-error' }, p.keyError))))
          : null,
        errors.map((error, index) => h('p', { key: `e${index}`, className: 'pmi-error', role: 'alert' }, error)),
        imported.length === 0 && errors.length === 0 ? h('p', { className: 'pmi-hint' }, '没有导入任何模型。') : null)
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        function Page() {
          const [text, setText] = useState('')
          const [busy, setBusy] = useState(false)
          const [failure, setFailure] = useState(undefined)
          const [result, setResult] = useState(undefined)
          const mounted = useRef(true)
          useEffect(() => {
            mounted.current = true
            return () => { mounted.current = false }
          }, [])

          const run = useCallback(async () => {
            const value = text.trim()
            if (value === '') { setFailure('先粘贴订阅链接。'); return }
            setBusy(true); setFailure(undefined); setResult(undefined)
            try {
              const response = await fetch(IMPORT_URL, {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ text: value }),
              })
              let data
              try { data = await response.json() } catch { throw new Error(`导入接口返回 ${response.status}`) }
              if (!response.ok || data?.ok !== true) throw new Error(data?.error ?? `导入失败（${response.status}）`)
              if (!mounted.current) return
              setResult({ imported: Array.isArray(data.imported) ? data.imported : [], errors: Array.isArray(data.errors) ? data.errors : [] })
              if (data.imported.length > 0) setText('')
            } catch (error) {
              if (mounted.current) setFailure(String(error?.message ?? error))
            } finally {
              if (mounted.current) setBusy(false)
            }
          }, [text])

          return h('div', { className: 'pmi-section' },
            h('style', null, CSS),
            h('div', { className: 'pmi-head' },
              h('h2', { className: 'pmi-title' }, '导入模型订阅'),
              h('p', { className: 'pmi-sub' }, '粘贴订阅链接或导入链接，自动读取模型、上下文、输入能力与思考档位，并接入 DSH。')),
            h('div', { className: 'pmi-card' },
              h('textarea', {
                className: 'pmi-input', value: text, disabled: busy, spellCheck: false, 'aria-label': '订阅链接',
                placeholder: '每行一条链接，例如：\nccswitch://v1/import?resource=provider&app=dsh&name=Example&endpoint=https://api.example.com/v1&apiKey=sk-...\nhttps://api.example.com/v1|sk-...\nhttps://api.example.com/v1#sk-...',
                onChange: (e) => setText(e.target.value),
              }),
              h('p', { className: 'pmi-hint' }, '支持 ccswitch / magpie 导入链接、带 Key 的地址、供应商 JSON，以及返回这些内容或模型列表的订阅地址。'),
              failure === undefined ? null : h('p', { className: 'pmi-error', role: 'alert' }, failure),
              result === undefined ? null : h(ImportResult, { result }),
              h('div', { className: 'pmi-row' },
                busy ? h('span', { className: 'pmi-hint' }, '正在识别并导入…') : null,
                h('button', {
                  type: 'button', className: 'pmi-btn', disabled: busy || text.trim() === '',
                  onClick: () => { void run() },
                }, busy ? '导入中…' : '导入'))))
        }

        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section', id: 'pi-ai-model-sync', order: 15,
          label: () => '模型导入',
        }, Page))
        ctx.slots.inject('settings.section.icon', () => ctx.slots.register({
          name: 'settings.section.icon', id: 'pi-ai-model-sync',
        }, SyncIcon))
      },
    }
  },
})
