/**
 * v0.14.4 本地热修回归（离线静态 + 纯函数断言）
 *   node --test tests/annot-zoom.test.mjs
 *
 * 钉死一件事：批注 SVG 与 <img> 共用同一布局盒、同一组 zoom/pan，
 * 所以 1:1 圈得准、放大拖图不脱框；批注列表与编辑弹窗留在无变换的外层，不被拖走。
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
function loadSvgStyle() {
  const marker = 'function annotationSvgStyle(imgBox, pan, zoom, transition) {'
  const start = src.indexOf(marker)
  assert.ok(start >= 0, '找不到 annotationSvgStyle')
  const end = src.indexOf('\n}', start)
  assert.ok(end > start, '函数边界异常')
  return new Function(`${src.slice(start, end + 2)}\nreturn annotationSvgStyle`)()
}

test('A1 图片与批注 SVG 共用同一组变换', () => {
  const annotationSvgStyle = loadSvgStyle()
  const imgBox = { left: 12, top: 27, width: 360, height: 640 }
  const pan = { x: 41, y: -18 }
  const zoom = 2.5
  const style = annotationSvgStyle(imgBox, pan, zoom, 'none')

  // SVG 的布局盒 = 图片真实显示盒，而不是整个预览容器
  assert.equal(style.left, '12px')
  assert.equal(style.top, '27px')
  assert.equal(style.width, '360px')
  assert.equal(style.height, '640px')
  // 与 <img> 行内 transform 逐字一致；原点也必须同为自身中心
  assert.equal(style.transform, `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`)
  assert.equal(style.transformOrigin, '50% 50%')
  assert.equal(style.transition, 'none')
})

test('A2 坐标换算仍以 SVG 实际渲染盒为基准', () => {
  // 归一化用 getBoundingClientRect：变换后盒子的比例 == 原图比例，
  // 放大/平移后新圈的框仍落在同一个原图位置。
  assert.match(src, /const toNorm = \(event\) => \{/)
  assert.match(src, /const rect = el\.getBoundingClientRect\(\)/)
  assert.match(src, /\(event\.clientX - rect\.left\) \/ rect\.width/)
  assert.match(src, /\(event\.clientY - rect\.top\) \/ rect\.height/)
  assert.match(src, /x: clamp01\(/)
  // 绘制继续用百分比，线宽不随缩放变粗
  assert.match(src, /x: \(a\.x \* 100\) \+ '%'/)
  assert.match(src, /vectorEffect: 'non-scaling-stroke'/)
})

test('A3 外层不缩放，列表与弹窗不被拖走', () => {
  assert.match(src, /className: 'dg-annotWrap', key: 'annot',\s*style: \{ position: 'absolute', inset: 0, zIndex: 3 \}/)
  const at = src.indexOf("className: 'dg-annotWrap'")
  const wrap = src.slice(at, at + 200)
  assert.ok(!wrap.includes('transform'), 'annotWrap 带了 transform，弹窗会被放大')
  assert.match(src, /\.\.\.annotationSvgStyle\(imgBox, pan, zoom, transformTransition\)/)
  // 过渡与 img 同源：按钮缩放的 120ms 里框不会先跳一下
  assert.match(src, /transformTransition: dragRef\.current === null \? 'transform 120ms ease-out' : 'none'/)
})

test('A4 图片布局盒会被量出，量不出时拒绝画框', () => {
  assert.match(src, /const imgRef = React\.useRef\(null\)/)
  assert.match(src, /const \[imgBox, setImgBox\] = React\.useState\(null\)/)
  for (const token of ['img.offsetWidth', 'img.offsetHeight', 'img.offsetLeft', 'img.offsetTop']) {
    assert.ok(src.includes(token), '缺少测量：' + token)
  }
  assert.match(src, /new ResizeObserver\(\(\) => measureImgBox\(\)\)/)
  assert.match(src, /ref: imgRef,[\s\S]{0,60}onLoad: measureImgBox/)
  // 2026-11-17：加了「对比模式不画批注层」（cmpTarget !== null）这道条件。
  // 「量不出布局盒就不画框」仍是第一道门，语义没退化，断言跟着放宽到允许第二个条件。
  assert.match(src, /imgBox === null(\s*\|\|\s*cmpTarget !== null)? \? null : h\(AnnotationLayer/)
  assert.match(src, /setImgBox\(null\)/)
  // 旧容器坐标参数已清掉，避免再被误用
  assert.ok(!src.includes('stageRef'))
})

test('A5 CRLF 与发布包一致', () => {
  const crlf = (raw.toString('latin1').match(/\r\n/g) || []).length
  const lf = (raw.toString('latin1').match(/\n/g) || []).length
  assert.equal(crlf, lf, 'mixed line endings')
  assert.ok(crlf > 7000)
})
