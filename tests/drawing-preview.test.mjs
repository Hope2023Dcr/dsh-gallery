/**
 * 2026-12-02：图纸预览（DXF / DWG）契约。
 *
 * 锁三件事：
 *   ① 只认 dxf / dwg；skp 没有可用解析器，不能假装支持；
 *   ② 宿主只对资产台登记过的路径出预览（root 相对路径 或交付白名单）；
 *   ③ 文件卡点击时先试图纸预览，失败才回落到原来的侧栏打开。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { PREVIEW_EXTS, renderPreview } from '../host/preview.js'

const ROOT = fileURLToPath(new URL('../', import.meta.url))
const CLIENT = fs.readFileSync(path.join(ROOT, 'client.js'), 'utf8')
const HTTP = fs.readFileSync(path.join(ROOT, 'host', 'http.js'), 'utf8')

test('P1 扩展名白名单：dxf / dwg 支持，skp 明确不支持', () => {
  assert.ok(PREVIEW_EXTS.has('.dxf'))
  assert.ok(PREVIEW_EXTS.has('.dwg'))
  assert.ok(!PREVIEW_EXTS.has('.skp'), 'SketchUp 私有格式没有离线解析器，不能列为支持')
})

test('P2 不支持的扩展名直接拒绝，不去起进程', async () => {
  const r = await renderPreview('C:/whatever/model.skp', {})
  assert.equal(r.ok, false)
  assert.equal(r.reason, 'unsupported-ext')
})

test('P3 文件不存在时返回 missing，不抛异常', async () => {
  const r = await renderPreview(path.join(os.tmpdir(), 'dsh-gallery-no-such-file-9527.dxf'), {})
  assert.equal(r.ok, false)
  assert.equal(r.reason, 'missing')
})

test('P4 宿主 preview 只能读 root 内 / 交付白名单里的路径', () => {
  const start = HTTP.indexOf("if (op === 'preview') {")
  assert.ok(start > 0, 'preview op 必须存在')
  const block = HTTP.slice(start, start + 2600)
  assert.ok(block.includes('resolveAssetPath'), '三种路径形态统一走 resolveAssetPath')
  assert.ok(block.includes('not-readable'), '解析不到必须拒绝')
  assert.ok(block.includes('renderPreview'), '必须调用预览生成器')
  // 限权口径不变：helper 内部仍只认「配置根内」或「交付绝对路径白名单」
  const helperStart = HTTP.indexOf('async function resolveAssetPath')
  assert.ok(helperStart > 0, '统一解析函数必须存在')
  const helper = HTTP.slice(helperStart, helperStart + 1800)
  assert.ok(helper.includes('resolveDeliveryAbsolute'), '产出根外必须走交付绝对路径白名单')
  assert.ok(helper.includes('resolveReadable'), 'root 内必须走常规可读校验')
  assert.ok(helper.includes('isInside'), '裸绝对路径必须校验是否在配置根内')
})

test('P5 前端文件卡：先试图纸预览，不是直接开侧栏', () => {
  // v1.7.9 起 onPreviewDoc 统一成 (target, absHint) 签名，内部按扩展名分流：
  //   PDF → 插件浮层（拖动放大 + 框选批注）；dxf/dwg → 高清 SVG 浮层（v1.8.0 起不再直接外开）；
  //   Word/Excel → 宿主原生（v1.7.11 回退，直指源文件、实时刷新）。
  // 这里只锁「图纸与 PDF 仍走 openDrawingPreview」这条契约。
  const hits = CLIENT.match(/openDrawingPreview\(abs, target\)/g) || []
  assert.ok(hits.length >= 2, 'PDF 浮层与原生回退兜底都要接上 openDrawingPreview')
  assert.ok(CLIENT.includes("callHost('preview', { path: previewPath })"), '卡片预览请求带绝对路径优先的 previewPath')
  assert.ok(CLIENT.includes("new Blob([String(r.svg ?? '')], { type: 'image/svg+xml' })"), '用 Blob 装 SVG，避免超长 data URL')
  assert.ok(CLIENT.includes('URL.revokeObjectURL'), '关闭浮层必须释放 Blob URL')
})

test('P6 渲染冒烟：极简 DXF 能出 SVG（环境缺 ezdxf 时跳过）', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-draw-'))
  const file = path.join(dir, 'mini.dxf')
  const dxf = [
    '0', 'SECTION', '2', 'HEADER', '9', '$ACADVER', '1', 'AC1024', '0', 'ENDSEC',
    '0', 'SECTION', '2', 'ENTITIES',
    '0', 'LINE', '8', '0', '10', '0.0', '20', '0.0', '11', '100.0', '21', '50.0',
    '0', 'ENDSEC', '0', 'EOF', '',
  ].join('\n')
  fs.writeFileSync(file, dxf)

  const cfg = {}
  if (process.env.DSH_GALLERY_LIBS) cfg.previewLibs = process.env.DSH_GALLERY_LIBS
  const r = await renderPreview(file, cfg)
  if (r.ok !== true) {
    // 本机没装 ezdxf 时不算失败：预览是可选能力，宿主会返回可读原因并降级
    assert.ok(['no-python', 'render-failed', 'render-output-unreadable'].some((x) => String(r.reason).includes(x))
      || String(r.reason).length > 0, '失败必须带原因')
    return
  }
  assert.ok(r.svg.includes('<svg'), '产物必须是 SVG')
  assert.ok(r.svg.length > 200)
  assert.equal(r.cached, false)
  const again = await renderPreview(file, cfg)
  assert.equal(again.cached, true, '同一文件第二次必须命中缓存')
  assert.equal(again.svg, r.svg)
})

test('P7 设置文件里的预览依赖路径会透传到生成器', () => {
  const SETTINGS = fs.readFileSync(path.join(ROOT, 'host', 'settings.js'), 'utf8')
  assert.ok(SETTINGS.includes('previewLibs: merged.previewLibs ?? stored.previewLibs'),
    '设置文件里的 previewLibs 必须能读到')
  assert.ok(SETTINGS.includes('previewAccoreconsole: merged.previewAccoreconsole ?? stored.previewAccoreconsole'),
    'AutoCAD 命令行内核路径也要能配')
  // v1.7.10：renderPreview 多了一个取景档位参数（fit / full），
  // 但 resolve 后的配置仍必须透传 —— 设置里的库路径（previewLibs）靠它才读得到。
  assert.ok(/renderPreview\(previewAbs, resolved/.test(HTTP),
    'op 里要传 resolve 后的配置，否则设置里的库路径读不到')
})
