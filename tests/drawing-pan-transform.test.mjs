/**
 * 图纸浮层「放大后拖动平移」的契约（2026-12-04 晚）。
 *
 * 老板实测：放大和双击复位都好了，但**放大后拖动平移无效**。
 * 上一版平移是改 scrollLeft/scrollTop —— 那条路要求容器真的产生滚动溢出：
 * 溢出算不出来时，抓手变了、图一动不动；指针捕获后的边界事件又会把拖动提前收尾。
 *
 * 现在：① 按下监听挂浮层根节点（原生 capture），move/up 挂 window；
 *      ② 平移直接写舞台的 transform: translate3d，与滚动溢出彻底脱钩；
 *      ③ 平移量按「内容超出视口的一半」双向夹取。
 * 这三条谁被改回去，这里就会红。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const CLIENT = fs.readFileSync(path.join(ROOT, 'client.js'), 'utf8')

function sliceFrom(start, len = 1800) {
  const at = CLIENT.indexOf(start)
  assert.ok(at >= 0, `找不到片段：${start}`)
  return CLIENT.slice(at, at + len)
}

test('P1 按下走原生监听，移动/松开挂 window（不依赖 React 合成事件与指针捕获）', () => {
  assert.ok(CLIENT.includes("layer.addEventListener('pointerdown', onDown, true)"),
    '按下挂在浮层根节点上，capture 阶段先接到 —— 和滚轮同一条路子')
  assert.ok(CLIENT.includes("window.addEventListener('pointermove', move, true)"),
    'move 必须挂 window：拖到浮层外面也要跟手，且不受边界事件影响')
  assert.ok(CLIENT.includes("window.addEventListener('pointerup', up, true)"))
  assert.ok(CLIENT.includes("window.addEventListener('pointercancel', up, true)"))
  const panSection = CLIENT.slice(CLIENT.indexOf('平移的「按下」挂在浮层根节点'), CLIENT.indexOf('const onDrawingDoubleClick'))
  assert.ok(!panSection.includes('setPointerCapture('), '不再用指针捕获：捕获后的边界事件会把拖动提前收尾')
  assert.ok(!/onPointerLeave: drawingPreview\.status/.test(CLIENT),
    'onPointerLeave 不能再用来结束拖动 —— 它是「拖一下就没反应」的直接原因')
  assert.ok(CLIENT.includes('drawingWinRef'), 'window 级监听要能撤掉，否则拖完还在跟着鼠标跑')
})

test('P2 平移写 transform，不依赖滚动溢出；范围按实际尺寸夹取', () => {
  assert.ok(CLIENT.includes('stage.style.transform'), '平移直接写舞台的 transform')
  assert.ok(CLIENT.includes("'translate3d('"), '用 translate3d 平移（只挪位置，不缩放，像素仍清晰）')
  assert.ok(!CLIENT.includes('node.scrollLeft = drag.sx - (event.clientX - drag.x)'),
    '旧的「拖动 = 拖滚动条」实现应彻底移除')
  const limit = sliceFrom('const drawingPanLimit = (node) =>', 700)
  assert.match(limit, /img\.offsetWidth - node\.clientWidth/, '横向可拖范围按内容与视口之差')
  assert.match(limit, /img\.offsetHeight - node\.clientHeight/)
  assert.match(limit, /Math\.max\(0,/, '内容比视口小时不能出现负范围')
  const clamp = sliceFrom('const clampDrawingPan = (pan, max) =>', 400)
  assert.match(clamp, /Math\.min\(max\.x, Math\.max\(-max\.x, pan\.x\)\)/)
  assert.match(clamp, /Math\.min\(max\.y, Math\.max\(-max\.y, pan\.y\)\)/)
  // 拖动过程中不进 state：每个 mousemove 都重渲染整个浮层会很卡
  assert.ok(CLIENT.includes('drawingPanRef.current = next'), '拖动过程里只更新 ref + 直接写 DOM')
  assert.ok(CLIENT.includes('setDrawingPan(drawingPanRef.current)'), '松手时把最终位置交回 state')
})

test('P3 图纸的放大锚点也走平移量，不碰滚动位置', () => {
  const zoomTo = sliceFrom('const zoomDrawingTo = React.useCallback(', 3000)
  assert.ok(zoomTo.includes("drawingPreviewRef.current?.mode === 'svg'"), '图纸单独一条路径')
  assert.ok(zoomTo.includes('clampDrawingPan('), '锚点算出来的平移量同样要夹在范围内')
  assert.ok(zoomTo.includes('drawingAnchorRef.current = null'), '图纸路径不能再留滚动锚点')
  assert.ok(zoomTo.includes('ux: (node.scrollLeft + ax) / cur'),
    'PDF / 文本仍走原来的滚动锚点（滚动它们是对的）')
})

test('P4 100% 不接管拖动；双击复位、抓手光标不变', () => {
  const at = CLIENT.indexOf('平移的「按下」挂在浮层根节点')
  assert.ok(at >= 0, '找不到平移的按下监听')
  const onDown = CLIENT.slice(at, at + 2200)
  assert.ok(onDown.includes('if (drawingZoomRef.current <= 1) return'), '100% 时左键留给双击放大')
  assert.ok(onDown.includes('if (event.button !== 0) return'), '只认左键')
  assert.ok(onDown.includes('if (drawingDocAnnotRef.current) return'), '批注模式让位')
  assert.ok(onDown.includes("drawingPreviewRef.current?.mode !== 'svg'"), 'PDF / 文本不接管')
  assert.ok(CLIENT.includes("cursor: drawingZoom > 1 ? (drawingDragging ? 'grabbing' : 'grab') : 'default'"))
  assert.ok(CLIENT.includes('if (drawingZoomRef.current > 1) { resetDrawingView(); return }'))
  assert.ok(CLIENT.includes('drawingPanRef.current = { x: 0, y: 0 }'),
    '复位 / 换图时平移归零，否则下次放大从偏出去的位置起步')
})

/** 把 zoomDrawingTo 原样取出来跑，验证图纸路径的「光标定住」不变量。 */
function loadSvgZoom() {
  const at = CLIENT.indexOf('const zoomDrawingTo = React.useCallback(')
  const tail = CLIENT.slice(at)
  const block = tail.slice(0, tail.indexOf('}, [])') + '}, [])'.length)
  const zoomRef = { current: 1 }
  const anchorRef = { current: null }
  const baseRef = { current: { w: 300, h: 200 } } // 1 倍时「适应窗口」的尺寸
  const panRef = { current: { x: 0, y: 0 } }
  const body = {
    clientWidth: 600,
    clientHeight: 400,
    scrollLeft: 0,
    scrollTop: 0,
    querySelector: () => null,
  }
  const clamp = (pan, max) => ({
    x: Math.min(max.x, Math.max(-max.x, pan.x)),
    y: Math.min(max.y, Math.max(-max.y, pan.y)),
  })
  const fn = new Function(
    'React', 'DRAWING_MAX_ZOOM', 'drawingZoomRef', 'drawingAnchorRef', 'drawingBodyRef',
    'drawingBaseRef', 'setDrawingZoom', 'clampDrawingPan', 'drawingPanRef', 'setDrawingPan',
    'drawingPreviewRef',
    `${block}; return zoomDrawingTo;`,
  )(
    { useCallback: (f) => f }, 20, zoomRef, anchorRef, { current: body }, baseRef,
    () => {}, clamp, panRef, () => {}, { current: { mode: 'svg', status: 'ready' } },
  )
  const view = { w: body.clientWidth, h: body.clientHeight }
  const base = baseRef.current
  return {
    zoomTo: fn,
    zoom: () => zoomRef.current,
    pan: () => panRef.current,
    /** 内容上 (u,v) 这点现在落在视口的哪个位置（舞台居中 + 平移） */
    screenOf(u, v, zoom) {
      const cw = base.w * zoom
      const ch = base.h * zoom
      const p = panRef.current
      return { x: (view.w - cw) / 2 + p.x + u * cw, y: (view.h - ch) / 2 + p.y + v * ch }
    },
    view,
    base,
  }
}

test('P5 图纸缩放不变量：没被范围夹住时，光标下的那点缩放前后不动', () => {
  const v = loadSvgZoom()
  // 1 倍时内容 300x200 居中在 600x400 里，光标 (400,250) 落在内容的比例位置
  const ax = 400
  const ay = 250
  const u = (ax - (v.view.w - v.base.w) / 2) / v.base.w
  const w = (ay - (v.view.h - v.base.h) / 2) / v.base.h
  for (const target of [8, 12, 6, 3]) {
    v.zoomTo(target, ax, ay)
    assert.equal(v.zoom(), target)
    const cw = v.base.w * target
    const ch = v.base.h * target
    const lim = { x: Math.max(0, (cw - v.view.w) / 2), y: Math.max(0, (ch - v.view.h) / 2) }
    const pan = v.pan()
    const clamped = Math.abs(pan.x) >= lim.x - 1e-9 || Math.abs(pan.y) >= lim.y - 1e-9
    if (clamped) continue // 到边界了：这时优先保证不把图拖出视野，允许锚点偏移
    const p = v.screenOf(u, w, target)
    assert.ok(Math.abs(p.x - ax) < 1e-6, `${target} 倍时光标横向漂了 ${(p.x - ax).toFixed(2)}px`)
    assert.ok(Math.abs(p.y - ay) < 1e-6, `${target} 倍时光标纵向漂了 ${(p.y - ay).toFixed(2)}px`)
  }
  // 缩回 100%：范围归零，平移必须跟着归零，不然图会歪着
  v.zoomTo(1, 300, 200)
  assert.equal(v.zoom(), 1)
  assert.equal(Math.abs(v.pan().x), 0, '横向平移要归零')
  assert.equal(Math.abs(v.pan().y), 0, '纵向平移要归零')
})
