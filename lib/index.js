/**
 * dsh-effort-autofill —— 给 llm-pi-ai 新模型自动补上 reasoningEfforts。
 *
 * 运行方式：只用公开的 settings 服务（describe / update），每 1.5 秒轮询一次，
 * 并在设置页打开/保存（settings/document-updated）时立即再看一眼。
 * 只在确有新模型缺档位时写 llm-pi-ai，并且只传改动的 providers.models；
 * 写失败不记 known，下一轮自动重试。纯逻辑见 ./core.mjs。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { planAutofill, normalizeState } from './core.mjs'

export const name = 'dsh-effort-autofill'
export const inject = ['settings']

const NS = 'llm-pi-ai'

function resolveStatePath() {
  const override = process.env.DSH_EFFORT_AUTOFILL_STATE
  if (typeof override === 'string' && override.trim()) return path.resolve(override.trim())
  return path.join(os.homedir(), '.dsh', 'data', 'dsh-effort-autofill', 'state.json')
}

function readState(file) {
  try {
    if (!fs.existsSync(file)) return { version: 1, providers: {} }
    return normalizeState(JSON.parse(fs.readFileSync(file, 'utf8')))
  } catch {
    return { version: 1, providers: {} }
  }
}

function writeState(file, state, meta) {
  const payload = {
    version: 1,
    providers: state.providers,
    meta,
  }
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf8')
  fs.renameSync(tmp, file)
}

/**
 * 挂载自动补齐。
 * @param ctx Cordis 上下文。
 * @param config `{ enabled?: boolean, pollMs?: number, apis?: string[] }`
 */
export function apply(ctx, config = {}) {
  if (config?.enabled === false) return
  const pollMs = Math.min(60_000, Math.max(500, Number(config?.pollMs) || 1500))
  const apis = Array.isArray(config?.apis) && config.apis.length > 0 ? config.apis : ['openai-completions']
  const stateFile = resolveStatePath()

  let disposed = false
  let running = false
  let queued = false
  let inDescribe = false
  let scanCount = 0

  const log = (level, message) => {
    try {
      ctx.logger?.[level]?.(`[dsh-effort-autofill] ${message}`)
    } catch {
      /* 记录日志失败不影响主流程 */
    }
  }

  async function scan(reason) {
    const settings = ctx.settings ?? (typeof ctx.get === 'function' ? ctx.get('settings') : undefined)
    if (!settings || typeof settings.describe !== 'function' || typeof settings.update !== 'function') return
    let descriptor
    try {
      inDescribe = true
      descriptor = settings.describe().find((row) => row.ns === NS)
    } finally {
      inDescribe = false
    }
    const providers = descriptor?.value?.providers
    if (!providers || typeof providers !== 'object') return

    const before = readState(stateFile)
    const plan = planAutofill(providers, before, { apis })
    scanCount += 1
    const meta = {
      lastRunAt: new Date().toISOString(),
      lastReason: reason,
      scanCount,
      lastNotes: plan.notes.slice(0, 50),
    }

    if (plan.changed) {
      // update 会按当前 revision 加锁重写 profile patch；只提交需要改的 providers.models。
      await settings.update(NS, { providers: plan.providersPatch })
      const fi = plan.notes.filter((n) => n.action === 'fill')
      log('info', `自动补齐推理档位：${fi.map((n) => `${n.provider}/${n.id} (${Object.keys(n.efforts).join('/')})`).join(', ')}`)
      try {
        writeState(stateFile, plan.nextState, { ...meta, lastResult: 'applied' })
      } catch (err) {
        log('warn', `配置已写入，但状态文件写入失败：${err?.message ?? err}`)
      }
      return
    }

    if (JSON.stringify(plan.nextState) !== JSON.stringify(before)) {
      try {
        writeState(stateFile, plan.nextState, { ...meta, lastResult: 'observed' })
      } catch (err) {
        log('warn', `状态文件写入失败：${err?.message ?? err}`)
      }
    }
  }

  function requestScan(reason) {
    if (disposed) return
    if (running) {
      queued = true
      return
    }
    running = true
    scan(reason)
      .catch((err) => {
        // 读写失败只记日志；不写 known，下一轮会重试。
        log('warn', `本轮跳过（${reason}）：${err?.message ?? err}`)
      })
      .finally(() => {
        running = false
        if (queued && !disposed) {
          queued = false
          setTimeout(() => requestScan('queued'), 60)
        }
      })
  }

  ctx.effect(() => {
    const first = setTimeout(() => requestScan('startup'), 800)
    const timer = setInterval(() => requestScan('poll'), pollMs)
    let off = null
    try {
      if (typeof ctx.on === 'function') {
        off = ctx.on('settings/document-updated', (ns) => {
          if (inDescribe) return
          if (ns === NS) requestScan('settings-event')
        })
      }
    } catch {
      /* 老版本没有该事件时靠轮询兜底 */
    }
    return () => {
      disposed = true
      clearTimeout(first)
      clearInterval(timer)
      if (typeof off === 'function') {
        try { off() } catch { /* ignore */ }
      }
    }
  }, 'dsh-effort-autofill: settings scan')
}

/** 供单测引用纯逻辑。 */
export { planAutofill, normalizeState, normalizeFamily, isLikelyChatModel, pickEfforts } from './core.mjs'
