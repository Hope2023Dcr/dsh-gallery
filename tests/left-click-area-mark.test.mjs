/**
 * 2026-11-15 老板拍板的新交互回归：
 *   · 左键按住拖动 = 矩形框选批注（老行为，保留）
 *   · 左键单击逐点 = 不规则区域标记，闭合后直接进反馈篮（不生成遮罩文件）
 *   · 右键单击逐点 = 实心多边形填充选区，闭合后导出遮罩（老行为，保留）
 *
 * 测试分两层：① 从 client.js 抽出真实函数体跑点击序列（不是复制品）；
 * ② 静态断言钉死接线与文案，避免「改一行注释就把功能改没了」。
 * 零自动发送红线、CRLF 行尾一并守住。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const raw = fs.readFileSync(path.join(ROOT, 'client.js'))
const client = raw.toString('utf8')
const LIMITS = { min: 4, max: 20, closeRadius: 0.02, minArea: 0.0001 }
/** 查看器里也有同名的 onPointerDown/onPointerMove，抽函数必须从批注层之后找。 */
const LAYER = client.indexOf('function AnnotationLayer(')

/** 抽出函数声明（function foo(...) { ... \n}）真身。 */
function loadFn(marker, deps = {}) {
  const start = client.indexOf(marker)
  assert.ok(start >= 0, '找不到函数：' + marker)
  const end = client.indexOf('\n}', start)
  assert.ok(end > start, '函数边界异常：' + marker)
  const name = marker.match(/function (\w+)/)[1]
  const keys = Object.keys(deps)
  return new Function(...keys, `${client.slice(start, end + 2)}\nreturn ${name}`)(...keys.map((k) => deps[k]))
}

/** 抽出组件内的箭头函数（const foo = (...) => { ... \n  }）真身。 */
function loadArrow(marker, deps = {}) {
  const start = client.indexOf(marker, LAYER)
  assert.ok(start >= 0, '找不到箭头函数：' + marker)
  const end = client.indexOf('\n  }', start)
  assert.ok(end > start, '箭头函数边界异常：' + marker)
  const name = marker.match(/const (\w+)/)[1]
  const keys = Object.keys(deps)
  return new Function(...keys, `${client.slice(start, end + 4)}\nreturn ${name}`)(...keys.map((k) => deps[k]))
}

const clamp01 = loadFn('function clamp01(v) {')
const normalizeAnnotation = loadFn('function normalizeAnnotation(a) {', {
  clamp01,
  ANNOTATION_SHAPES: ['rect', 'arrow', 'text'],
  ANNOTATION_LIMITS: { maxNoteLength: 500 },
})

test('L1 不规则区域批注要保住顶点，坏顶点一律不许留下', () => {
  const pts = [[0.2, 0.2], [0.6, 0.2], [0.6, 0.6], [0.2, 0.6]]
  const a = normalizeAnnotation({
    shape: 'polygon', x: 0.2, y: 0.2, w: 0.4, h: 0.4,
    polygon: pts, fillColor: 'red', note: '这里换个颜色',
  })
  assert.equal(a.shape, 'polygon')
  assert.deepEqual(a.polygon, pts)
  assert.equal(a.fillColor, 'red')
  assert.equal(a.note, '这里换个颜色')
  // 老矩形批注一点不变
  const r = normalizeAnnotation({ shape: 'rect', x: 0.1, y: 0.1, w: 0.2, h: 0.2 })
  assert.equal(r.shape, 'rect')
  assert.equal('polygon' in r, false)
  for (const bad of [
    [[0.1, 0.1], [0.2, 0.2], [0.3, 0.3]],                       // 少于 4 点
    Array.from({ length: 21 }, () => [0.5, 0.5]),                 // 超过 20 点
    [[0, 0], [1, 0], [1, 1], [NaN, 0.5]],                        // 非有限数
    [[0, 0], [1, 0], [1, 1], [0, 0, 0]],                         // 顶点不是二元组
  ]) {
    const got = normalizeAnnotation({ shape: 'polygon', x: 0, y: 0, w: 1, h: 1, polygon: bad })
    assert.equal('polygon' in got, false, '非法顶点不得存进批注')
  }
  // 越界顶点 clamp 到 0–1
  const clipped = normalizeAnnotation({
    shape: 'polygon', x: 0, y: 0, w: 1, h: 1,
    polygon: [[2, -1], [0.5, 0.5], [0.8, 0.8], [0.2, 0.2]],
  })
  assert.deepEqual(clipped.polygon[0], [1, 0])
})

test('L2 左键单击逐点：4 点后点回起点 = 只闭合一次，进反馈篮（note）', () => {
  const st = { poly: [], polyMode: 'mask', polyNote: '', calls: [] }
  const step = (p, mode) => {
    const fn = loadArrow('const addPolygonPoint = (p, mode) => {', {
      polyMode: st.polyMode, poly: st.poly, POLYGON_LIMITS: LIMITS,
      setPolyMode: (m) => { st.polyMode = m },
      setPolyNote: (v) => { st.polyNote = v },
      setPolyHover: () => {}, setPolyKind: () => {},
      setPolyDrag: () => {},
      setPoly: (v) => { st.poly = typeof v === 'function' ? v(st.poly) : v },
      commitPolygon: (points, m) => st.calls.push({ points, mode: m }),
    })
    fn(p, mode)
  }
  const square = [
    { x: 0.2, y: 0.2 }, { x: 0.6, y: 0.2 },
    { x: 0.6, y: 0.6 }, { x: 0.2, y: 0.6 },
  ]
  square.forEach((p) => step(p, 'note'))
  assert.equal(st.polyMode, 'note', '左键单击必须切到区域标记模式')
  assert.equal(st.poly.length, 4)
  assert.equal(st.calls.length, 0, '没点回起点之前不许自动闭合')
  step(square[0], 'note')
  assert.equal(st.calls.length, 1)
  assert.equal(st.calls[0].mode, 'note', '闭合必须走反馈篮，不是遮罩导出')
  assert.equal(st.calls[0].points.length, 4)
  // 草稿清空由真实 commitPolygon 里的 resetPoly 负责（L7 静态钉住），这里 stub 不清空
})

test('L3 左右两套选区互斥：切到右键就清空左键的点，满 20 点自动闭合', () => {
  const st = { poly: [], polyMode: 'mask', polyNote: '', calls: [] }
  const step = (p, mode) => {
    const fn = loadArrow('const addPolygonPoint = (p, mode) => {', {
      polyMode: st.polyMode, poly: st.poly, POLYGON_LIMITS: LIMITS,
      setPolyMode: (m) => { st.polyMode = m },
      setPolyNote: (v) => { st.polyNote = v },
      setPolyHover: () => {}, setPolyKind: () => {}, setPolyDrag: () => {},
      setPoly: (v) => { st.poly = typeof v === 'function' ? v(st.poly) : v },
      commitPolygon: (points, m) => st.calls.push({ points, mode: m }),
    })
    fn(p, mode)
  }
  step({ x: 0.1, y: 0.1 }, 'note')
  step({ x: 0.2, y: 0.1 }, 'note')
  assert.equal(st.poly.length, 2)
  step({ x: 0.9, y: 0.9 }, 'mask')
  assert.equal(st.polyMode, 'mask')
  assert.equal(st.poly.length, 1, '切模式必须丢弃上一套没闭合的点')
  // 再切回 note，点满 20 个自动闭合
  let st2 = { poly: [], polyMode: 'mask', polyNote: '', calls: [] }
  const step2 = (p) => {
    const fn = loadArrow('const addPolygonPoint = (p, mode) => {', {
      polyMode: st2.polyMode, poly: st2.poly, POLYGON_LIMITS: LIMITS,
      setPolyMode: (m) => { st2.polyMode = m },
      setPolyNote: (v) => { st2.polyNote = v },
      setPolyHover: () => {}, setPolyKind: () => {}, setPolyDrag: () => {},
      setPoly: (v) => { st2.poly = typeof v === 'function' ? v(st2.poly) : v },
      commitPolygon: (points, m) => st2.calls.push({ points, mode: m }),
    })
    fn(p, 'note')
  }
  for (let i = 0; i < 20; i += 1) step2({ x: 0.1 + i * 0.01, y: 0.3 + (i % 3) * 0.02 })
  assert.equal(st2.calls.length, 1)
  assert.equal(st2.calls[0].points.length, 20)
})

test('L4 松手判定：没拖＝加一个区域顶点；拖过＝矩形框选（老行为）', () => {
  const event = { preventDefault() {}, stopPropagation() {} }
  const mk = (gesture) => {
    const seen = { added: [], edited: [], draft: [] }
    const fn = loadArrow('const finishDraft = (event) => {', {
      dragging: false,
      dragStartRef: { current: gesture },
      smearRef: { current: null },
      toNorm: () => ({ x: 0.6, y: 0.6 }),
      setDraft: (v) => seen.draft.push(v),
      addPolygonPoint: (p, mode) => seen.added.push({ p, mode }),
      rectFrom: (p0, p1) => ({
        x: Math.min(p0.x, p1.x), y: Math.min(p0.y, p1.y),
        w: Math.abs(p1.x - p0.x), h: Math.abs(p1.y - p0.y),
      }),
      isValidBox: (b) => b.w >= 0.01 && b.h >= 0.01,
      beginEdit: (b) => seen.edited.push(b),
    })
    fn(event)
    return seen
  }
  const click = mk({ start: { x: 0.2, y: 0.2 }, moved: false })
  assert.equal(click.added.length, 1)
  assert.equal(click.added[0].mode, 'note')
  assert.equal(click.edited.length, 0, '单击绝不能弹矩形说明框')
  const drag = mk({ start: { x: 0.2, y: 0.2 }, moved: true })
  assert.equal(drag.added.length, 0)
  assert.equal(drag.edited.length, 1)
  assert.ok(Math.abs(drag.edited[0].x - 0.2) < 1e-9)
  assert.ok(Math.abs(drag.edited[0].y - 0.2) < 1e-9)
  assert.ok(Math.abs(drag.edited[0].w - 0.4) < 1e-9)
  assert.ok(Math.abs(drag.edited[0].h - 0.4) < 1e-9)
})

test('L5 按下判定：左键只记起点，右键只记涂抹轨迹（松手才判定）', () => {
  const mk = (button) => {
    const seen = { added: [], ref: { current: null }, smear: { current: null }, editing: 0, captured: 0 }
    const event = {
      button, clientX: 40, clientY: 40, pointerId: 1,
      preventDefault() {}, stopPropagation() {},
      currentTarget: { setPointerCapture() { seen.captured += 1 } },
    }
    const dragStartRef = seen.ref
    const fn = loadArrow('const onPointerDown = (event) => {', {
      annotationPointerRouting: (active, b) => (b === 1 ? 'pan' : 'draw'),
      active: true, toNorm: () => ({ x: 0.4, y: 0.4 }),
      clearPending: () => {}, dragStartRef,
      smearRef: seen.smear,
      addPolygonPoint: (p, mode) => seen.added.push({ p, mode }),
      commitEditing: () => { seen.editing += 1 },
      editing: null,
    })
    fn(event)
    return seen
  }
  const left = mk(0)
  assert.deepEqual(left.ref.current, { start: { x: 0.4, y: 0.4 }, moved: false })
  assert.equal(left.added.length, 0, '左键按下时不许立刻加点，否则拖框会变成多边形')
  const right = mk(2)
  // 2026-11-19 涂抹上线后：右键按下**不再立刻落点**，只记轨迹；
  // 松手时没移动才算一个逐点顶点（finishSmear 里回落 addPolygonPoint）。
  assert.equal(right.added.length, 0, '右键按下不许立刻加点，否则涂抹会变成一串顶点')
  assert.deepEqual(right.smear.current.points, [{ x: 0.4, y: 0.4 }], '起点必须进轨迹')
  assert.equal(right.smear.current.moved, false)
  assert.equal(right.captured, 1, '右键也要捕获指针，否则拖出 SVG 就收不到 move')
})

test('L6 移动阈值：轻微抖动不算拖框，真拖动才撤掉多边形草稿并画矩形', () => {
  const mk = (dx) => {
    const gesture = { start: { x: 0.2, y: 0.2 }, moved: false }
    const seen = { draft: 0, reset: 0 }
    const event = { preventDefault() {}, stopPropagation() {} }
    const fn = loadArrow('const onPointerMove = (event) => {', {
      dragging: false, dragStartRef: { current: gesture },
      smearRef: { current: null },
      toNorm: () => ({ x: 0.2 + dx, y: 0.2 }),
      ANNOT_DRAG_THRESHOLD: 0.008,
      resetPoly: () => { seen.reset += 1 },
      setDraft: () => { seen.draft += 1 },
      active: true, poly: [], draft: null, editing: null,
      setPolyHover: () => {}, setPolyKind: () => {},
    })
    fn(event)
    return { gesture, seen }
  }
  const jitter = mk(0.001)
  assert.equal(jitter.gesture.moved, false)
  assert.equal(jitter.seen.draft, 0)
  const drag = mk(0.05)
  assert.equal(drag.gesture.moved, true)
  assert.equal(drag.seen.draft, 1)
  assert.equal(drag.seen.reset, 1)
})

test('L7 静态接线：闭合分派、落盘带顶点、反馈篮能看出是不规则区域', () => {
  for (const s of [
    'const ANNOT_DRAG_THRESHOLD = 0.008',
    "addPolygonPoint(p, 'note')",
    "addPolygonPoint(smear.start, 'mask')",
    'if (mode === \'note\')',
    "const normalized = normalizeAnnotation({",
    "if (normalized !== null && typeof onAdd === 'function') onAdd(normalized)",
    "{ polygon: a.polygon, shape: 'polygon' }",
    "...(Array.isArray(a.polygon) ? { polygon: a.polygon } : {})",
    "'data-gallery-poly-mode': polyMode",
    "'data-gallery-poly-note': true",
    "'data-gallery-feedback-poly': a.polygon.length",
    "idx === 0 && poly.length >= POLYGON_LIMITS.min",
    'beginEdit(box)',
    'runExportMask({',
  ]) {
    assert.ok(client.includes(s), 'client.js 缺少接线：' + s)
  }
  assert.match(client, /const normalized = normalizeAnnotation\(\{\s*shape: 'polygon'/, 'note 分支要构造多边形批注')
  const commitAt = client.indexOf('const commitPolygon = (points, mode = polyMode) => {')
  const commitBody = client.slice(commitAt, client.indexOf('/** Enter 闭合', commitAt))
  assert.match(commitBody, /resetPoly\(\)/, '闭合后必须清掉草稿')
  assert.match(commitBody, /onAdd\(normalized\)/, 'note 分支走批注入口')
  // 「点两下成矩形」已下线
  assert.ok(!client.includes('pendingStart'), '仍残留点两下成矩形的起点状态')
  assert.ok(client.includes('setPointerCapture(event.pointerId)'), '左键按下仍要捕获指针才能判拖动')
  // note 分支只调用 onAdd，绝不落到导出 / 落盘 / 发送
  const noteAt = client.indexOf('if (mode === \'note\') {')
  const noteBody = client.slice(noteAt, client.indexOf('runExportMask({', noteAt))
  assert.doesNotMatch(noteBody, /runExportMask\(|onExportMask|saveMask|sendMessage|submit\(/)
  assert.match(noteBody, /onAdd\(normalized\)/)
  // 中英文案齐全
  for (const key of ['polyNoteTitle', 'polyNoteHint', 'polyNoteClose', 'polyNoteSaved', 'polyNotePlaceholder', 'feedbackAnnotPolygonTag']) {
    const hits = client.match(new RegExp(`\\b${key}:`, 'g')) ?? []
    assert.equal(hits.length, 2, `${key} 应中英各一份，实际 ${hits.length}`)
  }
})

test('L8 红线与行尾：零自动发送、只走自家 Host、纯 CRLF 无双 CR', () => {
  assert.ok(!client.includes('/upload/image'))
  assert.ok(!client.includes('127.0.0.1:8188'))
  assert.ok(client.includes("callHost('saveMask'"), '右键遮罩导出通道仍在')
  const latin = raw.toString('latin1')
  assert.equal(latin.match(/\r\n/g).length, latin.match(/\n/g).length, 'mixed line endings')
  assert.equal((latin.match(/\r\r\n/g) || []).length, 0, '出现双 CR')
})
