/**
 * v0.14.7 纯色半透明选区填充回归（纯函数 + 静态契约）
 *   node --test tests/mask-fill.test.mjs
 *
 * 老板 2026-11-12 拍板：多点区域遮罩要能生成纯色（红 / 绿 / 蓝）半透明填充。
 * 落点 = 界面选区可切色 + 额外导出一张「原图叠加纯色半透明选区」的预览 PNG。
 * 20:22 再定版：填充 0.4 / 轮廓 0.7 / 轮廓视觉宽度 1.5px；
 * 界面 SVG 直接画 1.5px，导出预览图线宽按原图尺寸自适应，
 * 保证 DSH 把图转成 200×123 缩略图后轮廓仍约 1.5px、且不会糊住选区。
 *
 * 红线（上一轮实证，见 验证报告.md 第九 / 十一节）：
 *   主 alpha 遮罩必须继续是「RGB 原图 + alpha 二值（区内 0 / 区外 255）」，
 *   ComfyUI LoadImage 的 MASK = 1 - alpha/255 才能正确解析。
 *   彩色预览图是附加资产，只给人目视核对，绝不能替代主遮罩回填工作流。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { HTTP_SRC } from './_http-src.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8')
const client = read('client.js')
const httpJs = HTTP_SRC
const scanJs = read('host/scan.js')
const fbJs = read('host/feedback-text.js')

/** 从 client.js 里取常量真身，再抽纯函数真身，保证测的是要上线的代码。 */
const colorsDef = client.slice(
  client.indexOf('const MASK_FILL_COLORS ='),
  client.indexOf('const MASK_FILL_KEYS ='),
)
assert.ok(colorsDef.length > 50, '找不到颜色常量定义')
const MASK_FILL_COLORS = new Function(`${colorsDef}\nreturn MASK_FILL_COLORS`)()
const alphaDef = client.slice(
  client.indexOf('const MASK_FILL_ALPHA ='),
  client.indexOf('/** 未知颜色一律回落绿色'),
)
assert.ok(alphaDef.includes('MASK_STROKE_ALPHA'), '找不到透明度常量定义')
const { MASK_FILL_ALPHA, MASK_STROKE_ALPHA } =
  new Function(`${alphaDef}\nreturn { MASK_FILL_ALPHA, MASK_STROKE_ALPHA }`)()
const strokePxMatch = client.match(/const MASK_STROKE_PX = ([\d.]+)/)
assert.ok(strokePxMatch, '找不到轮廓线宽基准常量')
const MASK_STROKE_PX = Number(strokePxMatch[1])

function loadFn(marker, deps = {}) {
  const start = client.indexOf(marker)
  assert.ok(start >= 0, '找不到函数：' + marker)
  const end = client.indexOf('\n}', start)
  assert.ok(end > start, '函数边界异常：' + marker)
  const name = marker.match(/function (\w+)/)[1]
  const keys = Object.keys(deps)
  return new Function(...keys, `${client.slice(start, end + 2)}\nreturn ${name}`)(...keys.map((k) => deps[k]))
}

const maskFillColor = loadFn('function maskFillColor(key) {', { MASK_FILL_COLORS })
const maskFillRgba = loadFn('function maskFillRgba(key, alpha = MASK_FILL_ALPHA) {', {
  maskFillColor, MASK_FILL_ALPHA,
})
const maskStrokeWidth = loadFn('function maskStrokeWidth(width, height) {', { MASK_STROKE_PX })
const maskOverlayPath = loadFn('function maskOverlayPath(rect, polygonPx, colorKey) {', {
  MASK_FILL_COLORS, maskFillColor, maskFillRgba, maskStrokeWidth,
  MASK_FILL_ALPHA, MASK_STROKE_ALPHA,
})

test('F1 三色常量：红 / 绿 / 蓝，未知值与原型链脏值一律回落绿色', () => {
  assert.deepEqual(MASK_FILL_COLORS.green.rgb, [94, 214, 150])
  assert.deepEqual(MASK_FILL_COLORS.red.rgb, [239, 68, 68])
  assert.deepEqual(MASK_FILL_COLORS.blue.rgb, [59, 130, 246])
  assert.equal(maskFillColor('red').label, '红')
  assert.equal(maskFillColor('blue').label, '蓝')
  assert.equal(maskFillColor('green').label, '绿')
  assert.equal(maskFillColor('nope').label, '绿')
  assert.equal(maskFillColor('__proto__').label, '绿')
  assert.equal(maskFillColor(undefined).label, '绿')
})

test('F2 maskFillRgba：默认填充 0.4，轮廓 0.7，界面与预览图共用同一函数', () => {
  assert.equal(MASK_FILL_ALPHA, 0.4)
  assert.equal(MASK_STROKE_ALPHA, 0.7)
  assert.equal(MASK_STROKE_PX, 1.5)
  assert.equal(maskFillRgba('green'), 'rgba(94, 214, 150, 0.4)')
  assert.equal(maskFillRgba('red', MASK_STROKE_ALPHA), 'rgba(239, 68, 68, 0.7)')
  assert.equal(maskFillRgba('blue', 0.12), 'rgba(59, 130, 246, 0.12)')
  assert.equal(maskFillRgba('__proto__'), 'rgba(94, 214, 150, 0.4)')
})

test('F3 maskOverlayPath：多边形优先，矩形回落；坐标是原图像素', () => {
  const rect = { x: 10, y: 20, w: 30, h: 40, width: 100, height: 100 }
  const poly = [[1, 2], [30, 2], [30, 30], [1, 30]]
  const a = maskOverlayPath(rect, poly, 'red')
  assert.equal(a.key, 'red')
  assert.equal(a.label, '红')
  assert.equal(a.rgba, 'rgba(239, 68, 68, 0.4)')
  assert.equal(a.strokeRgba, 'rgba(239, 68, 68, 0.7)')
  assert.equal(a.strokeWidth, 6, '100×100 小图按 6px 下限描边')
  assert.deepEqual(a.points, poly)
  assert.equal(a.rect, null)
  const b = maskOverlayPath(rect, null, 'blue')
  assert.equal(b.points, null)
  assert.deepEqual(b.rect, { x: 10, y: 20, w: 30, h: 40 })
  assert.equal(b.key, 'blue')
  const c = maskOverlayPath(rect, [[1, 2]], 'green')
  assert.equal(c.points, null, '少于 3 点不能当多边形，回落矩形')
  assert.equal(maskOverlayPath(rect, poly, '__proto__').key, 'green')
})

test('F4 界面：三色色板 + 中英文案 + 闭合时把颜色带进批注', () => {
  assert.match(client, /polyFillColor: '填充色：'/)
  assert.match(client, /polyFillColor: 'Fill:'/)
  assert.match(client, /data-gallery-poly-colors/)
  assert.match(client, /data-gallery-poly-color': k/)
  for (const color of ['green', 'red', 'blue']) {
    assert.ok(client.includes(`${color}: { rgb:`), '缺少颜色：' + color)
  }
  assert.match(client, /maskFillRgba\(fillColor, ready \? MASK_FILL_ALPHA : 0\.12\)/)
  assert.match(client, /stroke: maskFillRgba\(a\.fillColor, MASK_STROKE_ALPHA\)/)
  assert.match(client, /fill: maskFillRgba\(a\.fillColor, MASK_FILL_ALPHA\)/)
  assert.match(client, /const \[fillColor, setFillColor\] = React\.useState\('green'\)/)
  assert.match(client, /runExportMask\(\{[\s\S]{0,400}fillColor,/)
  assert.match(client, /\.dg-polyColorBtn\.is-active/)
  // 已保存的多边形批注也按当时颜色画实心块，不退化成外接矩形
  assert.match(client, /if \(a\.shape === 'polygon'\)/)
})

test('F5 主遮罩契约不变：彩色预览走独立画布，alpha 仍逐像素二值', () => {
  assert.match(client, /maskOverlayPath\(rect, polygonPx, annotation\?\.fillColor\)/)
  assert.ok(client.includes('previewCanvas = new OffscreenCanvas(rect.width, rect.height)'))
  assert.ok(client.includes('previewCtx.drawImage(bitmap, 0, 0)'))
  assert.ok(client.includes('previewCtx.fill()'))
  assert.ok(client.includes('overlay: overlayData'))
  // 主画布仍然只改 alpha，RGB 一像素不动
  assert.ok(client.includes('data[(i * 4) + 3] = alpha[i]'))
  assert.ok(client.includes("data[((py * rect.width) + px) * 4 + 3] = maskAlphaAt(px, py, rect)"))
  assert.ok(client.includes("data: url.slice(url.indexOf(',') + 1)"))
  // 预览画布绝不写回主遮罩
  assert.ok(!client.includes('previewCtx.putImageData'))
  // 0.7 轮廓只画在预览画布：主遮罩画布（变量名 context）没有任何 stroke
  assert.ok(client.includes('previewCtx.strokeStyle = fill.strokeRgba'))
  assert.ok(client.includes('previewCtx.lineWidth = fill.strokeWidth'))
  assert.ok(client.includes('previewCtx.stroke()'))
  assert.ok(!client.includes('context.stroke('), '主遮罩画布不能被描边污染')
})

test('F6 Host：预览图独立校验 / 白名单颜色 / 同目录落盘 / 元数据与返回值', () => {
  assert.ok(httpJs.includes("const overlayData = typeof body?.overlay === 'string' ? body.overlay : ''"))
  assert.ok(httpJs.includes("['green', 'red', 'blue'].includes(String(body?.fillColor ?? ''))"))
  assert.ok(httpJs.includes("['绿', '红', '蓝'].includes(String(body?.fillLabel ?? ''))"))
  assert.ok(httpJs.includes('overlayBuf.length > 24 * 1024 * 1024'))
  assert.ok(httpJs.includes('${stem}_${overlayLabel}填充预览.png'))
  assert.ok(httpJs.includes('overlayRelPath, fillColor: overlayColor'))
  assert.ok(httpJs.includes('overlayRelPath, overlayName: overlayNameFinal'))
  assert.ok(httpJs.includes('不登记成遮罩帧'))
  // 主遮罩仍登记为 kind:'mask'，预览图没有第二个登记
  assert.equal((httpJs.match(/kind: 'mask'/g) ?? []).length, 1)
  assert.ok(httpJs.includes('listCache.clear()'))
})

test('F7 双端草稿：预览路径随 maskOf 透传，明确「只用于目视核对」', () => {
  for (const [name, src] of [['client.js', client], ['feedback-text.js', fbJs], ['scan.js', scanJs]]) {
    assert.ok(src.includes('overlayRelPath'), name + ' 未透传 overlayRelPath')
  }
  assert.ok(client.includes('overlayRelPath: String(item.maskOf.overlayRelPath'))
  assert.ok(fbJs.includes('overlayRelPath: String(item.maskOf.overlayRelPath'))
  assert.ok(scanJs.includes('overlayRelPath: String(frame.overlayRelPath'))
  for (const [name, src] of [['client.js', client], ['feedback-text.js', fbJs]]) {
    assert.ok(src.includes('遮罩预览：'), name + ' 草稿缺预览说明')
    assert.ok(src.includes('仅用于目视核对选区位置；工作流请用上面的 RGBA 遮罩'),
      name + ' 草稿未声明预览图不能回填工作流')
  }
  // 源图反馈条目的兜底映射不能再把元数据压扁成只有 region
  assert.ok(client.includes("overlayRelPath: String(m?.overlayRelPath ?? '')"))
  assert.ok(client.includes('polygonPx: Array.isArray(m?.polygonPx) ? m.polygonPx : null'))
})

test('F8 轮廓线宽自适应：缩到 200px 长边后仍约 1.5px，且夹在 6–40px', () => {
  assert.equal(maskStrokeWidth(2034, 1249), 15, '羽毛球场原图 → 15px，缩略图里约 1.5px')
  assert.ok(Math.abs(maskStrokeWidth(2034, 1249) / (2034 / 200) - 1.5) < 0.05,
    '缩略图里的实际线宽应约等于 1.5px')
  assert.equal(maskStrokeWidth(1024, 1024), 8)
  assert.equal(maskStrokeWidth(100, 100), 6, '小图不低于 6px')
  assert.equal(maskStrokeWidth(8000, 8000), 40, '超大图不超过 40px')
  assert.equal(maskStrokeWidth(0, 0), 6)
  assert.equal(maskStrokeWidth('bad', null), 6, '脏尺寸不能算出 NaN')
  // 界面 SVG 用 non-scaling-stroke，线宽与预览图共用同一个 1.5px 基准常量
  assert.match(client, /strokeWidth: MASK_STROKE_PX, vectorEffect: 'non-scaling-stroke'/)
  assert.equal((client.match(/strokeWidth: MASK_STROKE_PX/g) ?? []).length, 2,
    '绘制中与已保存批注两处 SVG 描边都要用基准常量')
  // 矩形批注框线仍是固定 2px，不在本次调整范围，别被误伤
  assert.match(client, /stroke: color, strokeWidth: 2, vectorEffect: 'non-scaling-stroke'/)
  assert.ok(!/key: 'polyFill',[\s\S]{0,320}strokeWidth: 2,/.test(client),
    '绘制中的多边形不能残留固定 2px')
  assert.ok(!/key: 'fill',[\s\S]{0,320}strokeWidth: 2,/.test(client),
    '已保存的多边形不能残留固定 2px')
})
