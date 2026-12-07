/* v1.7.13 · OBJ / DAE 与 STL 同等：归「文件」类，剪影可预览，可外开
 *
 * 老板 2026-12-07：截图里 biang_1230.dae / biang_1230.obj 没有出现在资产台，
 * 「dae / obj 也和 stl 一样收录进文件」。
 *
 * 链路与 STL 完全一致：文件画廊收下 → 卡片/浮层走宿主 preview op →
 * Python 把三角面投影成白底黑剪影 SVG → 浮层可外开本机 3D 软件。
 *
 * OBJ 用纯文本解析（v/f、多边形、负索引），DAE 用标准库 ElementTree 读
 * COLLADA，并按 library_visual_scenes 的 node 变换把网格贴到世界坐标。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { scanGallery } from '../host/scan.js'
import { DEFAULTS, MACHINE_FILE_EXTS } from '../host/constants.js'
import { PREVIEW_EXTS, renderPreview } from '../host/preview.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const CLIENT = fs.readFileSync(path.join(ROOT, 'client.js'), 'utf8')
const PY = fs.readFileSync(path.join(ROOT, 'host', 'preview_render.py'), 'utf8')

/** 100×100×10 的薄板，6 个四边形面。 */
function plateQuads(size = 100, thick = 10) {
  const a = 0
  const b = size
  return [
    [[a, a, thick], [b, a, thick], [b, b, thick], [a, b, thick]],
    [[a, a, 0], [a, b, 0], [b, b, 0], [b, a, 0]],
    [[a, a, 0], [b, a, 0], [b, a, thick], [a, a, thick]],
    [[b, a, 0], [b, b, 0], [b, b, thick], [b, a, thick]],
    [[b, b, 0], [a, b, 0], [a, b, thick], [b, b, thick]],
    [[a, b, 0], [a, a, 0], [a, a, thick], [a, b, thick]],
  ]
}

/** 用正索引 + 四边形写 OBJ（顺便覆盖多边形扇形三角化）。 */
function objText(quads) {
  const lines = ['# dsh-gallery test', 'o plate']
  for (const q of quads) for (const v of q) lines.push(`v ${v[0]} ${v[1]} ${v[2]}`)
  quads.forEach((q, i) => {
    const base = i * 4 + 1
    lines.push(`f ${base}/1 ${base + 1}/1 ${base + 2}/1 ${base + 3}/1`)
  })
  return lines.join('\n') + '\n'
}

/** 一个三角形，两份：一份在原点，一份由 instance_node 平移到 x=100。 */
const DAE = `<?xml version="1.0" encoding="utf-8"?>
<COLLADA xmlns="http://www.collada.org/2005/11/COLLADASchema" version="1.4.1">
  <library_geometries>
    <geometry id="g1"><mesh>
      <source id="g1-pos"><float_array id="g1-pos-arr" count="9">0 0 0 20 0 0 20 20 0</float_array>
        <technique_common><accessor source="#g1-pos-arr" count="3" stride="3"/></technique_common></source>
      <vertices id="g1-vtx"><input semantic="POSITION" source="#g1-pos"/></vertices>
      <triangles count="1"><input semantic="VERTEX" source="#g1-vtx" offset="0"/><p>0 1 2</p></triangles>
    </mesh></geometry>
  </library_geometries>
  <library_nodes>
    <node id="shared"><translate>100 0 0</translate><instance_geometry url="#g1"/></node>
  </library_nodes>
  <library_visual_scenes>
    <visual_scene id="sc">
      <node id="root">
        <instance_geometry url="#g1"/>
        <instance_node url="#shared"/>
      </node>
    </visual_scene>
  </library_visual_scenes>
</COLLADA>
`

/** 从剪影 SVG 里取所有 polygon 顶点的 x 跨度（px）。 */
function spanX(svg) {
  let min = Infinity
  let max = -Infinity
  for (const m of svg.matchAll(/points="([^"]+)"/g)) {
    for (const pair of m[1].trim().split(/\s+/)) {
      const x = Number(pair.split(',')[0])
      if (Number.isFinite(x)) {
        if (x < min) min = x
        if (x > max) max = x
      }
    }
  }
  return { min, max, span: max - min }
}

test('T1 白名单：OBJ / DAE 归文件画廊，不进图片画廊', () => {
  for (const ext of ['.obj', '.dae']) {
    assert.ok(DEFAULTS.fileExtensions.includes(ext), `文件画廊必须收下 ${ext}`)
    assert.ok(!DEFAULTS.extensions.includes(ext), `图片扫描白名单不能收 ${ext}`)
    assert.ok(PREVIEW_EXTS.has(ext), `宿主预览必须认 ${ext}，否则卡片拿不到缩略图`)
  }
})

test('T2 渲染层：OBJ / DAE 各有解析器，共用同一套剪影与上限', () => {
  assert.ok(PY.includes('def read_obj(path: str):'), '要有 OBJ 解析')
  assert.ok(PY.includes('def read_dae(path: str):'), '要有 DAE 解析')
  assert.ok(PY.includes('def write_silhouette(tris, dst: str, kind: str) -> int:'),
    '三维格式共用同一段剪影渲染，观感必须一致')
  assert.ok(PY.includes('def render_obj(src: str, dst: str) -> int:'), '要有 OBJ 渲染入口')
  assert.ok(PY.includes('def render_dae(src: str, dst: str) -> int:'), '要有 DAE 渲染入口')
  assert.ok(PY.includes('if argv[0] == "--obj":'), '命令行要能分派 --obj')
  assert.ok(PY.includes('if argv[0] == "--dae":'), '命令行要能分派 --dae')
  assert.ok(PY.includes('_mat_mul') && PY.includes('instance_geometry'),
    'DAE 必须按 node 变换把几何贴到世界坐标，否则多部件会叠在一起')
})

test('T3 前端：OBJ / DAE 与 STL 同一条预览链', () => {
  assert.ok(CLIENT.includes("const DG_MESH_EXTS = new Set(['.stl', '.obj', '.dae'])"),
    '三维格式集中成 DG_MESH_EXTS')
  assert.ok(CLIENT.includes("['.obj', 'drawing'], ['.dae', 'drawing']"), 'OBJ / DAE 与 CAD 同色')
  assert.ok(CLIENT.includes("['dae', '三维模型']"), '中文类型名要有人认得出「三维模型」')
  assert.ok(CLIENT.includes('DG_MESH_EXTS.has(cardExt)'), '卡片判定要认三维格式')
  assert.ok(CLIENT.includes("const DRAWING_EXTS = new Set(['dxf', 'dwg', 'stl', 'obj', 'dae'])"),
    '点击要走图纸链路（先浮层）')
  assert.ok(CLIENT.includes("if (DG_MESH_EXTS.has('.' + ext)) {"), '交付/引用分区同样走浮层')
})

test('T7 .obj 必须从机器文件清单里摘掉（编译器 .obj 与三维 .obj 撞名）', () => {
  assert.ok(!MACHINE_FILE_EXTS.has('.obj'),
    '.obj 是 Wavefront 三维模型，留在机器文件清单里会被交付/引用分区直接滤掉')
  assert.ok(MACHINE_FILE_EXTS.has('.o'), '真正的编译中间产物 .o 仍在清单里')
  const at = CLIENT.indexOf('const DG_MACHINE_FILE_RE')
  const re = CLIENT.slice(at, CLIENT.indexOf('\n', at))
  assert.ok(!/\|obj\|/.test(re), '前端机器文件正则不能含 obj，否则列表里照样看不到')
})

test('T4 实测扫描：OBJ / DAE 出现在文件资产，不混进图片资产', async () => {
  const tmp = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'dsh-mesh-'))
  try {
    const assets = path.join(tmp, 'assets')
    await fs.promises.mkdir(assets, { recursive: true })
    await fs.promises.writeFile(path.join(assets, 'plate.obj'), objText(plateQuads()))
    await fs.promises.writeFile(path.join(assets, 'plate.dae'), DAE)
    const settings = path.join(tmp, 'settings.json')
    await fs.promises.writeFile(settings, JSON.stringify({ roots: [assets] }))

    const config = { settingsFile: settings, windowHours: 24 * 365 }
    const files = await scanGallery(config, 'file', 'global', '', 1)
    const rels = [...(files.items ?? []), ...(files.groups ?? []).flatMap((g) => g.files ?? [])]
      .map((f) => String(f.relPath).toLowerCase())
    assert.ok(rels.some((r) => r.endsWith('plate.obj')), '文件画廊必须扫到 plate.obj')
    assert.ok(rels.some((r) => r.endsWith('plate.dae')), '文件画廊必须扫到 plate.dae')

    const images = await scanGallery(config, 'image', 'global', '', 1)
    const wrong = [...(images.items ?? []), ...(images.groups ?? []).flatMap((g) => g.files ?? [])]
      .filter((f) => /\.(obj|dae)$/i.test(String(f.relPath)))
    assert.equal(wrong.length, 0, '图片画廊不能收三维模型')
  } finally {
    await fs.promises.rm(tmp, { recursive: true, force: true })
  }
})

test('T5 实测渲染 OBJ：四边形扇形三角化、白底黑剪影、两档都能出图', async (t) => {
  const tmp = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'dsh-obj-'))
  const file = path.join(tmp, 'plate.obj')
  const quads = plateQuads()
  await fs.promises.writeFile(file, objText(quads))
  try {
    const r = await renderPreview(file, {}, 'thumb')
    if (r.ok !== true && r.reason === 'no-python') {
      t.skip('本机没有可用的 Python，跳过渲染实测')
      return
    }
    assert.equal(r.ok, true, '渲染必须成功：' + String(r.reason ?? ''))
    assert.ok(r.svg.includes('fill="#fff"'), '必须自带白色背景')
    assert.ok(r.svg.includes('fill="#000"'), '剪影必须是黑色填充')
    assert.equal((r.svg.match(/<polygon/g) || []).length, quads.length * 2,
      '每个四边形拆成 2 个三角面')
    const span = spanX(r.svg)
    assert.ok(span.span > 700, '图形要铺满画布，不能退化成一个小点')
    const zoom = await renderPreview(file, {}, 'zoom')
    assert.equal(zoom.ok, true, '放大档同样要能出图')
  } finally {
    await fs.promises.rm(tmp, { recursive: true, force: true })
  }
})

test('T6 实测渲染 DAE：node 变换生效，两个实例不能叠在一起', async (t) => {
  const tmp = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'dsh-dae-'))
  const file = path.join(tmp, 'plate.dae')
  await fs.promises.writeFile(file, DAE)
  try {
    const r = await renderPreview(file, {}, 'thumb')
    if (r.ok !== true && r.reason === 'no-python') {
      t.skip('本机没有可用的 Python，跳过渲染实测')
      return
    }
    assert.equal(r.ok, true, '渲染必须成功：' + String(r.reason ?? ''))
    assert.equal((r.svg.match(/<polygon/g) || []).length, 2, '两个实例 = 两个三角面')
    // 平移没生效时两个三角形完全重叠，宽度只有 20 单位；生效后是 120 单位 →
    // 归一化铺满画布（900 - 2×40 = 820px）。用 700px 做分界足够稳。
    const span = spanX(r.svg)
    assert.ok(span.span > 700, `instance_node 的平移必须生效（实测跨度 ${span.span.toFixed(1)}px）`)
  } finally {
    await fs.promises.rm(tmp, { recursive: true, force: true })
  }
})
