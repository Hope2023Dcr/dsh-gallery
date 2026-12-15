/**
 * 图纸预览：DXF / DWG → SVG 缩略图（v1.6.9 之后）。
 *
 * 为什么放在宿主侧：浏览器读不了 DWG 的二进制结构，DXF 虽然是文本，
 * 但在前端自己解析块、标注、HATCH 不现实。ezdxf 用 Python 已经跑通：
 * 真实 1.7MB 施工图 → 4 秒出 DXF、0.2 秒出 SVG。
 *
 * 链路：
 *   .dxf ─────────────────────────────► ezdxf → SVG
 *   .dwg ──► accoreconsole DXFOUT ──► ezdxf → SVG
 *
 * 缓存按「绝对路径 + mtime + size」的指纹落在 ~/.dsh/gallery-previews，
 * 同一张图纸只渲染一次；改了文件指纹变化，自动重渲染。
 */
import { promises as fsp } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import crypto from 'node:crypto'
import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { extractOfficeText } from './office-text.js'

/**
 * 能出图形预览的扩展名。SKP 是 SketchUp 私有格式，没有可用的离线解析器，暂不列入。
 *
 * 2026-12-03 加 .pdf：PDF 不转 SVG，而是每页渲一张 PNG（pypdfium2），
 * 原因见 renderPdf 注释 —— Electron 自带的 PDF 阅读器受 plugins 开关控制，不可靠。
 *
 * v1.7.11：Word/Excel（doc/docx/xls/xlsx/ppt/pptx）不再列入 ——
 * 它们退回宿主原生预览（直指源文件、源文件改动实时刷新），插件侧这条
 * Office → PDF → PNG 的静态快照链路已整体撤掉。
 *
 * v1.7.9 加 .stl：宿主原生打不开 3D 模型，按 CAD 的同一套处理 ——
 * 宿主渲成 SVG 剪影（卡片 + 放大浮层共用），外开交系统关联软件（SketchUp 等）。
 *
 * v1.7.13 加 .obj / .dae：老板要求「dae / obj 也和 stl 一样收录进文件」，
 * 与 STL 完全同一条链路 —— 同一支 Python 脚本出剪影 SVG，同一份磁盘缓存。
 */
export const PREVIEW_EXTS = new Set(['.dxf', '.dwg', '.stl', '.obj', '.dae', '.pdf'])

/**
 * v1.7.1：Office 走「文字预览」，与图纸 / PDF 共用同一个 op 和同一套磁盘缓存。
 *
 * 老板要的是「PPT / Excel / Word 像 md / txt 一样先看到内容」——
 * 卡片缩略图里显示前几行文字就够了，点开仍交给宿主右侧栏（源文件实时刷新）。
 * 解析在 host/office-text.js，纯 Node 解 zip，不依赖 Python。
 */
export { OFFICE_TEXT_EXTS } from './office-text.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const RENDER_SCRIPT = path.join(HERE, 'preview_render.py')
const CACHE_DIR = path.join(os.homedir(), '.dsh', 'gallery-previews')
const CACHE_MAX_FILES = 200
const RENDER_TIMEOUT_MS = 120_000
const DWG_TIMEOUT_MS = 120_000
const MAX_SVG_BYTES = 24 * 1024 * 1024
/**
 * v1.7.4：CAD 配色版本标记。改渲染配色后旧缓存不能继续命中，
 * 缓存名带上这个标记；下次配色再变，把它改成 .light2 / .light3 即可整体失效。
 * 历史：.dark（v1.7.3 黑底白线）→ .light（v1.7.4 白底黑线）
 *       → .ve（v1.7.5 非缩放描边 2px）
 *       → .ve1（v1.7.7 缓存统一存 1px 基准，放大浮层再改 2px）。
 */
const SVG_STYLE_TAG = '.ve1'

/**
 * 同一张 SVG 两档线宽：卡片 1px、放大浮层 2px。
 * 渲染层只产出 1px 基准（带 non-scaling-stroke），这里按请求 variant 改数，
 * 避免为同一张图跑两次 Python / 存两份缓存。
 */
export function svgWithStrokeWidth(svg, variant) {
  const text = String(svg ?? '')
  if (variant !== 'zoom') return text
  return text.replace(
    /(vector-effect:non-scaling-stroke;stroke-width:)[\d.]+/g,
    (_match, prefix) => prefix + '2',
  )
}

/** 正在渲染的任务：同一张图纸并发请求只跑一次。 */
const inflight = new Map()
/** 内存缓存：文件指纹 → SVG 文本（只留最近几次，避免占内存）。 */
const memory = new Map()
const MEMORY_MAX = 8

let cachedPython = null
let cachedAcc = null

/** 宿主 Python：优先环境变量，其次 DSH 自带运行时，最后退化到 PATH 里的 python。 */
function pythonCandidates() {
  const home = os.homedir()
  const list = []
  if (typeof process.env.DSH_GALLERY_PYTHON === 'string' && process.env.DSH_GALLERY_PYTHON !== '') {
    list.push(process.env.DSH_GALLERY_PYTHON)
  }
  const runtime = path.join(home, '.dsh', 'dsh-runtimes', 'dsh-primary-runtime', 'dependencies', 'python')
  list.push(path.join(runtime, process.platform === 'win32' ? 'python.exe' : 'python'))
  list.push(process.platform === 'win32' ? 'python' : 'python3')
  return list
}

async function exists(p) {
  try {
    await fsp.access(p)
    return true
  } catch {
    return false
  }
}

async function pickPython() {
  if (cachedPython !== null) return cachedPython
  for (const candidate of pythonCandidates()) {
    if (candidate.includes(path.sep) && !(await exists(candidate))) continue
    cachedPython = candidate
    return candidate
  }
  cachedPython = ''
  return ''
}

/**
 * ezdxf 所在的目录。
 * 插件不把 ezdxf 打进包里（几千个文件），改为复用本机已有的 Python 库目录。
 */
function libDirs(config) {
  const out = []
  const push = (v) => {
    if (typeof v === 'string' && v !== '' && !out.includes(v)) out.push(v)
  }
  push(process.env.DSH_GALLERY_LIBS)
  push(path.join(os.homedir(), '.dsh', 'gallery-libs'))
  const cfg = config?.previewLibs
  if (Array.isArray(cfg)) for (const v of cfg) push(v)
  else push(cfg)
  return out
}

function renderEnv(config) {
  const dirs = libDirs(config)
  const env = { ...process.env }
  if (dirs.length > 0) {
    const prev = typeof process.env.PYTHONPATH === 'string' ? process.env.PYTHONPATH : ''
    env.PYTHONPATH = prev === '' ? dirs.join(path.delimiter) : dirs.join(path.delimiter) + path.delimiter + prev
  }
  env.PYTHONIOENCODING = 'utf-8'
  env.PYTHONUTF8 = '1'
  return env
}

/** 在常见安装根目录里找 accoreconsole.exe（AutoCAD 的命令行内核）。 */
async function findAccoreconsole(config) {
  if (cachedAcc !== null) return cachedAcc
  const explicit = []
  if (typeof process.env.DSH_GALLERY_ACCORECONSOLE === 'string') explicit.push(process.env.DSH_GALLERY_ACCORECONSOLE)
  if (typeof config?.previewAccoreconsole === 'string') explicit.push(config.previewAccoreconsole)
  for (const p of explicit) {
    if (p !== '' && (await exists(p))) {
      cachedAcc = p
      return p
    }
  }
  const roots = ['C:\\Program Files\\Autodesk', 'C:\\Program Files (x86)\\Autodesk', 'D:\\Program Files\\Autodesk', 'D:\\Program Files (x86)\\Autodesk']
  for (const root of roots) {
    let entries
    try {
      entries = await fsp.readdir(root, { withFileTypes: true })
    } catch {
      continue
    }
    for (const e of entries) {
      if (!e.isDirectory()) continue
      const candidate = path.join(root, e.name, 'accoreconsole.exe')
      if (await exists(candidate)) {
        cachedAcc = candidate
        return candidate
      }
    }
  }
  cachedAcc = ''
  return ''
}

function run(file, args, opts) {
  return new Promise((resolve) => {
    execFile(file, args, { timeout: opts.timeout, windowsHide: true, env: opts.env, maxBuffer: 8 * 1024 * 1024 },
      (error, stdout) => resolve({ error, stdout: typeof stdout === 'string' ? stdout : '' }))
  })
}

function fingerprint(absPath, stat) {
  return crypto.createHash('sha1')
    .update(absPath.toLowerCase())
    .update('|' + String(stat.mtimeMs))
    .update('|' + String(stat.size))
    .digest('hex')
}

function rememberSvg(key, svg) {
  memory.set(key, svg)
  if (memory.size > MEMORY_MAX) memory.delete(memory.keys().next().value)
}

/** 缓存目录超过上限时，按 mtime 删最旧的（只动自己生成的 .svg）。 */
async function pruneCache() {
  let entries
  try {
    entries = await fsp.readdir(CACHE_DIR, { withFileTypes: true })
  } catch {
    return
  }
  const files = []
  for (const e of entries) {
    if (!e.isFile() || !(e.name.endsWith('.svg') || e.name.endsWith('.json'))) continue
    const full = path.join(CACHE_DIR, e.name)
    try {
      const st = await fsp.stat(full)
      files.push({ full, mtime: st.mtimeMs })
    } catch {
      // 文件刚被删掉，跳过
    }
  }
  if (files.length <= CACHE_MAX_FILES) return
  files.sort((a, b) => a.mtime - b.mtime)
  for (const f of files.slice(0, files.length - CACHE_MAX_FILES)) {
    try { await fsp.unlink(f.full) } catch { /* 忽略 */ }
  }
}

/**
 * 把 DWG 转成临时 DXF。AutoCAD 未安装时返回错误，由调用方降级。
 */
async function convertDwgToDxf(dwgPath, accPath) {
  const tmpDir = path.join(os.tmpdir(), 'dsh-gallery-dwg')
  await fsp.mkdir(tmpDir, { recursive: true })
  const stem = crypto.createHash('sha1').update(dwgPath + '|' + Date.now().toString(36)).digest('hex').slice(0, 12)
  const dxfOut = path.join(tmpDir, stem + '.dxf')
  const scr = path.join(tmpDir, stem + '.scr')
  // FILEDIA=0 关掉文件名对话框；DXFOUT 的第二个响应是 DXF 版本（16 = AutoCAD 2018）
  await fsp.writeFile(scr, `FILEDIA\n0\nDXFOUT\n${dxfOut}\n16\n`, 'utf8')
  await run(accPath, ['/i', dwgPath, '/s', scr], { timeout: DWG_TIMEOUT_MS, env: process.env })
  let ok = false
  try {
    const st = await fsp.stat(dxfOut)
    ok = st.isFile() && st.size > 0
  } catch {
    ok = false
  }
  await Promise.all([
    fsp.unlink(scr).catch(() => {}),
    ok ? Promise.resolve() : fsp.unlink(dxfOut).catch(() => {}),
  ])
  return ok ? dxfOut : ''
}

/** 单页 PNG 上限；再大说明这页不适合塞进 JSON 响应。 */
const MAX_PDF_PAGE_BYTES = 8 * 1024 * 1024
/** 整份 PDF 所有页加起来的上限，防止一次响应几十 MB 把面板拖死。 */
const MAX_PDF_TOTAL_BYTES = 32 * 1024 * 1024
/**
 * PDF 渲染倍率的缓存版本号，必须与 preview_render.py 的 PDF_RENDER_SCALE 对应。
 * 改倍率时同步改这里，老的低清缓存才会失效（缓存文件名带这个标记）。
 */
const PDF_SCALE_TAG = 's4'

/**
 * PDF → 每页一张 PNG（base64 内联，前端直接 <img>）。
 *
 * 为什么不让 Electron 自己解（<iframe src="blob:...">）：Chromium 的 PDF 阅读器
 * 受 webPreferences.plugins 开关控制，宿主没开就是一片空白，而且前端探测不到失败
 * （跨源 iframe 不给错误回调）。自己渲成图，成功失败都能说清楚。
 * 实测老板那份布局方案：1 页、132ms、236KB。
 */
async function renderPdf(absPath, key, config, cacheNameOverride, inflightKey) {
  // 倍率写在文件名里：调了 PDF_RENDER_SCALE 就该重新渲，而不是继续命中旧的低清缓存。
  const cacheFile = path.join(CACHE_DIR, cacheNameOverride ?? (key + '.pdf.' + PDF_SCALE_TAG + '.json'))
  // 并发去重的 key 必须与调用方的 inflight key 区分开：
  // 若调用方用自己的 key 登记了 job，这里还用同一个 key，
  // renderPdf 会拿到「外层那个还没完成的 job」并 await 它 —— 自己等自己，死锁。
  const slot = inflightKey ?? key
  try {
    const raw = await fsp.readFile(cacheFile, 'utf8')
    const hit = JSON.parse(raw)
    if (Array.isArray(hit?.pages) && hit.pages.length > 0) {
      return { ok: true, kind: 'pdf', pages: hit.pages, total: hit.total ?? hit.pages.length, cached: true }
    }
  } catch {
    // 没缓存，往下渲染
  }

  const running = inflight.get(slot)
  if (running !== undefined) return running

  const job = (async () => {
    const py = await pickPython()
    if (py === '') return { ok: false, reason: 'no-python' }
    await fsp.mkdir(CACHE_DIR, { recursive: true })
    const outDir = path.join(os.tmpdir(), 'dsh-gallery-pdf', slot)
    await fsp.mkdir(outDir, { recursive: true })
    const started = Date.now()
    const { error, stdout } = await run(py, [RENDER_SCRIPT, '--pdf', absPath, outDir], {
      timeout: RENDER_TIMEOUT_MS,
      env: renderEnv(config),
    })

    let parsed = null
    const lastJson = typeof stdout === 'string' ? stdout.trim().split('\n').pop() : ''
    try { parsed = JSON.parse(lastJson) } catch { parsed = null }

    if (error !== null && error !== undefined) {
      await fsp.rm(outDir, { recursive: true, force: true }).catch(() => {})
      if (parsed !== null && parsed.ok === false) return { ok: false, reason: String(parsed.error || 'render-failed') }
      return { ok: false, reason: String(error.message || 'render-failed').slice(0, 200) }
    }
    if (parsed === null || parsed.ok !== true) {
      await fsp.rm(outDir, { recursive: true, force: true }).catch(() => {})
      return { ok: false, reason: parsed === null ? 'render-output-unreadable' : String(parsed.error || 'render-failed') }
    }

    let files = []
    try {
      files = (await fsp.readdir(outDir)).filter((f) => /^page-\d+\.png$/.test(f)).sort()
    } catch {
      files = []
    }
    const sizes = Array.isArray(parsed.sizes) ? parsed.sizes : []
    const pages = []
    let totalBytes = 0
    for (let i = 0; i < files.length; i += 1) {
      const full = path.join(outDir, files[i])
      try {
        const st = await fsp.stat(full)
        if (st.size > MAX_PDF_PAGE_BYTES) { pages.length = 0; break }
        totalBytes += st.size
        if (totalBytes > MAX_PDF_TOTAL_BYTES) break
        const buf = await fsp.readFile(full)
        const size = Array.isArray(sizes[i]) ? sizes[i] : [0, 0]
        pages.push({ w: Number(size[0]) || 0, h: Number(size[1]) || 0, data: buf.toString('base64') })
      } catch {
        // 单页读失败就跳过，不影响其余页
      }
    }
    await fsp.rm(outDir, { recursive: true, force: true }).catch(() => {})
    if (pages.length === 0) return { ok: false, reason: 'empty-preview' }

    const payload = { pages, total: Number(parsed.pages) || pages.length }
    void fsp.writeFile(cacheFile, JSON.stringify(payload), 'utf8').catch(() => {})
    void pruneCache()
    return { ok: true, kind: 'pdf', pages: payload.pages, total: payload.total, cached: false, ms: Date.now() - started }
  })()

  inflight.set(slot, job)
  try {
    return await job
  } finally {
    inflight.delete(slot)
  }
}

/**
 * 生成（或复用缓存的）SVG 预览。
 *
 * @param {'thumb'|'zoom'} variant 线宽档位：卡片 1px，放大浮层 2px（默认 zoom）。
 * @returns {{ ok: boolean, svg?: string, variant?: string, cached?: boolean, ms?: number, reason?: string }}
 */
export async function renderPreview(absPath, config, variant = 'zoom') {
  const strokeVariant = variant === 'thumb' ? 'thumb' : 'zoom'
  const variantSvg = (svg) => svgWithStrokeWidth(svg, strokeVariant)
  if (typeof absPath !== 'string' || absPath === '') return { ok: false, reason: 'bad-path' }
  const ext = path.extname(absPath).toLowerCase()
  if (!PREVIEW_EXTS.has(ext)) return { ok: false, reason: 'unsupported-ext' }

  let stat
  try {
    stat = await fsp.stat(absPath)
  } catch {
    return { ok: false, reason: 'missing' }
  }
  if (!stat.isFile() || stat.size <= 0) return { ok: false, reason: 'not-a-file' }

  const key = fingerprint(absPath, stat)
  if (ext === '.pdf') return renderPdf(absPath, key, config)
  if (memory.has(key)) return { ok: true, svg: variantSvg(memory.get(key)), variant: strokeVariant, cached: true }

  const cacheFile = path.join(CACHE_DIR, key + SVG_STYLE_TAG + '.svg')
  try {
    const svg = await fsp.readFile(cacheFile, 'utf8')
    if (svg.length > 0) {
      rememberSvg(key, svg)
      return { ok: true, svg: variantSvg(svg), variant: strokeVariant, cached: true }
    }
  } catch {
    // 没缓存，往下渲染
  }

  const running = inflight.get(key)
  // 并发的缩略图 / 放大请求共用同一次渲染：job 只产 1px 基准，这里再按各自 variant 改线宽。
  const applyVariant = (result) => result?.ok === true
    ? { ...result, svg: variantSvg(result.svg), variant: strokeVariant }
    : result
  if (running !== undefined) return applyVariant(await running)

  const job = (async () => {
    const py = await pickPython()
    if (py === '') return { ok: false, reason: 'no-python' }

    // STL / OBJ / DAE 由 Python 自己解析（纯标准库），不走 DWG 那条转换链路。
    const meshExt = (ext === '.stl' || ext === '.obj' || ext === '.dae') ? ext : ''
    let dxfPath = absPath
    let tmpDxf = ''
    if (ext === '.dwg') {
      const acc = await findAccoreconsole(config)
      if (acc === '') return { ok: false, reason: 'no-autocad' }
      tmpDxf = await convertDwgToDxf(absPath, acc)
      if (tmpDxf === '') return { ok: false, reason: 'dwg-convert-failed' }
      dxfPath = tmpDxf
    }

    await fsp.mkdir(CACHE_DIR, { recursive: true })
    const outSvg = path.join(CACHE_DIR, key + SVG_STYLE_TAG + '.svg')
    const started = Date.now()
    const args = meshExt !== ''
      ? [RENDER_SCRIPT, '--' + meshExt.slice(1), absPath, outSvg]
      : [RENDER_SCRIPT, dxfPath, outSvg]
    const { error, stdout } = await run(py, args, {
      timeout: RENDER_TIMEOUT_MS,
      env: renderEnv(config),
    })
    if (tmpDxf !== '') await fsp.unlink(tmpDxf).catch(() => {})

    let parsed = null
    const lastJson = typeof stdout === 'string' ? stdout.trim().split('\n').pop() : ''
    try { parsed = JSON.parse(lastJson) } catch { parsed = null }

    if (error !== null && error !== undefined) {
      if (parsed !== null && parsed.ok === false) return { ok: false, reason: String(parsed.error || 'render-failed') }
      return { ok: false, reason: String(error.message || 'render-failed').slice(0, 200) }
    }
    if (parsed === null || parsed.ok !== true) {
      return { ok: false, reason: parsed === null ? 'render-output-unreadable' : String(parsed.error || 'render-failed') }
    }

    let svg = ''
    try {
      const st = await fsp.stat(outSvg)
      if (st.size > MAX_SVG_BYTES) return { ok: false, reason: 'preview-too-large' }
      svg = await fsp.readFile(outSvg, 'utf8')
    } catch {
      return { ok: false, reason: 'preview-read-failed' }
    }
    if (svg.length === 0) return { ok: false, reason: 'empty-preview' }

    rememberSvg(key, svg)
    void pruneCache()
    return { ok: true, svg, cached: false, ms: Date.now() - started }
  })()

  inflight.set(key, job)
  try {
    return applyVariant(await job)
  } finally {
    inflight.delete(key)
  }
}

/**
 * Office 文档的文字预览（v1.7.1）。
 *
 * 只产出一段纯文本，与 md / txt 的缩略同一套呈现，缓存也按文本落
 * （`<指纹>.office.txt`，与 SVG 同目录，pruneCache 一并清理）。
 *
 * 不渲染图片：PPT 首页缩略图需要调本机 PowerPoint COM，起进程、等导出、
 * 存 JPEG，全是额外开销，而老板要的只是「卡片上能认出这份文件是什么」。
 * 纯 Node 解 zip / OLE（host/office-text.js + host/ole-text.js）够用，零外部依赖。
 *
 * @returns {{ ok: boolean, kind?: string, text?: string, cached?: boolean, reason?: string }}
 */
export async function renderOfficePreview(absPath) {
  if (typeof absPath !== 'string' || absPath === '') return { ok: false, reason: 'bad-path' }
  let stat
  try {
    stat = await fsp.stat(absPath)
  } catch {
    return { ok: false, reason: 'missing' }
  }
  if (!stat.isFile() || stat.size <= 0) return { ok: false, reason: 'not-a-file' }

  const key = fingerprint(absPath, stat)
  const cacheFile = path.join(CACHE_DIR, key + '.office.txt')
  try {
    const text = await fsp.readFile(cacheFile, 'utf8')
    // 抽不出文字的文档不会写缓存（见下），所以命中即代表上次有结果，直接用。
    return { ok: true, kind: 'text', text, cached: true }
  } catch {
    // 没缓存，往下抽
  }

  const extracted = await extractOfficeText(absPath)
  if (extracted.ok !== true) return { ok: false, reason: String(extracted.reason ?? 'extract-failed') }

  const text = String(extracted.text ?? '')
  await fsp.mkdir(CACHE_DIR, { recursive: true }).catch(() => {})
  await fsp.writeFile(cacheFile, text, 'utf8').catch(() => {})
  void pruneCache()
  return { ok: true, kind: 'text', text, cached: false }
}
