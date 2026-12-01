/**
 * v0.14.4 本地热修回归（离线静态 + 纯函数断言）
 *   node --test tests/annot-middle-pan.test.mjs
 *
 * 钉死一件事：标注态下「按住鼠标中键拖动」平移图片，已画框跟着图走。
 *  - 标注层对中键放行（不 stopPropagation、不画框），交给查看器原生中键拖拽；
 *  - 左键仍是画框；平移进行中标注层不插手；光标与已画框跟随都正确。
 * 同时守住边界：画框/移动按钮切换已撤回，右键预设未夹带。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const raw = fs.readFileSync(path.join(ROOT, 'client.js'))
const src = raw.toString('utf8')

/** 从单文件客户端里抽出纯函数真身来跑，保证测的是要上线的代码，不是复制品。 */
function loadFn(marker) {
  const start = src.indexOf(marker)
  assert.ok(start >= 0, '找不到函数：' + marker)
  const end = src.indexOf('\n}', start)
  assert.ok(end > start, '函数边界异常：' + marker)
  return new Function(`${src.slice(start, end + 2)}\nreturn ${marker.match(/function (\w+)/)[1]}`)()
}

test('M1 中键放行给查看器平移，左键留给画框', () => {
  const routing = loadFn('function annotationPointerRouting(active, button) {')
  // 标注激活：中键(1) = pan 放行；左键(0) = draw 画框；右键(2) 归 draw 分支后被 button!==0 吞掉
  assert.equal(routing(true, 1), 'pan')
  assert.equal(routing(true, 0), 'draw')
  assert.equal(routing(true, 2), 'draw')
  // 未激活：一律放行（图片 pointerEvents:none，事件本就落到查看器）
  assert.equal(routing(false, 0), 'pass')
  assert.equal(routing(false, 1), 'pass')
})

test('M2 标注层 onPointerDown 对中键不拦冒泡、不画框', () => {
  assert.match(src, /if \(annotationPointerRouting\(active, event\.button\) !== 'draw'\) return/)
  // 拦冒泡必须发生在路由判定之后：中键在判定处已 return，到不了 stopPropagation
  const at = src.indexOf('const onPointerDown = (event) => {', src.indexOf('function AnnotationLayer'))
  const body = src.slice(at, at + 700)
  const routingIdx = body.indexOf("!== 'draw') return")
  const stopIdx = body.indexOf('event.stopPropagation()')
  assert.ok(routingIdx >= 0 && stopIdx > routingIdx, '路由判定必须早于 stopPropagation')
  // 已画框/图共用同一组 pan/zoom 传入，平移自然跟随
  assert.match(src, /active: annotActive,\s*dragging,\s*frameMs: null,/)
})

test('M3 平移进行中标注层不插手（移动与收尾都早退）', () => {
  const at = src.indexOf('function AnnotationLayer')
  const layer = src.slice(at, src.indexOf('\n    function SettingsPanel', at))
  // onPointerMove 与 finishDraft 各有一处 dragging 早退
  const earlyReturns = (layer.match(/if \(dragging\) return/g) || []).length
  assert.ok(earlyReturns >= 2, `dragging 早退不足 2 处（实际 ${earlyReturns}）`)
})

test('M4 中键拖动时光标为抓握，1:1 不误导', () => {
  const cursor = loadFn('function annotationSvgCursor(active, dragging, zoom) {')
  assert.equal(cursor(true, true, 2.5), 'grabbing')   // 放大平移中
  assert.equal(cursor(true, false, 2.5), 'crosshair') // 标注待画框
  assert.equal(cursor(true, true, 1), 'crosshair')    // 1:1 拖不动，不显示抓握
  assert.equal(cursor(false, true, 2.5), 'default')   // 非标注态
  assert.match(src, /cursor: annotationSvgCursor\(active, dragging, zoom\)/)
})

test('M5 查看器原生中键拖拽与自动滚动拦截仍在', () => {
  // 放大后中键(1)与左键(0)都可拖，且中键不触发浏览器自动滚动
  assert.match(src, /if \(event\.button !== 0 && event\.button !== 1\) return/)
  assert.match(src, /if \(event\.button === 1\) event\.preventDefault\(\)/)
  assert.match(src, /onAuxClick: isText \? undefined : \(event\) => \{ if \(event\.button === 1\) event\.preventDefault\(\) \}/)
  // 1:1 无需平移：zoom<=1 时拖拽逻辑直接早退（中键平移「放大后生效」）
  assert.match(src, /const onPointerDown = \(event\) => \{\s*if \(zoom <= 1\) return/)
})

test('M6 已画框沿用批注跟随变换，平移不脱框', () => {
  const style = loadFn('function annotationSvgStyle(imgBox, pan, zoom, transition) {')
  const imgBox = { left: 12, top: 27, width: 360, height: 640 }
  const pan = { x: 41, y: -18 }
  const s = style(imgBox, pan, 2.5, 'none')
  assert.equal(s.transform, 'translate(41px, -18px) scale(2.5)')
  assert.equal(s.left, '12px')
  assert.equal(s.width, '360px')
  assert.match(src, /\.\.\.annotationSvgStyle\(imgBox, pan, zoom, transformTransition\)/)
})

test('M7 边界：移动切换按钮已撤回、右键预设未夹带、中键提示在中英文案', () => {
  assert.ok(!src.includes('annotTool'), '仍残留画框/移动按钮切换')
  assert.ok(!src.includes('annotationPointerEvents'), '仍残留移动切换纯函数')
  assert.ok(!src.includes('QUICK_MARK_ACTIONS'), '夹带了暂停的右键预设')
  assert.ok(!src.includes('onQuickMark'), '夹带了暂停的右键预设回调')
  assert.match(src, /annotPanHint: '按住鼠标中键拖动可平移图片/)
  assert.match(src, /annotPanHint: 'Hold the middle mouse button to pan/)
  assert.match(src, /title: annotActive \? `\$\{t\('annotExit'\)\} · \$\{t\('annotPanHint'\)\}`/)
})

test('M8 CRLF 与发布包一致', () => {
  const crlf = (raw.toString('latin1').match(/\r\n/g) || []).length
  const lf = (raw.toString('latin1').match(/\n/g) || []).length
  assert.equal(crlf, lf, 'mixed line endings')
  assert.ok(crlf > 7000)
})
