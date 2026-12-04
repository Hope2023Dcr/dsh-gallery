/**
 * 2026-11-16 区域感知回归。
 *
 * 背景（真机实测）：用户在产出台里框了一块区域，跟助手说「框选区域的字母改为小雨点」。
 * 助手拿不到框的位置，翻 feedback.json / frames.json / 临时目录 7 次、花了 97 秒
 * 才发现框在哪，又花 150 秒自己写 PIL 反解坐标 —— 整轮 328 秒。
 *
 * 这里的断言全部钉「把坐标变成助手能直接吃的东西」这条链路：
 *   · 落盘形态（region 包一层）与内存形态都要认，认错了坐标就是 0×0
 *   · 归一化 → 整图像素矩形，必须与前端 maskPixelRect 一致
 *   · 遮罩口径：全尺寸、RGB 留原图、选区内 alpha=0、严格二值
 *   · python 不可用时降级成「只给坐标」，绝不能抛异常把模型这一轮废掉
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  imageSizeOf, maskPixelRect, flattenAnnotation, annotationsFor,
  describeAnnotation, expandBox, materializeRegions, materializeMaskRegion,
  resolvePython, __setPythonForTest, REGION_LIMITS,
} from '../host/regions.js'
import { buildContextToolDefinition, buildRegionsToolDefinition, renderRegions, REGIONS_TOOL_NAME } from '../host/tools.js'

function tmpDir(tag) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `dg-regions-${tag}-`))
}

/** 造一张最小合法 PNG 头（只要 IHDR 就够 imageSizeOf 用）。 */
function fakePng(width, height) {
  const b = Buffer.alloc(33)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0)
  b.writeUInt32BE(13, 8)
  b.write('IHDR', 12, 'ascii')
  b.writeUInt32BE(width, 16)
  b.writeUInt32BE(height, 20)
  return b
}

/** 造一张最小 GIF 头。 */
function fakeGif(width, height) {
  const b = Buffer.alloc(32)
  b.write('GIF89a', 0, 'ascii')
  b.writeUInt16LE(width, 6)
  b.writeUInt16LE(height, 8)
  return b
}

// ---------------- 尺寸解析 ----------------

test('R1 PNG 尺寸：从 IHDR 直接读，不依赖任何图像库', () => {
  assert.deepEqual(imageSizeOf(fakePng(940, 769)), { width: 940, height: 769, format: 'png' })
  assert.deepEqual(imageSizeOf(fakePng(1, 1)), { width: 1, height: 1, format: 'png' })
})

test('R1 GIF 尺寸：小端 16 位', () => {
  assert.deepEqual(imageSizeOf(fakeGif(320, 240)), { width: 320, height: 240, format: 'gif' })
})

test('R1 认不出的格式返回 null，不抛错', () => {
  assert.equal(imageSizeOf(Buffer.from('not an image at all, just text')), null)
  assert.equal(imageSizeOf(Buffer.alloc(0)), null)
  assert.equal(imageSizeOf(null), null)
})

// ---------------- 归一化 → 像素矩形 ----------------

test('R2 maskPixelRect：与前端同算法，40%/29%/24%/19% 落在 940×769 上', () => {
  const r = maskPixelRect({ x: 0.40, y: 0.29, w: 0.24, h: 0.19 }, 940, 769)
  assert.deepEqual(
    { x: r.x, y: r.y, w: r.w, h: r.h },
    { x: 376, y: 223, w: 226, h: 146 },
  )
  assert.equal(r.width, 940, 'width/height 是整图尺寸，不是框尺寸')
  assert.equal(r.height, 769)
})

test('R2 maskPixelRect：越界框自动收回图内，宽高至少 1', () => {
  const r = maskPixelRect({ x: 0.95, y: 0.95, w: 0.5, h: 0.5 }, 100, 100)
  assert.ok(r.x + r.w <= 100, '不能超出右边界')
  assert.ok(r.y + r.h <= 100, '不能超出下边界')
  assert.ok(r.w >= 1 && r.h >= 1)
  const tiny = maskPixelRect({ x: 0, y: 0, w: 0, h: 0 }, 100, 100)
  assert.equal(tiny.w, 1, '零宽也要留 1 像素，否则裁剪会炸')
  assert.equal(tiny.h, 1)
})

test('R2 maskPixelRect：脏数据当 0 处理，不产生 NaN', () => {
  const r = maskPixelRect({ x: 'abc', y: null, w: undefined, h: NaN }, 50, 50)
  assert.ok(Number.isFinite(r.x) && Number.isFinite(r.y) && Number.isFinite(r.w))
  assert.equal(r.x, 0)
})

// ---------------- 两种形态都要认（这次最容易翻车的地方） ----------------

test('R3 落盘形态：坐标套在 region 里也要读出来', () => {
  // feedback.json 里实际存的就是这一种（client.js 的 toStoredAnnot）
  const stored = {
    id: 'a1',
    note: '把字母改掉',
    region: { x: 0.4, y: 0.29, w: 0.24, h: 0.19, shape: 'polygon', polygon: [[0.4, 0.48], [0.64, 0.29], [0.64, 0.4], [0.4, 0.52]] },
    markedAt: 123,
  }
  const flat = flattenAnnotation(stored)
  assert.ok(flat !== null, '必须认出落盘形态，认不出就等于框丢了')
  assert.equal(flat.x, 0.4)
  assert.equal(flat.y, 0.29)
  assert.equal(flat.shape, 'polygon')
  assert.equal(flat.note, '把字母改掉')
  assert.equal(flat.polygon.length, 4)
})

test('R3 内存形态：坐标平铺也能读，shape 缺省按矩形', () => {
  const flat = flattenAnnotation({ x: 0.1, y: 0.2, w: 0.3, h: 0.4 })
  assert.equal(flat.x, 0.1)
  assert.equal(flat.shape, 'rect')
})

test('R3 坐标不是数字的批注直接丢掉，不制造 0×0 幽灵框', () => {
  assert.equal(flattenAnnotation({ note: '只有说明没有坐标' }), null)
  assert.equal(flattenAnnotation(null), null)
  assert.equal(flattenAnnotation('字符串'), null)
})

test('R4 annotationsFor：多框整组取回，顺序不变', () => {
  const fb = {
    'a/b.png': {
      action: 'annotate',
      region: { x: 0.5, y: 0.5, w: 0.1, h: 0.1 },
      annotations: [
        { region: { x: 0.1, y: 0.1, w: 0.2, h: 0.2 }, note: '第一处' },
        { region: { x: 0.5, y: 0.5, w: 0.1, h: 0.1 }, note: '第二处' },
      ],
    },
  }
  const list = annotationsFor(fb, 'a/b.png')
  assert.equal(list.length, 2, '一张图上多框必须全给，只给最后一个等于丢信息')
  assert.equal(list[0].note, '第一处')
  assert.equal(list[1].x, 0.5)
})

test('R4 annotationsFor：反斜杠路径也能命中；老格式只有顶层 region 时退回一条', () => {
  const fb = {
    'a/b.png': { action: 'annotate', region: { x: 0.2, y: 0.3, w: 0.1, h: 0.1 } },
  }
  const list = annotationsFor(fb, 'a\\b.png')
  assert.equal(list.length, 1, '老格式（只记了单条 region）不能丢')
  assert.equal(list[0].x, 0.2)
})

test('R4 annotationsFor：没批注 / 文件空 / 传入垃圾都返回空数组', () => {
  assert.deepEqual(annotationsFor({}, 'x.png'), [])
  assert.deepEqual(annotationsFor(null, 'x.png'), [])
  assert.deepEqual(annotationsFor({ 'x.png': null }, 'x.png'), [])
})

// ---------------- 裁剪框外扩 ----------------

test('R5 expandBox：默认外扩一圈，且绝不越出图边', () => {
  const size = { width: 940, height: 769 }
  const box = expandBox({ x: 376, y: 223, w: 226, h: 146 }, size)
  assert.ok(box.x < 376, '左侧要外扩')
  assert.ok(box.y < 223, '上方要外扩')
  assert.ok(box.x + box.w > 376 + 226, '右侧要外扩')
  assert.ok(box.x >= 0 && box.y >= 0)
  assert.ok(box.x + box.w <= 940 && box.y + box.h <= 769)
})

test('R5 expandBox：框贴着左上角时不出现负坐标', () => {
  const box = expandBox({ x: 0, y: 0, w: 20, h: 20 }, { width: 100, height: 100 })
  assert.equal(box.x, 0, '贴边必须收回，负坐标会让 PIL 裁剪抛错')
  assert.equal(box.y, 0)
  assert.ok(box.w >= REGION_LIMITS.CROP_MARGIN_MIN_PX)
})

// ---------------- 描述一条批注 ----------------

test('R6 describeAnnotation：百分比保留一位小数，像素矩形同时给，点为 0 尺寸也不炸', () => {
  const d = describeAnnotation({ x: 0.4, y: 0.29, w: 0.24, h: 0.19, note: '改字母' }, 0, { width: 940, height: 769 })
  assert.equal(d.index, 1)
  assert.equal(d.xPct, 40)
  assert.equal(d.wPct, 24)
  assert.equal(d.px.w, 226)
  assert.equal(d.note, '改字母')
  const zero = describeAnnotation({ x: 0.1, y: 0.1, w: 0.1, h: 0.1 }, 0, null)
  assert.equal(zero.px.w, 0, '尺寸未知时像素给 0，百分比仍然可用')
})

// ---------------- 降级路径（绝不抛异常） ----------------

test('R7 python 不可用：降级成只给坐标，不抛错也不假装有裁剪图', async () => {
  __setPythonForTest('')
  const dir = tmpDir('deg')
  const img = path.join(dir, 'x.png')
  fs.writeFileSync(img, fakePng(100, 50))
  const out = await materializeRegions({
    absPath: img,
    annotations: [{ x: 0.1, y: 0.2, w: 0.3, h: 0.4 }],
    withCrop: true,
  })
  assert.equal(out.ok, true, '降级也必须返回 ok，否则模型这一轮直接废')
  assert.ok(out.degraded !== '', '要明说降级了')
  assert.equal(out.regions.length, 1)
  assert.equal(out.regions[0].cropPath, '', '没有 python 就不该给假路径')
  assert.equal(out.image.width, 100, '尺寸解析是本地的，不靠 python')
  __setPythonForTest(undefined)
})

test('R7 没有批注：直接说明，不跑 python', async () => {
  __setPythonForTest('')
  const out = await materializeRegions({ absPath: path.join(os.tmpdir(), 'nope.png'), annotations: [] })
  assert.deepEqual(out.regions, [])
  assert.ok(out.degraded.includes('没有任何框选批注'))
  __setPythonForTest(undefined)
})

// ---------------- 工具面 ----------------

test('R8 gallery_regions 工具名与参数对得上', () => {
  const def = buildRegionsToolDefinition({ roots: [], settingsFile: '' })
  assert.equal(def.name, REGIONS_TOOL_NAME)
  assert.equal(typeof def.output.render, 'function', '宿主强制要求 output.render 是函数')
  assert.ok(def.description.includes('不要自己去找'), '说明书必须有这句，否则模型还会回去翻文件')
  assert.ok(def.parameters.properties.relPath)
  assert.ok(def.parameters.properties.withMask)
})

test('R8 renderRegions：绝对路径必须写在正文里，模型才看得见', () => {
  const [out] = renderRegions({}, {
    absPath: 'G:\\a\\b.png',
    image: { width: 940, height: 769 },
    regions: [{
      index: 1, shape: 'polygon', pointCount: 4,
      px: { x: 376, y: 223, w: 226, h: 146 },
      xPct: 40, yPct: 29, wPct: 24, hPct: 19,
      note: '改字母',
      cropPath: 'C:\\tmp\\region-01.png',
      cropBox: { x: 349, y: 205, w: 280, h: 182 },
      maskPath: '',
    }],
  })
  assert.ok(out.text.includes('C:\\tmp\\region-01.png'), '裁剪图路径必须在正文')
  assert.ok(out.text.includes('376'), '像素位置必须给')
  assert.ok(out.text.includes('改字母'), '用户说明不能丢')
  assert.ok(out.text.includes('read_image'), '要告诉模型下一步怎么用')
})

test('R8 renderRegions：零区域时给提示而不是空白', () => {
  const [out] = renderRegions({}, { regions: [], hint: '这张图上没有任何框选批注。' })
  assert.ok(out.text.includes('没有任何框选批注'))
})

// ---------------- gallery_context 带批注摘要 ----------------

test('R9 gallery_context：当前图上有框选时，摘要必须出现在正文里', async () => {
  const dir = tmpDir('ctx')
  const settingsFile = path.join(dir, 'dsh-gallery.json')
  fs.writeFileSync(settingsFile, '{}', 'utf8')
  // 造一份「用户刚看过 b.png 且框了一块」的状态
  const { writeContext } = await import('../host/context.js')
  await writeContext(settingsFile, {
    relPath: 'b.png', absPath: path.join(dir, 'b.png'), name: 'b.png', category: 'unknown',
  })
  fs.writeFileSync(path.join(dir, 'dsh-gallery-feedback.json'), JSON.stringify({
    schema: 1,
    feedback: {
      'b.png': {
        action: 'annotate',
        annotations: [{
          note: '把字母改成小雨点',
          region: { x: 0.4, y: 0.29, w: 0.24, h: 0.19, shape: 'polygon', polygon: [[0.4, 0.48], [0.64, 0.29], [0.64, 0.4], [0.4, 0.52]] },
        }],
      },
    },
  }), 'utf8')
  const def = buildContextToolDefinition({ settingsFile, roots: [dir] })
  const value = await def.execute()
  assert.equal(value.annotationCount, 1, '摘要条数要算对，否则模型以为没框')
  assert.equal(value.annotations[0].xPct, 40)
  assert.equal(value.annotations[0].shape, 'polygon')
  assert.equal(value.annotations[0].pointCount, 4)
  assert.ok(value.text.includes('框了 1 处区域'), '正文要明说框了几处')
  assert.ok(value.text.includes('gallery_regions'), '正文要直接指向区域工具，别让模型瞎猜')
})

test('R9 gallery_context：没有框选时不能凭空冒出批注段落', async () => {
  const dir = tmpDir('ctx0')
  const settingsFile = path.join(dir, 'dsh-gallery.json')
  fs.writeFileSync(settingsFile, '{}', 'utf8')
  const { writeContext } = await import('../host/context.js')
  await writeContext(settingsFile, {
    relPath: 'c.png', absPath: path.join(dir, 'c.png'), name: 'c.png', category: 'unknown',
  })
  const def = buildContextToolDefinition({ settingsFile, roots: [dir] })
  const value = await def.execute()
  assert.equal(value.annotationCount, 0)
  assert.deepEqual(value.annotations, [])
  assert.equal(value.text.includes('框了'), false, '没框就别提框')
})

// ---------------- 有 python 时的真活儿（有就测，没有就跳过） ----------------

test('R10 真裁剪 + 真遮罩：有 python 时产出的遮罩必须严格二值、RGB 留原图', async () => {
  const python = await resolvePython()
  if (python === null) {
    // 本机没装 PIL 也不该让整轮测试挂：这不是代码错
    assert.ok(true, '本机没有可用 python，跳过真活儿断言')
    return
  }
  const dir = tmpDir('real')
  const img = path.join(dir, 'src.png')
  // 造一张 60×40 的纯色 PNG（python 那边要真能打开）
  const py = python
  const { execFileSync } = await import('node:child_process')
  execFileSync(py, ['-c', [
    'import sys',
    'from PIL import Image',
    `Image.new("RGB", (60, 40), (10, 120, 200)).save(sys.argv[1])`,
  ].join('\n'), img], { timeout: 15000 })

  const out = await materializeRegions({
    absPath: img,
    annotations: [{ x: 0.25, y: 0.25, w: 0.5, h: 0.5 }],
    withCrop: true,
    withMask: true,
  })
  assert.equal(out.ok, true)
  assert.equal(out.degraded, '', `不该降级：${out.degraded}`)
  const r = out.regions[0]
  assert.ok(fs.existsSync(r.cropPath), '裁剪图必须真落盘')
  assert.ok(fs.existsSync(r.maskPath), '遮罩必须真落盘')
  assert.equal(imageSizeOf(fs.readFileSync(r.cropPath)).width > 30, true, '裁剪图要比框大一圈')

  const probe = execFileSync(py, ['-c', [
    'import sys, json',
    'from PIL import Image',
    'import numpy as np',
    'm = np.array(Image.open(sys.argv[1]))',
    'print(json.dumps({"size": list(Image.open(sys.argv[1]).size),',
    '  "alpha": sorted(set(np.unique(m[:,:,3]).tolist())),',
    '  "inside": int((m[:,:,3]==0).sum())}))',
  ].join('\n'), r.maskPath], { timeout: 15000, encoding: 'utf8' })
  const info = JSON.parse(probe.trim().split('\n').pop())
  assert.deepEqual(info.size, [60, 40], '遮罩必须全尺寸，不是裁剪块')
  assert.deepEqual(info.alpha, [0, 255], 'alpha 必须严格二值，中间值会让 ComfyUI 出羽化边')
  assert.ok(info.inside > 0, '选区内必须有 alpha=0 的像素（= 待重绘区）')
})

/* ============================================================
 * 2026-11-16 追加：用户「已经画好遮罩」这条路
 *
 * 真机事实（turn 7，8 分 39 秒）：用户在产出台右键逐点填充并导出了遮罩，
 * 遮罩文件就在产出目录里，gallery_context 也把路径给了模型 ——
 * 但模型没有「一次拿到范围 + 裁剪图」的通道，自己写 PIL 量 alpha 像素、
 * 画包围盒、放大看图，光确认「框住的是哪个字」就耗掉三分半钟。
 * 这里的断言钉住：有遮罩就直接给范围与裁剪图，且正文必须劝阻自检。
 * ============================================================ */

test('R11 有现成遮罩：一次给出包围盒与裁剪图，不需要模型自己量', async () => {
  const { execFileSync } = await import('node:child_process')
  const py = await resolvePython()
  if (py === null) return // 本机没 python 就跳过，不误报
  const dir = tmpDir('maskreal')
  const img = path.join(dir, 'base.png')
  const mask = path.join(dir, 'base-mask.png')
  execFileSync(py, ['-c', [
    'import sys',
    'from PIL import Image',
    'w, h = 40, 30',
    'Image.new("RGB", (w, h), (200, 200, 200)).save(sys.argv[1])',
    'mk = Image.new("RGBA", (w, h), (200, 200, 200, 255))',
    'for x in range(15, 25):',
    '    for y in range(10, 20):',
    '        mk.putpixel((x, y), (200, 200, 200, 0))',
    'mk.save(sys.argv[2])',
  ].join('\n'), img, mask], { timeout: 15000 })

  const out = await materializeMaskRegion({ absPath: img, maskPath: mask, withCrop: true })
  assert.equal(out.ok, true)
  assert.equal(out.region !== null, true, `遮罩必须能读出来：${out.degraded}`)
  assert.deepEqual(out.region.px, { x: 15, y: 10, w: 10, h: 10 }, '包围盒必须精确到像素')
  assert.equal(out.region.pixelCount, 100, '选区内像素数 = 10×10')
  assert.ok(fs.existsSync(out.region.cropPath), '裁剪图必须真落盘')
  assert.ok(out.region.cropBox.w > 10, '裁剪图要比遮罩区大一圈，才看得清框的是哪个字')
})

test('R11 遮罩尺寸与原图不一致：明说原因，不当成空遮罩糊过去', async () => {
  const { execFileSync } = await import('node:child_process')
  const py = await resolvePython()
  if (py === null) return
  const dir = tmpDir('maskbad')
  const img = path.join(dir, 'base.png')
  const mask = path.join(dir, 'bad-mask.png')
  execFileSync(py, ['-c', [
    'import sys',
    'from PIL import Image',
    'Image.new("RGB", (40, 30), (200, 200, 200)).save(sys.argv[1])',
    'Image.new("RGBA", (20, 10), (0, 0, 0, 0)).save(sys.argv[2])',
  ].join('\n'), img, mask], { timeout: 15000 })

  const out = await materializeMaskRegion({ absPath: img, maskPath: mask })
  assert.equal(out.ok, true, '失败也要 ok，不能把模型这一轮废掉')
  assert.equal(out.region, null)
  assert.match(out.degraded, /不一致/, '要说清是尺寸对不上，不是「没选区」')
})

test('R11 没有 python：遮罩这条路也只降级，不抛错', async () => {
  __setPythonForTest('')
  const out = await materializeMaskRegion({ absPath: 'G://a//b.png', maskPath: 'G://a//b-mask.png' })
  assert.equal(out.ok, true)
  assert.equal(out.region, null)
  assert.ok(out.degraded !== '')
  __setPythonForTest(undefined)
})

test('R12 工具真跑：只有遮罩没有批注时，也要报「现成遮罩可直接用」', async () => {
  const { execFileSync } = await import('node:child_process')
  const { writeContext } = await import('../host/context.js')
  const py = await resolvePython()
  if (py === null) return
  const dir = tmpDir('masktool')
  const settings = path.join(dir, 'dsh-gallery.json')
  fs.writeFileSync(settings, '{}', 'utf8')
  const img = path.join(dir, 'shot.png')
  const mask = path.join(dir, 'shot-mask.png')
  execFileSync(py, ['-c', [
    'import sys',
    'from PIL import Image',
    'Image.new("RGB", (60, 40), (180, 180, 180)).save(sys.argv[1])',
    'mk = Image.new("RGBA", (60, 40), (180, 180, 180, 255))',
    'for x in range(20, 40):',
    '    for y in range(10, 25):',
    '        mk.putpixel((x, y), (180, 180, 180, 0))',
    'mk.save(sys.argv[2])',
  ].join('\n'), img, mask], { timeout: 15000 })

  await writeContext(settings, {
    relPath: 'shot.png', absPath: img, name: 'shot.png',
    category: 'input', maskAbsPath: mask,
  })

  const def = buildRegionsToolDefinition({ settingsFile: settings })
  const value = await def.execute({})
  assert.equal(value.found, true, '有遮罩就必须算找到了，不能说「用户没框过」')
  assert.equal(value.source, 'mask', '要走遮罩分支，而不是批注分支')
  assert.equal(value.maskAbsPath, mask)
  assert.equal(value.regions.length, 1)
  assert.equal(value.regions[0].shape, 'mask')
  assert.deepEqual(value.regions[0].px, { x: 20, y: 10, w: 20, h: 15 })

  const text = def.output.render({}, value)[0].text
  assert.ok(text.includes(mask), '遮罩绝对路径必须在正文里')
  assert.match(text, /已经手动画好遮罩/)
  assert.match(text, /直接用/, '要明说直接用，别让模型再去校验')
  assert.match(text, /不要.*(量|算|逐像素)/s, '必须劝阻自检')
})
