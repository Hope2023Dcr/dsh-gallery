/**
 * v0.16.0 选段播放契约（老板 2026-11-13 11:56 反馈：播放没跟裁剪区间）。
 *
 * 现象：选段是 2:16–3:21，播放器却停在 0:29 —— 原来只有点「预览选区」
 * 才 seek 到入点，而且还是「到出点循环回入点」，不点就一直按整段自动播。
 *
 * 这里把 client.js 里的**真函数** trimPlaybackDecision 切出来跑（不是复制品），
 * 钉死四条决策；再加源码级契约，防止「只有点预览才 seek」回归。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const client = fs.readFileSync(path.join(ROOT, 'client.js'), 'utf8')

/** 按大括号配平切出函数源码（client.js 里的函数带缩进，不能只找行首 }）。 */
function sliceFn(src, name) {
  const start = src.indexOf(`function ${name}(`)
  assert.ok(start >= 0, `找不到函数：${name}`)
  let i = src.indexOf('{', start)
  assert.ok(i > start, `函数体异常：${name}`)
  let depth = 0
  for (; i < src.length; i += 1) {
    const ch = src[i]
    if (ch === '{') depth += 1
    else if (ch === '}') {
      depth -= 1
      if (depth === 0) { i += 1; break }
    }
  }
  return src.slice(start, i)
}

const decision = new Function(`${sliceFn(client, 'trimPlaybackDecision')}\nreturn trimPlaybackDecision`)()

// ---- 纯函数决策 ----
test('到出点：停住（不是循环回入点）', () => {
  const d = decision(3.35, 2.27, 3.35)
  assert.equal(d.action, 'stop')
  assert.equal(d.seekTo, 3.35)
})

test('略超出点：钳回出点再停', () => {
  const d = decision(3.42, 2.27, 3.35)
  assert.equal(d.action, 'stop')
  assert.equal(d.seekTo, 3.35, '超出部分必须钳回出点，不能把出点拖长')
})

test('选区内正常播放：不干预', () => {
  assert.equal(decision(2.8, 2.27, 3.35).action, 'none')
  assert.equal(decision(2.27, 2.27, 3.35).action, 'none', '刚从入点起播不能被拉回')
})

test('播放头在入点之前且正在播：拉回入点', () => {
  const d = decision(0.48, 2.27, 3.35, { paused: false })
  assert.equal(d.action, 'seekIn')
  assert.equal(d.seekTo, 2.27)
})

test('播放头在入点之前但已暂停：不干预（允许拖原生进度条看别处）', () => {
  assert.equal(decision(0.48, 2.27, 3.35, { paused: true }).action, 'none')
})

test('拖动端点期间（scrubbing）：不钳制，播放头才能跟手', () => {
  assert.equal(decision(0.1, 2.27, 3.35, { scrubbing: true }).action, 'none')
  assert.equal(decision(3.9, 2.27, 3.35, { scrubbing: true }).action, 'none')
})

test('区间未初始化 / 过短 / NaN：不干预原生播放', () => {
  assert.equal(decision(0.5, 0, 0).action, 'none')
  assert.equal(decision(1, 1, 1.02).action, 'none')
  assert.equal(decision(Number.NaN, 2.27, 3.35).action, 'none')
})

// ---- 源码级契约（防「只有点预览才 seek」回归）----
test('进入选段即跳到入点起播，不依赖额外点按钮', () => {
  assert.match(client, /if \(!trimActive \|\| duration <= 0\) return/, '缺少进入选段的起播 effect')
  assert.match(client, /seekMedia\(initIn\)/, '进入选段未把播放头移到入点')
  assert.match(client, /setPreviewing\(true\)/, '进入选段未起播')
  assert.doesNotMatch(
    client,
    /if \(!previewing \|\| v === null \|\| duration <= 0\)/,
    '旧的「只有 previewing 才 seek」分支仍存在',
  )
  assert.doesNotMatch(
    client,
    /v\.addEventListener\('timeupdate', onTime\)/,
    '旧的循环预览监听仍存在（老板要的是到出点结束）',
  )
})

test('音视频两个元素都接了播放事件，且拖动时播放头跟随', () => {
  assert.equal((client.match(/onTimeUpdate: onMediaTimeUpdate/g) ?? []).length, 2)
  assert.equal((client.match(/onPlay: onMediaPlay/g) ?? []).length, 2)
  assert.match(client, /scrubbingRef\.current = true/, '拖动期间未关闭区间钳制')
  assert.match(client, /setInPoint\(n\); seekMedia\(n\); setPlayhead\(n\)/, '拖入点时播放头未跟随')
  assert.match(client, /setOutPoint\(n\); seekMedia\(n\); setPlayhead\(n\)/, '拖出点时播放头未跟随')
  assert.match(client, /seekMedia\(n\); setPlayhead\(n\)/, '点轨道设点时播放头未跟随')
})

test('轨道有可见播放头，文案不再说「循环播放」', () => {
  assert.match(client, /className: 'dg-trimPlayhead'/, '轨道缺少播放头')
  assert.match(client, /\.dg-trimPlayhead\s*\{/, '播放头缺少 CSS')
  assert.doesNotMatch(client, /点预览在该区间内循环播放/, '中文仍说循环播放')
  assert.doesNotMatch(client, /preview loops within the selection/, '英文仍说循环播放')
  assert.match(client, /trimPreview: '从入点播放'/, '按钮文案未改为从入点播放')
})
