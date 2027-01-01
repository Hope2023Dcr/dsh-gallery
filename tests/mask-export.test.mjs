/**
 * v0.14.5 遮罩 MVP 回归（离线静态 + 纯函数 + 契约断言）
 *   node --test tests/mask-export.test.mjs
 *
 * 钉死一条本机实证契约：ComfyUI 官方 LoadImage 与本机孤海 LoadImageGoohai 的
 * MASK 输出都是 `1 - alpha/255`。所以「框内 alpha=0、框外 255、RGB 保留原图」的
 * 普通 RGBA PNG 直接就是可用遮罩，不需要复刻 clipspace 画布交互。
 *
 * 同时守住红线：遮罩是**新资产**（落盘 + 登记当前对话），批注仍只存内存；
 * 路径只进反馈草稿，零自动发送、插件零外部请求。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import zlib from 'node:zlib'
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

const clamp01 = loadFn('function clamp01(v) {')
const maskPixelRect = loadFn('function maskPixelRect(annotation, width, height) {', { clamp01 })
const maskAlphaAt = loadFn('function maskAlphaAt(px, py, rect) {')

test('M1 归一化框 → 原图像素矩形：clamp / 至少 1px / 不越界', () => {
  const r = maskPixelRect({ x: 0.25, y: 0.5, w: 0.2, h: 0.25 }, 1000, 800)
  assert.deepEqual({ x: r.x, y: r.y, w: r.w, h: r.h }, { x: 250, y: 400, w: 200, h: 200 })
  assert.equal(r.width, 1000)
  assert.equal(r.height, 800)

  // 框越过右/下边界：按图片边界收口，绝不越界
  const clipped = maskPixelRect({ x: 0.9, y: 0.9, w: 0.5, h: 0.5 }, 1000, 800)
  assert.equal(clipped.x + clipped.w, 1000)
  assert.equal(clipped.y + clipped.h, 800)
  assert.ok(clipped.w >= 1 && clipped.h >= 1)

  // 极小框 / 零尺寸图都要至少留出 1px，且不能产生 NaN
  const tiny = maskPixelRect({ x: 0, y: 0, w: 0.001, h: 0.001 }, 100, 100)
  assert.ok(tiny.w >= 1 && tiny.h >= 1)
  const degenerate = maskPixelRect({ x: 2, y: -1, w: NaN, h: 3 }, 0, 0)
  assert.equal(degenerate.width, 1)
  assert.equal(degenerate.height, 1)
  assert.ok(degenerate.w >= 1 && degenerate.h >= 1)
})

test('M2 框内 alpha=0 / 框外 255，mask = 1 - alpha/255 恰为待重绘区域', () => {
  const rect = maskPixelRect({ x: 0.2, y: 0.3, w: 0.3, h: 0.2 }, 100, 50)
  let inside = 0
  let outside = 0
  for (let py = 0; py < 50; py += 1) {
    for (let px = 0; px < 100; px += 1) {
      const alpha = maskAlphaAt(px, py, rect)
      const mask = 1 - alpha / 255
      if (mask === 1) inside += 1
      else if (mask === 0) outside += 1
      else assert.fail(`出现非二值遮罩 alpha=${alpha}`)
    }
  }
  assert.equal(inside, rect.w * rect.h, '仅框内像素进入 mask')
  assert.equal(outside, 100 * 50 - inside)
  // 右/下边界是开区间，左上角是闭区间
  assert.equal(maskAlphaAt(rect.x, rect.y, rect), 0)
  assert.equal(maskAlphaAt(rect.x + rect.w, rect.y, rect), 255)
  assert.equal(maskAlphaAt(rect.x, rect.y + rect.h, rect), 255)
  assert.equal(maskAlphaAt(rect.x - 1, rect.y, rect), 255)
})

test('M3 遮罩文件名带框坐标、无 Windows 非法字符、suffix 生效', () => {
  const name = frames.makeMaskName('卖炭翁_定稿.png', { x: 0.25, y: 0.5, w: 0.2, h: 0.25 })
  assert.match(name, /^卖炭翁_定稿_遮罩_x25-y50-w20-h25\.png$/)
  assert.doesNotMatch(name, /[\\/:*?"<>|\r\n]/)
  assert.match(frames.makeMaskName('a/b:c.png', { x: 0, y: 0, w: 1, h: 1 }, '-2'), /-2\.png$/)
  assert.equal(frames.makeMaskName('x.png', {}), 'x_遮罩_x0-y0-w0-h0.png')
  // NaN / 越界一律 clamp，不抛错、不产生 Infinity
  assert.match(frames.makeMaskName('x.png', { x: NaN, y: 5, w: -1, h: 0.5 }), /x0-y100-w0-h50/)
})

test('M4 反馈草稿带出「遮罩来源」，且不含任何自动上传 / 已发送指令', () => {
  const item = fb.makeItem({
    relPath: 'imgs/a.png',
    category: 'image',
    maskOf: {
      relPath: 'imgs/a_遮罩_x25-y50-w20-h25.png',
      sourceName: 'a.png',
      region: { x: 0.25, y: 0.5, w: 0.2, h: 0.25 },
    },
  })
  assert.equal(item.maskOf.relPath, 'imgs/a_遮罩_x25-y50-w20-h25.png')
  const feedback = fb.makeFeedback({ sessionId: 's1', items: [item] })
  assert.equal(feedback.status, 'draft', '只产草稿，绝不自动发送')

  const zh = fb.renderFeedbackText(feedback, { locale: 'zh' })
  assert.match(zh, /【产出台反馈 · 共 1 条】/)
  assert.match(zh, /遮罩来源：imgs\/a_遮罩_x25-y50-w20-h25\.png/)
  assert.match(zh, /alpha=0/)
  assert.match(zh, /1 - alpha\/255/)
  assert.doesNotMatch(zh, /\/upload\/image|自动发送|已发送|8188/)

  const en = fb.renderFeedbackText(feedback, { locale: 'en' })
  assert.match(en, /Mask source: imgs\/a_遮罩_x25-y50-w20-h25\.png/)
  assert.match(en, /1 - alpha\/255/)

  // 没有遮罩的普通条目不能凭空多出一行
  const plain = fb.renderFeedbackText(
    fb.makeFeedback({ sessionId: 's1', items: [fb.makeItem({ relPath: 'imgs/a.png' })] }),
    { locale: 'zh' },
  )
  assert.doesNotMatch(plain, /遮罩来源/)
})

test('M5 Host 落盘安全契约：PNG 魔数 / 24MB / 越界 / 原子写 / kind=mask', () => {
  const start = httpJs.indexOf("if (op === 'saveMask')")
  assert.ok(start >= 0, '找不到 saveMask op')
  const end = httpJs.indexOf('// ---- 标记（S3-a）----', start)
  assert.ok(end > start, 'saveMask 段边界异常')
  const body = httpJs.slice(start, end)
  for (const s of [
    '24 * 1024 * 1024', '0x89', 'isInside(ownerRoot, abs)',
    'registerFrame', "kind: 'mask'", 'makeMaskName', 'listCache.clear()',
    'fsp.rename(tmp, abs)', 'region 不合法',
  ]) {
    assert.ok(body.includes(s), 'saveMask 缺少：' + s)
  }
  // 遮罩只登记 frames，不得改写 marks / labels（批注依旧只存内存）
  assert.doesNotMatch(body, /writeMarks|setLabelsBatch|setMark\(/, '遮罩不得写 marks/labels')
})

test('M6 client 与 host 的反馈遮罩行逐字一致（双份副本不漂移）', () => {
  const pick = (s) => s.split(/\r?\n/)
    .filter((line) => line.includes('遮罩来源：${item.maskOf.relPath}'))
    .map((line) => line.trim())
  const a = pick(client)
  const b = pick(hostText)
  assert.equal(a.length, 1, 'client.js 应恰有一行遮罩草稿文案')
  assert.equal(b.length, 1, 'host/feedback-text.js 应恰有一行遮罩草稿文案')
  assert.equal(a[0], b[0])
  // makeItem 的 maskOf 归一化也要两边一致
  assert.ok(client.includes("relPath: String(item.maskOf.relPath ?? '')"))
  assert.ok(hostText.includes("relPath: String(item.maskOf.relPath ?? '')"))
})

test('M7 红线：零外部请求 / 零自动发送 / 批注不落盘 / 反查链完整', () => {
  assert.ok(client.includes("callHost('saveMask'"), '导出只走插件自己的 Host 路由')
  assert.ok(!client.includes('/upload/image'), '插件不得直接调 ComfyUI 上传接口')
  assert.ok(!client.includes('127.0.0.1:8188'), '插件不得硬编码 ComfyUI 端口')
  assert.ok(client.includes('onExportMask: exportMask'))
  assert.ok(client.includes('maskBySource'), '原图条目要能反查到遮罩资产')
  // 精确匹配带逗号的两处（表态行 / 批注行）；
  // 查看器字段白名单里的 `maskOf: it.maskOf ? ...` 是另一处合法用法，不算进来。
  assert.equal((client.match(/maskOf: it\.maskOf,/g) || []).length, 2, '表态行与批注行都要带出遮罩')
  assert.ok(scanJs.includes("frame?.kind === 'mask'") && scanJs.includes('item.maskOf'))
  assert.ok(framesJs.includes('export function makeMaskName'))
  assert.ok(client.includes('feedbackMaskFrom'), '篮子里要能看见遮罩路径')
})

test('M8 前端按原图尺寸生成 PNG：只改 alpha 通道，RGB 原样保留', () => {
  const start = client.indexOf('async function buildMaskPng')
  assert.ok(start >= 0, '找不到 buildMaskPng')
  const body = client.slice(start, client.indexOf('读图片真实像素尺寸', start))
  for (const pattern of [
    /fetchRaw\(relPath/,
    /maskPixelRect\(annotation, bitmap\.width, bitmap\.height\)/,
    /context\.drawImage\(bitmap, 0, 0\)/,
    /maskAlphaAt\(px, py, rect\)/,
    /\* 4 \+ 3/,
    /'image\/png'/,
    /MASK_MAX_PIXELS/,
  ]) {
    assert.match(body, pattern, 'buildMaskPng 缺少：' + pattern)
  }
  // 不把原图缩放成预览尺寸：遮罩必须与原图同尺寸，否则 mask 与 IMAGE 对不上
  assert.doesNotMatch(body, /VIEW_SIZE|makeScaled/)
})

/* ---------- v0.14.9：UI 主遮罩 PNG 编码器像素级回归 ---------- */
const pngCrc32 = loadFn('function pngCrc32(bytes) {')
const pngChunk = loadFn('function pngChunk(type, data) {', { pngCrc32 })
const pngScanlines = loadFn('function pngScanlines(imageData, width, height) {')
const pngAdler32 = loadFn('function pngAdler32(bytes) {')
const pngConcat = loadFn('function pngConcat(parts) {')
const pngZlibStored = loadFn('function pngZlibStored(bytes) {', { pngAdler32, pngConcat })
const encodeMaskPngBytes = loadFn('async function encodeMaskPngBytes(imageData, width, height) {', {
  pngScanlines, pngChunk, pngZlibStored, pngConcat,
})

/** 解 PNG：逐 chunk 校验 CRC + IHDR，再膨胀 IDAT 取回像素。 */
function decodeRgbaPng(bytes) {
  assert.deepEqual([...bytes.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10], 'PNG 魔数')
  let p = 8
  let width = 0
  let height = 0
  const idat = []
  while (p < bytes.length) {
    const dv = new DataView(bytes.buffer, bytes.byteOffset + p, 8)
    const len = dv.getUint32(0)
    const type = String.fromCharCode(...bytes.subarray(p + 4, p + 8))
    const chunk = bytes.subarray(p + 8, p + 8 + len)
    const crc = new DataView(bytes.buffer, bytes.byteOffset + p + 8 + len, 4).getUint32(0)
    assert.equal(pngCrc32(bytes.subarray(p + 4, p + 8 + len)), crc, `CRC 错误：${type}`)
    if (type === 'IHDR') {
      const ih = new DataView(chunk.buffer, chunk.byteOffset, 13)
      width = ih.getUint32(0)
      height = ih.getUint32(4)
      assert.equal(chunk[8], 8, '位深必须是 8')
      assert.equal(chunk[9], 6, '必须是 RGBA（colorType 6）')
    }
    if (type === 'IDAT') idat.push(Buffer.from(chunk))
    p += 12 + len
  }
  const raw = zlib.inflateSync(Buffer.concat(idat))
  const stride = width * 4
  const pixels = Buffer.alloc(stride * height)
  for (let y = 0; y < height; y += 1) {
    const line = raw.subarray(y * (stride + 1), (y + 1) * (stride + 1))
    assert.equal(line[0], 0, '扫描线 filter 必须为 0')
    Buffer.from(line.subarray(1)).copy(pixels, y * stride)
  }
  return { width, height, pixels }
}

function fakeMaskImageData(w, h) {
  const data = new Uint8ClampedArray(w * h * 4)
  for (let i = 0; i < w * h; i += 1) {
    data[(i * 4)] = ((i * 37) + 11) % 256
    data[(i * 4) + 1] = ((i * 71) + 29) % 256
    data[(i * 4) + 2] = ((i * 113) + 47) % 256
    data[(i * 4) + 3] = i % 3 === 0 ? 0 : 255 // 选区内 alpha=0，RGB 故意非黑
  }
  return { data }
}

function assertPixelsMatch(imageData, decoded) {
  assert.equal(decoded.width, 7)
  assert.equal(decoded.height, 5)
  for (let i = 0; i < 7 * 5; i += 1) {
    for (let c = 0; c < 4; c += 1) {
      assert.equal(decoded.pixels[(i * 4) + c], imageData.data[(i * 4) + c],
        `像素 ${i} 通道 ${c} 不一致（尤其 alpha=0 区 RGB 不能被清零）`)
    }
  }
}

test('M9 UI 主遮罩 PNG：alpha=0 选区内 RGB 仍等于原图，不再被 canvas 预乘清零', async () => {
  const imageData = fakeMaskImageData(7, 5)
  const bytes = await encodeMaskPngBytes(imageData, 7, 5)
  assertPixelsMatch(imageData, decodeRgbaPng(bytes))
  // 静态红线：主遮罩不再经过 putImageData → convertToBlob 的预乘往返
  assert.ok(!client.includes('context.putImageData(image, 0, 0)'), '主遮罩绝不能回写 canvas')
  assert.ok(client.includes('encodeMaskPngBytes(image, rect.width, rect.height)'))
})

test('M10 无 CompressionStream 时 stored-deflate 兜底仍是合法 PNG', async () => {
  const saved = globalThis.CompressionStream
  globalThis.CompressionStream = undefined
  try {
    const imageData = fakeMaskImageData(7, 5)
    const bytes = await encodeMaskPngBytes(imageData, 7, 5)
    assertPixelsMatch(imageData, decodeRgbaPng(bytes))
  } finally {
    globalThis.CompressionStream = saved
  }
})
