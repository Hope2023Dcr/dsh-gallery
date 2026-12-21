import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { DEFAULTS } from '../host/constants.js'

const CHANGES = fileURLToPath(new URL('../host/changes.js', import.meta.url))
const src = fs.readFileSync(CHANGES, 'utf8')
const block = src.split('const ASSET_EXTS')[1].split('])')[0]
const watched = new Set([...block.matchAll(/'(\.[a-z0-9]+)'/g)].map((m) => m[1]))

test('W1 变动信号白名单覆盖扫描器全部可收扩展名', () => {
  const scan = new Set([
    ...DEFAULTS.extensions,
    ...DEFAULTS.mediaExtensions,
    ...DEFAULTS.fileExtensions,
  ])
  const missing = [...scan].filter((ext) => !watched.has(ext))
  assert.deepEqual(missing, [], '进得了资产台却触发不了自动刷新: ' + missing.join(', '))
})

test('W2 新增的四类资产都能触发 fs.watch 变动信号', () => {
  for (const ext of ['.svg', '.stl', '.obj', '.dae']) {
    assert.ok(watched.has(ext), ext + ' 被 shouldIgnore 丢掉，新资产不会自动刷新')
  }
})

const HTTP = fs.readFileSync(fileURLToPath(new URL('../host/http.js', import.meta.url)), 'utf8')

test('W3 四类根外源走同一个统一指纹、一路 bump', () => {
  assert.match(HTTP, /const outsideBaselineBySid = new Map\(\)/, '根外统一基线按 sessionId 存放')
  assert.match(HTTP, /async function outsideFingerprint\(/, '统一指纹入口')
  assert.match(HTTP, /export function outsideFingerprintOf\(scope\)/, '可独立测试的纯函数')
  assert.match(HTTP, /resolveSessionScope\(cfg, sessionId, opts\.roots\)/, '与扫描器同源、命中同一份缓存')
  assert.match(HTTP, /changeTracker\.bump\('@@delivery@@outside', 'added'\)/, '指纹变化就 bump')
  // 不再有旧的两路基线 / 两路 bump
  assert.ok(!/@@delivery@@(present|reference)/.test(HTTP), '旧的两路信号已收敛')
})

test('W4 统一指纹覆盖四类根外源（present / 引用 / 虚拟根 / 目录卡）', () => {
  const m = HTTP.match(/export function outsideFingerprintOf\(scope\) \{([\s\S]*?)\n\}/)
  assert.ok(m, '存在 outsideFingerprintOf 函数体')
  for (const key of ['presentedDeliveries', 'referencedDeliveries', 'outsideDirsAbs', 'batchFolders']) {
    assert.ok(m[1].includes(key), `${key} 未纳入统一指纹，这类根外产出会漏刷新`)
  }
})

test('W4b 根外统一指纹进入 list 缓存键，避免 4 秒内命中旧快照', () => {
  assert.match(HTTP, /scope === 'session' \? await outsideFingerprint\(sessionId, config\) : ''/)
})
