/* v1.7.7 · CAD 白底黑线 + 非缩放描边：卡片 1px / 放大 2px
 *
 * 老板反馈：脚本直写的 biang_1230.dxf（无 $ACADVER、无 AcDbPolyline 子类标记）
 * 严格模式和 recover 都打不开，浮层只能显示「暂时无法预览」；同时线宽要分档：
 * 缩略图 1px 细线，点开放大 2px 粗线。
 *
 * 这几条断言锁死配色/描边配置、两档 variant 与缓存失效标记，防止以后改回去。
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { svgWithStrokeWidth } from '../host/preview.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const PY = fs.readFileSync(path.join(ROOT, 'host', 'preview_render.py'), 'utf8')
const JS = fs.readFileSync(path.join(ROOT, 'host', 'preview.js'), 'utf8')
const CLIENT = fs.readFileSync(path.join(ROOT, 'client.js'), 'utf8')
const HTTP = fs.readFileSync(path.join(ROOT, 'host', 'http.js'), 'utf8')

test('C1 渲染层强制黑线 + 白背景', () => {
  assert.ok(PY.includes('from ezdxf.addons.drawing.config import Configuration, ColorPolicy, BackgroundPolicy'),
    '必须导入 ezdxf 配色配置')
  assert.ok(PY.includes('color_policy=ColorPolicy.BLACK'), '所有实体强制黑色')
  assert.ok(PY.includes('background_policy=BackgroundPolicy.WHITE'), '背景强制白色')
})

test('C2 config 传给 Frontend 而非 SVGBackend（ezdxf 1.4.5 API）', () => {
  const m = PY.match(/Frontend\(RenderContext\(doc\), backend, config=cfg\)/)
  assert.ok(m, 'config 必须传给 Frontend —— SVGBackend.__init__ 不接 config，传了会 TypeError')
})

test('C2b 非缩放描边：缓存里锁 1px 基准，放大请求才改 2px', () => {
  assert.ok(PY.includes("svg.replace('stroke-width:', 'vector-effect:non-scaling-stroke;stroke-width:')"),
    '必须注入 non-scaling-stroke，否则线宽随 SVG 缩放变亚像素')
  assert.ok(/re\.sub\(r'stroke-width:\\s\*\[\\d\.\]\+', 'stroke-width:1', svg\)/.test(PY),
    '缓存基准必须是 1px：卡片细线、放大再由宿主改 2px')
  const base = '.C1 {stroke: #000; vector-effect:non-scaling-stroke;stroke-width:1;fill: none;}'
  assert.equal(svgWithStrokeWidth(base, 'thumb'), base, '缩略图原样用 1px')
  assert.equal(svgWithStrokeWidth(base, 'zoom'),
    base.replace('stroke-width:1', 'stroke-width:2'), '放大浮层改 2px')
  assert.equal(svgWithStrokeWidth(base, undefined), base, '未指定 variant 时不能误加粗')
})

test('C2c 卡片与浮层分别带 variant，宿主解析后透传', () => {
  assert.ok(CLIENT.includes("callHost('preview', { path: previewPath, variant: 'thumb' })"),
    '文件卡必须显式要 1px 档')
  assert.ok((CLIENT.match(/variant: 'zoom'/g) || []).length >= 2,
    'PDF / 图纸浮层与文档兜底都要显式要 2px 档')
  assert.ok(HTTP.includes("String(body?.variant ?? '') === 'thumb' ? 'thumb' : 'zoom'"),
    '宿主必须把 variant 归一化，非法值退化到 2px')
  assert.ok(HTTP.includes('renderPreview(previewAbs, resolved, previewVariant)'),
    'variant 必须透传到预览生成器')
})

test('C2d 极简 DXF 兼容：补版本头与 AcDbPolyline 子类标记，不改源文件', () => {
  assert.ok(PY.includes('def normalize_minimal_dxf(src: str) -> str:'), '要有极简 DXF 补齐函数')
  assert.ok(PY.includes('("9", "$ACADVER"), ("1", "AC1015")'), '无版本头时补 R2000')
  assert.ok(PY.includes('("100", "AcDbPolyline")'), 'LWPOLYLINE 缺的子类标记必须补上')
  assert.ok(PY.includes('tempfile.mkstemp(suffix=".dxf"'), '只能改临时副本，不能动用户源文件')
  assert.ok(PY.includes('doc, recovered = load_cad_doc(src)'), '渲染要走严格→recover→补齐三级回退')
})

test('C3 缓存名带描边版本标记，旧缓存自然失效', () => {
  assert.ok(JS.includes("const SVG_STYLE_TAG = '.ve1'"), '线宽基准从 2px 改 1px，缓存标记必须跟着换')
  const hits = JS.match(/key \+ SVG_STYLE_TAG \+ '\.svg'/g) || []
  assert.equal(hits.length, 2, '读缓存与写缓存两处都要带标记，否则会读旧写新')
  assert.ok(!JS.includes("key + '.svg'"), '不允许再有无标记的裸缓存名')
})
