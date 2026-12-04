/**
 * 2026-12-04 契约：图纸 / PDF 浮层的滚轮缩放必须「到处都灵」。
 *
 * 老板实测：点开 CAD 浮层后滚轮放大没反应。
 * 根因是监听只挂在正文容器 .dg-drawingBody 上 —— 滚轮落在标题栏、滚动条、
 * 提示条边缘时事件根本不经过它；而且监听依赖整个 drawingPreview 对象，
 * 状态对象一换就重绑，时机错过就彻底没有监听。
 *
 * 锁三件事：
 *   ① 监听挂在浮层根节点 .dg-drawingLayer，且用 capture 阶段；
 *   ② handler 读 ref 拿最新状态，依赖数组里不再出现 drawingPreview；
 *   ③ 缩放仍走 zoomDrawingTo（布局尺寸放大，矢量不糊），没被改成 transform。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('../', import.meta.url))
const CLIENT = fs.readFileSync(path.join(ROOT, 'client.js'), 'utf8')

/** 取出滚轮 effect 的完整文本，后面对它做断言。 */
function wheelEffect() {
  const start = CLIENT.indexOf('const layer = drawingLayerRef.current')
  assert.ok(start > 0, '找不到滚轮 effect：drawingLayerRef 未被使用')
  const end = CLIENT.indexOf('const showPasteNotice', start)
  assert.ok(end > start, '找不到滚轮 effect 的结束位置')
  return CLIENT.slice(start, end)
}

test('W1 浮层根节点挂了 ref，滚轮才可能绑到它', () => {
  assert.ok(
    /className: 'dg-drawingLayer',\s*\r?\n\s*key: 'drawingLayer',\s*\r?\n\s*ref: drawingLayerRef,/.test(CLIENT),
    '.dg-drawingLayer 上没有 ref: drawingLayerRef',
  )
})

test('W2 滚轮监听挂在浮层根节点且用 capture 阶段', () => {
  const body = wheelEffect()
  assert.match(body, /layer\.addEventListener\('wheel', onWheel, \{ passive: false, capture: true \}\)/)
  assert.match(body, /layer\.removeEventListener\('wheel', onWheel, \{ capture: true \}\)/)
  assert.ok(!/node\.addEventListener\('wheel'/.test(body), '仍然绑在旧的正文容器变量上')
})

test('W3 handler 读 ref 取状态，依赖数组里不再有 drawingPreview', () => {
  const body = wheelEffect()
  assert.match(body, /const preview = drawingPreviewRef\.current/)
  assert.match(body, /preview\.status !== 'ready'/)
  const tail = CLIENT.slice(CLIENT.indexOf('layer.addEventListener(\'wheel\''), CLIENT.indexOf('const showPasteNotice'))
  assert.match(tail, /\}, \[zoomDrawingTo\]\)/, '依赖数组应只剩稳定的 zoomDrawingTo')
  assert.ok(!/\[drawingPreview, zoomDrawingTo\]/.test(CLIENT), '旧依赖数组残留，会导致重绑时机漏掉')
})

test('W4 缩放仍走布局尺寸（zoomDrawingTo），没有退化成 transform 拉大', () => {
  const body = wheelEffect()
  assert.match(body, /zoomDrawingTo\(cur \* factor,/)
  assert.match(CLIENT, /width: drawingPreview\.mode === 'text' \? '100%' : \(drawingZoom \* 100\) \+ '%'/)
})

test('W5 ready 之前不吃滚轮，多页 PDF 在 100% 时让位给翻页', () => {
  const body = wheelEffect()
  assert.match(body, /if \(preview === null \|\| preview\.status !== 'ready'\) return/)
  assert.match(body, /const multiPage = preview\.mode === 'pdf' && \(preview\.urls \|\| \[\]\)\.length > 1/)
  assert.match(body, /if \(multiPage && cur === 1\) return/)
})
