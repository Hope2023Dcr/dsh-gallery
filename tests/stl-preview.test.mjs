/* v1.7.9 · STL 归「文件」类：按 CAD 的同一套处理
 *
 * 老板 2026-12-07：stl 文件要收录到文件类，宿主原生打不开，
 * 「按照 CAD 文件的处理方式，可预览，可以调用原生软件打开」。
 *
 * 链路：文件画廊收下 .stl → 卡片/浮层走宿主 preview op →
 *       Python 把三角面投影成白底黑剪影 SVG → 浮层可外开本机 3D 软件。
 *
 * 这几条断言锁死「归文件类」「预览能出图」「点击不落到图片查看器」，
 * 并实测渲染结果不是空白（退化三角形会让整张图渲染成纯白，踩过）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { scanGallery } from '../host/scan.js'
import { DEFAULTS } from '../host/constants.js'
import { PREVIEW_EXTS, renderPreview } from '../host/preview.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const CLIENT = fs.readFileSync(path.join(ROOT, 'client.js'), 'utf8')
const PY = fs.readFileSync(path.join(ROOT, 'host', 'preview_render.py'), 'utf8')
const JS = fs.readFileSync(path.join(ROOT, 'host', 'preview.js'), 'utf8')

/** 造一个二进制 STL：6 个面、12 个三角面，100×100×10 的薄板。 */
function binaryStl(triangles) {
  const buf = Buffer.alloc(84 + triangles.length * 50)
  buf.write('dsh-gallery test solid', 0, 'ascii')
  buf.writeUInt32LE(triangles.length, 80)
  let off = 84
  for (const tri of triangles) {
    off += 12 // 法向留 0，渲染层只取顶点
    for (const v of tri) {
      buf.writeFloatLE(v[0], off)
      buf.writeFloatLE(v[1], off + 4)
      buf.writeFloatLE(v[2], off + 8)
      off += 12
    }
    off += 2
  }
  return buf
}

function cubeTriangles(size = 100, thick = 10) {
  const a = 0
  const b = size
  const z0 = 0
  const z1 = thick
  const quads = [
    [[a, a, z1], [b, a, z1], [b, b, z1], [a, b, z1]], // 正面
    [[a, a, z0], [a, b, z0], [b, b, z0], [b, a, z0]], // 背面
    [[a, a, z0], [b, a, z0], [b, a, z1], [a, a, z1]], // 侧面
    [[b, a, z0], [b, b, z0], [b, b, z1], [b, a, z1]],
    [[b, b, z0], [a, b, z0], [a, b, z1], [b, b, z1]],
    [[a, b, z0], [a, a, z0], [a, a, z1], [a, b, z1]],
  ]
  const tris = []
  for (const q of quads) {
    tris.push([q[0], q[1], q[2]])
    tris.push([q[0], q[2], q[3]])
  }
  return tris
}

test('T1 白名单：STL 归文件画廊，不进图片画廊', () => {
  assert.ok(DEFAULTS.fileExtensions.includes('.stl'), '文件画廊必须收下 .stl')
  assert.ok(!DEFAULTS.extensions.includes('.stl'), '图片扫描白名单不能收 .stl')
  assert.ok(PREVIEW_EXTS.has('.stl'), '宿主预览必须认 .stl，否则卡片拿不到缩略图')
})

test('T2 渲染层：正视剪影 + 独立三角形 + 不取整（取整会退化成一团空白）', () => {
  assert.ok(PY.includes('def render_stl(src: str, dst: str) -> int:'), '要有 STL 渲染函数')
  assert.ok(PY.includes('if argv[0] == "--stl":'), '命令行要能分派 --stl')
  assert.ok(PY.includes('axis = spans.index(min(spans))'), '观察方向自动取包围盒最短轴（平板看正面）')
  assert.ok(PY.includes('<polygon points="'), '每个三角面必须独立成元素：合并 path 会被 nonzero 规则互相抵消')
  assert.ok(PY.includes('%.1f'), '坐标必须保留小数 —— 字模三角面只有 1~2px，取整会全部退化')
  assert.ok(!PY.includes("'M%d %dL%d %dL%d %dZ'"), '不允许回到整数 path 方案')
  assert.ok(PY.includes('MAX_STL_TRIANGLES'), '要有面数上限，防止超大模型拖垮渲染')
})

test('T3 前端：STL 按文档卡预览，点击进浮层并可外开', () => {
  assert.ok(CLIENT.includes("const DG_MESH_EXTS = new Set(['.stl', '.obj', '.dae'])"),
    '三维格式必须集中成一个集合，STL 在其中')
  assert.ok(CLIENT.includes('DG_MESH_EXTS.has(cardExt)'), '卡片判定必须把 stl 当文档卡')
  assert.ok(CLIENT.includes("const DRAWING_EXTS = new Set(['dxf', 'dwg', 'stl', 'obj', 'dae'])"),
    'STL 必须并入图纸链路，点击先看浮层')
  assert.ok(CLIENT.includes("if (DG_MESH_EXTS.has('.' + ext)) {"), '交付/引用分区也要走三维预览分支')
  assert.ok(CLIENT.includes("['.stl', 'drawing']"), 'STL 与 CAD 同色（图纸类）')
  assert.ok(CLIENT.includes('DG_MESH_EXTS.has(drawingPreview.extension)'),
    '浮层里要能识别三维格式做专属提示与外开按钮')
  assert.ok(CLIENT.includes('stlPreviewTip'), '要说明这是正视剪影，不是完整 3D')
})

test('T4 实测扫描：STL 出现在文件资产，不混进图片资产', async () => {
  const tmp = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'dsh-stl-'))
  try {
    const assets = path.join(tmp, 'assets')
    await fs.promises.mkdir(assets, { recursive: true })
    await fs.promises.writeFile(path.join(assets, 'demo.stl'), binaryStl(cubeTriangles()))
    const settings = path.join(tmp, 'settings.json')
    await fs.promises.writeFile(settings, JSON.stringify({ roots: [assets] }))

    const config = { settingsFile: settings, windowHours: 24 * 365 }
    const files = await scanGallery(config, 'file', 'global', '', 1)
    const hit = [...(files.items ?? []), ...(files.groups ?? []).flatMap((g) => g.files ?? [])]
      .find((f) => String(f.relPath).toLowerCase().endsWith('demo.stl'))
    assert.ok(hit !== undefined, '文件画廊必须扫到 demo.stl')

    const images = await scanGallery(config, 'image', 'global', '', 1)
    const wrong = [...(images.items ?? []), ...(images.groups ?? []).flatMap((g) => g.files ?? [])]
      .find((f) => String(f.relPath).toLowerCase().endsWith('demo.stl'))
    assert.equal(wrong, undefined, '图片画廊不能收 STL')
  } finally {
    await fs.promises.rm(tmp, { recursive: true, force: true })
  }
})

test('T5 实测渲染：出白底黑剪影，面数与输入一致，两档 variant 都不空白', async (t) => {
  const tmp = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'dsh-stl-render-'))
  const file = path.join(tmp, 'cube.stl')
  const tris = cubeTriangles()
  await fs.promises.writeFile(file, binaryStl(tris))
  try {
    const r = await renderPreview(file, {}, 'thumb')
    if (r.ok !== true && r.reason === 'no-python') {
      t.skip('本机没有可用的 Python，跳过渲染实测')
      return
    }
    assert.equal(r.ok, true, '渲染必须成功：' + String(r.reason ?? ''))
    assert.ok(r.svg.includes('fill="#fff"'), '必须自带白色背景')
    assert.ok(r.svg.includes('fill="#000"'), '剪影必须是黑色填充')
    assert.equal((r.svg.match(/<polygon/g) || []).length, tris.length, '每个三角面一个 polygon')
    assert.ok(/\d\.\d/.test(r.svg), '坐标必须带小数，否则细三角形退化后整张图空白')
    const zoom = await renderPreview(file, {}, 'zoom')
    assert.equal(zoom.ok, true, '放大档同样要能出图')
  } finally {
    await fs.promises.rm(tmp, { recursive: true, force: true })
  }
})
