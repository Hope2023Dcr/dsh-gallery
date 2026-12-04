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
import { officeToPdf, OFFICE_EXTS } from './office.js'

/**
 * 能出图形预览的扩展名。SKP 是 SketchUp 私有格式，没有可用的离线解析器，暂不列入。
 *
 * 2026-12-03 加 .pdf：PDF 不转 SVG，而是每页渲一张 PNG（pypdfium2），
 * 原因见 renderPdf 注释 —— Electron 自带的 PDF 阅读器受 plugins 开关控制，不可靠。
 */
export const PREVIEW_EXTS = new Set(['.dxf', '.dwg', '.pdf', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx'])

const HERE = path.dirname(fileURLToPath(import.meta.url))
const RENDER_SCRIPT = path.join(HERE, 'preview_render.py')
const CACHE_DIR = path.join(os.homedir(), '.dsh', 'gallery-previews')
const CACHE_MAX_FILES = 200
const RENDER_TIMEOUT_MS = 120_000
const DWG_TIMEOUT_MS = 120_000
const MAX_SVG_BYTES = 24 * 1024 * 1024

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
 * Office 预览的取景档位。
 *
 * v1.7.10：老板反馈「Excel / Word 预览渲染太大」——整页 A4 铺在浮层里，
 * 文字缩到看不清。两档取景：
 *   · fit  —— 浮层首次打开。按内容多少自动取景：
 *       稀疏 → 只渲染有内容的那块；密集 → 只渲染左上角一小块
 *               （Excel 含表头的几行几列 / Word 左上角 1/8 页面），字能看清。
 *   · full —— 点「查看完整内容」。Excel 按内容渲染全（整张表铺开），
 *               Word 按页面渲染（整页版式）。
 *
 * 真 PDF 不用这套：PDF 本来就是分页文档，整页渲染才符合阅读习惯。
 */
export const PREVIEW_MODES = new Set(['fit', 'full'])

/** Office 文件按扩展名分两类：表格按内容渲染，文档按页面渲染。 */
const OFFICE_TABLE_EXTS = new Set(['.xls', '.xlsx'])
const OFFICE_DOC_EXTS = new Set(['.doc', '.docx'])

/** Office 文件 → LibreOffice Kit 认得的类型串（脚本按这个区分 excel / word）。 */
function officeKindOf(ext) {
  if (OFFICE_TABLE_EXTS.has(ext)) return 'excel'
  if (OFFICE_DOC_EXTS.has(ext)) return 'word'
  // ppt / pptx 按文档处理：版式跟 Word 一样是分页的。
  return 'word'
}

/**
 * PDF → 每页一张 PNG（base64 内联，前端直接 <img>）。
 *
 * 为什么不让 Electron 自己解（<iframe src="blob:...">）：Chromium 的 PDF 阅读器
 * 受 webPreferences.plugins 开关控制，宿主没开就是一片空白，而且前端探测不到失败
 * （跨源 iframe 不给错误回调）。自己渲成图，成功失败都能说清楚。
 * 实测老板那份布局方案：1 页、132ms、236KB。
 *
 * @param {string} absPath
 * @param {string} key
 * @param {object} config
 * @param {string} [cacheNameOverride]
 * @param {string} [inflightKey]
 * @param {{ office?: string, mode?: string }} [opts]
 *        office 非空时按 Office 文档处理（裁剪取景），mode = 'fit' | 'full'
 */
async function renderPdf(absPath, key, config, cacheNameOverride, inflightKey, opts) {
  const office = typeof opts?.office === 'string' ? opts.office : ''
  const mode = opts?.mode === 'fit' ? 'fit' : 'full'
  // 倍率写在文件名里：调了 PDF_RENDER_SCALE 就该重新渲，而不是继续命中旧的低清缓存。
  // 取景档位也进文件名：fit 与 full 是两张不同的图，不能共用缓存。
  const suffix = office ? ('.' + office + '.' + mode) : ''
  const cacheFile = path.join(CACHE_DIR, cacheNameOverride ?? (key + '.pdf.' + PDF_SCALE_TAG + suffix + '.json'))
  // 并发去重的 key 必须与调用方的 inflight key 区分开：
  // renderOffice 用源文件 key 登记了自己的 job，若这里还用同一个 key，
  // renderPdf 会拿到「外层那个还没完成的 job」并 await 它 —— 自己等自己，死锁。
  const slot = inflightKey ?? key
  try {
    const raw = await fsp.readFile(cacheFile, 'utf8')
    const hit = JSON.parse(raw)
    if (Array.isArray(hit?.pages) && hit.pages.length > 0) {
      return {
        ok: true,
        kind: 'pdf',
        pages: hit.pages,
        total: hit.total ?? hit.pages.length,
        crops: Array.isArray(hit.crops) ? hit.crops : undefined,
        office: hit.office ?? '',
        mode: hit.mode ?? 'full',
        cached: true,
      }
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
    await fsp.rm(outDir, { recursive: true, force: true }).catch(() => {})
    await fsp.mkdir(outDir, { recursive: true })
    const started = Date.now()
    const args = [RENDER_SCRIPT, '--pdf', absPath, outDir]
    if (office !== '') {
      args.push('--office', office)
      args.push('--mode', mode)
    }
    const { error, stdout } = await run(py, args, {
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
    // 取景元数据：每页相对整页的裁剪框（归一化）。前端批注要按它换算坐标。
    if (Array.isArray(parsed.crops)) payload.crops = parsed.crops
    if (office !== '') {
      payload.office = office
      payload.mode = mode
    }
    void fsp.writeFile(cacheFile, JSON.stringify(payload), 'utf8').catch(() => {})
    void pruneCache()
    return {
      ok: true,
      kind: 'pdf',
      pages: payload.pages,
      total: payload.total,
      crops: payload.crops,
      office: payload.office ?? '',
      mode: payload.mode ?? 'full',
      cached: false,
      ms: Date.now() - started,
    }
  })()

  inflight.set(slot, job)
  try {
    return await job
  } finally {
    inflight.delete(slot)
  }
}

/**
 * Office 文档 → PDF → 每页 PNG。
 *
 * 复用宿主自带的 LibreOffice Kit（app.asar.unpacked 里已装好，含 win32-x64 引擎），
 * 不另外装 LibreOffice。转换出的 PDF 与页面图都按源文件指纹缓存，
 * 源文件改了（指纹变）自动失效重转。
 *
 * @param {string} absPath
 * @param {string} key
 * @param {object} config
 * @param {string} office  'excel' | 'word' —— 决定 full 档是「按内容渲染全」还是「按页面渲染」
 * @param {string} mode    'fit' | 'full'
 */
async function renderOffice(absPath, key, config, office, mode) {
  const pdfCache = path.join(CACHE_DIR, key + '.office.pdf')
  const pageCacheName = key + '.office.pdf.' + PDF_SCALE_TAG + '.' + office + '.' + mode + '.json'

  // 已有页面缓存（源文件指纹没变）→ 直接命中
  try {
    const raw = await fsp.readFile(path.join(CACHE_DIR, pageCacheName), 'utf8')
    const hit = JSON.parse(raw)
    if (Array.isArray(hit?.pages) && hit.pages.length > 0) {
      return {
        ok: true,
        kind: 'pdf',
        pages: hit.pages,
        total: hit.total ?? hit.pages.length,
        crops: Array.isArray(hit.crops) ? hit.crops : undefined,
        office: hit.office ?? office,
        mode: hit.mode ?? mode,
        cached: true,
      }
    }
  } catch {
    // 没缓存，往下转
  }

  const running = inflight.get(key)
  if (running !== undefined) return running

  const job = (async () => {
    await fsp.mkdir(CACHE_DIR, { recursive: true })
    const started = Date.now()

    // 转 PDF（缓存住，后面重开同一文件不用再转）
    let pdfPath = ''
    try {
      const st = await fsp.stat(pdfCache)
      if (st.isFile() && st.size > 0) pdfPath = pdfCache
    } catch {
      // 没有缓存的 PDF
    }
    if (pdfPath === '') {
      const converted = await officeToPdf(absPath, pdfCache)
      if (converted === '') return { ok: false, reason: 'office-convert-failed' }
      pdfPath = converted
    }

    // 走已有的 PDF → 每页 PNG 管线，用独立的缓存文件名（不能和真 PDF 混用）
    // inflight key 也要带档位：fit 与 full 是两次独立渲染，不能互相等待。
    const rendered = await renderPdf(pdfPath, key, config, pageCacheName, key + '.office-pdf.' + mode, {
      office,
      mode,
    })
    return { ...rendered, ms: Date.now() - started }
  })()

  inflight.set(key, job)
  try {
    return await job
  } finally {
    inflight.delete(key)
  }
}

/**
 * 生成（或复用缓存的）SVG 预览。
 *
 * @param {string} absPath
 * @param {object} config
 * @param {string} [mode] 'fit' | 'full' —— Office 文档的取景档位（真 PDF 忽略）
 * @returns {{ ok: boolean, svg?: string, kind?: string, pages?: unknown[], total?: number,
 *            crops?: number[][], office?: string, mode?: string, cached?: boolean, ms?: number, reason?: string }}
 */
export async function renderPreview(absPath, config, mode) {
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
  // v1.7.9：Office 文档先经宿主自带 LibreOffice Kit 转 PDF，再走同一条
  // PDF → 每页 PNG 管线（pypdfium2）。这样 doc/docx/xls/xlsx/ppt/pptx 与 PDF
  // 共用同一套预览层，缩放 / 拖动 / 框选批注行为完全一致。
  //
  // v1.7.10：整页渲染太大，文字看不清。Office 走 fit / full 两档取景：
  //   fit  = 按内容多少自动取景（稀疏裁内容区 / 密集裁左上角一小块）
  //   full = Excel 按内容渲染全、Word 按页面渲染
  if (OFFICE_EXTS.has(ext)) {
    const office = officeKindOf(ext)
    const want = PREVIEW_MODES.has(mode) ? mode : 'fit'
    return renderOffice(absPath, key, config, office, want)
  }
  if (memory.has(key)) return { ok: true, svg: memory.get(key), cached: true }

  const cacheFile = path.join(CACHE_DIR, key + '.svg')
  try {
    const svg = await fsp.readFile(cacheFile, 'utf8')
    if (svg.length > 0) {
      rememberSvg(key, svg)
      return { ok: true, svg, cached: true }
    }
  } catch {
    // 没缓存，往下渲染
  }

  const running = inflight.get(key)
  if (running !== undefined) return running

  const job = (async () => {
    const py = await pickPython()
    if (py === '') return { ok: false, reason: 'no-python' }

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
    const outSvg = path.join(CACHE_DIR, key + '.svg')
    const started = Date.now()
    const { error, stdout } = await run(py, [RENDER_SCRIPT, dxfPath, outSvg], {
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
    return await job
  } finally {
    inflight.delete(key)
  }
}
