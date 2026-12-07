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
  // v1.7.13：白名单中间插了三维格式判定（DG_MESH_EXTS），不再是一条整串，逐项断言。
  for (const ext of ["'.dxf'", "'.dwg'", "'.pdf'"]) {
    assert.ok(CLIENT.includes(`ext !== ${ext}`), `dxf / dwg / pdf 都要进文档预览（缺 ${ext}）`)
  }
  assert.ok(CLIENT.includes("const mode = ext === '.pdf' ? 'pdf' : (isTextFile ? 'text'"),
    'PDF 单独走一页一张图，文本类单独走 text 模式（2026-12-03 卡片真预览）')
  assert.ok(CLIENT.includes("r.kind === 'pdf' && Array.isArray(r.pages)"), 'PDF 取宿主渲好的每页图')
  assert.ok(CLIENT.includes("type: 'image/png'"), '每页 PNG 用 Blob 装，避免超长 data URL')
  assert.ok(CLIENT.includes("className: 'dg-drawingPages'"), '多页竖排显示')
  assert.ok(CLIENT.includes('URL.revokeObjectURL'), '关闭浮层必须逐页释放 Blob URL')
})

test('D4b 宿主：PDF 用 pypdfium2 渲图，不赌 Electron 自带阅读器', () => {
  const PREVIEW = fs.readFileSync(path.join(ROOT, 'host', 'preview.js'), 'utf8')
  const PY = fs.readFileSync(path.join(ROOT, 'host', 'preview_render.py'), 'utf8')
  // v1.7.9：白名单加了 .stl，改成逐项断言 —— 不能再锁死整串字面量。
  for (const ext of ['.dxf', '.dwg', '.pdf', '.stl']) {
    assert.ok(PREVIEW.includes(`'${ext}'`), `${ext} 要在预览白名单里`)
  }
  assert.ok(/export const PREVIEW_EXTS = new Set\(\[/.test(PREVIEW), '预览白名单要集中声明')
  assert.ok(PREVIEW.includes("if (ext === '.pdf') return renderPdf("), 'PDF 走独立分支')
  assert.ok(PREVIEW.includes('MAX_PDF_TOTAL_BYTES'), '多页要设总量上限，别把响应体拖爆')
  assert.ok(PY.includes('--pdf'), '渲染脚本要支持 PDF 模式')
  assert.ok(PY.includes('import pypdfium2'), '用 PDFium 渲染')
  assert.ok(!CLIENT.includes("className: 'dg-drawingPdf'"), '已放弃 iframe 方案')
})

test('D5 图纸 / PDF 卡不再让 <img> 去 fetchRaw', () => {
  // v1.7.9：文档卡判定多了 .stl 并拆成两行，按「每个扩展名都在同一段判定里」断言。
  // v1.7.13：三维格式（stl/obj/dae）收进 DG_MESH_EXTS，改按集合断言。
  const docCardBlock = CLIENT.slice(
    CLIENT.indexOf('const isDocCard = cardExt'),
    CLIENT.indexOf('const isTextCard ='),
  )
  for (const ext of ['.dxf', '.dwg', '.pdf']) {
    assert.ok(docCardBlock.includes(`cardExt === '${ext}'`), `${ext} 必须是文档卡`)
  }
  assert.ok(docCardBlock.includes('DG_MESH_EXTS.has(cardExt)'),
    '三维格式（stl / obj / dae）必须是文档卡')
  // 2026-12-03：文档 / 文本卡改为懒加载真预览（PDF 首页 / 图纸 SVG / 文本片段），
  // 失败才退回 doc 占位 —— 占位不再是常态，只是兜底。
  assert.ok(CLIENT.includes("if (isDocCard || isTextCard) {"),
    '文档 / 文本卡要走真预览懒加载分支')
  assert.ok(CLIENT.includes("setState({ status: 'docready', url })"), '文档卡要出真预览图')
  assert.ok(CLIENT.includes("setState({ status: 'textready', snippet })"), '文本卡要出内容片段')
  assert.ok(CLIENT.includes("setState({ status: 'doc' })"), '失败要退回 doc 占位兜底')
  assert.ok(CLIENT.includes("data-gallery-doc"), '占位要带类型标记，便于自检')
  assert.ok(CLIENT.includes("t('docPreviewHint')"), '卡片上要提示「点击预览」')
})

test('D6 三处卡片都接了 onPreviewDoc（分组 / 本次产出 / 引用资料）', () => {
  // v1.7.9 起 onPreviewDoc 签名统一为 (target, absHint)，不再直接调 openDrawingPreview；
  // 分流在 onPreviewDoc 内部按扩展名做：PDF → 浮层、dxf/dwg → 外开、其余 → 宿主原生。
  // 这里锁「卡片点击都接上 onPreviewDoc」这条契约。
  const hits = CLIENT.match(/onPreviewDoc: \(target, absHint\) => \{/g) || []
  assert.ok(hits.length >= 2, '至少两处视图用统一签名 (target, absHint) 接上 onPreviewDoc')
  const all = CLIENT.match(/onPreviewDoc: \(target/g) || []
  assert.ok(all.length >= 3, '分组 / 本次产出 / 引用资料三处都要接上 onPreviewDoc（当前 ' + all.length + ' 处）')
  // 2026-12-07：SVG 按图片卡显示缩略图，但点击仍走宿主原生预览，条件里多了 isSvgCard。
  assert.ok(CLIENT.includes("if ((!isImageCard || isDocCard || isTextCard || isSvgCard) && typeof onPreviewDoc === 'function') {"),
    '点击必须优先走文档预览（非图片卡，或图片卡里属文档/文本/SVG 的）')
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
  // 2026-12-07 对齐 1.7.13 实现：滚轮改挂浮层根节点（原生 capture）、
  // 方向判定补 deltaX 兜底、依赖里必须带 drawingPreview（浮层是打开后才渲染的节点）。
  assert.ok(CLIENT.includes('DRAWING_MAX_ZOOM'), '图纸要独立于图片查看器的缩放上限')
  assert.ok(CLIENT.includes("layer.addEventListener('wheel', onWheel, { passive: false, capture: true })"),
    '挂在浮层根节点并 capture：滚轮落在标题栏、滚动条、提示条上也照样缩放')
  assert.ok(CLIENT.includes('event.preventDefault()'), '拦下默认滚动，否则穿透去滚资产网格')
  assert.ok(CLIENT.includes('zoomDrawingTo(cur * factor, event.clientX - rect.left, event.clientY - rect.top)'),
    '传光标在容器内的位置，滚动量由 zoomDrawingTo 内部并进去')
  assert.ok(CLIENT.includes('const factor = delta > 0 ? 1 / 1.18 : 1.18'), '滚轮一档 1.18 倍')
  assert.ok(CLIENT.includes('const delta = event.deltaY !== 0 ? event.deltaY : event.deltaX'),
    '触控板横滚 / 行模式的 deltaY 可能为 0，要退到 deltaX')
  assert.ok(CLIENT.includes('}, [drawingPreview, zoomDrawingTo])'),
    '依赖里必须带 drawingPreview：只挂一次的话浮层出现后 ref 还是 null，监听绑不上')

  const zoomTo = sliceFrom('const zoomDrawingTo', 4200)
  assert.ok(zoomTo.includes('ux: (node.scrollLeft + ax) / cur'), 'PDF / 文本按当前倍率反推内容坐标')
  assert.ok(zoomTo.includes('Math.min(DRAWING_MAX_ZOOM, Math.max(1, target))'), '下限 1 倍，上限封顶')
  assert.ok(zoomTo.includes('setDrawingZoom(zoom)'), '倍率要推给 React，否则画面不动')
  assert.ok(!/setDrawingZoom\(\s*\(/.test(zoomTo), '别在 setState updater 里碰 DOM，严格模式会跑两遍')
})

test('D8 放大后可拖动平移（写 transform），双击复位', () => {
  // 2026-12-07：平移从「拖滚动条」改成「写舞台 transform」——
  // 滚动那条路要求容器真产生溢出，宿主里溢出算不出来就变成「抓手变了、图不动」。
  assert.ok(CLIENT.includes("layer.addEventListener('pointerdown', onDown, true)"),
    '按下挂在浮层根节点上，原生 capture，不依赖 React 合成事件')
  assert.ok(CLIENT.includes("window.addEventListener('pointermove', move, true)"),
    'move 挂 window：拖出浮层、拖到标题栏上都跟手')
  assert.ok(CLIENT.includes('if (drawingZoomRef.current <= 1) return'),
    '100% 时不接管指针，否则点一下就被当成拖动')
  assert.ok(!CLIENT.includes('node.setPointerCapture('),
    '指针捕获后浏览器补发的边界事件会把拖动提前收尾')
  assert.ok(CLIENT.includes('applyDrawingPan(next)') && CLIENT.includes('translate3d('),
    '平移直接写舞台的 transform，不再依赖滚动溢出')
  assert.ok(CLIENT.includes('clampDrawingPan('), '平移量按「内容超出视口的一半」双向夹取，拖到头会停')
  assert.ok(CLIENT.includes('const onDrawingDoubleClick = (event) =>'))
  assert.ok(CLIENT.includes('if (drawingZoomRef.current > 1) { resetDrawingView(); return }'),
    '双击在放大态回 100%')
  assert.ok(CLIENT.includes('zoomDrawingTo(2, event.clientX - rect.left, event.clientY - rect.top)'),
    '100% 时双击以光标为中心放大到 2 倍')
  assert.ok(CLIENT.includes("cursor: drawingZoom > 1 ? (drawingDragging ? 'grabbing' : 'grab') : 'default'"),
    '放大后给抓手指针')
})

test('D9 缩放控件与状态隔离', () => {
  assert.ok(CLIENT.includes("t('drawingZoomIn')") && CLIENT.includes("t('drawingZoomOut')"), '± 按钮')
  assert.ok(CLIENT.includes("Math.round(drawingZoom * 100) + '%'"), '显示当前百分比')
  assert.ok(CLIENT.includes('onClick: resetDrawingView'), '点百分比直接回 100%')
  assert.ok(CLIENT.includes("t('drawingZoomTip')"), '浮层里提示「滚轮缩放 · 拖动平移 · 双击复位」')
  // 换图纸必须复位，否则新图沿用上一张的位置，看着像没画全
  assert.ok(CLIENT.includes('resetDrawingView()') && CLIENT.includes('[t, resetDrawingView]'),
    '打开新图纸时复位，且进 openDrawingPreview 的依赖')
  // 与图片查看器的缩放状态必须是两份
  assert.ok(!CLIENT.includes('drawingZoomRef.current = viewRef.current'), '不能与查看器共用一份缩放状态')
})

test('D10 多页 PDF 在 100% 时把滚轮让给浏览器翻页', () => {
  assert.ok(CLIENT.includes("const multiPage = preview.mode === 'pdf' && (preview.urls || []).length > 1"))
  assert.ok(CLIENT.includes('if (multiPage && cur === 1) return'), '还没放大时滚轮用来翻页更顺手')
  // 单图按倍率撑高，PDF 页面栈高度交给内容，否则每页会被按比例拉高、和自身宽高比打架
  assert.ok(CLIENT.includes("? { height: 'auto' }"))
  assert.ok(CLIENT.includes(": { height: (drawingZoom * 100) + '%' }"))
})

/**
 * 把 client.js 里的 zoomDrawingTo 原样取出来执行，并复刻 useLayoutEffect 里那一步
 * 「按锚点校正滚动位置」。
 * 比只用字符串断言强一层：公式真被改坏（少减一次 scroll、ratio 写反），
 * 这里的数值断言会直接红，而不是等老板滚轮一试才发现图往边上跑。
 *
 * 2026-12-07：图纸模式改走平移量（clampDrawingPan），滚动锚点只剩 PDF / 文本在用，
 * 所以这里固定成 pdf 模式来测那条仍存在的滚动不变量；平移那条见
 * tests/drawing-pan-transform.test.mjs。
 */
function loadZoomDrawingTo() {
  const at = CLIENT.indexOf('const zoomDrawingTo = React.useCallback(')
  assert.ok(at >= 0, '找不到 zoomDrawingTo')
  const tail = CLIENT.slice(at)
  const end = tail.indexOf('}, [])')
  assert.ok(end > 0)
  const block = tail.slice(0, end + '}, [])'.length)
  const fakeReact = { useCallback: (fn) => fn }
  const zoomRef = { current: 1 }
  const anchorRef = { current: null }
  const baseRef = { current: null }
  const panRef = { current: { x: 0, y: 0 } }
  const body = { scrollLeft: 0, scrollTop: 0, clientWidth: 1000, clientHeight: 700, querySelector: () => null }
  const fn = new Function(
    'React', 'DRAWING_MAX_ZOOM', 'drawingZoomRef', 'drawingAnchorRef', 'drawingBodyRef', 'drawingBaseRef',
    'clampDrawingPan', 'drawingPanRef', 'setDrawingPan', 'drawingPreviewRef', 'setDrawingZoom',
    `${block}; return zoomDrawingTo;`,
  )(fakeReact, 20, zoomRef, anchorRef, { current: body }, baseRef,
    (pan, max) => pan, panRef, () => {},
    { current: { mode: 'pdf', status: 'ready' } }, () => {})
  return {
    zoomDrawingTo: fn,
    body,
    zoom: () => zoomRef.current,
    /** 复刻 useLayoutEffect：尺寸更新后按锚点校正滚动 */
    flush() {
      const a = anchorRef.current
      if (a === null) return
      anchorRef.current = null
      body.scrollLeft = a.ux * zoomRef.current - a.ax
      body.scrollTop = a.uy * zoomRef.current - a.ay
    },
  }
}

test('D11 缩放不变量：光标下的内容点在缩放前后停在同一位置', () => {
  const v = loadZoomDrawingTo()
  // 1 倍、未滚动时光标落在 (300,200)，它对应的内容坐标就是 (300,200)
  const ux = 300
  const uy = 200
  for (const target of [1.18, 2, 5, 12]) {
    v.zoomDrawingTo(target, 300, 200)
    v.flush()
    assert.equal(v.zoom(), target)
    const screenX = ux * v.zoom() - v.body.scrollLeft
    const screenY = uy * v.zoom() - v.body.scrollTop
    assert.ok(Math.abs(screenX - 300) < 1e-6, `${target} 倍时光标横向漂了 ${(screenX - 300).toFixed(3)}px`)
    assert.ok(Math.abs(screenY - 200) < 1e-6, `${target} 倍时光标纵向漂了 ${(screenY - 200).toFixed(3)}px`)
  }
  // 连续滚轮十次：以每次 1.18 倍累积，锚点不能慢慢漂走
  const f = loadZoomDrawingTo()
  let z = 1
  for (let i = 0; i < 10; i += 1) {
    z *= 1.18
    f.zoomDrawingTo(z, 300, 200)
    f.flush()
    assert.ok(Math.abs(ux * f.zoom() - f.body.scrollLeft - 300) < 1e-6, `第 ${i + 1} 次滚动后开始漂`)
    assert.ok(Math.abs(uy * f.zoom() - f.body.scrollTop - 200) < 1e-6)
  }
  // 上下限：低于 1 倍图会缩成小点，高于上限会迷失
  f.zoomDrawingTo(0.2, 0, 0)
  assert.equal(f.zoom(), 1)
  f.zoomDrawingTo(999, 0, 0)
  assert.equal(f.zoom(), 20)
})

test('D12 放大靠布局尺寸，图纸平移靠 transform', () => {
  // 这是「放大了还清晰」的根：宽度按倍率给，浏览器按新尺寸重绘矢量内容。
  // 改回 transform: scale 就等于把光栅化结果拉大，倍数一高线条就成块（老板实测「仍是缩略图」）。
  assert.ok(CLIENT.includes("width: drawingPreview.mode === 'text' ? '100%' : (drawingZoom * 100) + '%'"),
    '宽度必须按倍率给（text 模式例外：文本走字号缩放，仍不是 transform）')
  assert.ok(CLIENT.includes("style: { fontSize: Math.round(13 * drawingZoom) + 'px' }"),
    '文本浮层放大靠字号重排，矢量一样清晰')
  assert.ok(CLIENT.includes(": { height: (drawingZoom * 100) + '%' }"), '单图高度同步撑开')
  assert.ok(!/scale\(\$\{drawingZoom/.test(CLIENT), '不能再用 transform: scale 拉伸')
  // 图纸放大后不再按百分比胀：交给 img 的 px 尺寸（百分比高度在宿主里没解析过）
  assert.ok(CLIENT.includes("width: 'auto', height: 'auto'"), '图纸放大后舞台交给 img 的 px 尺寸自己撑开')
  assert.ok(CLIENT.includes("maxWidth: 'none'") && CLIENT.includes("maxHeight: 'none'"),
    'max-* 必须放开，否则尺寸被压回「适应窗口」，画面看着不动')
  assert.ok(CLIENT.includes("alignItems: drawingPreview.mode === 'svg' || drawingZoom <= 1 ? 'center' : 'flex-start'"),
    '图纸始终居中（平移上限按「超出的那一半」算）：PDF / 文本放大后从左上起排，否则左 / 上边缘滚不到')
  assert.ok(CLIENT.includes('React.useLayoutEffect'), '滚动校正要在布局阶段做，否则会闪一帧')
  // 上限要够：A0 图纸适应窗口后是 1:35，八倍根本看不清标注
  assert.ok(/DRAWING_MAX_ZOOM = (\d+)/.test(CLIENT))
  assert.ok(Number(CLIENT.match(/DRAWING_MAX_ZOOM = (\d+)/)[1]) >= 16, '上限至少 16 倍')
  // PDF 是位图，光放大布局没用，宿主渲染倍率必须跟得上
  const PY = fs.readFileSync(path.join(ROOT, 'host', 'preview_render.py'), 'utf8')
  const scale = Number((PY.match(/PDF_RENDER_SCALE = (\d+)/) || [])[1])
  assert.ok(scale >= 4, `PDF 渲染倍率 ${scale} 太低，放大就是马赛克`)
  const PREVIEW_JS = fs.readFileSync(path.join(ROOT, 'host', 'preview.js'), 'utf8')
  assert.ok(PREVIEW_JS.includes('PDF_SCALE_TAG'), '缓存名要带倍率标记，调了倍率老缓存才会失效')
  // v1.7.11：Office 取景链路已整体撤掉，缓存名回到「指纹 + 倍率标记」两段式。
  assert.ok(/PDF_SCALE_TAG \+ '\.json'/.test(PREVIEW_JS), '缓存文件名要真的用上这个标记')
  assert.ok(!PREVIEW_JS.includes('const suffix = office ?'), 'Office 取景那套已撤，不该再有档位分支')
})
