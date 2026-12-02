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

/** 能出图形预览的扩展名。SKP 是 SketchUp 私有格式，没有可用的离线解析器，暂不列入。 */
export const PREVIEW_EXTS = new Set(['.dxf', '.dwg'])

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
    if (!e.isFile() || !e.name.endsWith('.svg')) continue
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

/**
 * 生成（或复用缓存的）SVG 预览。
 *
 * @returns {{ ok: boolean, svg?: string, cached?: boolean, ms?: number, reason?: string }}
 */
export async function renderPreview(absPath, config) {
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
