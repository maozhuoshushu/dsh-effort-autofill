/**
 * dsh-effort-autofill —— 纯逻辑部分（不碰宿主，可独立单测）。
 *
 * 背景（2026-12-19）：
 *   中转站 /v1/models 只给 {id, object, owned_by}，不给推理档位。
 *   DSH「获取可用模型」或模型同步把新模型写进 llm-pi-ai 时只带 id/name；
 *   而该路由在 provider 级写了 reasoning: max，llm-pi-ai 发现该模型
 *   没有 reasoningEfforts 就会让选择器没有档位、发送时直接抛
 *   UNSUPPORTED_REASONING_EFFORT。
 *
 * 策略：
 *   1. 新模型（或插件首次启动时缺档位的模型）先从同 provider 的「同族模型」
 *      继承 reasoningEfforts：去掉 auto/ 前缀和 -1214 / -1017 这类日期快照后缀
 *      后同名，即为同族。deepseek 系只需要 off/low/high/max，不会被硬塞 medium。
 *   2. 同族没有可继承的模板时，退回该 provider 现有档位映射里出现最多的那套；
 *      新 provider 再退回标准五档（off: none + low/medium/high/max）。
 *   3. 只处理 openai-completions 路由上的对话模型；图像 / 视频 / 语音 / 嵌入类
 *      模型不补，避免给根本不吃 reasoning_effort 的模型造出假档位。
 *   4. 记录见过的模型 id。用户事后主动删掉某个老模型的 reasoningEfforts 时，
 *      该 id 已在 known 里，不会再被补回来；只有新出现的 id 才会自动补。
 */

export const DEFAULT_EFFORTS = Object.freeze({
  off: 'none',
  low: 'low',
  medium: 'medium',
  high: 'high',
  max: 'max',
})

export const LEVEL_ORDER = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']

const DATE_SUFFIX_RE = /[-_](?:(?:19|20)\d{2}|\d{2})?(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])$/
const ISO_DATE_SUFFIX_RE = /[-_](?:19|20)\d{2}[-_](?:0[1-9]|1[0-2])[-_](?:0[1-9]|[12]\d|3[01])$/

// 图像、视频、语音、嵌入、审核类：不给它们补思考档位。
// 用分隔符包住，避免把 mimo-v2-omni 这类型号里的普通字母组合误伤。
const NON_CHAT_RE = /(^|[\/_.:-])(image|images|imagen|dall-e|flux|sdxl|stable-diffusion|seedream|seedance|nano-banana|midjourney|happywan|wan|wanx|kling|veo|sora|video|videos|tts|asr|whisper|embedding|embeddings|embed|rerank|moderation|audio|speech)([\/_.:-]|$)/i

/** 是否是可继承的 reasoningEfforts 映射（false / 空对象 / 数组都不算）。 */
export function isEffortMap(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length > 0
}

/** 规范化档位键顺序，便于稳定比较与输出。 */
export function sortEfforts(efforts) {
  const out = {}
  for (const level of LEVEL_ORDER) {
    if (Object.prototype.hasOwnProperty.call(efforts, level)) out[level] = efforts[level]
  }
  for (const level of Object.keys(efforts).sort()) {
    if (!Object.prototype.hasOwnProperty.call(out, level)) out[level] = efforts[level]
  }
  return out
}

export function stableStringify(value) {
  if (Array.isArray(value)) return '[' + value.map(stableStringify).join(',') + ']'
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value).sort().map((k) => JSON.stringify(k) + ':' + stableStringify(value[k])).join(',') + '}'
  }
  return JSON.stringify(value)
}

/**
 * 同族键：去掉中转站的 auto/ 命名空间和日期快照后缀。
 *   auto/deepseek-v4.1-flash          -> deepseek-v4.1-flash
 *   deepseek-v4.1-flash-1214           -> deepseek-v4.1-flash
 *   auto/deepseek-v4.1-flash-eco-1214  -> deepseek-v4.1-flash-eco
 */
export function normalizeFamily(id) {
  let s = String(id ?? '').trim().toLowerCase()
  s = s.replace(/^auto\//, '')
  s = s.replace(ISO_DATE_SUFFIX_RE, '')
  s = s.replace(DATE_SUFFIX_RE, '')
  return s
}

/** 是否像会吃 reasoning_effort 的对话模型。 */
export function isLikelyChatModel(id) {
  const s = String(id ?? '').trim()
  if (!s) return false
  return !NON_CHAT_RE.test(s)
}

/**
 * 在若干模型里选出现次数最多的档位映射。
 * 次数相同按稳定 JSON 字典序取第一个，结果可复现。
 */
export function modeEfforts(models) {
  const counts = new Map()
  for (const model of models) {
    if (!isEffortMap(model?.reasoningEfforts)) continue
    const sorted = sortEfforts(model.reasoningEfforts)
    const key = stableStringify(sorted)
    const entry = counts.get(key)
    if (entry) entry.count += 1
    else counts.set(key, { count: 1, efforts: sorted })
  }
  if (counts.size === 0) return undefined
  return [...counts.entries()]
    .sort((a, b) => (b[1].count - a[1].count) || a[0].localeCompare(b[0]))[0][1].efforts
}

/**
 * 为一个缺档位的新模型选 reasoningEfforts。
 * @param {string} providerName
 * @param {{id: string}} target
 * @param {Array<object>} models 同 provider 的全部模型（含 target）
 * @param {{reasoning?: string}} provider 路由配置
 * @returns {Record<string, string|null>|undefined}
 */
export function pickEfforts(providerName, target, models, provider) {
  const family = normalizeFamily(target?.id)
  const allWithMap = (Array.isArray(models) ? models : []).filter(
    (m) => m && m.id !== target?.id && isEffortMap(m.reasoningEfforts),
  )
  let pool = allWithMap.filter((m) => normalizeFamily(m.id) === family)
  let source = pool.length > 0 ? 'family' : 'provider'
  if (pool.length === 0) pool = allWithMap

  const defaultLevel = typeof provider?.reasoning === 'string' ? provider.reasoning : undefined
  if (defaultLevel) {
    const withDefault = pool.filter((m) => Object.prototype.hasOwnProperty.call(m.reasoningEfforts, defaultLevel))
    if (withDefault.length > 0) pool = withDefault
  }

  let chosen = modeEfforts(pool)
  if (!chosen) {
    chosen = { ...DEFAULT_EFFORTS }
    source = 'default'
  } else {
    chosen = { ...chosen }
  }
  // provider 默认档若不在继承来的映射里，补一行同名直传值，避免再次出现
  // “does not support reasoning effort max”。正常中转站映射都已含 max，不会走到这。
  if (defaultLevel && defaultLevel !== 'off' && !Object.prototype.hasOwnProperty.call(chosen, defaultLevel)) {
    chosen[defaultLevel] = defaultLevel
  }
  return { efforts: sortEfforts(chosen), source, providerName }
}

export function normalizeState(raw) {
  const state = { version: 1, providers: {} }
  if (!raw || typeof raw !== 'object' || !raw.providers || typeof raw.providers !== 'object') return state
  for (const [name, entry] of Object.entries(raw.providers)) {
    if (!entry || !Array.isArray(entry.known)) continue
    state.providers[name] = {
      known: [...new Set(entry.known.filter((id) => typeof id === 'string' && id))].sort(),
    }
  }
  return state
}

/**
 * 根据当前 providers 与上次见过的 known 清单，算出需要补的 providers 补丁。
 * 不修改入参。
 *
 * @param {Record<string, any>} providers llm-pi-ai 的 providers 配置（effective）
 * @param {object} rawState normalizeState 前/后的状态
 * @param {{apis?: string[]}} [options]
 * @returns {{providersPatch: Record<string, {models: Array<object>}>, nextState: object, changed: boolean, notes: Array<object>}}
 */
export function planAutofill(providers, rawState, options = {}) {
  const apis = Array.isArray(options.apis) && options.apis.length > 0 ? options.apis : ['openai-completions']
  const state = normalizeState(rawState)
  const nextState = { version: 1, providers: { ...state.providers } }
  const providersPatch = {}
  const notes = []

  for (const [providerName, provider] of Object.entries(providers && typeof providers === 'object' ? providers : {})) {
    if (!provider || typeof provider !== 'object') continue
    const models = Array.isArray(provider.models) ? provider.models : []
    if (models.length === 0) continue // 可能还在加载/被清空，不据此改状态
    if (!apis.includes(provider.api)) continue

    const previous = state.providers[providerName]
    const firstScan = previous === undefined
    const knownBefore = new Set(previous?.known ?? [])
    const nextKnown = new Set()
    const nextModels = models.map((m) => (m && typeof m === 'object' ? { ...m } : m))
    let modified = false

    for (let i = 0; i < nextModels.length; i += 1) {
      const model = nextModels[i]
      if (!model || typeof model !== 'object' || typeof model.id !== 'string' || !model.id) continue
      nextKnown.add(model.id)
      if (model.reasoningEfforts !== undefined) continue // 已有显式声明（含 false）：尊重，不动
      const isNew = !knownBefore.has(model.id)
      if (!firstScan && !isNew) continue // 老模型缺字段：用户主动删的，不补回
      if (!isLikelyChatModel(model.id)) {
        notes.push({ provider: providerName, id: model.id, action: 'skip-non-chat' })
        continue
      }
      const picked = pickEfforts(providerName, model, models, provider)
      if (!picked) continue
      nextModels[i] = { ...model, reasoningEfforts: picked.efforts }
      modified = true
      notes.push({
        provider: providerName,
        id: model.id,
        action: 'fill',
        source: picked.source,
        efforts: picked.efforts,
      })
    }

    nextState.providers[providerName] = { known: [...nextKnown].sort() }
    if (modified) providersPatch[providerName] = { models: nextModels }
  }

  return {
    providersPatch,
    nextState,
    changed: Object.keys(providersPatch).length > 0,
    notes,
  }
}
