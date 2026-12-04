/**
 * 右键涂抹：全程离线验证几何与契约（2026-11-19）
 *
 * 为什么必须离线钉死：
 *   · host/http.js 对 saveMask 的 polygon 校验 **4–20 个归一化顶点**，超了直接 400。
 *     涂抹一条轨迹动辄几百点，简化没收敛好，导遮罩就会在最后一刻失败。
 *   · 老板要的是「涂出来跟看到的一致」，所以除了点数，还要验面积保真。
 *   · 逐点选区必须原样保留（单击右键仍然落一个顶点），不能被涂抹抢走。
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const client = fs.readFileSync(path.join(ROOT, 'client.js'), 'utf8')

/** 从 client.js 抽纯函数真身，保证测的是要上线的那份代码。 */
function loadFn(marker, deps = {}) {
  const start = client.indexOf(marker)
  assert.ok(start >= 0, '找不到函数：' + marker)
  const end = client.indexOf('\n}', start)
  assert.ok(end > start, '函数边界异常：' + marker)
  const name = marker.match(/function (\w+)/)[1]
  const keys = Object.keys(deps)
  return new Function(...keys, `${client.slice(start, end + 2)}\nreturn ${name}`)(
    ...keys.map((k) => deps[k]))
}

// 与 client.js 内联常量保持一致；改一处必须同步另一处（S7 会静态校验）
const POLYGON_LIMITS = { min: 4, max: 20, closeRadius: 0.02, minArea: 0.0001 }

const polygonXY = loadFn('function polygonXY(p) {')
const polygonPointLineDist = loadFn('function polygonPointLineDist(p, a, b) {', { polygonXY })
const polygonSimplify = loadFn('function polygonSimplify(points, eps) {', { polygonPointLineDist })
const polygonArea = loadFn('function polygonArea(points) {')
const polygonSimplifyToLimit = loadFn(
  'function polygonSimplifyToLimit(points, maxPoints, baseEps) {',
  { polygonSimplify, POLYGON_LIMITS })

// ---- 区域外轮廓（2026-11-19 晚：只描区域边界，不描内部交叉笔迹） ----
// 轨迹自相交时，SVG 描边会把内部交叉的线段一起画出来，看着像「一堆路径」。
// 现在松手先按填充区域取外轮廓，再描边。这里把那条链路逐个函数抽出来钉死。
const clamp01 = loadFn('function clamp01(v) {')
// 与 client.js 内联常量一致（S13 会静态校验）
const MOORE_DX = [0, 1, 1, 1, 0, -1, -1, -1]
const MOORE_DY = [-1, -1, 0, 1, 1, 1, 0, -1]
const polygonRasterFill = loadFn(
  'function polygonRasterFill(norm, gw, gh, gx0, gy0, scale, mode) {')
const polygonLargestRegion = loadFn('function polygonLargestRegion(grid, gw, gh) {')
const polygonTraceRing = loadFn(
  'function polygonTraceRing(grid, gw, gh) {', { MOORE_DX, MOORE_DY })
const polygonSimplifyRing = loadFn(
  'function polygonSimplifyRing(ring, eps) {', { polygonSimplify })
const polygonRingToLimit = loadFn(
  'function polygonRingToLimit(ring, maxPoints, baseEps) {',
  { polygonSimplifyRing, POLYGON_LIMITS })
const polygonRegionOutline = loadFn(
  'function polygonRegionOutline(points, options = {}) {',
  {
    polygonXY, clamp01, polygonRasterFill, polygonLargestRegion,
    polygonTraceRing, polygonRingToLimit, POLYGON_LIMITS,
  })

const asObj = (arr) => arr.map(([x, y]) => ({ x, y }))

/** 两条线段是否真相交（共端点不算），用于证明输出多边形是「简单多边形」。 */
function segCross(a, b, c, d) {
  const orient = (p, q, r) => {
    const v = ((q.x - p.x) * (r.y - p.y)) - ((q.y - p.y) * (r.x - p.x))
    if (Math.abs(v) < 1e-12) return 0
    return v > 0 ? 1 : 2
  }
  const onSeg = (p, q, r) => q.x >= Math.min(p.x, r.x) - 1e-9 && q.x <= Math.max(p.x, r.x) + 1e-9
    && q.y >= Math.min(p.y, r.y) - 1e-9 && q.y <= Math.max(p.y, r.y) + 1e-9
  const o1 = orient(a, b, c)
  const o2 = orient(a, b, d)
  const o3 = orient(c, d, a)
  const o4 = orient(c, d, b)
  if (o1 !== o2 && o3 !== o4) return true
  if (o1 === 0 && onSeg(a, c, b)) return true
  if (o2 === 0 && onSeg(a, d, b)) return true
  if (o3 === 0 && onSeg(c, a, d)) return true
  if (o4 === 0 && onSeg(c, b, d)) return true
  return false
}

/** 自交次数：相邻边共端点不算。 */
function selfCross(poly) {
  const n = poly.length
  let count = 0
  for (let i = 0; i < n; i += 1) {
    for (let j = i + 1; j < n; j += 1) {
      if (j === (i + 1) % n || i === (j + 1) % n) continue
      if (segCross(poly[i], poly[(i + 1) % n], poly[j], poly[(j + 1) % n])) count += 1
    }
  }
  return count
}

/** 8 字轨迹：两个圆反向相连，中心必然交叉。 */
const eightShape = () => {
  const pts = []
  for (let i = 0; i <= 100; i += 1) {
    const a = (i / 100) * Math.PI * 2
    pts.push([0.35 + 0.18 * Math.cos(a), 0.5 + 0.18 * Math.sin(a)])
  }
  for (let i = 0; i <= 100; i += 1) {
    const a = Math.PI - (i / 100) * Math.PI * 2
    pts.push([0.65 + 0.18 * Math.cos(a), 0.5 + 0.18 * Math.sin(a)])
  }
  return pts
}

const circle = (n, r = 0.3, cx = 0.5, cy = 0.5) => Array.from({ length: n }, (_, i) => {
  const a = (i / n) * Math.PI * 2
  return [cx + r * Math.cos(a), cy + r * Math.sin(a)]
})

test('S1 共线点全压掉：一条直线只剩首尾', () => {
  const line = Array.from({ length: 200 }, (_, i) => [i / 400, 0.5])
  const out = polygonSimplify(line, 0.002)
  assert.equal(out.length, 2, '直线上的中间点都应被压掉')
  assert.deepEqual(out[0], line[0])
  assert.deepEqual(out[1], line[line.length - 1])
})

test('S2 拐角保住：L 形轨迹简化后仍是一个直角', () => {
  const pts = []
  for (let i = 0; i <= 50; i += 1) pts.push([0.1 + i * 0.01, 0.1])
  for (let i = 1; i <= 50; i += 1) pts.push([0.6, 0.1 + i * 0.01])
  const out = polygonSimplify(pts, 0.002)
  assert.equal(out.length, 3, '两条直边 + 一个拐点')
  assert.deepEqual(out[1], [0.6, 0.1], '拐点必须原样保住')
})

test('S3 点数必须收敛到 host 契约的 20 以内（超了 saveMask 会 400）', () => {
  // 确定性抖动，别用 Math.random 免得偶发失败
  let seed = 12345
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648 }
  const messy = circle(300).map(([x, y]) => [x + (rnd() - 0.5) * 0.01, y + (rnd() - 0.5) * 0.01])
  const out = polygonSimplifyToLimit(messy, POLYGON_LIMITS.max, 1.5 / 800)
  assert.ok(out.length <= POLYGON_LIMITS.max, `简化后 ${out.length} 点，超过 20 会被 host 拒绝`)
  assert.ok(out.length >= POLYGON_LIMITS.min, '不能缩到连 4 点都没有')
  assert.ok(out.every(([x, y]) => x >= 0 && x <= 1 && y >= 0 && y <= 1), '坐标必须仍在 0–1')
})

test('S4 面积保真：圆形涂抹简化后与原面积误差 < 15%', () => {
  const src = circle(240, 0.3)
  const out = polygonSimplifyToLimit(src, POLYGON_LIMITS.max, 1.5 / 800)
  const a0 = polygonArea(src)
  const a1 = polygonArea(out)
  const err = Math.abs(a1 - a0) / a0
  assert.ok(err < 0.15, `面积误差 ${(err * 100).toFixed(1)}% 太大，涂的形状会明显走样`)
})

test('S5 退化输入不炸：空 / 单点 / 两点', () => {
  assert.deepEqual(polygonSimplify([], 0.002), [])
  assert.deepEqual(polygonSimplify([[0.1, 0.1]], 0.002), [[0.1, 0.1]])
  assert.deepEqual(polygonSimplify([[0.1, 0.1], [0.2, 0.2]], 0.002), [[0.1, 0.1], [0.2, 0.2]])
  assert.deepEqual(polygonSimplifyToLimit([], 20, 0.002), [])
  // 点全挤在一处（抖动极小）→ 不能被压成 0 点
  const jam = Array.from({ length: 40 }, (_, i) => [0.5 + i * 1e-9, 0.5])
  assert.ok(polygonSimplifyToLimit(jam, 20, 0.002).length >= 2)
})

test('S8 真实数据形态：{x,y} 对象轨迹必须和数组轨迹简化的结果一致', () => {
  // 回归：toNorm() 产出的是 {x,y} 对象，若距离函数只认 p[0]，距离全是 NaN，
  // 整圈会被压成首尾 2 个点 → 面板报「选区面积太小（点几乎连成一条线）」。
  const ring = circle(200, 0.12)
  const asObj = ring.map(([x, y]) => ({ x, y }))
  const eps = 1.5 / 700
  const a = polygonSimplifyToLimit(ring, POLYGON_LIMITS.max, eps)
  const b = polygonSimplifyToLimit(asObj, POLYGON_LIMITS.max, eps)
  assert.ok(b.length >= POLYGON_LIMITS.min,
    `对象点只简化出 ${b.length} 点，会被判成「一条线」`)
  assert.equal(b.length, a.length, '两种形态的点数必须一致')
  assert.ok(Math.abs(polygonArea(b) - polygonArea(a)) < 1e-9, '两种形态的面积必须一致')
  assert.equal(typeof b[0].x, 'number', '对象进、对象出：渲染与 host 契约都按 .x/.y 读')
  // 共线判定本身也要真的算出数字，而不是 NaN
  assert.equal(polygonPointLineDist({ x: 0.6, y: 0.5 }, { x: 0.4, y: 0.5 }, { x: 0.7, y: 0.5 }), 0,
    '点在线上时距离必须是 0（算出 NaN 说明取值形态又坏了）')
})

test('S6 静态契约：涂抹入口在右键，且不抢逐点', () => {
  assert.ok(client.includes('const SMEAR_SAMPLE_PX = 4'), '采样阈值常量要在')
  assert.ok(client.includes('const SMEAR_SIMPLIFY_PX = 1.5'), '简化容差常量要在')
  // 距离函数必须走形态兼容的取值函数，不能裸用 p[0]（涂抹轨迹是 {x,y} 对象）
  assert.ok(client.includes('function polygonXY(p) {'), '取值必须兼容 {x,y} 与 [x,y]')
  const dist = client.slice(
    client.indexOf('function polygonPointLineDist(p, a, b) {'),
    client.indexOf('function polygonSimplify(points, eps) {'),
  )
  assert.ok(dist.includes('polygonXY('), '距离函数必须用 polygonXY 取值')
  assert.ok(!/\bp\[0\]/.test(dist), '距离函数不能直接写 p[0]')
  // 右键按下只记轨迹，不再立刻落点
  assert.ok(client.includes("smearRef.current = { start: p, points: [p], moved: false, pointerId: event.pointerId }"),
    '右键按下必须先记轨迹、松手再判定')
  // 没拖动 → 仍旧走 addPolygonPoint（逐点保留）
  const finish = client.slice(
    client.indexOf('const finishSmear = (event) => {'),
    client.indexOf('const finishDraft = (event) => {'),
  )
  assert.ok(finish.includes("addPolygonPoint(smear.start, 'mask')"), '原地一下必须仍落一个顶点')
  // 2026-11-19 晚：拖过 → 取「闭合区域的外轮廓」，不再是单纯折线压缩
  assert.ok(finish.includes('polygonRegionOutline('), '拖过就取区域外轮廓')
  assert.ok(!finish.includes('polygonSimplifyToLimit('),
    '不能退回折线压缩：那会把内部交叉线一起描出来')
  assert.ok(finish.includes('setPoly(simplified)'), '松手只摆点，不直接导出（留反悔机会）')
  // 指针捕获要成对释放，否则右键拖动会漏事件
  assert.ok(client.includes('setPointerCapture(event.pointerId)'))
  assert.ok(finish.includes('releasePointerCapture'), '松手必须释放指针捕获')
})

test('S7 静态契约：提交前统一收敛点数 + 涂抹不画顶点', () => {
  // commitPolygon 是最后一道闸：不管是 Enter、面板按钮还是自动闭合，都得收敛
  const commit = client.slice(
    client.indexOf('const commitPolygon = (points, mode = polyMode) => {'),
    client.indexOf('/** Enter 闭合'),
  )
  assert.ok(commit.includes('points.length > POLYGON_LIMITS.max'), '超限必须先简化')
  assert.ok(commit.includes('polygonSimplifyToLimit('), '收敛用的是同一个简化函数')
  assert.ok(commit.includes('const verts = use.map('), '后续必须用收敛后的点，不能再引用原数组')

  // 涂抹态不画顶点圆点与编号（几十个点会糊成一片）
  assert.ok(client.includes('const isSmearKind = polyKind === \'smear\''))
  assert.ok(client.includes('const dots = isSmearKind ? [] : pts.map('), '涂抹不画顶点')
  assert.ok(client.includes('const labels = isSmearKind ? [] : pts.map('), '涂抹不画编号')
  assert.ok(client.includes("'data-gallery-poly-kind': polyKind"), '面板要能区分来源')

  // alpha 契约一点没动：涂抹只在 SVG 里画预览，导出仍走原 saveMask 那条路
  const smearBody = client.slice(
    client.indexOf('const finishSmear = (event) => {'),
    client.indexOf('const finishDraft = (event) => {'),
  )
  assert.ok(!smearBody.includes('getContext'), '涂抹不能自己改像素')
  assert.ok(!smearBody.includes('destination-out'), '涂抹不能自己合成 alpha')
  assert.ok(commit.includes("shape: 'polygon'"), '导出仍走原来的多边形 saveMask 契约')
})

test('S9 自相交轨迹 → 输出必须是简单多边形（内部交叉线不参与）', () => {
  const eight = eightShape()
  assert.ok(selfCross(asObj(eight)) > 0, '前提：输入轨迹本身是自交的')
  const out = polygonRegionOutline(asObj(eight))
  assert.ok(out.length >= POLYGON_LIMITS.min, '外轮廓不能少于 host 下限 4 点')
  assert.ok(out.length <= POLYGON_LIMITS.max, '外轮廓不能超 host 上限 20 点')
  assert.equal(selfCross(out), 0, '外轮廓一旦自交，描边又会把交叉线画出来')
})

test('S10 8 字：两瓣都在轮廓里，中心交叉点不成为顶点', () => {
  const out = polygonRegionOutline(asObj(eightShape()))
  const area = polygonArea(out)
  // 单圆 π·0.18² ≈ 0.102，两圆并集（有一小块重叠）应落在 0.16–0.21 之间
  assert.ok(area > 0.16 && area < 0.21, `两瓣面积不对：${area}`)
  const xs = out.map((p) => p.x)
  assert.ok(Math.min(...xs) < 0.19 && Math.max(...xs) > 0.81, '外轮廓必须覆盖左右两瓣')
  // 中心是轨迹交叉处，属于区域内部，轮廓上不该出现贴着它的顶点
  const nearest = Math.min(...out.map((p) => Math.hypot(p.x - 0.5, p.y - 0.5)))
  assert.ok(nearest > 0.05, `交叉点附近不该有顶点：最近 ${nearest}`)
})

test('S11 正方形套索：轮廓仍是 4 个角，面积误差 < 2%', () => {
  const square = [[0.2, 0.2], [0.2, 0.8], [0.8, 0.8], [0.8, 0.2], [0.2, 0.2], [0.2, 0.2]]
  const out = polygonRegionOutline(asObj(square))
  assert.equal(out.length, 4, '正方形外轮廓就该是 4 个角')
  const ratio = polygonArea(out) / 0.36
  assert.ok(ratio > 0.98 && ratio < 1.02, `面积保真失败：${ratio}`)
  const xs = out.map((p) => p.x)
  const ys = out.map((p) => p.y)
  assert.ok(Math.abs(Math.min(...xs) - 0.2) < 0.01 && Math.abs(Math.max(...xs) - 0.8) < 0.01)
  assert.ok(Math.abs(Math.min(...ys) - 0.2) < 0.01 && Math.abs(Math.max(...ys) - 0.8) < 0.01)
})

test('S12 圈内来回横扫：外轮廓仍是整圈，笔迹不外溢', () => {
  const base = circle(120)
  const scribble = circle(120)
  for (let i = 0; i <= 40; i += 1) {
    scribble.push([0.5 + 0.28 * ((i % 2 === 0) ? 1 : -1) * (1 - (i / 50)), 0.5])
  }
  const outBase = polygonArea(polygonRegionOutline(asObj(base)))
  const outScr = polygonRegionOutline(asObj(scribble))
  assert.equal(selfCross(outScr), 0, '横扫出来的也要是简单多边形')
  const ratio = polygonArea(outScr) / outBase
  assert.ok(ratio > 0.95 && ratio < 1.05, `内部横扫不该改变区域：${ratio}`)
})

test('S13 静态契约：涂抹中画笔迹、松手换 polygon；容差要夹住窄选区', () => {
  // 涂抹进行中 poly 还是原始轨迹，按多边形填充会从起点拉出三角扇 → 改画笔迹
  assert.ok(client.includes("'data-gallery-poly-live': 'smear'"), '涂抹中要有独立的笔迹节点')
  const live = client.slice(
    client.indexOf("const smearing = isSmearKind && smearRef.current !== null"),
    client.indexOf("      : h('polygon', {"),
  )
  assert.ok(live.includes("h('polyline'"), '涂抹中画折线，不填充')
  assert.ok(live.includes("fill: 'none'"), '笔迹不填充')
  assert.ok(!live.includes('maskFillRgba'), '笔迹不铺半透明填充')
  // 笔迹宽度走自己的常量，不能写死 2（多边形描边必须走 MASK_STROKE_PX）
  assert.ok(client.includes('const SMEAR_LIVE_STROKE_PX = 2'))
  assert.ok(live.includes('strokeWidth: SMEAR_LIVE_STROKE_PX'))
  // 容差必须再被短边夹一道，否则细长条会被整条压平（实测过 3 点）
  assert.ok(client.includes('const eps = Math.min(rawEps, thin * 0.3)'), '容差要夹住短边')
  // 核心：松手走的是区域外轮廓，不是折线压缩
  assert.ok(client.includes('polygonRegionOutline(smear.points, {'), '松手必须取区域外轮廓')
  // Moore 邻域表必须与测试里内联的那份一致
  assert.ok(client.includes('const MOORE_DX = [0, 1, 1, 1, 0, -1, -1, -1]'))
  assert.ok(client.includes('const MOORE_DY = [-1, -1, 0, 1, 1, 1, 0, -1]'))
})

test('S14 外轮廓的退化输入不炸：空 / 单点 / 两点 / 一条线', () => {
  assert.deepEqual(polygonRegionOutline([]), [])
  assert.deepEqual(polygonRegionOutline(asObj([[0.5, 0.5]])), [])
  assert.deepEqual(polygonRegionOutline(asObj([[0.1, 0.1], [0.2, 0.2]])), [])
  // 一条严格直线：面积 0，栅格化填不出东西 → 交回「无效选区」
  const line = Array.from({ length: 40 }, (_, i) => [0.1 + i * 0.02, 0.5])
  assert.deepEqual(polygonRegionOutline(asObj(line)), [])
  // 正反两圈完全重合：环绕数互相抵消，两种规则都填不出 → 也交回无效
  const cancel = circle(120).concat(circle(120).slice().reverse())
  assert.deepEqual(polygonRegionOutline(asObj(cancel)), [])
})
