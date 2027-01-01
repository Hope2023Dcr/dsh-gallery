/**
 * v0.14.6 右键多点选区回归（离线静态 + 纯函数 + 契约断言）
 *   node --test tests/polygon-mask.test.mjs
 *
 * 老板 2026-11-12 拍板、2026-11-15 再定版的交互：点「标注」进入标记态 →
 *   左键按住拖动 = 矩形批注（可写说明）
 *   左键单击逐点 4–20 个顶点 = 不规则区域标记，闭合直接进反馈篮（不生成文件）
 *   右键逐点点击 4–20 个顶点 = 实心多边形遮罩，闭合即落盘
 *
 * 钉死两条实证口径（见 2026-11-12-Qwen遮罩局部重绘验证/验证报告.md 第九、十节）：
 *   ① 遮罩必须是「实心、贴合目标外接框」的块，描笔画的镂空线框 / 椭圆 / 大矩形都会出白底；
 *   ② 12 个顶点就能把手绘区域还原到 IoU 0.89、外接框只差 1px，并已在完整 25 节点工作流达标。
 *
 * 红线不变：选区只存内存、遮罩是新资产、路径只进反馈草稿、零自动发送、插件零外部请求。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { HTTP_SRC } from './_http-src.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8')
const client = read('client.js')
const httpJs = HTTP_SRC
const framesJs = read('host/frames.js')
const scanJs = read('host/scan.js')
const hostText = read('host/feedback-text.js')

const frames = await import(pathToFileURL(path.join(ROOT, 'host/frames.js')).href)
const fb = await import(pathToFileURL(path.join(ROOT, 'host/feedback-text.js')).href)

/** 从单文件客户端里抽出纯函数真身来跑，保证测的是要上线的代码，不是复制品。 */
function loadFn(marker, deps = {}) {
  const start = client.indexOf(marker)
  assert.ok(start >= 0, '找不到函数：' + marker)
  const end = client.indexOf('\n}', start)
  assert.ok(end > start, '函数边界异常：' + marker)
  const name = marker.match(/function (\w+)/)[1]
  const keys = Object.keys(deps)
  return new Function(...keys, `${client.slice(start, end + 2)}\nreturn ${name}`)(...keys.map((k) => deps[k]))
}

const LIMITS = { min: 4, max: 20, closeRadius: 0.02, minArea: 0.0001 }
const clamp01 = loadFn('function clamp01(v) {')
const polygonBBox = loadFn('function polygonBBox(points) {', { clamp01 })
const polygonArea = loadFn('function polygonArea(points) {')
const pointInPolygon = loadFn('function pointInPolygon(px, py, points) {')
const normalizePolygon = loadFn('function normalizePolygon(value, width, height) {', { clamp01, POLYGON_LIMITS: LIMITS })
const polygonAlphaLayer = loadFn('function polygonAlphaLayer(points, width, height) {', { pointInPolygon })

/** 上一轮真跑达标的 12 顶点（1024² 洗手海报，R→Q）。 */
const CASE12_PX = [
  [748, 182], [771, 206], [780, 227], [782, 246], [791, 271], [776, 294],
  [748, 310], [724, 288], [716, 264], [712, 246], [704, 221], [715, 189],
]

test('P1 外接框与鞋带面积：正方形 / 三角形 / 共线退化', () => {
  const box = [[0.2, 0.2], [0.4, 0.2], [0.4, 0.4], [0.2, 0.4]]
  assert.deepEqual(polygonBBox(box), { x: 0.2, y: 0.2, w: 0.2, h: 0.2 })
  assert.ok(Math.abs(polygonArea(box) - 0.04) < 1e-9)
  const tri = [[0, 0], [1, 0], [0, 1]]
  assert.ok(Math.abs(polygonArea(tri) - 0.5) < 1e-9)
  const line = [[0.1, 0.1], [0.2, 0.2], [0.3, 0.3], [0.4, 0.4]]
  assert.ok(polygonArea(line) < LIMITS.minArea, '点成一条线必须被判为退化选区')
})

test('P2 射线法：凸 / 凹多边形内外判定正确', () => {
  const square = [[2, 2], [8, 2], [8, 8], [2, 8]]
  assert.equal(pointInPolygon(5, 5, square), true)
  assert.equal(pointInPolygon(1, 5, square), false)
  assert.equal(pointInPolygon(9, 5, square), false)
  // L 形凹多边形：凹口 (7,7) 应在外面
  const concave = [[2, 2], [8, 2], [8, 5], [5, 5], [5, 8], [2, 8]]
  assert.equal(pointInPolygon(3, 3, concave), true)
  assert.equal(pointInPolygon(7, 7, concave), false)
})

test('P3 归一化顶点校验：4–20 点、非有限数拒绝、越界 clamp', () => {
  assert.equal(normalizePolygon(null, 100, 100), null)
  assert.equal(normalizePolygon([[0, 0], [1, 0], [1, 1]], 100, 100), null, '少于 4 点')
  assert.equal(normalizePolygon(Array.from({ length: 21 }, () => [0.5, 0.5]), 100, 100), null, '超过 20 点')
  assert.equal(normalizePolygon([[0, 0], [1, 0], [1, 1], [NaN, 0.5]], 100, 100), null)
  const pts = normalizePolygon([[0.25, 0.5], [0.75, 0.5], [0.75, 0.75], [0.25, 0.75]], 1000, 800)
  assert.deepEqual(pts, [[250, 400], [750, 400], [750, 600], [250, 600]])
  const clipped = normalizePolygon([[2, -1], [0.5, 0.5], [0.8, 0.8], [0.2, 0.2]], 100, 100)
  assert.deepEqual(clipped[0], [100, 0], '越界点 clamp 到 [0,1]')
})

test('P4 alpha 层严格二值、只在多边形内 alpha=0、bbox 外全 255', () => {
  const pts = [[2, 2], [8, 2], [8, 8], [2, 8]]
  const alpha = polygonAlphaLayer(pts, 10, 10)
  assert.equal(alpha.length, 100)
  assert.ok(alpha instanceof Uint8Array)
  let inside = 0
  for (let y = 0; y < 10; y += 1) {
    for (let x = 0; x < 10; x += 1) {
      const v = alpha[(y * 10) + x]
      assert.ok(v === 0 || v === 255, '出现非二值 alpha')
      if (x >= 2 && x < 8 && y >= 2 && y < 8) {
        assert.equal(v, 0, `框内 (${x},${y}) 应为 alpha=0`)
        inside += 1
      } else {
        assert.equal(v, 255, `框外 (${x},${y}) 应为 alpha=255`)
      }
    }
  }
  assert.equal(inside, 36)
  // ComfyUI MASK = 1 - alpha/255：内部恰为 1，外部恰为 0
  assert.equal(1 - alpha[(5 * 10) + 5] / 255, 1)
  assert.equal(1 - alpha[0] / 255, 0)
})

test('P5 Host 元数据：像素坐标 / 外接框 / 面积 / 非法输入一律 null', () => {
  const meta = frames.maskPolygonMeta([[0.2, 0.2], [0.4, 0.2], [0.4, 0.4], [0.2, 0.4]], 1000, 800)
  assert.deepEqual(meta.polygonPx, [[200, 160], [400, 160], [400, 320], [200, 320]])
  assert.deepEqual(meta.bboxPx, [200, 160, 401, 321], '右/下开区间')
  assert.equal(meta.areaPx, 200 * 160)
  assert.equal(meta.imageWidth, 1000)
  assert.equal(meta.imageHeight, 800)
  for (const bad of [
    null, [], [[0, 0], [1, 0], [1, 1]],
    Array.from({ length: 21 }, () => [0.5, 0.5]),
    [[0, 0], [1.2, 0], [1, 1], [0, 1]],
    [[0, 0], [NaN, 0], [1, 1], [0, 1]],
  ]) {
    assert.equal(frames.maskPolygonMeta(bad, 100, 100), null, '非法顶点不得落盘')
  }
})

test('P6 钉死上一轮达标案例：12 顶点还原 bbox / 面积 / alpha 像素数', () => {
  const norm = CASE12_PX.map(([x, y]) => [x / 1024, y / 1024])
  const meta = frames.maskPolygonMeta(norm, 1024, 1024)
  assert.deepEqual(meta.bboxPx, [704, 182, 792, 311], '与老板手绘 bbox 仅差 1px')
  assert.equal(meta.polygonPx.length, 12)
  // 射线法与 PIL 多边形栅格化在边界像素上会有几十像素差异，给 5% 容差
  assert.ok(Math.abs(meta.areaPx - 7505) < 7505 * 0.05, `面积偏差过大：${meta.areaPx}`)
  const alpha = polygonAlphaLayer(meta.polygonPx, 1024, 1024)
  const inside = alpha.reduce((n, v) => n + (v === 0 ? 1 : 0), 0)
  assert.ok(Math.abs(inside - 7505) < 7505 * 0.05, `alpha 内区偏差过大：${inside}`)
  assert.equal(alpha[0], 255, '左上角必须保留')
  assert.equal(alpha[(250 * 1024) + 748], 0, '选区中心必须待重绘')
})

test('P7 Host 落盘契约：polygon 校验 / 文件名带「多边形」/ 元数据登记与回传', () => {
  const start = httpJs.indexOf("if (op === 'saveMask')")
  const body = httpJs.slice(start, httpJs.indexOf('// ---- 标记（S3-a）----', start))
  for (const s of [
    'maskPolygonMeta(', 'polygon 不合法', "'-多边形'", 'baseSuffix',
    '...(polygonMeta ?? {})', 'makeMaskName', 'registerFrame', "kind: 'mask'",
    'fsp.rename(tmp, abs)', 'listCache.clear()',
  ]) {
    assert.ok(body.includes(s), 'saveMask 缺少：' + s)
  }
  assert.equal((body.match(/\.\.\.\(polygonMeta \?\? \{\}\)/g) || []).length, 2,
    '登记 frames.json 与响应都要带多边形元数据')
  assert.match(framesJs, /export function maskPolygonMeta/)
})

test('P8 元数据透传 + 双端草稿一致：准确位置随草稿带出、红线不破', () => {
  const maskOf = {
    relPath: 'imgs/a_遮罩_多边形.png',
    sourceName: 'a.png',
    region: { x: 0.68, y: 0.17, w: 0.09, h: 0.13 },
    polygon: CASE12_PX.map(([x, y]) => [x / 1024, y / 1024]),
    polygonPx: CASE12_PX,
    bboxPx: [704, 182, 792, 311],
    areaPx: 7505,
    imageWidth: 1024,
    imageHeight: 1024,
  }
  const item = fb.makeItem({ relPath: 'imgs/a.png', category: 'image', maskOf })
  assert.deepEqual(item.maskOf.polygonPx, CASE12_PX)
  assert.deepEqual(item.maskOf.bboxPx, [704, 182, 792, 311])
  assert.equal(item.maskOf.areaPx, 7505)
  const feedback = fb.makeFeedback({ sessionId: 's1', items: [item] })
  assert.equal(feedback.status, 'draft', '只产草稿，绝不自动发送')
  const zh = fb.renderFeedbackText(feedback, { locale: 'zh' })
  assert.match(zh, /遮罩区域：原图 1024×1024px/)
  assert.match(zh, /12 个顶点/)
  assert.match(zh, /外接框 \(704,182\)-\(792,311\)/)
  assert.match(zh, /顶点像素坐标 \[\[748,182\]/)
  assert.match(zh, /遮罩回填：上传后替换目标工作流的 image 入参/)
  assert.match(zh, /单目标短句/)
  assert.doesNotMatch(zh, /\/upload\/image|自动发送|已发送|8188/)

  // client.js 与 host/feedback-text.js 是两份副本，新增两行必须逐字一致
  const pick = (s, needle) => s.split(/\r?\n/).filter((l) => l.includes(needle)).map((l) => l.trim())
  for (const needle of ['遮罩区域：原图 ${size}px', '遮罩回填：上传后替换']) {
    const a = pick(client, needle)
    const b = pick(hostText, needle)
    assert.equal(a.length, 1, `client 应恰有一行 ${needle}`)
    assert.equal(b.length, 1, `host 应恰有一行 ${needle}`)
    assert.equal(a[0], b[0], `双端文案漂移：${needle}`)
  }
  // 没有多边形的旧矩形遮罩不能凭空多出区域行
  const plain = fb.renderFeedbackText(
    fb.makeFeedback({ sessionId: 's1', items: [fb.makeItem({
      relPath: 'imgs/a.png',
      maskOf: { relPath: 'imgs/a_遮罩_x20-y20-w10-h10.png', region: { x: 0.2, y: 0.2, w: 0.1, h: 0.1 } },
    })] }),
    { locale: 'zh' },
  )
  assert.doesNotMatch(plain, /遮罩区域：/)
  assert.doesNotMatch(plain, /遮罩回填：/)
})

test('P9 扫描侧把像素位置挂回原图条目的 maskOf', () => {
  for (const s of ['polygonPx:', 'bboxPx:', 'areaPx:', 'imageWidth:', 'imageHeight:']) {
    assert.ok(scanJs.includes(s), 'scan.js 缺少遮罩字段透传：' + s)
  }
  assert.match(scanJs, /frame\?\.kind === 'mask'/)
})

test('P10 交互契约：左键拖动矩形 / 左键单击区域标记 / 右键多边形填充，闭合即分派', () => {
  // 中键/左键路由保持旧值，右键仍走 draw 分支再在 onPointerDown 里分派
  const routing = loadFn('function annotationPointerRouting(active, button) {')
  assert.equal(routing(true, 1), 'pan')
  assert.equal(routing(true, 0), 'draw')
  assert.equal(routing(true, 2), 'draw')
  for (const s of [
    'POLYGON_LIMITS = { min: 4, max: 20',
    'if (event.button === 2)',
    'commitPolygon(',
    'nearFirst',
    "shape: 'polygon'",
    "data-gallery-poly': String(poly.length)",
    "'data-gallery-poly-vertex': String(idx)",
    "'data-gallery-poly-close': true",
    'polyPanel',
    'setPointerCapture(e.pointerId)',
    'normalizePolygon(annotation?.polygon, rect.width, rect.height)',
    'polygonAlphaLayer(polygonPx, rect.width, rect.height)',
    'polygon: annotation.polygon',
  ]) {
    assert.ok(client.includes(s), 'client.js 缺少交互契约：' + s)
  }
  assert.match(client, /annotHint: '左键按住拖动＝矩形框选/)
  assert.match(client, /annotHint: 'Left-drag = boxed note/)
  // 左键单击 / 右键单击分别进两套模式，闭合时按模式分派
  assert.ok(client.includes("addPolygonPoint(p, 'note')"), '左键单击必须走区域标记')
  // 2026-11-19：右键改成「按下记轨迹、松手判定」，单点仍然落到 mask 模式
  assert.ok(client.includes("addPolygonPoint(smear.start, 'mask')"), '右键单击必须走填充遮罩')
  assert.ok(client.includes("smearRef.current = { start: p, points: [p], moved: false"),
    '右键按下要先攒轨迹，否则涂抹没法采样')
  assert.ok(client.includes('polygonSimplifyToLimit('), '涂抹轨迹必须简化进 4–20 顶点契约')
  assert.ok(client.includes("if (mode === 'note')"), '闭合必须按模式分派')
  assert.ok(client.includes('polyNoteClose'), '区域标记要有自己的闭合按钮')
  // 右键闭合仍走原来的导出链路，不新开自动发送通道
  assert.ok(client.includes('runExportMask({'))
})

test('P11 红线：零外部请求 / 零自动发送 / 批注不落盘 / CRLF 一致', () => {
  assert.ok(!client.includes('/upload/image'), '插件不得直接调 ComfyUI 上传接口')
  assert.ok(!client.includes('127.0.0.1:8188'), '插件不得硬编码 ComfyUI 端口')
  assert.ok(client.includes("callHost('saveMask'"), '只走插件自己的 Host 路由')
  const raw = fs.readFileSync(path.join(ROOT, 'client.js'))
  const latin = raw.toString('latin1')
  assert.equal(latin.match(/\r\n/g).length, latin.match(/\n/g).length, 'mixed line endings')
  const save = httpJs.slice(httpJs.indexOf("if (op === 'saveMask')"), httpJs.indexOf('// ---- 标记（S3-a）----'))
  assert.doesNotMatch(save, /writeMarks|setLabelsBatch|setMark\(/, '遮罩不得写 marks/labels')
})
