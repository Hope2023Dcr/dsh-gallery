/* v1.7.8 · SVG 资产归「文件」类 + 点击走宿主原生右侧栏
 *
 * 老板 2026-12-07 反馈：SVG 分到图片里、点击放大查看没反应，应该归文件、
 * 点击直接用宿主原生右侧栏打开。v1.7.6 先解决「看不见」（纳入白名单），
 * v1.7.8 再解决「归错类 / 点了没反应」。
 *
 * 同时锁住「组头有计数、展开却写没有资产」的可恢复入口。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { scanGallery, extractAssetInfo } from '../host/scan.js'
import { IMAGE_EXTS, VIEW_IMAGE_EXTS, DEFAULTS } from '../host/constants.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const client = fs.readFileSync(path.join(ROOT, 'client.js'), 'utf8')

test('S1 宿主白名单：SVG 归文件画廊，不归图片画廊', () => {
  assert.ok(IMAGE_EXTS.includes('.svg'), '协议层图片扩展名仍含 svg（矢量缩略图渲染需要）')
  assert.ok(!VIEW_IMAGE_EXTS.has('.svg'), 'read_image / present 不再把 SVG 当图片')
  assert.ok(!DEFAULTS.extensions.includes('.svg'), '默认图片扫描扩展名不能再含 svg')
  assert.ok(DEFAULTS.fileExtensions.includes('.svg'), '文件画廊必须收下 svg')
})

test('S2 前端：SVG 按文件卡渲染，点击走宿主原生右侧栏', () => {
  assert.ok(client.includes("const isImageCard = IMAGE_EXTS.includes(cardExt) && !isSvgCard"),
    'SVG 必须从图片卡判定里排除，按文件卡渲染（带类型徽标）')
  assert.ok(client.includes('const isSvgCard = cardExt === \'.svg\''), 'SVG 单独标记')
  assert.ok(client.includes('isDocCard || isTextCard || isSvgCard'), 'openSelf 必须把 SVG 送到 onPreviewDoc')
  assert.ok(client.includes("new Blob([blob], { type: 'image/svg+xml' })"), '缩略图仍按 image/svg+xml 包装')
  assert.ok(!client.includes('(png|jpg|jpeg|webp|gif|bmp|svg|avif|tif|tiff)'), '交付/引用分区的 SVG 不能再归图片类')
  assert.ok(client.includes('const openNativePreview = React.useCallback'), '要有直连宿主右侧栏的原生预览')
  assert.ok(client.includes("if (ext === 'svg' && openNativePreview(abs, item)) return true"),
    'openDrawingOrExternal 对 SVG 必须直连原生，而不是落进只认 dxf/dwg/pdf 的浮层')
  assert.ok(client.includes("if (fileExt === 'svg' && openNativePreview(abs, target)) return"),
    '文件卡的 onPreviewDoc 对 SVG 也必须直连原生')
})

test('S3 实测扫描：SVG 出现在文件资产，不混进图片资产', async () => {
  const tmp = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'dsh-svg-'))
  try {
    const assets = path.join(tmp, 'assets')
    await fs.promises.mkdir(assets, { recursive: true })
    await fs.promises.writeFile(path.join(assets, 'demo.svg'),
      '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="red"/></svg>')
    const settings = path.join(tmp, 'settings.json')
    await fs.promises.writeFile(settings, JSON.stringify({ roots: [assets] }))

    const config = { settingsFile: settings, windowHours: 24 * 365 }
    const files = await scanGallery(config, 'file', 'global', '', 1)
    const hit = [...(files.items ?? []), ...(files.groups ?? []).flatMap((g) => g.files ?? [])]
      .find((f) => String(f.relPath).toLowerCase().endsWith('demo.svg'))
    assert.ok(hit !== undefined, '文件画廊必须扫到 demo.svg')

    const images = await scanGallery(config, 'image', 'global', '', 1)
    const wrong = [...(images.items ?? []), ...(images.groups ?? []).flatMap((g) => g.files ?? [])]
      .find((f) => String(f.relPath).toLowerCase().endsWith('demo.svg'))
    assert.equal(wrong, undefined, '图片画廊不能再收 SVG')
  } finally {
    await fs.promises.rm(tmp, { recursive: true, force: true })
  }
})

test('S5 裸 SVG 文件名也算证据：bash 的 POSIX cd + write 脚本正文', () => {
  const tmp = path.resolve(os.tmpdir(), 'dsh-svg-evidence')
  const posix = `/${tmp.slice(0, 1).toLowerCase()}/${tmp.slice(2).replace(/\\/g, '/')}`
  const line = (name, args, time) => JSON.stringify({
    type: 'tool/call', time,
    data: { name, arguments: JSON.stringify(args) },
  })
  const logText = [
    line('ops_bash', { command: `cd ${posix} && ls -la biang_outline.svg` }, 1000),
    line('write', { path: path.join(tmp, 'make_svg.py'), content: '产出 biang_solid.svg 纯轮廓' }, 2000),
  ].join('\n')
  const assets = extractAssetInfo(logText, 0)
  for (const name of ['biang_outline.svg', 'biang_solid.svg']) {
    const info = assets.get(path.resolve(tmp, name))
    assert.ok(info !== undefined, `${name} 必须被登记为证据`)
    assert.equal(info.bashMentioned, true)
  }
})

test('S4 组里有条目却被分类开关筛空时，给出一键恢复而不是「没有资产」', () => {
  assert.ok(client.includes("groupFilteredEmpty: '本组有 {n} 项被当前分类筛选隐藏 · 点此全部显示'"))
  assert.ok(client.includes('allFiles.length > 0'), '只有组里真有条目才显示恢复入口')
  assert.ok(client.includes('[kind]: { final: true, input: true, intermediate: true, unknown: true }'),
    '点击要把四类开关全部打开')
})
