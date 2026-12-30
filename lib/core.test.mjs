import test from 'node:test'
import assert from 'node:assert/strict'
import {
  planAutofill,
  normalizeState,
  normalizeFamily,
  isLikelyChatModel,
  pickEfforts,
} from './core.mjs'

const deepseek = { off: 'none', low: 'low', high: 'high', max: 'max' }
const five = { off: 'none', low: 'low', medium: 'medium', high: 'high', max: 'max' }

function baseProviders() {
  return {
    relay: {
      api: 'openai-completions',
      reasoning: 'max',
      models: [
        { id: 'auto/deepseek-v4.1-flash', reasoningEfforts: { ...deepseek } },
        { id: 'deepseek-v4.1-flash-1214' },
        { id: 'deepseek-v4.1-flash-eco', reasoningEfforts: { ...deepseek } },
        { id: 'auto/deepseek-v4.1-flash-eco-1214' },
        { id: 'auto/deepseek-v4.1-flash-1214', reasoningEfforts: { ...deepseek } },
        { id: 'auto/glm-5.4', reasoningEfforts: { ...five } },
        { id: 'auto/no-reasoning', reasoningEfforts: false },
      ],
    },
    other: { api: 'anthropic-messages', models: [{ id: 'claude-3-7-sonnet' }] },
  }
}

test('normalizeFamily 去掉 auto/ 与日期快照后缀，不误伤版本号', () => {
  assert.equal(normalizeFamily('auto/deepseek-v4.1-flash'), 'deepseek-v4.1-flash')
  assert.equal(normalizeFamily('deepseek-v4.1-flash-1214'), 'deepseek-v4.1-flash')
  assert.equal(normalizeFamily('auto/deepseek-v4.1-flash-eco-1214'), 'deepseek-v4.1-flash-eco')
  assert.equal(normalizeFamily('auto/doubao-seedance-2-5-260628'), 'doubao-seedance-2-5')
  assert.equal(normalizeFamily('foo-2026-12-14'), 'foo')
  assert.equal(normalizeFamily('gpt-5.6-sol'), 'gpt-5.6-sol')
  assert.equal(normalizeFamily('claude-sonnet-5.5'), 'claude-sonnet-5.5')
  assert.equal(normalizeFamily('glm-5.4'), 'glm-5.4')
})

test('isLikelyChatModel 排除图像/视频/语音/嵌入，保留普通对话模型', () => {
  assert.equal(isLikelyChatModel('auto/deepseek-v4.1-flash-eco-1214'), true)
  assert.equal(isLikelyChatModel('auto/gpt-image-2'), false)
  assert.equal(isLikelyChatModel('auto/nano-banana-3'), false)
  assert.equal(isLikelyChatModel('auto/seedream-5.0'), false)
  assert.equal(isLikelyChatModel('auto/doubao-seedance-2-5-260628'), false)
  assert.equal(isLikelyChatModel('auto/wan3.0-video'), false)
  assert.equal(isLikelyChatModel('text-embedding-3-large'), false)
  assert.equal(isLikelyChatModel('mimo-v2-omni'), true)
})

test('首次扫描：两个新模型从各自同族继承，已有条目一字不动', () => {
  const providers = baseProviders()
  const plan = planAutofill(providers, { version: 1, providers: {} })

  assert.equal(plan.changed, true)
  assert.deepEqual(Object.keys(plan.providersPatch), ['relay'])
  const models = plan.providersPatch.relay.models
  const byId = Object.fromEntries(models.map((m) => [m.id, m]))
  assert.deepEqual(byId['deepseek-v4.1-flash-1214'].reasoningEfforts, deepseek)
  assert.deepEqual(byId['auto/deepseek-v4.1-flash-eco-1214'].reasoningEfforts, deepseek)
  assert.deepEqual(byId['auto/glm-5.4'].reasoningEfforts, five)
  assert.equal(byId['auto/no-reasoning'].reasoningEfforts, false)
  assert.equal(Object.hasOwn(byId['auto/deepseek-v4.1-flash'], 'compat'), false)
  // 入参不可变
  assert.equal(providers.relay.models[1].reasoningEfforts, undefined)
  // anthropic-messages 路由不动
  assert.equal(plan.providersPatch.other, undefined)
  // known 记录该 provider 当前所有模型
  assert.equal(plan.nextState.providers.relay.known.length, 7)
})

test('第二次扫描无变化；新出现的同族模型自动继承', () => {
  const providers = baseProviders()
  const first = planAutofill(providers, { version: 1, providers: {} })
  const second = planAutofill(providers, first.nextState)
  assert.equal(second.changed, false)
  assert.deepEqual(second.notes, [])

  const later = baseProviders()
  later.relay.models.push({ id: 'auto/glm-5.4-1215' })
  const third = planAutofill(later, first.nextState)
  assert.equal(third.changed, true)
  const added = third.providersPatch.relay.models.find((m) => m.id === 'auto/glm-5.4-1215')
  assert.deepEqual(added.reasoningEfforts, five)
})

test('老模型被用户删掉 reasoningEfforts 后不再补回', () => {
  const providers = baseProviders()
  const first = planAutofill(providers, { version: 1, providers: {} })
  const models = first.providersPatch.relay.models
    .filter((m) => m.id !== 'auto/deepseek-v4.1-flash')
    .map((m) => ({ ...m }))
  // 用户主动把 glm-5.4 的档位删了
  const glm = models.find((m) => m.id === 'auto/glm-5.4')
  delete glm.reasoningEfforts
  const nextProviders = { ...providers, relay: { ...providers.relay, models } }
  const second = planAutofill(nextProviders, first.nextState)
  assert.equal(second.changed, false)
  assert.ok(second.nextState.providers.relay.known.includes('auto/glm-5.4'))
  assert.ok(!second.nextState.providers.relay.known.includes('auto/deepseek-v4.1-flash'))
})

test('新出现的非对话模型跳过，但记入 known 避免反复判定', () => {
  const providers = baseProviders()
  const first = planAutofill(providers, { version: 1, providers: {} })
  const later = baseProviders()
  later.relay.models.push({ id: 'auto/seedream-6.0' })
  const second = planAutofill(later, first.nextState)
  assert.equal(second.changed, false)
  const note = second.notes.find((n) => n.id === 'auto/seedream-6.0')
  assert.equal(note.action, 'skip-non-chat')
  assert.ok(second.nextState.providers.relay.known.includes('auto/seedream-6.0'))
})

test('同族找不到时退回 provider 出现最多的档位映射', () => {
  const providers = baseProviders()
  const first = planAutofill(providers, { version: 1, providers: {} })
  const later = baseProviders()
  later.relay.models.push({ id: 'auto/brand-new-model' })
  // 让它成为未知家族：provider 内 5 档出现 1 次、4 档出现 3 次；但新模型本身没有 map，
  // 现有 map 的众数是 deepseek 4 档（3 次） > five（1 次）。
  const second = planAutofill(later, first.nextState)
  const added = second.providersPatch.relay.models.find((m) => m.id === 'auto/brand-new-model')
  assert.deepEqual(added.reasoningEfforts, deepseek)
})

test('provider 默认档位不在继承映射里时补同名直传值', () => {
  const models = [
    { id: 'foo-1214', reasoningEfforts: { off: 'none', low: 'low' } },
    { id: 'foo-1017' },
  ]
  const picked = pickEfforts('p', models[1], models, { reasoning: 'max' })
  assert.deepEqual(picked.efforts, { off: 'none', low: 'low', max: 'max' })
  assert.equal(picked.source, 'family')
})

test('没有任何可继承模板时退标准五档', () => {
  const models = [{ id: 'brand-new' }]
  const picked = pickEfforts('p', models[0], models, { reasoning: 'high' })
  assert.deepEqual(picked.efforts, five)
  assert.equal(picked.source, 'default')
})

test('normalizeState 容错', () => {
  assert.deepEqual(normalizeState(null), { version: 1, providers: {} })
  const s = normalizeState({ version: 1, providers: { relay: { known: ['b', 'a', 'a', 1] }, x: {}, y: { known: [] } } })
  assert.deepEqual(s.providers.relay.known, ['a', 'b'])
  assert.deepEqual(s.providers.y.known, [])
  assert.equal(s.providers.x, undefined)
})
