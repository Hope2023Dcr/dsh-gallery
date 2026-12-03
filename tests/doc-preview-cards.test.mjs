/**
 * 2026-12-03：图纸 / PDF 预览与临时文件过滤。
 *
 * 老板实测三处问题：
 *   ① 「本次产出」第一张是 18cf6cb5-….tmp —— 工具写文件的临时页，不是产出；
 *   ② 点 dwg / dxf 卡片进的是图片查看器，一片空白（交付分区漏了文档预览分支）；
 *   ③ pdf 完全没接（宿主 contentTypeFor 没有 pdf，前端也没走 raw）。
 *
 * 这里锁住：临时后缀不进产出、三个格式都由文档预览接管、pdf 走原生阅读器。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { zstdCompressSync } from 'node:zlib'
import { scanGallery } from '../host/scan.js'
import { contentTypeFor } from '../host/media.js'

const ROOT = fileURLToPath(new URL('../', import.meta.url))
const CLIENT = fs.readFileSync(path.join(ROOT, 'client.js'), 'utf8')
const SCAN = fs.readFileSync(path.join(ROOT, 'host', 'scan.js'), 'utf8')

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')

function makeFixture() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-doc-'))
  const outRoot = path.join(base, '产出根')
  fs.mkdirSync(outRoot, { recursive: true })
  const work = path.join(base, '工作目录')
  fs.mkdirSync(work, { recursive: true })

  const png = path.join(work, '出图.png')
  const tmp = path.join(work, '18cf6cb5-ad27-419f-b98a-9d56c53a914f.tmp')
  const dwg = path.join(work, '平面图.dwg')
  const pdf = path.join(work, '方案.pdf')
  fs.writeFileSync(png, PNG)
  fs.writeFileSync(tmp, 'partial write')
  fs.writeFileSync(dwg, 'AC1032 fake dwg body')
  fs.writeFileSync(pdf, '%PDF-1.4 fake pdf body')

  const sessGroup = path.join(base, 'grp')
  const sessDir = path.join(sessGroup, 'g', 'session-doc')
  fs.mkdirSync(sessDir, { recursive: true })
  const start = Date.now() - 60_000
  const lines = [
    JSON.stringify({ type: 'session', version: 4, id: 'session-doc', cwd: work, createdAt: start }),
    JSON.stringify({
      type: 'tool/call',
      time: start + 3_000,
      data: {
        name: 'present',
        arguments: JSON.stringify({ files: [{ path: png }, { path: tmp }, { path: dwg }, { path: pdf }] }),
      },
    }),
  ].join('\n')
  fs.writeFileSync(path.join(sessDir, 'session.v4.jsonl.zstd'), zstdCompressSync(Buffer.from(lines, 'utf8')))

  const settingsFile = path.join(base, 'settings.json')
  fs.writeFileSync(settingsFile, JSON.stringify({ roots: [outRoot.replace(/\\/g, '/')] }))
  return { base, outRoot, sessGroup, settingsFile, png, tmp, dwg, pdf }
}

test('D1 临时后缀不进本次产出，正常文件照收', async () => {
  const f = makeFixture()
  try {
    const cfg = {
      roots: [f.outRoot.replace(/\\/g, '/')],
      settingsFile: f.settingsFile,
      sessionsDir: f.sessGroup,
    }
    const res = await scanGallery(cfg, 'file', 'session', 'session-doc', 1)
    const names = (res.delivered ?? []).map((d) => d.name)
    assert.ok(!names.includes('18cf6cb5-ad27-419f-b98a-9d56c53a914f.tmp'), '.tmp 是写文件中转页，不能算产出')
    assert.ok(names.includes('出图.png'), '正常产出不能被误伤')
    assert.ok(names.includes('平面图.dwg'), '图纸要留在产出里')
    assert.ok(names.includes('方案.pdf'), 'PDF 也要留在产出里')
    assert.equal(names.length, 3)
  } finally {
    fs.rmSync(f.base, { recursive: true, force: true })
  }
})

test('D2 临时后缀清单覆盖常见写文件中转', () => {
  for (const ext of ['.tmp', '.temp', '.part', '.partial', '.crdownload', '.download', '.filepart']) {
    assert.ok(SCAN.includes(`'${ext}'`), `${ext} 应该在过滤清单里`)
  }
})

test('D3 PDF 走原生阅读器：MIME 必须是 application/pdf', () => {
  assert.equal(contentTypeFor('.pdf'), 'application/pdf',
    '落到 octet-stream 时 iframe 会变成下载提示，不是预览')
  assert.equal(contentTypeFor('.dwg'), 'application/octet-stream', 'dwg 不归浏览器解析')
})

test('D4 前端：三个格式都交给文档预览接管，PDF 按页显示', () => {
  assert.ok(CLIENT.includes("ext !== '.dxf' && ext !== '.dwg' && ext !== '.pdf'"),
    'dxf / dwg / pdf 都要进文档预览')
  assert.ok(CLIENT.includes("const mode = ext === '.pdf' ? 'pdf' : 'svg'"), 'PDF 单独走一页一张图')
  assert.ok(CLIENT.includes("r.kind === 'pdf' && Array.isArray(r.pages)"), 'PDF 取宿主渲好的每页图')
  assert.ok(CLIENT.includes("type: 'image/png'"), '每页 PNG 用 Blob 装，避免超长 data URL')
  assert.ok(CLIENT.includes("className: 'dg-drawingPages'"), '多页竖排显示')
  assert.ok(CLIENT.includes('URL.revokeObjectURL'), '关闭浮层必须逐页释放 Blob URL')
})

test('D4b 宿主：PDF 用 pypdfium2 渲图，不赌 Electron 自带阅读器', () => {
  const PREVIEW = fs.readFileSync(path.join(ROOT, 'host', 'preview.js'), 'utf8')
  const PY = fs.readFileSync(path.join(ROOT, 'host', 'preview_render.py'), 'utf8')
  assert.ok(PREVIEW.includes("new Set(['.dxf', '.dwg', '.pdf'])"), 'PDF 要在预览白名单里')
  assert.ok(PREVIEW.includes("if (ext === '.pdf') return renderPdf("), 'PDF 走独立分支')
  assert.ok(PREVIEW.includes('MAX_PDF_TOTAL_BYTES'), '多页要设总量上限，别把响应体拖爆')
  assert.ok(PY.includes('--pdf'), '渲染脚本要支持 PDF 模式')
  assert.ok(PY.includes('import pypdfium2'), '用 PDFium 渲染')
  assert.ok(!CLIENT.includes("className: 'dg-drawingPdf'"), '已放弃 iframe 方案')
})

test('D5 图纸 / PDF 卡不再让 <img> 去 fetchRaw', () => {
  assert.ok(CLIENT.includes("const isDocCard = cardExt === '.dxf' || cardExt === '.dwg' || cardExt === '.pdf'"))
  assert.ok(CLIENT.includes("if (isDocCard) {"),
    '文档卡直接进占位态，不发起必然失败的缩略图请求')
  assert.ok(CLIENT.includes("setState({ status: 'doc' })"), '占位态要设成 doc')
  assert.ok(CLIENT.includes("data-gallery-doc"), '占位要带类型标记，便于自检')
  assert.ok(CLIENT.includes("t('docPreviewHint')"), '卡片上要提示「点击预览」')
})

test('D6 三处卡片都接了 onPreviewDoc（分组 / 本次产出 / 引用资料）', () => {
  const hits = CLIENT.match(/onPreviewDoc: \(target\) => \{ openDrawingPreview\(target\?\.absPath \?\? '', target\) \}/g) || []
  assert.equal(hits.length, 3, '少一处就会出现「某些视图点图纸没反应」')
  assert.ok(CLIENT.includes("if (isDocCard && typeof onPreviewDoc === 'function') { onPreviewDoc(item); return }"),
    '点击必须优先走文档预览')
})

/* ===== 2026-12-03 追加：图纸 / PDF 浮层的滚轮缩放 =====
   老板要求「和查看图片一样，跟随鼠标滚轮放大」。这里锁住三件容易退化的事：
   ① 滚轮必须 preventDefault，否则会穿透去滚下面的网格；
   ② 缩放锚点必须是光标，不能是容器中心（放大后目标会跑掉）；
   ③ 平移绝不能写进 setState updater —— 严格模式跑两遍就偏（查看器踩过 15px 漂移）。 */

function sliceFrom(marker, size = 1100) {
  const at = CLIENT.indexOf(marker)
  assert.ok(at >= 0, `找不到 ${marker}`)
  return CLIENT.slice(at, at + size)
}

test('D7 滚轮以光标为不动点缩放', () => {
  assert.ok(CLIENT.includes('DRAWING_MAX_ZOOM'), '图纸要独立于图片查看器的缩放上限')
  assert.ok(CLIENT.includes("node.addEventListener('wheel', onWheel, { passive: false })"),
    'passive:false 才能 preventDefault，否则滚轮穿透去滚资产网格')
  assert.ok(CLIENT.includes('event.preventDefault()'), '拦下默认滚动')
  assert.ok(CLIENT.includes('const ax = event.clientX - rect.left + node.scrollLeft'),
    '锚点取光标在容器内的位置（含已滚动的偏移）')
  assert.ok(CLIENT.includes('const ay = event.clientY - rect.top + node.scrollTop'))
  assert.ok(CLIENT.includes('const factor = event.deltaY > 0 ? 1 / 1.18 : 1.18'))

  const zoomTo = sliceFrom('const zoomDrawingTo')
  assert.ok(!/setDrawingView\(\s*\(/.test(zoomTo), '平移不能在 setState updater 里算，严格模式会跑两遍')
  assert.ok(zoomTo.includes('drawingViewRef.current = { zoom, x: nx, y: ny }'),
    '算完先写镜像，连续滚轮下一帧才读得到最新倍率')
  assert.ok(zoomTo.includes('Math.min(DRAWING_MAX_ZOOM, Math.max(1, target))'), '下限 1 倍，上限封顶')
})

test('D8 放大后可拖动平移，双击复位', () => {
  assert.ok(CLIENT.includes('const onDrawingPointerDown = (event) =>'))
  assert.ok(CLIENT.includes('if (drawingViewRef.current.zoom <= 1) return'),
    '100% 时不接管指针，否则点一下就被当成拖动')
  assert.ok(CLIENT.includes('setPointerCapture(event.pointerId)'), '拖出容器也要跟手')
  assert.ok(CLIENT.includes('const onDrawingPointerMove = (event) =>'))
  assert.ok(CLIENT.includes('const onDrawingDoubleClick = (event) =>'))
  assert.ok(CLIENT.includes("if (drawingViewRef.current.zoom > 1) { resetDrawingView(); return }"),
    '双击在放大态回 100%')
  assert.ok(CLIENT.includes('zoomDrawingTo(2, event.clientX - rect.left, event.clientY - rect.top)'),
    '100% 时双击以光标为中心放大到 2 倍')
  assert.ok(CLIENT.includes("cursor: drawingView.zoom > 1 ? (drawingDragging ? 'grabbing' : 'grab') : 'default'"),
    '放大后给抓手指针')
})

test('D9 缩放控件与状态隔离', () => {
  assert.ok(CLIENT.includes("t('drawingZoomIn')") && CLIENT.includes("t('drawingZoomOut')"), '± 按钮')
  assert.ok(CLIENT.includes("Math.round(drawingView.zoom * 100) + '%'"), '显示当前百分比')
  assert.ok(CLIENT.includes('onClick: resetDrawingView'), '点百分比直接回 100%')
  assert.ok(CLIENT.includes("t('drawingZoomTip')"), '浮层里提示「滚轮缩放 · 拖动平移 · 双击复位」')
  // 换图纸必须复位，否则新图沿用上一张的平移，看着像没画全
  assert.ok(CLIENT.includes('resetDrawingView()') && CLIENT.includes('[t, resetDrawingView]'),
    '打开新图纸时复位，且进 openDrawingPreview 的依赖')
  // 与图片查看器的 viewRef 必须是两份，互不干扰
  assert.ok(!CLIENT.includes('drawingViewRef.current = viewRef.current'), '不能与查看器共用一份视图状态')
})

test('D10 多页 PDF 在 100% 时把滚轮让给浏览器翻页', () => {
  assert.ok(CLIENT.includes("const multiPage = drawingPreview.mode === 'pdf' && (drawingPreview.urls || []).length > 1"))
  assert.ok(CLIENT.includes('if (multiPage && cur.zoom === 1) return'), '还没放大时滚轮用来翻页更顺手')
  // 单图要撑满高度做「适应窗口」，PDF 页面栈要自然高度，否则第二页滚不到
  assert.ok(CLIENT.includes("drawingPreview.mode === 'pdf' ? { minHeight: '100%' } : { height: '100%' }"))
})

/**
 * 把 client.js 里的 zoomDrawingTo 原样取出来执行。
 * 比「断言源码里出现了某段字符串」强一层：公式真被改坏（比如 ratio 写反、少减一次 pan），
 * 这里的数值断言会直接红，而不是等老板滚轮一试才发现图往边上跑。
 */
function loadZoomDrawingTo() {
  const at = CLIENT.indexOf('const zoomDrawingTo = React.useCallback(')
  assert.ok(at >= 0, '找不到 zoomDrawingTo')
  const tail = CLIENT.slice(at)
  const end = tail.indexOf('}, [])')
  assert.ok(end > 0)
  const block = tail.slice(0, end + '}, [])'.length)
  const fakeReact = { useCallback: (fn) => fn }
  const ref = { current: { zoom: 1, x: 0, y: 0 } }
  let last = null
  const fn = new Function(
    'React', 'DRAWING_MAX_ZOOM', 'drawingViewRef', 'setDrawingView',
    `${block}; return zoomDrawingTo;`,
  )(fakeReact, 8, ref, (v) => { last = v })
  return { zoomDrawingTo: fn, ref, last: () => last }
}

test('D11 缩放不变量：光标下的内容点在缩放前后停在同一位置', () => {
  const { zoomDrawingTo, ref, last } = loadZoomDrawingTo()
  // 内容坐标 (300,200) 处的那个像素 —— 1 倍时看到的就是它
  const u = { x: 300, y: 200 }
  for (const target of [1.18, 2, 4, 8]) {
    zoomDrawingTo(target, 300, 200)
    const v = ref.current
    assert.equal(v.zoom, target)
    const screenX = v.x + v.zoom * u.x
    const screenY = v.y + v.zoom * u.y
    assert.ok(Math.abs(screenX - 300) < 1e-6, `${target} 倍时光标横向漂了 ${(screenX - 300).toFixed(3)}px`)
    assert.ok(Math.abs(screenY - 200) < 1e-6, `${target} 倍时光标纵向漂了 ${(screenY - 200).toFixed(3)}px`)
    // 状态必须同时推给 React（否则画面不动）和镜像 ref（否则下一次滚动读到旧值）
    assert.deepEqual(last(), v, 'setDrawingView 与镜像必须一致')
  }
  // 连续滚动十次：以每次 1.18 倍累积，锚点不能慢慢漂走
  const fresh = loadZoomDrawingTo()
  let z = 1
  for (let i = 0; i < 10; i += 1) {
    z = Math.min(8, z * 1.18)
    fresh.zoomDrawingTo(z, 300, 200)
    const v = fresh.ref.current
    assert.ok(Math.abs(v.x + v.zoom * u.x - 300) < 1e-6, `第 ${i + 1} 次滚动后开始漂`)
    assert.ok(Math.abs(v.y + v.zoom * u.y - 200) < 1e-6)
  }
  // 回 100% 必须把平移清零，否则再放大会从偏移位置起步
  zoomDrawingTo(1, 300, 200)
  assert.deepEqual(ref.current, { zoom: 1, x: 0, y: 0 })
  // 下限 1 倍、上限 8 倍
  zoomDrawingTo(0.3, 0, 0)
  assert.equal(ref.current.zoom, 1, '低于 1 倍没有意义，图会缩成一个小点')
  zoomDrawingTo(20, 0, 0)
  assert.equal(ref.current.zoom, 8)
})
