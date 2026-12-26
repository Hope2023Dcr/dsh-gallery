/**
 * 产出扫描：提取资产、扫描目录、分页。
 *
 * S1 拆分自 index.js（行为零变化）。
 */

import { promises as fsp, readFileSync, statSync, createReadStream, openSync, readSync, closeSync } from 'node:fs'
import path from 'node:path'
import { ASSET_CATEGORY, classifyAsset } from './classify.js'
import { AUDIO_EXTS, BASH_TOOLS, DEFAULT_SESSIONS_DIR, DSH_HOME, MACHINE_FILE_EXTS, OUTPUT_TOOLS, VIDEO_EXTS, VIEW_IMAGE_EXTS, VIEW_TOOLS } from './constants.js'
import { isInside, measureImage, readHead } from './fsutil.js'
import { buildGroups, buildRootSessionResolver } from './groups.js'
import { collectAbsolutePaths, findSubSessionLogs, locateSessionDir, readSessionLogHead, readSessionLogText } from './session.js'
import { readHiddenList, readHiddenSessions, resolveOptions } from './settings.js'
import { readLabels, LABEL_CATEGORIES } from './labels.js'
import { readFrames } from './frames.js'
import { buildSessionIndex, readSessionStates, sessionIndexCacheFileFor } from './session-index.js'
import { rememberBatchFolders, rememberDeliveryPaths } from './media.js'
import { getCachedSize, initSizeCache, maybeFlushSizeCache, setCachedSize } from './size-cache.js'

/**
 * 会话日志切行缓存（v1.7.0）。
 *
 * 一份 5MB 日志会被七八个提取器各切一遍行：资产表、交付、命令目录、结果媒体、
 * 松媒体证据、分叉边界……每次 split 都是十几毫秒，加起来比真正的解析还贵。
 * 这里按「同一份文本对象」复用切行结果 —— 传进来的都是同一个字符串变量，
 * 取用时是引用比较，不复制内容。
 *
 * 只留两条（主日志 + 子会话日志），够覆盖当前对话视图的调用形态；
 * 多出来的会顶掉最老的一条，不会无限涨。
 */
const LINE_CACHE_MAX = 2
const lineCache = new Map()

export function linesOf(text) {
  if (typeof text !== 'string' || text === '') return []
  const hit = lineCache.get(text)
  if (hit !== undefined) return hit
  const lines = text.split('\n')
  if (lineCache.size >= LINE_CACHE_MAX) {
    const oldest = lineCache.keys().next()
    if (!oldest.done) lineCache.delete(oldest.value)
  }
  lineCache.set(text, lines)
  return lines
}

/**
 * v0.14.7：相对路径的父目录（统一小写；空串表示文件直接躺在 root 下）。
 * 当前对话据此判断「外部图片是否和本对话用过的资产在同一目录」。
 */
export function parentDirOf(relPath) {
  const p = String(relPath ?? '').replace(/\\/g, '/').toLowerCase()
  return p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : ''
}

/**
 * 分类的「确定性」排序。同一对话多次引用同一张图（父会话 + 子智能体会话）时，
 * 取更确定的那个 —— 不能因为子会话只看了一眼就把定稿降级成素材。
 */
const CATEGORY_RANK = { final: 3, intermediate: 2, input: 1, unknown: 0 }

/** v0.14.7：当前对话分类。日志/登记里没有的、同目录外部图片自动标「素材」(input)。 */
/**
 * 2026-11-15：同目录放宽的「新鲜度」门槛。
 *
 * 老规则：只要本对话提到过某个目录里的任意一张图，该目录下所有图片都算
 * 这个对话的素材。只读查一次图（助手回答里带了几条历史路径）就会把几百张
 * 老图抢进新对话（真实实测：3 张相关 → 217 张，其中 207 张标成素材）。
 * 现在只放行「本对话开始之后新出现或新改动」的文件：插件粘贴 / 裁剪会
 * 把 mtime 刷成当前时间，仍看得见；手工拷贝旧文件时 birthtime 也是新的。
 * 拿不到会话开始时间时一律不放宽，宁可少显示也不误抢。
 */
export function isFreshSince(stat, sessionStartMs) {
  const since = Number(sessionStartMs) || 0
  if (since <= 0 || stat == null) return false
  const newest = Math.max(Number(stat.mtimeMs) || 0, Number(stat.birthtimeMs) || 0)
  return newest >= since
}

/**
 * 2026-11-16 第一档：限流并发执行。
 * scan 阶段每个文件都要读一次 stat，串行时五千多个文件要 7 秒左右；
 * 这里用固定数量的「工人」同时干，结果按下标回填，顺序与串行完全一致。
 */
export async function mapPool(items, limit, fn) {
  const list = Array.isArray(items) ? items : []
  const out = new Array(list.length)
  if (list.length === 0) return out
  const width = Math.max(1, Math.min(Math.trunc(Number(limit) || 1), list.length))
  let cursor = 0
  const workers = []
  for (let w = 0; w < width; w += 1) {
    workers.push((async () => {
      for (;;) {
        const i = cursor
        cursor += 1
        if (i >= list.length) return
        out[i] = await fn(list[i], i)
      }
    })())
  }
  await Promise.all(workers)
  return out
}

/** 并发读 stat 的路数：本地盘 32 路收益已接近上限，再高只增加抢占。 */
export const SCAN_CONCURRENCY = 32

export function categoryForSessionAsset(autoCategory, externalAsset) {
  return autoCategory ?? (externalAsset ? ASSET_CATEGORY.INPUT : null)

}

/**
 * 登记条目自带分类（v0.16.1）。
 *
 * frames.json 原本只登记截帧，截帧一律算「过程稿」(intermediate)。v0.16.1 起
 * 粘贴 / 裁剪也登记——它们是从外部拿进来的素材或切出来的片段，必须算「素材」
 * (input)，否则界面上跟截帧混成一堆过程稿，老板分不清哪个能直接喂给工作流。
 * 未知/缺省值仍回落到 intermediate，保持截帧原有行为不变。
 */
function frameCategoryOf(frame) {
  const c = String(frame?.category ?? '')
  if (c === ASSET_CATEGORY.INPUT || c === ASSET_CATEGORY.FINAL || c === ASSET_CATEGORY.UNKNOWN) return c
  return ASSET_CATEGORY.INTERMEDIATE
}

export function extractAssetInfo(logText, sessionStartMs = 0) {
  const assets = new Map()
  if (typeof logText !== 'string' || logText === '') return assets

  // 2026-12-07：bash 命令常写成 `cd /c/项目 && ls -la biang_outline.svg` ——
  // 工作目录是 POSIX 形态、文件名是裸名，下面原有的 Windows 绝对路径正则两头都抓不到。
  // 这里把「cd 过的工作目录 + 命令里点名的裸 SVG」登记成 bashMentioned 证据。
  // 放在 extractAssetInfo 里是为了让会话索引（全局分组）与当前对话视图共用同一把尺。
  const normalizeCdDir = (raw) => {
    let s = String(raw ?? '').trim().replace(/[\\/]+$/, '')
    const posix = /^\/([A-Za-z])\/(.*)$/.exec(s)
    if (posix) s = `${posix[1].toUpperCase()}:\\${posix[2].replace(/\//g, '\\')}`
    try { return path.resolve(s) } catch { return '' }
  }
  const BARE_SVG_IN_CMD = /(?:^|[\s"'=,，:：(（])([^\s"'\\/|&;<>]*?\.svg)\b/gi

  const ensure = (abs) => {
    if (!assets.has(abs)) {
      assets.set(abs, { presented: false, written: false, viewed: false, bashMentioned: false, lastMs: 0 })
    }
    return assets.get(abs)
  }

  for (const line of linesOf(logText)) {
    if (line === '') continue
    // 快速预筛：只处理含 tool/call 的行，避免全量 JSON.parse
    if (!line.includes('tool/call')) continue
    let record
    try {
      record = JSON.parse(line)
    } catch {
      continue
    }
    if (record?.type !== 'tool/call') continue
    const name = record?.data?.name
    if (typeof name !== 'string') continue

    const rawArgs = record?.data?.arguments
    if (typeof rawArgs !== 'string') continue
    let args
    try {
      args = JSON.parse(rawArgs)
    } catch {
      continue
    }

    // ---- bash / pwsh：命令文本里提到的路径，只作为「非输入」的弱证据 ----
    if (BASH_TOOLS.has(name)) {
      const cmdText = `${args?.command ?? ''} ${args?.script_path ?? ''}`
      const re = /[A-Za-z]:[\\/][^\s"'|&;<>()*?]+/g
      for (const m of cmdText.matchAll(re)) {
        const candidate = m[0].replace(/[\\/]+$/, '')
        const ext = path.extname(candidate).toLowerCase()
        // 只接受看起来像文件的路径（有扩展名）
        if (ext === '') continue
        try {
          const info = ensure(path.resolve(candidate))
          info.bashMentioned = true
          const recMs = typeof record.time === 'number' ? record.time : 0
          if (recMs > info.lastMs) info.lastMs = recMs
        } catch {
          // 解析失败就跳过
        }
      }
      // POSIX / Windows cd + 裸 SVG 文件名（见函数开头注释）
      const cdMatch = /\bcd\s+["']?((?:[A-Za-z]:[\\/]|\/[A-Za-z]\/)[^\s"'&;|]+)["']?/.exec(cmdText)
      if (cdMatch !== null) {
        const dir = normalizeCdDir(cdMatch[1])
        if (dir !== '') {
          for (const m of cmdText.matchAll(BARE_SVG_IN_CMD)) {
            const name = String(m[1] ?? '')
            if (name === '') continue
            const info = ensure(path.resolve(dir, name))
            info.bashMentioned = true
            const recMs = typeof record.time === 'number' ? record.time : 0
            if (recMs > info.lastMs) info.lastMs = recMs
          }
        }
      }
      continue
    }

    const isWriter = OUTPUT_TOOLS.has(name)
    const isViewer = VIEW_TOOLS.has(name)
    const isPresenter = name === 'present'
    if (!isWriter && !isViewer && !isPresenter) continue

    // present 的参数结构是 { files: [{ path, description }]}
    let found = []
    if (isPresenter && Array.isArray(args?.files)) {
      found = args.files.map((f) => f?.path).filter((p) => typeof p === 'string')
    } else {
      collectAbsolutePaths(args, found)
    }

    for (const entry of found) {
      if (isViewer) {
        // 查看类工具只认图片：避免把 read_image 参数里偶尔出现的
        // 目录、配置等非图片路径当成产出
        const ext = path.extname(entry).toLowerCase()
        if (!VIEW_IMAGE_EXTS.has(ext)) continue
      }
      const info = ensure(path.resolve(entry))
      const recMs = typeof record.time === 'number' ? record.time : 0
      if (recMs > info.lastMs) info.lastMs = recMs
      if (isPresenter) info.presented = true
      else if (isViewer) info.viewed = true
      else info.written = true
    }

    // 2026-12-07：脚本正文里写「产出 biang_outline.svg」这类裸名时，
    // 以 write / edit 的目标文件所在目录为基准找同名真实 SVG。
    // 与上面 bash 的 cd 分支共用 BARE_SVG_IN_CMD，保持同一把尺。
    if (isWriter && !isPresenter) {
      const target = [args?.path, args?.file_path, args?.filePath, args?.target]
        .find((v) => typeof v === 'string' && v.trim() !== '')
      if (target !== undefined) {
        let base = ''
        try { base = path.dirname(path.resolve(target)) } catch { base = '' }
        if (base !== '') {
          const text = JSON.stringify(args)
          for (const m of text.matchAll(BARE_SVG_IN_CMD)) {
            const name = String(m[1] ?? '')
            if (name === '') continue
            const info = ensure(path.resolve(base, name))
            info.bashMentioned = true
            const recMs = typeof record.time === 'number' ? record.time : 0
            if (recMs > info.lastMs) info.lastMs = recMs
          }
        }
      }
    }
  }

  // ---- 归类 ----
  for (const [abs, info] of assets) {
    classifyAsset(abs, info, sessionStartMs)
  }

  return assets
}

/**
 * v1.6.8：「对话交付」—— present 到产出根之外的媒体文件。
 *
 * 宿主日志里的 deliverables/presented 是结构化记录（type + data.files[{path,description}]），
 * 比从命令行输出里正则抠路径可靠得多。只收媒体扩展名、真实存在、本会话内交付、
 * 且落在产出根之外的文件；产出根内的仍走正常扫描，避免同一张图出现两次。
 */
export function extractPresentedDeliveries(logText, roots, extSet, sessionStartMs = 0) {
  const out = []
  const seen = new Map()
  if (typeof logText !== 'string' || logText === '') return out
  for (const line of linesOf(logText)) {
    if (!line.includes('deliverables/presented')) continue
    let rec
    try { rec = JSON.parse(line) } catch { continue }
    if (rec?.type !== 'deliverables/presented') continue
    const at = Number(rec.time) || 0
    if (sessionStartMs > 0 && at > 0 && at < sessionStartMs) continue
    const files = Array.isArray(rec.data?.files) ? rec.data.files : []
    for (const f of files) {
      const raw = typeof f === 'string' ? f : f?.path
      if (typeof raw !== 'string' || raw === '') continue
      let abs
      try { abs = path.resolve(raw) } catch { continue }
      const ext = path.extname(abs).toLowerCase()
      if (!extSet.has(ext)) continue
      let inside = false
      for (const r of roots) { if (isInside(r, abs)) { inside = true; break } }
      if (inside) continue
      const key = abs.toLowerCase()
      if (seen.has(key)) {
        const prev = out[seen.get(key)]
        const desc = typeof f?.description === 'string' ? f.description : ''
        if (prev !== undefined && at >= (prev.presentedAt || 0)) {
          prev.description = desc
          prev.presentedAt = at
        }
        continue
      }
      let st
      try { st = statSync(abs) } catch { continue }
      if (!st.isFile() || st.size <= 0) continue
      // 前端卡片要显示真实宽高；只读文件头（不整图解码），与正常扫描项同一套解析。
      let width = null
      let height = null
      if (VIEW_IMAGE_EXTS.has(ext)) {
        let fd = null
        try {
          fd = openSync(abs, 'r')
          const head = Buffer.alloc(Math.min(65536, st.size))
          readSync(fd, head, 0, head.length, 0)
          const measured = measureImage(head, ext)
          width = measured?.width ?? null
          height = measured?.height ?? null
        } catch { /* 读不到尺寸就留 null，前端显示「尺寸未知」 */ }
        finally { if (fd !== null) { try { closeSync(fd) } catch {} } }
      }
      seen.set(key, out.length)
      out.push({
        absPath: abs,
        // relPath 只是前端的稳定唯一键，绝不参与产出根拼接
        relPath: '@@delivery@@' + encodeURIComponent(abs),
        name: path.basename(abs),
        extension: ext,
        mediaType: VIDEO_EXTS.includes(ext) ? 'video' : (VIEW_IMAGE_EXTS.has(ext) ? 'image' : 'file'),
        size: st.size,
        mtime: st.mtimeMs,
        width,
        height,
        presentedAt: at,
        description: typeof f?.description === 'string' ? f.description : '',
        deliveryAbs: abs,
        category: 'unknown',
      })
    }
  }
  out.sort((a, b) => (b.presentedAt || b.mtime) - (a.presentedAt || a.mtime))
  return out
}

const DELIVERY_MEDIA_EXTS = new Set([...VIEW_IMAGE_EXTS, ...VIDEO_EXTS, '.m4a', '.wav', '.mp3', '.aac', '.flac', '.ogg', '.wma'])

/**
 * v1.7.26：「本次产出」区只显示最近一次有产出的对话（老板定义）。
 * v1.7.27：批次边界由「30 分钟」改成「当天」——同一个对话基本就是同一个任务，
 * 按本地自然日聚更贴合直觉：最后一条 present 所在本地日（00:00 起）内的全部
 * present 算同一批，跨天自然截断。
 *
 * 返回该批次的起始时间、覆盖的绝对路径，供 scanGallery 把根内产出提升进 delivered。
 * 只读日志、零磁盘 stat；纯函数，便于测试。
 */
/** 本地自然日的键（YYYY-MM-DD）：按老板机器所在时区取「当天」。 */
export function localDayKey(ms) {
  const d = new Date(Number(ms) || 0)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
export function extractLatestDeliveryBatch(logText) {
  const events = [] // { at, path }
  if (typeof logText !== 'string' || logText === '') return { sinceMs: 0, paths: [], lastMs: 0 }
  for (const line of linesOf(logText)) {
    if (!line.includes('deliverables/presented')) continue
    let rec
    try { rec = JSON.parse(line) } catch { continue }
    if (rec?.type !== 'deliverables/presented') continue
    const at = Number(rec.time) || 0
    const files = Array.isArray(rec.data?.files) ? rec.data.files : []
    for (const f of files) {
      const raw = typeof f === 'string' ? f : f?.path
      if (typeof raw !== 'string' || raw === '') continue
      let abs
      try { abs = path.resolve(raw) } catch { continue }
      events.push({ at, path: abs })
    }
  }
  if (events.length === 0) return { sinceMs: 0, paths: [], lastMs: 0 }
  events.sort((a, b) => a.at - b.at)
  const lastMs = events[events.length - 1].at
  // 从尾部往前，凡是与最后一条同属一个本地自然日的 present 并成同一批；跨天即截断
  const lastDay = localDayKey(lastMs)
  let startIdx = events.length - 1
  while (startIdx > 0 && localDayKey(events[startIdx - 1].at) === lastDay) startIdx -= 1
  const sinceMs = events[startIdx].at
  const paths = []
  const seen = new Set()
  for (let i = startIdx; i < events.length; i += 1) {
    const key = events[i].path.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    paths.push(events[i].path)
  }
  return { sinceMs, paths, lastMs }
}

// 2026-12-03：写文件过程中的临时页，不是产出（.tmp 是老板实测那张噪音的来源）。
const TEMP_FILE_EXTS = new Set(['.tmp', '.temp', '.part', '.partial', '.crdownload', '.download', '.filepart'])

/**
 * 2026-12-02：把「本次产出」和「Agent 读过的引用」彻底分开。
 *
 * 分类口径（不再只看 present、也不再只看固定扫描根）：
 *   ① write/edit/present/命令生成  → 本次产出（origin=produced）
 *   ② 只被 read_image 读过、没有写出证据 → 引用资料（origin=reference）
 *   ③ 会话实际用过的工作目录里、会话开始后新增且不属于②的文件 → 本次产出
 *
 * 只在产出根之外生效；根内文件仍走原来的扫描链，避免重复。
 */
const SESSION_OUTSIDE_SKIP_DIRS = new Set([
  'node_modules', '.git', '.dsh', '__pycache__', '$RECYCLE.BIN',
  'System Volume Information', 'venv', '.venv', 'AppData',
])
const SESSION_OUTSIDE_MAX = 400

function describeOutsideAsset(abs, meta = {}) {
  if (typeof abs !== 'string' || abs === '') return null
  let st
  try { st = statSync(abs) } catch { return null }
  if (!st.isFile() || st.size <= 0) return null
  const presentedAt = Number(meta.presentedAt) || 0
  if (meta.allowOld !== true && presentedAt === 0 && Number(meta.sessionStartMs) > 0 && st.mtimeMs < meta.sessionStartMs) return null
  const ext = path.extname(abs).toLowerCase()
  if (ext === '') return null
  // 2026-12-03：工具落盘中间页不是产出。
  // 老板实测「本次产出」第一张是 18cf6cb5-….tmp（工具写文件的临时页，present 顺手带上来的），
  // 出现在资产台既无用又难解释。按扩展名过滤即可 —— 不按「Temp 目录」判，
  // 那会把测试夹具和「真的在临时目录里干活」的对话一并误杀。
  if (TEMP_FILE_EXTS.has(ext)) return null
  // 2026-12-03 老板拍板：机器文件不进资产台（宿主侧统一闸门，交付/引用/全局分组都吃到）。
  if (MACHINE_FILE_EXTS.has(ext)) return null
  const isVideo = VIDEO_EXTS.includes(ext)
  const isAudio = AUDIO_EXTS.includes(ext)
  const isImage = VIEW_IMAGE_EXTS.has(ext)
  const mediaType = isVideo ? 'video' : isAudio ? 'audio' : isImage ? 'image' : 'file'
  let width = null
  let height = null
  if (isImage) {
    let fd = null
    try {
      fd = openSync(abs, 'r')
      const head = Buffer.alloc(Math.min(65536, st.size))
      readSync(fd, head, 0, head.length, 0)
      const measured = measureImage(head, ext)
      width = measured?.width ?? null
      height = measured?.height ?? null
    } catch { /* 读不到尺寸就留 null */ }
    finally { if (fd !== null) { try { closeSync(fd) } catch {} } }
  }
  return {
    absPath: abs,
    relPath: '@@delivery@@' + encodeURIComponent(abs),
    name: path.basename(abs),
    extension: ext,
    mediaType,
    size: st.size,
    mtime: st.mtimeMs,
    width,
    height,
    presentedAt,
    description: typeof meta.description === 'string' ? meta.description : '',
    deliveryAbs: abs,
    category: typeof meta.category === 'string' ? meta.category : 'intermediate',
    origin: meta.origin === 'reference' ? 'reference' : 'produced',
    outsideRoot: true,
  }
}

export async function collectSessionOutsideAssets(logText, roots, sessionStartMs, presentedDeliveries = []) {
  const produced = new Map()
  const references = new Map()
  const outside = (abs) => !roots.some((r) => isInside(r, abs))

  const add = (target, abs, meta) => {
    if (!outside(abs)) return
    const key = abs.toLowerCase()
    if (produced.has(key) || references.has(key)) return
    const rec = describeOutsideAsset(abs, { sessionStartMs, ...meta })
    if (rec !== null) target.set(key, rec)
  }

  for (const d of presentedDeliveries) {
    add(produced, d.absPath, {
      presentedAt: d.presentedAt || 0,
      category: 'final',
      description: d.description || '',
      origin: 'produced',
    })
  }

  // 脚本把输出路径写在 write/edit 的 content 里，或在 bash/ops_bash 命令行里；
  // extractAssetInfo 只看结构化字段，读不到这一层。这里解析 arguments 后递归取字符串。
  const RAW_OUT_RE = /[A-Za-z]:\\[^\s"'|&;<>()*?]+?\.(?:png|jpg|jpeg|webp|gif|bmp|svg|avif|tif|tiff|mp4|webm|mov|m4v|mkv|avi|ogv|mp3|wav|m4a|aac|flac|ogg|oga|opus|wma|py|json|md|txt|csv|dxf|dwg|pdf|zip)/gi
  // 2026-12-07：脚本常在 write 的代码正文 / bash 命令行里只写「biang_outline.svg」
  // 这种裸文件名（不带 Windows 绝对路径），RAW_OUT_RE 看不见。老板实测点名这类
  // 文件也算产出，所以单独收集裸 SVG 名，下面按会话工作目录解析、真实存在才算。
  // 只收 svg，避免把代码里 import 的 py/js 名字一起吸进来。
  const BARE_SVG_RE = /(?:^|[\s"'=,，:：(（])([^\s"'\\/|&;<>]*?\.svg)\b/gi
  const bareSvgNames = new Set()
  const collectArgStrings = (value, out) => {
    if (typeof value === 'string') { out.push(value); return }
    if (Array.isArray(value)) { for (const v of value) collectArgStrings(v, out); return }
    if (value !== null && typeof value === 'object') {
      for (const v of Object.values(value)) collectArgStrings(v, out)
    }
  }
  for (const line of linesOf(logText)) {
    if (!line.includes('tool/call')) continue
    let rec
    try { rec = JSON.parse(line) } catch { continue }
    if (rec?.type !== 'tool/call') continue
    const name = rec?.data?.name
    if (typeof name !== 'string') continue
    if (!OUTPUT_TOOLS.has(name) && !BASH_TOOLS.has(name)) continue
    if (name === 'present') continue
    let args
    try { args = JSON.parse(rec.data.arguments) } catch { continue }
    const strings = []
    collectArgStrings(args, strings)
    for (const text of strings) {
      for (const m of text.matchAll(RAW_OUT_RE)) {
        let abs
        try { abs = path.resolve(m[0]) } catch { continue }
        add(produced, abs, { category: 'intermediate', origin: 'produced' })
      }
      for (const m of text.matchAll(BARE_SVG_RE)) {
        const name = String(m[1] ?? '')
        if (name !== '') bareSvgNames.add(name)
      }
    }
  }

  for (const [abs, info] of extractAssetInfo(logText, sessionStartMs)) {
    if (info.presented === true || info.written === true || info.bashMentioned === true) {
      add(produced, abs, {
        presentedAt: info.presented === true ? (info.lastMs || 0) : 0,
        category: info.presented === true ? 'final' : 'intermediate',
        origin: 'produced',
      })
    } else if (info.viewed === true) {
      add(references, abs, { category: 'input', origin: 'reference', allowOld: true })
    }
  }

  // 工作目录来自：会话 cwd、命令 cd 过的目录、已识别产物的父目录。
  const workDirs = new Map()
  const rememberDir = (dir, at = 0, fromCommand = false) => {
    if (typeof dir !== 'string' || dir === '') return
    let abs
    try { abs = path.resolve(dir) } catch { return }
    const key = abs.toLowerCase()
    const prev = workDirs.get(key)
    if (prev === undefined) workDirs.set(key, { dir: abs, at, fromCommand })
    else if (fromCommand === true && prev.fromCommand === false) { prev.at = at; prev.fromCommand = true }
  }
  for (const line of linesOf(logText)) {
    if (!line.includes('"type":"session"')) continue
    let rec
    try { rec = JSON.parse(line) } catch { continue }
    if (rec?.type === 'session' && typeof rec.cwd === 'string' && rec.cwd !== '') rememberDir(rec.cwd, 0, false)
    break
  }
  for (const { dir, at } of extractCommandWorkDirs(logText).values()) rememberDir(dir, at, true)
  for (const abs of [...produced.keys(), ...references.keys()]) rememberDir(path.dirname(abs), 0, false)

  // 2026-12-07：裸 SVG 文件名只在会话工作目录里找同名真实文件，找不到就不收。
  // 范围被 workDirs 钉死（会话 cwd / 命令 cd 过 / 已认产物的父目录），
  // 不会把用户手工拷进来的其他目录里的同名文件误当产出。
  for (const info of workDirs.values()) {
    for (const name of bareSvgNames) {
      add(produced, path.join(info.dir, name), { category: 'intermediate', origin: 'produced' })
    }
  }

  let scanned = 0
  for (const info of workDirs.values()) {
    if (scanned >= SESSION_OUTSIDE_MAX * 3) break
    const walk = async (cur, depth) => {
      if (depth > 3) return
      let ents
      try { ents = await fsp.readdir(cur, { withFileTypes: true }) } catch { return }
      for (const e of ents) {
        if (scanned >= SESSION_OUTSIDE_MAX * 3) return
        if (e.isDirectory()) {
          if (!SESSION_OUTSIDE_SKIP_DIRS.has(e.name)) await walk(path.join(cur, e.name), depth + 1)
          continue
        }
        if (!e.isFile()) continue
        scanned += 1
        const abs = path.join(cur, e.name)
        if (!outside(abs)) continue
        let st
        try { st = await fsp.stat(abs) } catch { continue }
        if (!st.isFile() || st.mtimeMs < sessionStartMs) continue
        const key = abs.toLowerCase()
        if (produced.has(key)) continue
        // 2026-12-03 老板实测收紧（需求对齐：不是 agent 产出的文件不展示）。
        // 老规则「工作目录里会话开始后新出现的文件一律算产出」是错的 ——
        // 他会在 agent 干活的同时自己在同一棵目录树里渲染 / 拷素材
        // （实测 WeightMap、材质贴图刷出 107 张「过程稿」，日志里零提及）。
        // 收紧后：
        //   ① 命令 cd 过的目录 → 只认命令时间窗内真实写出的文件（脚本当场产出）；
        //   ② 会话 cwd / 产物父目录 → 只把「agent 亲自读过」的文件升级为产出
        //     （read_image 自检证据，如脚本按输入名拼输出名的
        //     叙续面店-测试_标准中餐_通道900.png），其余一律不收；
        //   ③ 会话开始前就存在的老参考图仍归引用资料。
        if (info.fromCommand === true) {
          if (Math.abs(st.mtimeMs - info.at) > RESULT_MEDIA_WINDOW_MS) continue
          references.delete(key)
          add(produced, abs, { category: 'intermediate', origin: 'produced' })
        } else {
          if (!references.has(key)) continue
          references.delete(key)
          add(produced, abs, { category: 'intermediate', origin: 'produced' })
        }
      }
    }
    await walk(info.dir, 0)
  }

  const asList = (map) => [...map.values()]
    .sort((a, b) => Math.max(b.presentedAt || 0, b.mtime) - Math.max(a.presentedAt || 0, a.mtime))
    .slice(0, SESSION_OUTSIDE_MAX)
  return { produced: asList(produced), references: asList(references) }
}
/**
 * 解析宿主「分叉会话」的继承边界（2026-11-24）。
 *
 * 宿主分叉会话的日志 = 复制来源会话到分叉点为止的历史 + 之后自己的新事件：
 *   - 首行 isSeeded: true  —— 这个会话含继承来的前缀；
 *   - 一条 session/end-seed 且 data.inherited: true —— 继承段到此结束，
 *     它的 time 就是精确的分叉时刻（实测与主线会话停止写入的时间只差 2ms）。
 * 非分叉会话返回 { isFork: false, forkAtMs: 0 }。
 *
 * @param logText - 解压后的日志文本。
 */
export function parseForkBoundary(logText) {
  const result = { isFork: false, forkAtMs: 0 }
  if (typeof logText !== 'string' || logText === '') return result
  // v1.7.0：isFork 必须有 end-seed 收尾记录。先用一次子串搜索否掉绝大多数会话，
  // 省掉整份日志切行 + 逐行 JSON.parse（5MB 日志约 15ms，每个非分叉对话都会白付）。
  if (!logText.includes('end-seed')) return result
  let isSeeded = false
  let forkAtMs = 0
  for (const line of linesOf(logText)) {
    if (line === '') continue
    if (!isSeeded && line.includes('"session"')) {
      try {
        const first = JSON.parse(line)
        if (first.type === 'session' && first.isSeeded === true) isSeeded = true
      } catch {
        // 首行解析失败不影响后续扫描
      }
    }
    if (!line.includes('end-seed')) continue
    try {
      const o = JSON.parse(line)
      if (o.type === 'session/end-seed' && o.data?.inherited === true && typeof o.time === 'number') {
        forkAtMs = o.time
      }
    } catch {
      // 坏行跳过
    }
  }
  return { isFork: isSeeded && forkAtMs > 0, forkAtMs }
}

/**
 * 反查「从本会话分叉出去的子会话」在分叉点之后自己产出的资产（2026-11-24）。
 *
 * 宿主在分叉时刻意不留「我派生了谁」：主线日志到分叉点就停了；
 * 子会话日志则把主线日志逐条复制过来（seq / type / time 完全一致），
 * 以 session/end-seed{inherited:true} 收尾，之后才是自己的新事件。
 * 所以反向关联靠两条证据：子会话首行的 parentSession，或继承段的记录指纹。
 *
 * 主线扫描时按这些精确路径排除（主线自己日志精确记录过的除外）：
 * 它们不在主线日志里，只靠「本对话用过的目录 + 新 mtime」放宽倒灌回主线，
 * 不拦就会出现「分叉对话的产出全跑到主线」。
 *
 * 每个 child 带两类路径：paths（分叉后新产出，主线要挡掉）与 inheritedPaths
 * （分叉前从主线继承，主线要标「共享」）。
 * @returns {{ children: Array<{id:string,forkAtMs:number,paths:string[],inheritedPaths:string[]}> }}
 */
export async function findForkedChildren(sessionsDir, parentSessionId, parentLogText) {
  const result = { children: [] }
  if (typeof parentSessionId !== 'string' || parentSessionId === '') return result
  if (typeof parentLogText !== 'string' || parentLogText === '') return result

  const ownDir = await locateSessionDir(sessionsDir, parentSessionId)
  if (ownDir === null) return result
  const groupDir = path.dirname(ownDir)

  // v1.7.0：先把候选筛出来，再决定要不要算主线指纹。
  // 原实现无条件先遍历整份主线日志（5MB、几千行 JSON.parse）建指纹，
  // 然后才去目录里比对 —— 绝大多数对话根本没有分叉子会话，
  // 这一步纯属白烧（实测占当前对话视图 5% 以上）。现在零候选就直接返回。
  let entries
  try { entries = await fsp.readdir(groupDir, { withFileTypes: true }) } catch { return result }
  const candidates = []
  for (const dirent of entries) {
    if (!dirent.isDirectory() || dirent.name === path.basename(ownDir)) continue
    const logPath = path.join(groupDir, dirent.name, 'session.v4.jsonl.zstd')
    // 先只读开头：isFork 的必要条件是首行 isSeeded === true（见 parseForkBoundary），
    // 不满足的会话不可能分叉出去，没必要把整份日志解压出来逐行 JSON.parse。
    const headText = await readSessionLogHead(logPath)
    if (headText === '') continue
    let head = null
    try { head = JSON.parse(linesOf(headText)[0]) } catch { continue }
    if (head?.isSeeded !== true && head?.parentSession !== parentSessionId) continue
    candidates.push({ logPath, head })
  }
  if (candidates.length === 0) return result

  // 主线日志的 (seq,type,time) 指纹。只比 seq / 类型 / 时间，不比内容，
  // 宿主复制日志时这三项是逐条保留的（实测 2210 条全中）。
  const parentFp = new Map()
  for (const line of linesOf(parentLogText)) {
    if (line === '') continue
    let o
    try { o = JSON.parse(line) } catch { continue }
    if (typeof o?.seq === 'number') parentFp.set(o.seq, `${o.type}|${o.time}`)
  }
  if (parentFp.size < 10) return result

  for (const { logPath, head } of candidates) {
    const text = await readSessionLogText(logPath)
    if (text === '') continue
    const fork = parseForkBoundary(text)
    if (!fork.isFork) continue

    let linked = false
    if (head?.parentSession === parentSessionId) {
      linked = true
    } else if (head?.isSeeded === true) {
      // 继承段（forkAtMs 之前）的记录应与主线逐条一致
      let same = 0
      let total = 0
      for (const line of linesOf(text)) {
        if (line === '') continue
        let o
        try { o = JSON.parse(line) } catch { continue }
        if (typeof o?.seq !== 'number' || typeof o?.time !== 'number') continue
        if (o.time >= fork.forkAtMs) continue
        total += 1
        if (parentFp.get(o.seq) === `${o.type}|${o.time}`) same += 1
      }
      linked = total >= 10 && same / total >= 0.95
    }
    if (!linked) continue

    // 只收由 present / 写入类工具明确产出的绝对路径（bash 弱证据不收）。
    // 分叉点之后 → paths（子会话新产出，主线挡掉）；
    // 分叉点之前 → inheritedPaths（从主线带走，主线标「共享」）。
    const paths = new Set()
    const inheritedPaths = new Set()
    for (const line of linesOf(text)) {
      if (line === '' || !line.includes('tool/call')) continue
      let o
      try { o = JSON.parse(line) } catch { continue }
      if (o?.type !== 'tool/call' || typeof o.time !== 'number') continue
      const name = o?.data?.name
      if (typeof name !== 'string') continue
      if (name !== 'present' && !OUTPUT_TOOLS.has(name)) continue
      const rawArgs = o?.data?.arguments
      if (typeof rawArgs !== 'string') continue
      let args
      try { args = JSON.parse(rawArgs) } catch { continue }
      const found = []
      if (name === 'present' && Array.isArray(args?.files)) {
        for (const f of args.files) {
          if (typeof f?.path === 'string') found.push(f.path)
        }
      } else {
        collectAbsolutePaths(args, found)
      }
      const bucket = o.time >= fork.forkAtMs ? paths : inheritedPaths
      for (const p of found) {
        try { bucket.add(path.resolve(p)) } catch { /* 坏路径跳过 */ }
      }
    }
    if (paths.size > 0 || inheritedPaths.size > 0) {
      result.children.push({
        id: String(head?.id ?? dirent.name),
        forkAtMs: fork.forkAtMs,
        paths: [...paths],
        inheritedPaths: [...inheritedPaths],
      })
    }
  }
  return result
}

/**
 * 从 bash 命令里提取「脚本直接读写的媒体目录」（2026-11-24）。
 *
 * 脚本调接口下载 / ffmpeg 处理的产物（如配音 mp3）不经过 present/write，
 * 日志里只在命令文本里以 `cd "绝对目录" + *.mp3` 的形式出现。
 * 这类目录本身要登记成「本对话用过的目录」，BFS 才会放行目录里真实存在的媒体文件。
 * 只认：命令类工具 + 命令里同时出现媒体通配符 + cd 到产出根内的绝对路径。
 *
 * @returns Map<lowercase abs, original abs>
 */
export function extractCommandMediaDirs(logText) {
  const dirs = new Map()
  if (typeof logText !== 'string' || logText === '') return dirs
  const MEDIA_GLOB = /\*\.(mp4|webm|mov|m4v|mkv|avi|ogv|mp3|wav|m4a|aac|flac|ogg|oga|opus|wma)\b/i
  const CD_RE = /\bcd\s+["']?([A-Za-z]:[\\/][^"'\s;|&]+)["']?/g
  for (const line of linesOf(logText)) {
    if (line === '' || !line.includes('tool/call')) continue
    let record
    try { record = JSON.parse(line) } catch { continue }
    if (record?.type !== 'tool/call' || !BASH_TOOLS.has(record?.data?.name)) continue
    let args
    try { args = JSON.parse(record?.data?.arguments) } catch { continue }
    const cmd = String(args?.command ?? '')
    if (cmd === '' || !MEDIA_GLOB.test(cmd)) continue
    for (const m of cmd.matchAll(CD_RE)) {
      let dir = String(m[1] ?? '').replace(/[\\/]+$/, '')
      try { dir = path.resolve(dir) } catch { continue }
      const key = dir.toLowerCase()
      if (!dirs.has(key)) dirs.set(key, dir)
    }
  }
  return dirs
}

/** 命令结果里的媒体文件，只认「命令刚跑完时产出」的：与命令时刻相差不超过 30 分钟。 */
export const RESULT_MEDIA_WINDOW_MS = 30 * 60 * 1000

/** `/g/项目/outputs` → `G:\项目\outputs`；Windows 原生路径原样解析。 */
function normalizeCommandDir(raw) {
  let s = String(raw ?? '').trim().replace(/[\\/]+$/, '')
  if (s === '') return ''
  const posix = /^\/([A-Za-z])\/(.*)$/.exec(s)
  if (posix) s = `${posix[1].toUpperCase()}:\\${posix[2].replace(/\//g, '\\')}`
  try { return path.resolve(s) } catch { return '' }
}

/**
 * 命令里 cd 到的工作目录：媒体名不出现在结果里时的精确来源（2026-12-01）。
 *
 * 现场：render.sh / finalize.py 的结果只打印「日志: ...\finalize.log」，
 * 媒体文件名根本没出现；而 present 要等老板确认画面后才调用 —— 视频已落盘，
 * 资产台却要等几十分钟。这里只认「命令文本里明确 cd 过的工作目录」，
 * 再按命令时刻 ±RESULT_MEDIA_WINDOW_MS 找该目录里真实新写出的媒体。
 *
 * 收紧条件：① 只认 BASH_TOOLS 的 tool/call；② 命令必须像媒体处理
 * （render/finalize/ffmpeg/output/视频 等关键字）；③ 只收 mtime 与命令
 * 时刻相差 30 分钟内的真实媒体；④ 子目录最多 3 层，跳过缓存/依赖目录。
 *
 * @returns Map<lowercase abs dir, { dir: string, at: number }>
 */
export function extractCommandWorkDirs(logText) {
  const dirs = new Map()
  if (typeof logText !== 'string' || logText === '') return dirs
  const CD_RE = /\bcd\s+["']?([A-Za-z]:[\\/][^"'\s;|&]+|\/[A-Za-z][\\/][^"'\s;|&]+)["']?/g
  const MEDIA_HINT = /\b(?:render|finalize|ffmpeg|compose|output|outputs|video)\b|\.mp4\b|\.mov\b|\.webm\b|视频|渲染/i
  for (const line of linesOf(logText)) {
    if (line === '' || !line.includes('tool/call')) continue
    let record
    try { record = JSON.parse(line) } catch { continue }
    if (record?.type !== 'tool/call' || !BASH_TOOLS.has(record?.data?.name)) continue
    let args
    try { args = JSON.parse(record?.data?.arguments) } catch { continue }
    const cmd = String(args?.command ?? '')
    if (cmd === '' || !MEDIA_HINT.test(cmd)) continue
    const at = typeof record.time === 'number' ? record.time : 0
    if (!(at > 0)) continue
    for (const m of cmd.matchAll(CD_RE)) {
      const dir = normalizeCommandDir(String(m[1] ?? ''))
      if (dir === '') continue
      const key = dir.toLowerCase()
      const prev = dirs.get(key)
      if (prev === undefined || at > prev.at) dirs.set(key, { dir, at })
    }
  }
  if (dirs.size > 16) {
    const recent = [...dirs.entries()].sort((a, b) => b[1].at - a[1].at).slice(0, 16)
    return new Map(recent)
  }
  return dirs
}


/**
 * 批量下载图库（v1.7.14，2026-12-09 老板需求）。
 *
 * 问题：技能批量抓图（一次 31 个案例 / 403 张 / 168 MB）——
 *   ① 逐张进图片资产会让面板又满又卡，真正要的产出被淹没；
 *   ② 这些图本来就不该算「产出图片」，它们是**一批下载素材**。
 *
 * 老板定的做法：在抓图开始时就把**存放图片的那个文件夹**展示出来，
 * 给一个「用资源管理器打开」的按钮，引导去本机看。
 *
 * 所以这里**不收录任何图片条目**，只产出「目录卡」：
 *   目录从命令证据来（`$out="D:\…"` + `--out $out` / `--out "D:\…"` / `cd "D:\…"`，
 *   且命令里含下载·抓取·采集类关键词），再用「递归图片数 ≥ 阈值」确认它真是图库。
 *
 * 为什么不能只靠「目录里图片多」：产出根里正常的批量出图也是几百张，
 * 一旦按数量折叠就会把真产出也藏起来。命令证据把范围锁死在「下载来的」。
 */
export const BATCH_FOLDER_MIN_IMAGES = 12
/**
 * 刚发起的下载命令给一段宽限期（30 分钟）。
 * 老板要的是「抓图一开始就能看到那个文件夹」—— 命令刚跑起来时目录里可能还只有
 * 几张图，按 12 张的阈值会被挡在门外。宽限期内只要有目录就先出卡（标「等待图片写入」），
 * 过期的空目录不再露面。
 */
const BATCH_FOLDER_FRESH_MS = 30 * 60 * 1000
/** 目录名像不像「图库」。0 张的空目录靠它判断该不该先占位。 */
const BATCH_LIB_NAME_RE = /图库|图片|截图|照片|images?|photos?|pics?|pictures?|gallery|素材/i
const BATCH_FOLDER_MAX_FILES = 6000
const BATCH_FOLDER_MAX_DEPTH = 5
const BATCH_FOLDER_MAX_DIRS = 6
const BATCH_FOLDER_STAT_CONCURRENCY = 64
const BATCH_IMAGE_EXTS = new Set([
  '.jpg', '.jpeg', '.png', '.webp', '.gif', '.bmp', '.avif', '.heic', '.tif', '.tiff',
])

/**
 * 命令必须像「在下载 / 抓取图片」——只说 `--out` 的普通脚本不算。
 *
 * 2026-12-09：`collect` 用 `\b` 收紧。原先裸词 `collect` 会被 `import collections`
 * 命中 —— 老板那条 `cd default-workspace && python -c "import collections …"`
 * 明明只是在读统计，却被当成抓图命令，工作目录被误收成「图库卡」（里面有 19 张测试图）。
 * 真正的抓图脚本 `collect.py` / `--collect` 仍然命中（`.` / 行尾都是词边界）。
 */
const BATCH_HINT_RE = /download-images|--download|\bdownload\b|下载|抓取|采集|爬取|\bcollect\b|\bfetch\b|\bscrape\b|\bcrawl\b|\bimages?\b|图片/i
/**
 * `cd` 兜底专用：**只认明确的下载动作**，不能靠泛泛的「图片 / Image」字样。
 * 老板 12-08 那批命令全是 `cd default-workspace && python -c "from PIL import Image …"`，
 * `Image` 命中 `\bimages?\b`、打印语句里有「图片 19 张」，于是脚本工作目录
 * 被误当成图库卡（里面正好 19 张测试图）。真正的抓图链路走 `--out`，
 * 不受这道更严的门槛影响。
 */
const BATCH_CD_DOWNLOAD_RE = /download-images|--download|\bdownload\b|下载|抓取|采集|爬取|\bcollect\b|\bfetch\b|\bscrape\b|\bcrawl\b/i
/** `--out X` / `--output X` / `-o X`，值可能是引号路径、`$var` 或裸路径。 */
const BATCH_OUT_RE = /(?:--(?:out|output|outdir|dir|dest|destination)\s+|(?:^|\s)-o\s+)("[^"]+"|'[^']+'|\$[A-Za-z_]\w*|[^\s|&;)]+)/gi
/** pwsh / bash 变量赋值：`$out="D:\…"`、`OUT=/path`。 */
const BATCH_VAR_RE = /(?:^|[\s;&|(])\$?([A-Za-z_]\w*)\s*=\s*("([^"]*)"|'([^']*)'|([^\s;&|)]+))/g
const BATCH_CD_RE = /\bcd\s+["']?([A-Za-z]:[\\/][^"'\s;|&]+|\/[A-Za-z][\\/][^"'\s;|&]+)["']?/g

/**
 * 目录能不能当「批量图库卡」。
 *
 * 与 isScannableOutsideDir 的区别：**允许在扫描根内**（图库常常就落在产出根下），
 * 但同样拒绝系统目录、临时目录、下载 / 桌面、node_modules、盘根与家目录本身。
 */
export function isBatchFolderUsable(dir) {
  let abs = ''
  try { abs = path.resolve(String(dir)) } catch { return false }
  const norm = abs.replace(/\\/g, '/').toLowerCase()
  const segs = norm.split('/').filter((s) => s !== '' && s !== ':')
  // 至少「盘:/目录/子目录」三层 —— 盘根和 C:/Users 不是图库
  if (segs.length < 3) return false
  if (/^[a-z]:\/users\/[^/]+$/.test(norm)) return false
  const banned = [
    '/windows', '/program files', '/programdata', '/$recycle.bin',
    '/appdata', '/node_modules', '/.git/', '/.dsh/',
    // 临时目录多是测试产物（技能自测会往 %TEMP% 里解压一份再跑），
    // 收录进来只会让面板被一次性垃圾占满。
    '/temp/', '/tmp/',
    '/system volume information',
    '/downloads', '/desktop', '/下载', '/桌面',
  ]
  for (const b of banned) if (norm.includes(b)) return false
  return true
}

/**
 * 从日志里找「批量下载的输出目录」。
 *
 * 实测命令长这样（老板 12-09 那批 403 张）：
 *   $out="D:\…\餐饮案例图库-2026-12-09" Remove-Item $out -Recurse -Force
 *   & $py collect.py --depth B --site case --pages 6 --download-images --max-images 15 --out $out
 * 目录不在 `--out` 后面直接写字面量，而是变量 —— 所以必须先解变量表。
 *
 * @returns Map<小写绝对路径, { dir, at }>
 */
export function extractBatchOutDirs(logText) {
  const found = new Map()
  if (typeof logText !== 'string' || logText === '') return found
  for (const line of linesOf(logText)) {
    if (line === '' || !line.includes('tool/call')) continue
    let record
    try { record = JSON.parse(line) } catch { continue }
    if (record?.type !== 'tool/call' || !BASH_TOOLS.has(record?.data?.name)) continue
    let args
    try { args = JSON.parse(record?.data?.arguments) } catch { continue }
    const cmd = String(args?.command ?? '')
    if (cmd === '' || !BATCH_HINT_RE.test(cmd)) continue
    const at = typeof record.time === 'number' ? record.time : 0
    if (!(at > 0)) continue

    const vars = new Map()
    for (const m of cmd.matchAll(BATCH_VAR_RE)) {
      const name = String(m[1] ?? '').toLowerCase()
      const val = String(m[3] ?? m[4] ?? m[5] ?? '').trim().replace(/^["']|["']$/g, '')
      if (name !== '' && val !== '') vars.set(name, val)
    }

    const targets = []
    for (const m of cmd.matchAll(BATCH_OUT_RE)) {
      const raw = String(m[1] ?? '').trim().replace(/^["']|["']$/g, '')
      if (raw === '') continue
      const varName = /^\$([A-Za-z_]\w*)$/.exec(raw)
      if (varName !== null) {
        const resolved = vars.get(varName[1].toLowerCase())
        if (resolved !== undefined) targets.push(resolved)
        continue
      }
      targets.push(raw)
    }
    // 没有 --out 时退回到 cd 的工作目录：有些脚本把输出目录写死在正文里，
    // 命令只剩 `cd "…"`。必须另有明确的下载动作（不能用「图片 / Image」这种
    // 处理图片也会出现的字样），否则 `cd default-workspace && python -c "from PIL
    // import Image …"` 会把脚本工作目录误收成图库卡。真伪仍由递归图片数把关。
    if (targets.length === 0 && BATCH_CD_DOWNLOAD_RE.test(cmd)) {
      for (const m of cmd.matchAll(BATCH_CD_RE)) targets.push(String(m[1] ?? ''))
    }

    for (const raw of targets) {
      if (!/^(?:[A-Za-z]:[\\/]|\/)/.test(raw)) continue
      let dir = ''
      try { dir = path.resolve(raw) } catch { continue }
      if (!isBatchFolderUsable(dir)) continue
      const key = dir.toLowerCase()
      const prev = found.get(key)
      if (prev === undefined || at > prev.at) found.set(key, { dir, at })
    }
  }
  return found
}

/**
 * 量一个目录：递归数图片、累加体积、记最新 mtime、数一级子目录。
 *
 * 上限两道：文件数 6000、深度 5。403 张的实测成本约 40ms（并发 stat），
 * 超大目录最多多花两三百毫秒，且结果只在会话解析时算一次（有 scopeCache 兜底）。
 */
export async function measureBatchFolder(dir) {
  const queue = [{ d: dir, depth: 0 }]
  const images = []
  const imageDirSet = new Set()
  let subDirs = 0
  let exists = false
  while (queue.length > 0) {
    const { d, depth } = queue.shift()
    let ents
    try { ents = await fsp.readdir(d, { withFileTypes: true }) } catch { continue }
    if (depth === 0) exists = true
    for (const e of ents) {
      if (images.length >= BATCH_FOLDER_MAX_FILES) break
      if (e.isDirectory()) {
        if (e.name.startsWith('.') || e.name === 'node_modules') continue
        if (depth === 0) subDirs += 1
        if (depth < BATCH_FOLDER_MAX_DEPTH) queue.push({ d: path.join(d, e.name), depth: depth + 1 })
        continue
      }
      if (!e.isFile()) continue
      if (!BATCH_IMAGE_EXTS.has(path.extname(e.name).toLowerCase())) continue
      images.push(path.join(d, e.name))
      imageDirSet.add(d.toLowerCase())
    }
  }
  let bytes = 0
  let newestMtime = 0
  let imageCount = 0
  for (let i = 0; i < images.length; i += BATCH_FOLDER_STAT_CONCURRENCY) {
    const chunk = images.slice(i, i + BATCH_FOLDER_STAT_CONCURRENCY)
    const stats = await Promise.all(chunk.map((p) => fsp.stat(p).catch(() => null)))
    for (const st of stats) {
      if (st === null || !st.isFile()) continue
      imageCount += 1
      bytes += st.size
      if (st.mtimeMs > newestMtime) newestMtime = st.mtimeMs
    }
  }
  // imageDirs = 真正装着图片的目录数。老板那批是「图片/<31 个案例>/」，
  // 一级子目录只有 1 个「图片」，但人想看的是「31 个案例文件夹」。
  return { imageCount, bytes, subDirs, imageDirs: imageDirSet.size, newestMtime, exists }
}

/**
 * 汇总成下发给前端的目录卡。
 *
 * 父子候选只留最上层（`_test` 与 `_test\C档` 同时出现时，父目录的递归数已经包含子目录，
 * 两张卡会重复计数）；按命令时刻倒序，最多 6 个。
 */
async function collectBatchFolders(logText, opts) {
  const raw = Number(opts?.min)
  const floor = Number.isFinite(raw) ? Math.max(0, Math.floor(raw)) : BATCH_FOLDER_MIN_IMAGES
  if (floor <= 0) return []
  const candidates = [...extractBatchOutDirs(logText).values()]
    .sort((a, b) => a.dir.length - b.dir.length)
  const roots = []
  for (const c of candidates) {
    const low = c.dir.toLowerCase()
    if (roots.some((kept) => low.startsWith(kept.dir.toLowerCase() + path.sep))) continue
    roots.push(c)
  }
  const out = []
  const now = Date.now()
  for (const c of roots) {
    const measured = await measureBatchFolder(c.dir)
    if (measured.exists !== true) continue
    const fresh = now - c.at < BATCH_FOLDER_FRESH_MS
    if (measured.imageCount === 0) {
      // 空目录：只有「刚起的命令 + 名字像图库」才先占个位（老板要的「一开始就有卡」）。
      // 否则 `_交付` 这种打包目录也会在 30 分钟内冒出来，纯属噪音。
      if (!(fresh && BATCH_LIB_NAME_RE.test(path.basename(c.dir)))) continue
    } else if (measured.imageCount < floor && !fresh) {
      // 老目录里只有几张图 → 不值得单独占一张卡
      continue
    }
    out.push({
      absPath: c.dir,
      name: path.basename(c.dir) || c.dir,
      at: c.at,
      ...measured,
    })
  }
  out.sort((a, b) => b.at - a.at)
  return out.slice(0, BATCH_FOLDER_MAX_DIRS)
}

/**
 * 从「命令执行结果」里提取脚本刚产出的媒体文件（2026-11-26）。
 *
 * 11-24 的 extractCommandMediaDirs 只认命令里的 `cd 绝对目录 + *.mp3` 通配符。
 * 但 pwsh 直接跑 Python 脚本时，命令里只有 `& $py "…\02_tts.py"`，既无 cd 也无
 * 通配符；音频路径只写在脚本正文和命令输出里。实测这类输出长这样：
 *     s1   开场    5.62s  s1.mp3                       ← 裸媒体文件名（产出清单）
 *     manifest: G:\…\项目\audio\manifest.json          ← 输出目录的绝对路径
 * 把「清单路径的父目录」与「裸媒体文件名」拼起来，就是本次真实产出的精确文件。
 *
 * 收紧条件（防止把长会话里历史调试输出中的老音频一起翻出来）：
 *   ① 只处理 BASH_TOOLS 的 tool/call 所对应的 tool/result（靠 callId 精确关联）；
 *   ② 同一条结果里必须同时出现「裸媒体文件名」和「绝对路径」；
 *   ③ 只收 mtime 与命令时刻相差 RESULT_MEDIA_WINDOW_MS 内的真实媒体文件
 *      （在 resolveSessionScope 里 stat 判定），命令刚产出的才要。
 *
 * 返回精确文件路径（绝对路径 → 命令时刻 ms），**不做目录级放宽**：
 * 目录级放宽会连带上百张同目录老文件（11-15 真实事故），精确白名单从根上避开。
 *
 * @returns Map<abs, callTimeMs>
 */
export function extractResultMediaFiles(logText) {
  const files = new Map()
  if (typeof logText !== 'string' || logText === '') return files

  const MEDIA_EXT = /\.(?:mp3|wav|m4a|aac|flac|ogg|oga|opus|wma|mp4|webm|mov|m4v|mkv|avi|ogv)$/i
  const BARE_MEDIA = /(?:^|[\s"'=（(,，:：])([^\s"'\\/|&;<>]*\.(?:mp3|wav|m4a|aac|flac|ogg|oga|opus|wma|mp4|webm|mov|m4v|mkv|avi|ogv))\b/gi
  const ABS_PATH = /[A-Za-z]:[\\/][^\s"'|&;<>()*?]+/g

  // 第一遍：命令类调用的 callId → 命令时刻。把结果文本的范围钉死在「命令执行」上。
  const calls = new Map()
  for (const line of linesOf(logText)) {
    if (line === '' || !line.includes('tool/call')) continue
    let record
    try { record = JSON.parse(line) } catch { continue }
    if (record?.type !== 'tool/call' || !BASH_TOOLS.has(record?.data?.name)) continue
    const id = String(record?.data?.callId ?? '')
    if (id === '') continue
    calls.set(id, typeof record.time === 'number' ? record.time : 0)
  }
  if (calls.size === 0) return files

  const add = (abs, callTime) => {
    let resolved
    try { resolved = path.resolve(abs) } catch { return }
    if (!files.has(resolved)) files.set(resolved, callTime)
  }

  // 第二遍：只处理能关联到命令调用的 tool/result。
  for (const line of linesOf(logText)) {
    if (line === '' || !line.includes('tool/result')) continue
    let record
    try { record = JSON.parse(line) } catch { continue }
    if (record?.type !== 'tool/result') continue
    const msg = record?.data?.message
    const rid = String(msg?.source?.callId ?? msg?.toolCallId ?? record?.data?.toolCallId ?? '')
    if (rid === '' || !calls.has(rid)) continue
    const callTime = calls.get(rid)
    const parts = Array.isArray(msg?.content) ? msg.content : []
    let text = ''
    for (const p of parts) {
      if (p && typeof p.text === 'string') text += `${p.text}\n`
    }
    if (text === '') continue
    const bare = new Set()
    for (const m of text.matchAll(BARE_MEDIA)) bare.add(String(m[1] ?? ''))
    if (bare.size === 0) continue
    for (const m of text.matchAll(ABS_PATH)) {
      let candidate = String(m[0]).replace(/[\\/]+$/, '').replace(/[.,;:，。；：、]+$/, '')
      let dir
      if (MEDIA_EXT.test(candidate)) {
        // 路径本身就是媒体文件：要求结果文本里也列出了它的裸名，才算证据配对。
        const base = path.basename(candidate)
        let paired = bare.has(base)
        if (!paired) {
          const low = base.toLowerCase()
          for (const name of bare) { if (name.toLowerCase() === low) { paired = true; break } }
        }
        if (!paired) continue
        add(candidate, callTime)
        dir = path.dirname(candidate)
      } else {
        dir = path.extname(candidate) === '' ? candidate : path.dirname(candidate)
      }
      for (const name of bare) {
        if (name === '' || name.includes('*') || name.includes('?')) continue
        add(path.join(dir, name), callTime)
      }
    }
  }
  return files
}

/** python 脚本在 GBK 控制台里 print 中文路径后，宿主按 UTF-8 收到时留下的替换字符。 */
const MOJIBAKE_CHAR = '\uFFFD'

/**
 * 复原被编码破坏的媒体绝对路径（2026-11-29）。
 *
 * 现场：脚本在 GBK 控制台 print 中文路径，宿主按 UTF-8 收，
 * `G:\DSH产出\p3-deliver\film\assets\audio\sfx.wav` 变成
 * `G:\DSH????\p3-deliver\film\assets\audio\sfx.wav`（`????` 实为 U+FFFD）。
 * 坏段只在开头（目录名），后面的相对尾部是完好的 —— 丢掉坏段，
 * 把尾部依次拼回每个扫描根，真实文件就能重新对上。
 *
 * 为什么不做「模糊搜索」：坏段后面可能接任意层级，拼根是最小假设；
 * 拼错的结果会被调用方的 stat + 30 分钟窗口挡掉，不会误收。
 *
 * @param candidate - 日志里出现的候选路径。
 * @param roots - 已解析的扫描根（绝对路径）。
 * @returns 候选真实路径（可能多个、可能都不存在，交给调用方判定）。
 */
export function repairMojibakeMediaPath(candidate, roots) {
  const text = String(candidate ?? '')
  if (!text.includes(MOJIBAKE_CHAR) || !Array.isArray(roots) || roots.length === 0) return []
  const segs = text.split(/[\\/]+/).filter((s) => s !== '')
  const badAt = segs.findIndex((s) => s.includes(MOJIBAKE_CHAR))
  // 坏段必须在中间或开头之后还有尾巴：整段都坏了就无可复原。
  if (badAt < 0 || badAt >= segs.length - 1) return []
  const tail = segs.slice(badAt + 1).join(path.sep)
  if (tail === '') return []
  const out = []
  for (const root of roots) {
    try {
      const p = path.join(root, tail)
      if (!out.includes(p)) out.push(p)
    } catch { /* 非法根忽略 */ }
  }
  return out
}

/** 全根「媒体文件名 → 绝对路径列表」索引缓存：同一批 roots 60 秒内复用，别每次 refresh 都走全树。 */
const BARE_MEDIA_INDEX_TTL_MS = 60 * 1000
const bareMediaIndexCache = new Map()
const BARE_INDEX_SKIP = new Set(['node_modules', '.git', '.dsh', '__pycache__', '$RECYCLE.BIN', 'System Volume Information'])
const BARE_INDEX_MAX_DEPTH = 7
const BARE_INDEX_MAX_HITS = 40

/**
 * 建「媒体文件名 → 路径」索引（2026-11-29）。
 *
 * 用途：命令结果里只打印了裸文件名（`narration.wav: ok`），既没有目录也没有通配符，
 * 精确配对无从下手。此时按文件名在扫描根里找，再用 mtime 与命令时刻的 30 分钟窗口收敛。
 *
 * 成本实测（G:\DSH产出 + G:\DSH任务文件）：3143 目录 / 38632 文件 / 425ms；
 * 加缓存后同一批 refresh 只付一次。
 *
 * freshAfter 是「必须覆盖到的最早命令时刻」：命令发生在索引建立之后，
 * 索引里必然没有它刚写出的文件。所以缓存只有在 `at >= freshAfter` 时才算有效
 * —— 否则新生成的音频会被 60 秒缓存挡住，老板看到的就是「生成完不出现」。
 */
async function buildBareMediaIndex(roots, extSet, freshAfter = 0) {
  const key = roots.join('|') + '::' + Array.from(extSet).sort().join(',')
  const now = Date.now()
  const hit = bareMediaIndexCache.get(key)
  if (hit !== undefined && hit.at >= freshAfter && now - hit.at < BARE_MEDIA_INDEX_TTL_MS) return hit.map
  const map = new Map()
  const walk = async (dir, depth) => {
    if (depth > BARE_INDEX_MAX_DEPTH) return
    let ents
    try { ents = await fsp.readdir(dir, { withFileTypes: true }) } catch { return }
    for (const e of ents) {
      const p = path.join(dir, e.name)
      if (e.isDirectory()) {
        if (!BARE_INDEX_SKIP.has(e.name)) await walk(p, depth + 1)
        continue
      }
      if (!e.isFile()) continue
      if (!extSet.has(path.extname(e.name).toLowerCase())) continue
      const k = e.name.toLowerCase()
      const arr = map.get(k)
      if (arr === undefined) map.set(k, [p])
      else if (arr.length < BARE_INDEX_MAX_HITS) arr.push(p)
    }
  }
  for (const r of roots) await walk(r, 0)
  bareMediaIndexCache.set(key, { at: now, map })
  // 缓存别无限长：留最近 4 批 roots 就够。
  if (bareMediaIndexCache.size > 4) {
    const oldest = Array.from(bareMediaIndexCache.entries()).sort((a, b) => a[1].at - b[1].at)[0]
    if (oldest !== undefined) bareMediaIndexCache.delete(oldest[0])
  }
  return map
}

/**
 * 收集「精确配对失败的媒体证据」（2026-11-29）。
 *
 * 与 extractResultMediaFiles 的关系：那个函数只认「裸名 + 绝对路径同现」的精确配对，
 * 本函数专收它漏掉的两种现场：
 *   ① 绝对路径本身被编码破坏（含 U+FFFD）→ 交给 repairMojibakeMediaPath 复原；
 *   ② 只有裸名、没有可用绝对路径 → 交给全根索引 + 时间窗兜底。
 * 判据依然钉在「命令类调用的 tool/result」上，不碰聊天正文。
 *
 * @returns 每条形如 { callTime, mojibake: string[], bare: string[] }
 */
export function extractLooseMediaEvidence(logText) {
  const rows = []
  if (typeof logText !== 'string' || logText === '') return rows
  const MEDIA_EXT = /\.(?:mp3|wav|m4a|aac|flac|ogg|oga|opus|wma|mp4|webm|mov|m4v|mkv|avi|ogv)$/i
  const BARE_MEDIA = /(?:^|[\s"'=（(,，:：])([^\s"'\\/|&;<>]*\.(?:mp3|wav|m4a|aac|flac|ogg|oga|opus|wma|mp4|webm|mov|m4v|mkv|avi|ogv))\b/gi
  const ABS_PATH = /[A-Za-z]:[\\/][^\s"'|&;<>()*?]+/g

  const calls = new Map()
  for (const line of linesOf(logText)) {
    if (line === '' || !line.includes('tool/call')) continue
    let record
    try { record = JSON.parse(line) } catch { continue }
    if (record?.type !== 'tool/call' || !BASH_TOOLS.has(record?.data?.name)) continue
    const id = String(record?.data?.callId ?? '')
    if (id === '') continue
    calls.set(id, typeof record.time === 'number' ? record.time : 0)
  }
  if (calls.size === 0) return rows

  for (const line of linesOf(logText)) {
    if (line === '' || !line.includes('tool/result')) continue
    let record
    try { record = JSON.parse(line) } catch { continue }
    if (record?.type !== 'tool/result') continue
    const msg = record?.data?.message
    const rid = String(msg?.source?.callId ?? msg?.toolCallId ?? record?.data?.toolCallId ?? '')
    if (rid === '' || !calls.has(rid)) continue
    const parts = Array.isArray(msg?.content) ? msg.content : []
    let text = ''
    for (const p of parts) {
      if (p && typeof p.text === 'string') text += `${p.text}\n`
    }
    if (text === '') continue

    const bare = new Set()
    for (const m of text.matchAll(BARE_MEDIA)) {
      const name = String(m[1] ?? '').toLowerCase()
      if (name !== '') bare.add(name)
    }
    // 注意：这里**不能**因为 bare 为空就跳过。脚本直接 print 完整路径时，
    // 媒体名第一次出现就在路径里，裸名集合本来就是空的，
    // 正是靠 mojibake 分支把它救回来（2026-11-29 实测）。
    const mojibake = []
    const paired = new Set()
    for (const m of text.matchAll(ABS_PATH)) {
      const candidate = String(m[0]).replace(/[\\/]+$/, '').replace(/[.,;:，。；、]+$/, '')
      if (!MEDIA_EXT.test(candidate)) continue
      const base = path.basename(candidate).toLowerCase()
      if (candidate.includes(MOJIBAKE_CHAR)) {
        mojibake.push(candidate)
        paired.add(base)
        continue
      }
      paired.add(base)
    }
    const unpaired = []
    for (const name of bare) if (!paired.has(name)) unpaired.push(name)
    if (mojibake.length === 0 && unpaired.length === 0) continue
    rows.push({ callTime: calls.get(rid) || 0, mojibake, bare: unpaired })
  }
  return rows
}


/**
 * 从会话日志首行解析会话开始时间（createdAt）。
 * @param logText - 解压后的日志文本。
 * @returns 毫秒时间戳；解析失败返回 0。
 */

export function parseSessionStartMs(logText) {
  if (typeof logText !== 'string' || logText === '') return 0
  const firstLine = linesOf(logText)[0]
  try {
    const first = JSON.parse(firstLine)
    return typeof first?.createdAt === 'number' ? first.createdAt : 0
  } catch {
    return 0
  }
}

/**
 * 给单个资产定分类。**唯一**的分类入口，别在别处复制这套判据。
 *
 * 规则（按优先级）：
 *   1. present 过 → 最终
 *   2. 「只被 read_image 看过」是候选输入，但必须能证明它早于会话开始就存在：
 *      - mtime < 会话开始 → 输入（用户预先提供的素材）
 *      - mtime >= 会话开始 → 中间（会话期间生成的，脚本产出常见这种）
 *   3. 其余 → 中间
 *
 * 为什么必须看时间：「被 read_image 看过」既可能是用户素材，也可能是脚本产出的图，
 * Agent 两者都会打开看。实测反例：
 *   - architecture.png：write 写的是脚本，file_path 不是它，只在 read_image 出现
 *   - 缩略图尺寸对比.png：文件名写在 bash 的 python 代码里，不是绝对路径
 * 这两类旧判据都会误判成「输入」。
 *
 * @param abs - 文件绝对路径。
 * @param info - extractAssetInfo 收集到的动作标记（会被写入 category）。
 * @param sessionStartMs - 会话开始时间；0 表示未知（此时不做输入判定）。
 */

export function extractOutputPaths(logText) {
  return new Set(extractAssetInfo(logText).keys())
}

/**
 * 算出「本对话」产出过的路径与任务目录。
 *
 * 支持多扫描目录（roots）：逐个判断路径落在哪个 root 下。
 * 修法 B：文件**直接躺在 root 根目录下**（没有子目录）时也要能匹配，
 * 原实现只取「第一层目录」并要求至少两段，导致根目录文件全部判为 0。
 *
 * @param config - 用户配置。
 * @param sessionId - 当前会话 id。
 * @param allRoots - 已解析的扫描目录列表（不传则内部再解析一次）。
 * @returns { ok, reason, taskDirs, paths, relPaths }
 */

/** 2026-12-03：单次扫描最多把多少个「对话根外目录」当虚拟根扫（防日志里目录爆炸）。 */
const MAX_OUTSIDE_DIRS = 12

/**
 * 2026-12-03「对话即根」：产出根外的某个目录能不能当虚拟根扫。
 *
 * 老板的心智模型是「不预设固定路径，资产跟着对话走」，所以本对话真正干过活的
 * 根外目录必须参与扫描；但**宁可少扫也不能乱扫** —— 系统目录、依赖目录、
 * DSH 自身运行数据一旦卷进来，资产台会被几千个无关文件灌满。
 * 层级少于 2 段（盘根、C:/Users 这种）同样拒绝：那是「整个盘」不是「一个工作目录」。
 */
export function isScannableOutsideDir(dir, roots) {
  let abs = ''
  try { abs = path.resolve(String(dir)) } catch { return false }
  const norm = abs.replace(/\\/g, '/').toLowerCase()
  const segs = norm.split('/').filter((s) => s !== '' && s !== ':')
  // 至少「盘:/目录/子目录」三层：C:/、C:/Users 这种是「整个盘 / 一堆人的家目录」，不是工作目录
  if (segs.length < 3) return false
  // 用户家目录本身不扫（里面的子目录才可能是工作区）
  if (/^[a-z]:\/users\/[^/]+$/.test(norm)) return false
  for (const r of roots ?? []) {
    // 已经在扫描根内 → 正规 BFS 会扫到，不必再当虚拟根（否则同一文件进两次）
    if (isInside(path.resolve(String(r)), abs)) return false
  }
  const banned = [
    '/windows', '/program files', '/programdata', '/$recycle.bin',
    '/appdata', '/node_modules', '/.git/', '/.dsh/', '/temp/', '/tmp/',
    '/system volume information',
    // 下载 / 桌面不是产出目录：会话在下载目录里读写几张图很常见，
    // 一旦当虚拟根就会把整个下载目录里「会话开始之后」的东西全吸进来
    // （实测 D:/Downloads 一次吸了 86 张贴图、模型预览，全标素材）。
    '/downloads', '/desktop', '/下载', '/桌面',
  ]
  for (const b of banned) {
    if (norm.includes(b)) return false
  }
  const base = path.basename(abs)
  if (base.startsWith('.') && base !== '..') return false
  try {
    if (!statSync(abs).isDirectory()) return false
  } catch {
    return false
  }
  return true
}

/**
 * 会话解析结果的进程内缓存（v1.7.0）。
 *
 * resolveSessionScope 每次都要把日志整份解压、再跑六七个提取器（实测 250ms 上下）。
 * 日志没变的时候这个结果一个字都不会变，没有任何理由重算 ——
 * 但「切回上一个对话」「全局视图顺带算当前会话」这两条路径一直在重复付这笔钱。
 *
 * 键 = 日志路径 + mtime + size + 产出根集合：
 * 日志一变（当前对话正在聊）就自然失效，不会给出陈旧结果。
 * 只留 8 条，够覆盖「当前 + 最近几条」的来回切换。
 *
 * 命中时返回深拷贝：调用方会往 categoryByRel 里补截帧标签、往 relPaths 里加派生条目，
 * 直接给同一个对象会被后一轮污染。
 */
const SCOPE_CACHE_MAX = 8
const scopeCache = new Map()

function cloneScopeInfo(info) {
  const kids = Array.isArray(info?.forkedChildren?.children) ? info.forkedChildren.children : null
  return {
    ...info,
    taskDirs: [...(info.taskDirs ?? [])],
    paths: [...(info.paths ?? [])],
    relPaths: [...(info.relPaths ?? [])],
    inheritedPaths: [...(info.inheritedPaths ?? [])],
    inheritedRelPaths: [...(info.inheritedRelPaths ?? [])],
    sessionDirs: [...(info.sessionDirs ?? [])],
    sessionDirsAbs: [...(info.sessionDirsAbs ?? [])],
    outsideDirsAbs: [...(info.outsideDirsAbs ?? [])],
    presentedDeliveries: [...(info.presentedDeliveries ?? [])],
    referencedDeliveries: [...(info.referencedDeliveries ?? [])],
    categoryByRel: new Map(info.categoryByRel instanceof Map ? info.categoryByRel : []),
    forkedChildren: kids === null
      ? info.forkedChildren
      : {
        ...info.forkedChildren,
        children: kids.map((k) => ({
          ...k,
          paths: [...(k?.paths ?? [])],
          inheritedPaths: [...(k?.inheritedPaths ?? [])],
        })),
      },
  }
}

export async function resolveSessionScope(config, sessionId, allRoots) {
  const opts = resolveOptions(config)
  const roots = Array.isArray(allRoots) && allRoots.length > 0 ? allRoots : opts.roots
  const sessionsDir = typeof config?.sessionsDir === 'string' && config.sessionsDir !== ''
    ? path.resolve(config.sessionsDir)
    : DEFAULT_SESSIONS_DIR
  const sessionDir = await locateSessionDir(sessionsDir, sessionId)
  if (sessionDir === null) {
    return { ok: false, reason: 'session-not-found', taskDirs: [], paths: [], relPaths: [], outsideDirsAbs: [], subSessions: 0 }
  }
  const logPath = path.join(sessionDir, 'session.v4.jsonl.zstd')
  // 先 stat 一次：既用于缓存键，也用来在命中时直接跳过整份解压
  let logStat = null
  try { logStat = statSync(logPath) } catch { logStat = null }
  const rootsKey = roots.map((r) => path.resolve(r).toLowerCase()).join('|')
  const cacheKey = logStat === null ? '' : `${logPath}|${logStat.mtimeMs}|${logStat.size}|${rootsKey}`
  if (cacheKey !== '') {
    const cached = scopeCache.get(cacheKey)
    if (cached !== undefined) {
      // LRU：命中的挪到队尾
      scopeCache.delete(cacheKey)
      scopeCache.set(cacheKey, cached)
      return cloneScopeInfo(cached)
    }
  }
  const logText = await readSessionLogText(logPath)
  if (logText === '') {
    return { ok: false, reason: 'log-empty', taskDirs: [], paths: [], relPaths: [], outsideDirsAbs: [], subSessions: 0 }
  }
  // 会话开始时间：用于区分「用户素材」与「会话期间产出」
  const createdAtMs = parseSessionStartMs(logText)
  // 2026-11-24：脚本直接下载的媒体（配音 mp3 等）没有 present/write 记录，
  // 只以 cd 目录 + *.mp3 出现在命令里；把这类目录登记进来，BFS 才会放行目录里的真实文件。
  const commandMediaDirs = extractCommandMediaDirs(logText)
  // 2026-11-24 分叉资产隔离：分叉会话的「有效开始时间」是分叉点，不是会话创建时间。
  // 宿主会把来源会话到分叉点的历史整段复制过来（isSeeded + end-seed inherited），
  // 若沿用 createdAt，继承段的产出会被算成「本对话」的，跟主线重复。
  // sessionStartMs 同时掌管同目录放宽的时间门槛，改这里一处两条路径都干净。
  const fork = parseForkBoundary(logText)
  const sessionStartMs = fork.isFork && fork.forkAtMs > createdAtMs ? fork.forkAtMs : createdAtMs
  // 2026-11-24：反向隔离。主线会话要认出「从它分叉出去的子会话」，
  // 把子会话分叉后的新产出按绝对路径挡在主线之外；分叉会话自己不需要这一步。
  const forkedChildren = fork.isFork
    ? { children: [] }
    : await findForkedChildren(sessionsDir, sessionId, logText)
  const allAssets = extractAssetInfo(logText, sessionStartMs)

  // 2026-11-26：pwsh 跑脚本时音频只出现在命令结果里（裸文件名 + manifest 绝对路径），
  // 11-24 的 cd + 通配符补丁认不到。把「命令刚产出的精确媒体文件」并进资产表：
  // 精确白名单，不做目录级放宽，避免连带吸进同目录的老文件。
  const resultMediaExt = new Set((opts.mediaExtensions ?? []).map((e) => String(e).toLowerCase()))
  const addResultMedia = (abs, callTime) => {
    if (allAssets.has(abs) || !(callTime > 0)) return
    if (!resultMediaExt.has(path.extname(abs).toLowerCase())) return
    let st
    try { st = statSync(abs) } catch { return }
    if (!st.isFile()) return
    // 只收「命令刚跑完时产出」的媒体：长会话里历史调试输出提到的老音频
    // 与命令时刻差着好几天，一律挡掉。
    if (Math.abs(st.mtimeMs - callTime) > RESULT_MEDIA_WINDOW_MS) return
    allAssets.set(abs, {
      presented: false, written: true, viewed: false, bashMentioned: true,
      lastMs: callTime,
    })
  }
  // 2026-11-29：脚本在 GBK 控制台里 print 中文路径 → 日志里只剩 U+FFFD，
  // 精确配对必然失败；命令结果只给裸名（`narration.wav: ok`）时也无从拼路径。
  // 两条补救都挂在这里，判据仍是「命令时刻 ±30 分钟内的真实文件」，不做目录级放宽。
  const mergeResultMedia = async (text) => {
    for (const [abs, callTime] of extractResultMediaFiles(text)) addResultMedia(abs, callTime)
    for (const ev of extractLooseMediaEvidence(text)) {
      for (const bad of ev.mojibake) {
        for (const fixed of repairMojibakeMediaPath(bad, roots)) addResultMedia(fixed, ev.callTime)
      }
      if (ev.bare.length === 0) continue
      // 每次都问一次：buildBareMediaIndex 内部按 freshAfter 判缓存是否过期，
      // 刚跑完的命令一定会触发重建，不会让新文件被旧索引挡住。
      const bareIndex = await buildBareMediaIndex(roots, resultMediaExt, ev.callTime)
      for (const name of ev.bare) {
        for (const p of bareIndex.get(name) ?? []) addResultMedia(p, ev.callTime)
      }
    }
  }
  await mergeResultMedia(logText)

  // 2026-12-01：命令结果没写媒体名（只写日志路径），等 present 才显示 → 太晚。
  // 只把命令 cd 过的工作目录里、命令时刻 ±30 分钟真实写出的媒体按精确路径收进来。
  // 此时还没 present，分类自然是「过程稿」；老板交付后 present 会覆盖成「成片」。
  const WORK_DIR_SKIP = new Set(['node_modules', '.git', '.dsh', '__pycache__', '$RECYCLE.BIN', 'System Volume Information', 'venv', '.venv'])
  const mergeCommandWorkMedia = async (text) => {
    for (const { dir, at } of extractCommandWorkDirs(text).values()) {
      if (!roots.some((r) => isInside(r, dir))) continue
      const walk = async (cur, depth) => {
        if (depth > 3) return
        let ents
        try { ents = await fsp.readdir(cur, { withFileTypes: true }) } catch { return }
        for (const e of ents) {
          if (e.isDirectory()) {
            if (!WORK_DIR_SKIP.has(e.name)) await walk(path.join(cur, e.name), depth + 1)
            continue
          }
          if (!e.isFile() || !resultMediaExt.has(path.extname(e.name).toLowerCase())) continue
          addResultMedia(path.join(cur, e.name), at)
        }
      }
      await walk(dir, 0)
    }
  }
  await mergeCommandWorkMedia(logText)
  // v1.6.8：本会话 present 过、但落在产出根之外的媒体（对话交付，只读引用）。
  const presentedDeliveries = extractPresentedDeliveries(logText, roots, DELIVERY_MEDIA_EXTS, sessionStartMs)
  let outsideAssets = await collectSessionOutsideAssets(logText, roots, sessionStartMs, presentedDeliveries)
  const mergeOutside = (target, list) => {
    for (const d of list) {
      if (!target.some((x) => x.absPath.toLowerCase() === d.absPath.toLowerCase())) target.push(d)
    }
  }

  // 修法 C：合并所有子会话（子智能体）的产出路径
  const subLogs = await findSubSessionLogs(sessionsDir, sessionId)
  for (const subLog of subLogs) {
    const subText = await readSessionLogText(subLog)
    if (subText === '') continue
    await mergeResultMedia(subText)
    await mergeCommandWorkMedia(subText)
    const subPresented = extractPresentedDeliveries(subText, roots, DELIVERY_MEDIA_EXTS, sessionStartMs)
    for (const d of subPresented) {
      if (!presentedDeliveries.some((x) => x.absPath.toLowerCase() === d.absPath.toLowerCase())) presentedDeliveries.push(d)
    }
    const subOutside = await collectSessionOutsideAssets(subText, roots, sessionStartMs, subPresented)
    mergeOutside(outsideAssets.produced, subOutside.produced)
    mergeOutside(outsideAssets.references, subOutside.references)
    for (const [abs, info] of extractAssetInfo(subText, sessionStartMs)) {
      const existing = allAssets.get(abs)
      if (existing) {
        // 合并标记：任一处 present 就算最终
        existing.presented = existing.presented || info.presented
        existing.written = existing.written || info.written
        existing.viewed = existing.viewed || info.viewed
        existing.bashMentioned = existing.bashMentioned || info.bashMentioned
      } else {
        allAssets.set(abs, info)
      }
    }
  }

  // 合并后重新归类（因为 presented/written 可能变了）。
  // 统一走 classifyAsset，避免两处判据分叉 —— v0.8.1 就是这里漏改导致分类不准。
  for (const [abs, info] of allAssets) {
    classifyAsset(abs, info, sessionStartMs)
  }

  const normalized = []
  const relPaths = []
  // 2026-11-24：分叉会话里「继承自主线」的资产单独记录，不并入本分支的「当前对话」。
  const inheritedPaths = []
  const inheritedRelPaths = []
  const taskDirs = new Set()
  // v0.14.7：会话引用过的「精确目录」（相对 root、小写，空串表示 root 直属层）。
  // 外部拷进同一目录、没被日志引用的图片，也要能在「当前对话」里看到并标为素材。
  const sessionDirs = new Set()
  /**
   * v0.16.2：同一批目录的**绝对路径**（保留原始大小写）。
   *
   * 只留相对路径时，Host 拼目录只能赌「属于第一个 root」—— 本机有两个产出根
   * （G:/DSH产出、G:/DSH任务文件），会话只用了第二个时就会拼到第一个根下，
   * mkdir 造出一个空目录，粘贴的资产凭空消失。这里把根一起记下来。
   */
  const sessionDirsAbs = new Set()
  // relPath(小写) → 分类，供扫描时标注
  const categoryByRel = new Map()

  for (const [abs, info] of allAssets) {
    const absolute = path.resolve(abs)
    // 找出该路径属于哪个 root
    let ownerRoot = null
    for (const r of roots) {
      if (isInside(r, absolute)) { ownerRoot = r; break }
    }
    if (ownerRoot === null) continue

    const rel = path.relative(ownerRoot, absolute)
    const segs = rel.split(path.sep).filter((s) => s !== '')
    const relPath = rel.split(path.sep).join('/')

    // 分叉会话：最后被日志提及的时间早于分叉边界 → 继承自主线的资产。
    // 2026-11-24 口径修正：照常进主列表（图片/文件/音视频混排），只额外记进
    // inherited*，由 scanGallery 给条目打 inherited:true；前端加「继承」角标
    // 区分来源，除删除提示外的交互与本对话产出完全一致。
    // lastMs=0（事件没带 time）保守当作本对话，宁可多显示也不误删。
    const isInherited = fork.isFork && info.lastMs > 0 && info.lastMs < fork.forkAtMs
    if (isInherited) {
      inheritedPaths.push(absolute)
      inheritedRelPaths.push(relPath)
    }

    normalized.push(absolute)
    relPaths.push(relPath)
    categoryByRel.set(relPath.toLowerCase(), info.category)
    sessionDirs.add(parentDirOf(relPath))
    sessionDirsAbs.add(path.dirname(absolute))
    // 修法 B：有子目录时取第一层；没有子目录（文件直接在 root 下）时，
    // 用空字符串占位，表示「只在根目录层匹配」，不再直接丢弃
    if (segs.length >= 2) taskDirs.add(segs[0])
  }

  // 2026-11-24：脚本直接下载的媒体目录（命令里 cd + 媒体通配符）也算会话用过的目录。
  // 只收落在产出根内的、且确实存在的绝对路径；仍受 BFS 深度与 isFreshSince 门槛约束。
  for (const absDir of commandMediaDirs.values()) {
    let ownerRoot = null
    for (const r of roots) {
      if (isInside(r, absDir)) { ownerRoot = r; break }
    }
    if (ownerRoot === null) continue
    try {
      if (!statSync(absDir).isDirectory()) continue
    } catch {
      continue
    }
    const relDir = path.relative(ownerRoot, absDir).split(path.sep).join('/')
    if (relDir === '' || relDir.startsWith('..')) continue
    sessionDirs.add(relDir.toLowerCase())
    sessionDirsAbs.add(absDir)
  }

  /**
   * 2026-12-03「对话即根」：本对话在产出根外真正干过活的目录。
   *
   * 原来只有 roots 内的目录参与扫描，根外的文件只能靠日志里 present/write 的
   * **精确路径**单条收录 —— 手动拷进产出目录的图没有日志证据，于是永远不显示
   * （老板 19:15 实测报的正是这个）。这里把这些目录收集出来交给 scanGallery
   * 当虚拟根小范围扫一遍：目录里**会话开始之后**新出现的文件按素材收录，
   * 老文件照旧不掺进来（沿用同目录放宽的时间门槛）。
   */
  const outsideDirsAbs = []
  {
    const seen = new Set()
    const pool = []
    const consider = (absFile) => {
      let dir = ''
      try { dir = path.dirname(path.resolve(String(absFile))) } catch { return }
      const key = dir.toLowerCase()
      if (seen.has(key)) return
      seen.add(key)
      if (!isScannableOutsideDir(dir, roots)) return
      pool.push(dir)
    }
    for (const d of outsideAssets.produced) consider(d?.absPath)
    for (const d of outsideAssets.references) consider(d?.absPath)
    // 命令工作目录（cd 到某处跑的脚本）：同样可能在那里产出文件
    for (const absDir of commandMediaDirs.values()) {
      let dir = ''
      try { dir = path.resolve(String(absDir)) } catch { continue }
      const key = dir.toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      if (!isScannableOutsideDir(dir, roots)) continue
      pool.push(dir)
    }
    // 去掉被别的候选包含的子目录：父目录的 BFS 会扫到它，留着只会让同一文件进两次
    pool.sort((a, b) => a.length - b.length)
    for (const dir of pool) {
      const low = dir.toLowerCase()
      if (outsideDirsAbs.some((kept) => low.startsWith(kept.toLowerCase() + path.sep))) continue
      outsideDirsAbs.push(dir)
      if (outsideDirsAbs.length >= MAX_OUTSIDE_DIRS) break
    }
  }

  /**
   * 2026-12-09：批量下载图库（老板：这类产出不该逐张算资产）。
   * 只出「文件夹卡」，图片本身一条都不收。
   */
  const batchFolders = await collectBatchFolders(logText, { min: opts?.batchFolderMin })

  // v1.7.26：「本次产出」区只显示最近一次有产出的对话。算出最后一批连续 present
  // 的起点与路径，scanGallery 据此把根内产出提升进 delivered、把旧交付移出该区。
  const latestDeliveryBatch = extractLatestDeliveryBatch(logText)

  const finalResult = {
    ok: true,
    reason: 'ok',
    // 2026-11-24：分叉会话用分叉点当「会话开始」，同时掌管下面的放宽时间门槛
    isFork: fork.isFork,
    forkAtMs: fork.forkAtMs,
    forkedChildren,
    inheritedPaths,
    inheritedRelPaths,
    // 2026-11-15：同目录放宽只收本对话开始之后新出现 / 改动的文件
    sessionStartMs,
    taskDirs: [...taskDirs],
    paths: normalized,
    relPaths,
    categoryByRel,
    sessionDirs: [...sessionDirs],
    sessionDirsAbs: [...sessionDirsAbs],
    // 2026-12-02：产出根外、但确属本对话的「本次产出」与「引用资料」分开下发
    presentedDeliveries: outsideAssets.produced,
    referencedDeliveries: outsideAssets.references,
    // 2026-12-03：本对话在产出根外的「工作目录」，scanGallery 当虚拟根扫
    outsideDirsAbs,
    // 2026-12-09：批量下载图库（一张文件夹卡，不含任何图片条目）
    batchFolders,
    // v1.7.26：最近一批连续产出的起点/路径，「本次产出」区据此只显示最近一次对话
    latestDeliveryBatch,
    subSessions: subLogs.length,
  }

  // 日志没变 → 下一轮直接命中（键里带着 mtime/size，当前对话一有新事件就自动失效）
  if (cacheKey !== '') {
    if (scopeCache.size >= SCOPE_CACHE_MAX) {
      const oldest = scopeCache.keys().next()
      if (!oldest.done) scopeCache.delete(oldest.value)
    }
    scopeCache.set(cacheKey, finalResult)
  }
  return finalResult
}

/**
 * 扫描画廊候选：广度优先、深度受限、跳过批量目录、有目录/条目预算。
 * 结果按修改时间倒序，只回传 maxItems 条，另外给出 total 供「还有 N 张」。
 */

export async function scanGallery(config, kind = 'image', scope = 'global', sessionId = '', page = 1, optsOverride) {
  // 2026-11-25：第 6 个参数只给内部「按分类取全量」用，且只认 maxItems。
  // 把它抬到 5000，「按标签圈选」一次就能拿全，不必按页重扫 ——
  // 当前对话视图每扫一页都要重解一次会话日志，翻十几页会让面板卡住好几秒。
  const optsBase = resolveOptions(config)
  const opts = optsOverride !== undefined && optsOverride !== null && Number(optsOverride.maxItems) > 0
    ? { ...optsBase, maxItems: Math.max(1, Math.trunc(Number(optsOverride.maxItems))) }
    : optsBase
  const now = Date.now()
  const cutoff = now - opts.windowHours * 3600_000
  const isFile = kind === 'file'
  const isMedia = kind === 'media'
  const isSession = scope === 'session'
  // 页码从 1 开始；非法值一律回到第 1 页
  const currentPage = Math.max(1, Math.trunc(Number(page) || 1))
  // 图片格式永远排除在文件画廊之外；防止用户配置误把图片塞进来。
  // 2026-12-07：SVG 不在此列 —— 老板拍板归文件类，点击走宿主原生右侧栏。
  const extraImageEx = new Set(['.png', '.jpg', '.jpeg', '.webp', '.bmp', '.tif', '.tiff', '.heic', '.avif', '.ico'])
  // 音视频同样不能混进文件画廊（v0.10.1）：音视频有自己的画廊
  const mediaEx = new Set(opts.mediaExtensions)
  let rawExts
  if (isFile) rawExts = opts.fileExtensions
  else if (isMedia) rawExts = opts.mediaExtensions
  else rawExts = opts.extensions
  const extSet = new Set(rawExts.filter((e) => !(
    (isFile && extraImageEx.has(e))
    || (isFile && mediaEx.has(e))
    || (isMedia && extraImageEx.has(e))
  )))
  const skipSet = new Set(opts.skipDirs)
  /**
   * 2026-12-02：交付项（产出根外）是否属于当前画廊类型。
   * 直接复用 extSet —— 与资产根内条目同一份白名单，切到「文件 / 音视频」
   * 视图时统计数字才不会混进图片。
   */
  const deliveryKindMatch = (d) => {
    const ext = String(d?.extension ?? '').toLowerCase()
    if (ext === '' || MACHINE_FILE_EXTS.has(ext)) return false
    return extSet.has(ext)
  }

  // 截帧登记（v0.14.3）：新截出来的 PNG 不在任何会话日志里，
  // 靠这份只读登记把它挂回产出它的对话，否则会掉进「历史资产」组。
  const frameByRel = new Map()
  try {
    const stored = await readFrames(opts.settingsFile)
    for (const [rel, f] of Object.entries(stored.frames ?? {})) {
      if (f !== null && typeof f === 'object') frameByRel.set(String(rel).toLowerCase(), f)
    }
  } catch { /* 读不到就不登记，不影响正常扫描 */ }

  // 当前对话范围：先解析会话日志（含子智能体会话），得到「本对话产出过的路径」
  let scopeInfo = { ok: true, reason: 'global', taskDirs: [], paths: [], relPaths: [], subSessions: 0 }
  let sessionRelSet = null
  // 2026-11-24：继承自主线的资产绝对路径集合（分叉会话才有值；global 模式为 null）
  let inheritedAbsSet = null
  // 2026-11-24：主线视图要排除的「分叉子会话分叉后新产出」绝对路径集合
  let childForkAbsSet = null
  // 2026-11-24：主线里「被分叉会话带走的共享资产」——前端加同款虚线框 +「共享」角标
  let sharedAbsSet = null
  // 截帧 / 遮罩 / 填充预览只登记在 frames.json，不在会话日志里；
  // 它们按相对路径登记，另外用相对路径集合挡一道（含 overlayRelPath）。
  let childForkRelSet = null
  // v0.14.7：会话引用过的目录集合。同目录下的外部图片也纳入「当前对话」，
  // 但不在精确路径白名单里 —— 它们会被自动标为「素材」(input)。
  let sessionDirSet = null
  let sessionStartMs = 0
  // v1.6.8：当前对话的「对话交付」分区（产出根外的 present 媒体）
  let delivered = []
  let referenced = []
  if (isSession) {
    scopeInfo = await resolveSessionScope(config, sessionId, opts.roots)
    sessionStartMs = Number(scopeInfo.sessionStartMs) || 0
    // 修法 B：用「精确相对路径」集合判定，而不是只靠第一层目录名。
    // 这样既能处理有子目录的情况，也能处理「文件直接躺在 root 根目录下」。
    sessionRelSet = new Set((scopeInfo.relPaths ?? []).map((p) => p.toLowerCase()))
    // 2026-11-24：继承自主线的资产绝对路径集合。用于给扫描条目打 inherited 标记——
    // 这类文件常落在「本对话用过的目录」里，也可能被手工拷贝改新 mtime，
    // 只有按日志算出的精确路径集合才认得准来源。
    inheritedAbsSet = new Set(
      (Array.isArray(scopeInfo.inheritedPaths) ? scopeInfo.inheritedPaths : []).map((x) => {
        try { return path.resolve(String(x)).toLowerCase() } catch { return '' }
      }),
    )
    const kids = Array.isArray(scopeInfo.forkedChildren?.children) ? scopeInfo.forkedChildren.children : []
    if (kids.length > 0) {
      childForkAbsSet = new Set()
      childForkRelSet = new Set()
      sharedAbsSet = new Set()
      const kidIds = new Set(kids.map((kid) => String(kid?.id ?? '')))
      for (const kid of kids) {
        for (const abs of (Array.isArray(kid?.paths) ? kid.paths : [])) {
          try { childForkAbsSet.add(path.resolve(String(abs)).toLowerCase()) } catch { /* 跳过 */ }
        }
        // 子会话的继承段（分叉点前）就是「从主线带走」的那批，主线侧标共享
        for (const abs of (Array.isArray(kid?.inheritedPaths) ? kid.inheritedPaths : [])) {
          try { sharedAbsSet.add(path.resolve(String(abs)).toLowerCase()) } catch { /* 跳过 */ }
        }
      }
      // 分叉会话生成的遮罩图（kind:'mask'）与半透明填充（overlayRelPath）
      // 只在 frames.json 里登记，日志没有它们的影子；按会话 id 反查一并排除。
      for (const [rel, f] of frameByRel) {
        if (!kidIds.has(String(f?.sessionId ?? ''))) continue
        childForkRelSet.add(rel)
        const overlay = String(f?.overlayRelPath ?? '').toLowerCase()
        if (overlay !== '') childForkRelSet.add(overlay)
      }
      if (childForkAbsSet.size === 0) childForkAbsSet = null
      if (childForkRelSet.size === 0) childForkRelSet = null
    }
    sessionDirSet = new Set((scopeInfo.sessionDirs ?? []).map((d) => String(d).toLowerCase()))
    // 会话日志缺失时 resolveSessionScope 可能不带分类表，补一个空的
    if (!(scopeInfo.categoryByRel instanceof Map)) scopeInfo.categoryByRel = new Map()
    // 本对话派生出来的资产（截帧 / 粘贴 / 裁剪）：让它通过范围过滤，并给一个明确标签
    for (const [rel, f] of frameByRel) {
      if (String(f.sessionId ?? '') === sessionId) {
        sessionRelSet.add(rel)
        scopeInfo.categoryByRel?.set(rel, frameCategoryOf(f))
        sessionDirSet.add(parentDirOf(rel))
      }
    }
  }

  // 会话索引：建立「文件 → 所属对话 + 分类」的映射，供全局按对话分组用
  delivered = Array.isArray(scopeInfo.presentedDeliveries) ? scopeInfo.presentedDeliveries : []
  referenced = Array.isArray(scopeInfo.referencedDeliveries) ? scopeInfo.referencedDeliveries : []
  // v1.7.26：「本次产出」区只显示最近一次有产出的对话。根外交付里，早于最新批次
  // 起点的旧交付移出该区（它们仍在全局历史分组里可见）。latestBatchSinceMs>0 才过滤，
  // 无 present 记录的历史会话保持原行为，避免回归。
  const latestBatch = isSession ? (scopeInfo.latestDeliveryBatch ?? null) : null
  const latestBatchSinceMs = Number(latestBatch?.sinceMs) || 0
  const latestBatchAbsSet = new Set((Array.isArray(latestBatch?.paths) ? latestBatch.paths : [])
    .map((p) => { try { return path.resolve(String(p)).toLowerCase() } catch { return '' } }))
  if (isSession && latestBatchSinceMs > 0) {
    const inBatch = (d) => {
      const abs = String(d?.absPath ?? d?.deliveryAbs ?? '')
      let low = ''
      try { low = abs === '' ? '' : path.resolve(abs).toLowerCase() } catch { low = '' }
      // 时间门槛为主；路径集合兜底（子会话 present 可能只留下路径）
      return Number(d?.presentedAt) >= latestBatchSinceMs || (low !== '' && latestBatchAbsSet.has(low))
    }
    delivered = delivered.filter(inBatch)
  }

  const sessionsDir = typeof config?.sessionsDir === 'string' && config.sessionsDir !== ''
    ? path.resolve(config.sessionsDir)
    : DEFAULT_SESSIONS_DIR
  let sessionIndex = null
  // 全局模式才需要索引（当前对话模式已有自己的 scopeInfo）
  if (!isSession) {
    sessionIndex = await buildSessionIndex(sessionsDir, opts, {
      readSessionLogText,
      extractAssetInfo,
      // v1.6.5：重启后复用上次的日志解析结果，避免每次开面板都全量解压 zstd。
      cacheFile: sessionIndexCacheFileFor(opts.settingsFile),
    })
  }

  // 文件绝对路径 → [{ sessionId, title, createdAt, category }]（**多值**）
  //
  // 2026-11-25：子智能体会话（parentSession 指向父会话）的产出并进**根父会话**。
  // 「当前对话」视图本来就把子会话资产合并（见 resolveSessionScope 的「修法 C」），
  // 但全局按对话分组时子会话是按 owner 单独成组的 —— 两套尺子不一致，实测就是
  // 「全局里这个对话只有 5 张，点进对话却有 35 张」，看着像资产丢了。
  //
  // 同日再改：改成**多值**。原先「一个文件只归一个对话，谁最近引用算谁的」，
  // 结果只要另一个对话贴过这张图，原对话的组里就少一张（老板实测：打开有 21 张、
  // 全局只剩 5 张）。现在凡是在日志里引用过它的对话都记下来，分组时各入各的组，
  // 两个视图才对得上账。实测全库 3527 个被引用的文件里 1523 个被多个对话引用。
  const rootSessionOf = buildRootSessionResolver(sessionIndex)
  const ownerByAbs = new Map()
  if (sessionIndex !== null) {
    for (const [sid, entry] of sessionIndex) {
      const rootId = rootSessionOf(sid)
      const rootEntry = rootId === sid ? entry : sessionIndex.get(rootId)
      const groupTitle = String(rootEntry?.title ?? entry.title ?? '')
      const groupCreatedAt = Number(rootEntry?.createdAt) || Number(entry.createdAt) || 0
      for (const [abs, cat] of entry.files) {
        let list = ownerByAbs.get(abs)
        if (list === undefined) {
          list = []
          ownerByAbs.set(abs, list)
        }
        const exist = list.find((x) => x.sessionId === rootId)
        if (exist === undefined) {
          list.push({
            sessionId: rootId,
            title: groupTitle,
            createdAt: groupCreatedAt,
            category: cat,
            // 原始产出会话：子会话时与 sessionId 不同，供诊断用
            ...(rootId === sid ? {} : { ownerSessionId: sid }),
          })
        } else if (CATEGORY_RANK[cat] > CATEGORY_RANK[exist.category]) {
          // 同一对话多次引用（父 + 子会话）时取更确定的那一档：final > intermediate > input
          exist.category = cat
        }
      }
    }
  }

  // 2026-11-25：全局分组的「产出者」索引 —— 靠「用过的目录 + 时间窗口」判定谁产出的。
  //
  // 起因（老板两次报）：全局里「DSH辅助漫剧制作流程」只剩 2 张，切进该对话却有 13 张。
  // 那 11 张在 11-24 13:25 产出，却被 11-24 20:21 才开张的同名对话 (1)「引用」走了 ——
  // 文件比它开张还早一个多小时。原规则「谁最近引用算谁的」把**看过**当成了**产出**。
  //
  // 三条约束，缺一不可：
  //   ① 目录必须是有子目录的层（根直属层在 session-index 里已排除，太宽）；
  //   ② 文件必须晚于该会话开始（isFreshSince 同一把关），老图不会被新对话吸走；
  //   ③ 同目录被多个会话用过时取「开始得最晚」的那个。
  // 优先级见下面 item 归属链：当前对话 > 截帧登记 > 本索引 > 日志精确引用。
  const dirOwnerIndex = new Map()
  if (sessionIndex !== null) {
    for (const [sid, entry] of sessionIndex) {
      const dirs = entry.dirs
      if (!(dirs instanceof Set) || dirs.size === 0) continue
      const rootId = rootSessionOf(sid)
      const rootEntry = rootId === sid ? entry : sessionIndex.get(rootId)
      const startMs = Number(entry.startMs) || Number(entry.createdAt) || 0
      if (startMs <= 0) continue
      const cand = {
        sessionId: rootId,
        title: String(rootEntry?.title ?? entry.title ?? ''),
        createdAt: Number(rootEntry?.createdAt) || Number(entry.createdAt) || 0,
        startMs,
      }
      for (const dir of dirs) {
        const item = dir === '' ? { ...cand, rootLevel: true } : cand
        const list = dirOwnerIndex.get(dir)
        if (list === undefined) dirOwnerIndex.set(dir, [item])
        else list.push(item)
      }
    }
  }
  /**
   * 目录 + 时间判定：返回**所有**命中的候选会话（开始时间从新到旧）。
   *
   * 为什么返回数组而不是只挑一个：老板对账的标准是「打开这个对话看到几张，
   * 全局这个组就该有几张」。实测 a912 与 94d7 两个对话的活跃期重叠，
   * 同一批图两边都说得通 —— 单选必然让一边少几张，看着就像资产丢了。
   * 允许「一张图同时属于用它产出过的每个对话」，两个视图就永远对得上账。
   * 实测代价：全库 6944 条里仅 266 条（3.8%）会进多个组，可接受。
   */
  const matchDirOwners = (item) => {
    if (dirOwnerIndex.size === 0) return []
    const list = dirOwnerIndex.get(parentDirOf(item.relPath))
    if (list === undefined) return []
    // 🔴 只认 mtime（最后写出时间），**不看 birthtime**。
    // 实测踩过：图卡 mtime 是产出时间，但 birthtime 因跨盘复制变成了更晚的时刻，
    // 于是被判定「更晚开张的对话也算新鲜」，归属被抢走。
    const mtime = Number(item.mtime) || 0
    if (mtime <= 0) return []
    const hits = []
    const seen = new Set()
    for (const cand of list) {
      if (mtime < cand.startMs) continue
      if (seen.has(cand.sessionId)) continue
      seen.add(cand.sessionId)
      hits.push(cand)
    }
    hits.sort((a, b) => {
      // 根直属层的最低优先：有具体子目录的判定永远排在前面
      if ((a.rootLevel === true) !== (b.rootLevel === true)) return a.rootLevel === true ? 1 : -1
      return b.startMs - a.startMs
    })
    return hits
  }

  // 2026-11-15：全局资产下置顶的「当前对话」组，必须和「当前对话」视图用同一把尺子。
  // 旧做法把归属交给全库会话索引、谁最近算谁的：本对话明明能看见的图，
  // 会被更早引用过它的老对话抢走（老板实测：全局 2 张、当前对话视图 4 张）。
  // 现在先解析本对话范围（精确路径 + 用过的目录），符合的资产一律归本对话组；
  // 其余仍按会话索引 / 登记归属，历史资产口径不变。
  let globalCurrentDirs = null
  let globalCurrentMeta = null
  let globalCurrentExactRels = null
  let globalCurrentCategory = null
  let globalCurrentStartMs = 0
  // 2026-11-24：全局视图里置顶的「当前对话」组同样不能吞进分叉子会话的新产出
  let globalCurrentChildForkAbsSet = null
  let globalCurrentChildForkRelSet = null
  let globalCurrentSharedAbsSet = null
  // 2026-11-25：全局视图里「子会话（分叉）继承自主线」的资产绝对路径集合。
  // 分叉会话在资产台（全局视图）同样要看到「继承」角标，口径与当前对话视图一致。
  let globalCurrentInheritedAbsSet = null
  // 2026-12-02：全局视图里本对话的「本次产出」（产出根外的 present / 脚本产物）。
  // 只带这一份 —— 历史会话的交付项没扫，也不该扫；当前对话组要把它们算进去，
  // 否则「这段对话只在根外产出」时，全局列表里整个组都不出现（老板实测）。
  let globalCurrentDeliveries = []
  // 2026-12-03「对话即根」：全局视图里当前对话在产出根外的工作目录。
  // 全局也必须扫同一批目录，否则「当前对话组」比打开对话少几张，两边对不上账。
  let globalCurrentOutsideDirs = []
  // 2026-12-09：全局视图也要知道当前对话的批量图库目录 ——
  // 否则「全局资产」会照样把 1191 张抓图逐张列进当前对话组，
  // 与「当前对话」视图对不上账（老板实测截图 11:33）。
  let globalCurrentBatchFolders = []
  // 2026-12-09：当前对话的「引用资料」在 session 视图里单列、不计入素材数；
  // 全局补交付项时要按它排除，否则组头会比当前对话多几张。
  let globalCurrentReferenced = []
  if (!isSession && sessionId !== '') {
    const current = await resolveSessionScope(config, sessionId, opts.roots)
    if (current.ok) {
      globalCurrentStartMs = Number(current.sessionStartMs) || 0
      const dirs = new Set((current.sessionDirs ?? []).map((d) => String(d).toLowerCase()))
      const exactRels = new Set((current.relPaths ?? []).map((p) => String(p).toLowerCase()))
      const categoryByRel = new Map()
      for (const [rel, cat] of (current.categoryByRel instanceof Map ? current.categoryByRel : new Map())) {
        categoryByRel.set(String(rel).toLowerCase(), cat)
      }
      // 本对话截帧 / 遮罩的登记目录与精确路径也算（与 session 模式保持一致）
      for (const [rel, f] of frameByRel) {
        if (String(f.sessionId ?? '') !== sessionId) continue
        dirs.add(parentDirOf(rel))
        exactRels.add(String(rel).toLowerCase())
        categoryByRel.set(String(rel).toLowerCase(), frameCategoryOf(f))
      }
      const kidAbs = new Set()
      const kidRels = new Set()
      const sharedAbs = new Set()
      const kids = Array.isArray(current.forkedChildren?.children) ? current.forkedChildren.children : []
      const kidIds = new Set(kids.map((kid) => String(kid?.id ?? '')))
      for (const kid of kids) {
        for (const abs of (Array.isArray(kid?.paths) ? kid.paths : [])) {
          try { kidAbs.add(path.resolve(String(abs)).toLowerCase()) } catch { /* 跳过 */ }
        }
        for (const abs of (Array.isArray(kid?.inheritedPaths) ? kid.inheritedPaths : [])) {
          try { sharedAbs.add(path.resolve(String(abs)).toLowerCase()) } catch { /* 跳过 */ }
        }
      }
      if (sharedAbs.size > 0) globalCurrentSharedAbsSet = sharedAbs
      const inhAbs = new Set()
      for (const abs of (Array.isArray(current.inheritedPaths) ? current.inheritedPaths : [])) {
        try { inhAbs.add(path.resolve(String(abs)).toLowerCase()) } catch { /* 跳过 */ }
      }
      if (inhAbs.size > 0) globalCurrentInheritedAbsSet = inhAbs
      // 遮罩 / 填充预览只登记在 frames.json，按会话 id 一并排除出主线的当前对话组
      for (const [rel, f] of frameByRel) {
        if (!kidIds.has(String(f?.sessionId ?? ''))) continue
        kidRels.add(rel)
        const overlay = String(f?.overlayRelPath ?? '').toLowerCase()
        if (overlay !== '') kidRels.add(overlay)
      }
      if (kidAbs.size > 0) globalCurrentChildForkAbsSet = kidAbs
      if (kidRels.size > 0) globalCurrentChildForkRelSet = kidRels
      globalCurrentDirs = dirs
      globalCurrentExactRels = exactRels
      globalCurrentCategory = categoryByRel
      globalCurrentDeliveries = Array.isArray(current.presentedDeliveries) ? current.presentedDeliveries : []
      globalCurrentReferenced = Array.isArray(current.referencedDeliveries) ? current.referencedDeliveries : []
      // 2026-12-03：同一批「对话根外工作目录」，全局当前对话组也要扫
      globalCurrentOutsideDirs = Array.isArray(current.outsideDirsAbs) ? current.outsideDirsAbs : []
      // 2026-12-09：同一批图库目录，全局也要排除并出目录卡
      globalCurrentBatchFolders = Array.isArray(current.batchFolders) ? current.batchFolders : []
      // 会话索引里可能没有该会话（日志里没有落在扫描目录内的产出），
      // 这时组名会退化成 sessionId 前 8 位。frames.json 的登记带会话标题，补上。
      const indexed = sessionIndex?.get(sessionId) ?? null
      let title = String(indexed?.title ?? '')
      let createdAt = Number(indexed?.createdAt) || 0
      for (const [, f] of frameByRel) {
        if (String(f.sessionId ?? '') !== sessionId) continue
        if (title === '') title = String(f.sessionTitle ?? '')
        if (createdAt === 0) createdAt = Number(f.sessionCreatedAt) || 0
        if (title !== '' && createdAt !== 0) break
      }
      globalCurrentMeta = { title, createdAt }
    }
  }

  // 2026-11-25：当前对话本身若是子智能体会话，「当前对话组」也按根父会话算 ——
  // 否则同一个子会话的文件会在两个组里分家（目录兜底进父组、精确命中的自成一组）。
  const currentRootSid = sessionId === '' ? sessionId : rootSessionOf(sessionId)
  const currentRootMeta = currentRootSid === sessionId
    ? globalCurrentMeta
    : {
        title: String(sessionIndex?.get(currentRootSid)?.title ?? globalCurrentMeta?.title ?? ''),
        createdAt: Number(sessionIndex?.get(currentRootSid)?.createdAt) || globalCurrentMeta?.createdAt || 0,
      }

  // 已隐藏的路径：扫描时直接跳过（不移动文件，只从列表里拿掉）
  const hiddenSet = new Set(await readHiddenList(opts.settingsFile))

  const matches = []
  // 2026-11-16 第一档：两阶段扫描的候选路径暂存（先收集、再并发 stat）
  const candidates = []
  let directories = 0
  let entries = 0
  let capped = false
  let anyRootExists = false
  const missingRoots = []

  /**
   * 2026-12-03「对话即根」：真实扫描根 + 本对话的虚拟根（产出根外的工作目录）。
   *
   * 虚拟根的 rootIndex 用负数，relKey 才不会和真实根撞车；virtual=true 的目录里
   * 一律按「外部素材」收录 —— 整个目录就是本对话用过的，不必再查精确白名单，
   * 但仍受「会话开始之后」这道时间门槛把关，一次只读不会吸进几百张历史图。
   */
  /**
   * 2026-12-03：交付分区里已有的根外文件，虚拟根扫描必须跳过 ——
   * 它们已经以「本次产出 / 引用资料」的身份单独列出来了，
   * 再进主列表就是同一张图出现两遍（老板对账第一眼就会看到）。
   */
  const deliveredAbsSet = new Set()
  for (const d of [...delivered, ...referenced, ...globalCurrentDeliveries, ...globalCurrentReferenced]) {
    const p = typeof d === 'string' ? d : d?.absPath
    if (typeof p === 'string' && p !== '') {
      try { deliveredAbsSet.add(path.resolve(p).toLowerCase()) } catch { /* 跳过 */ }
    }
  }

  // 2026-12-09：批量图库目录（当前对话才下发）与排除集都提前到这里，
  // 下面的虚拟根 / BFS 扫描都要用；原先在文件尾部才定义，扫描时读会 TDZ 报错。
  const batchFolders = isSession
    ? (Array.isArray(scopeInfo.batchFolders) ? scopeInfo.batchFolders : [])
    : globalCurrentBatchFolders
  // 老板拍板：批量下载图库**只出文件夹卡，不逐张进图片列表**。
  // 昨天那批 DSH-网图 1191 张：既出目录卡又逐张进列表，计数一模一样（1191），
  // 面板被塞满、真产出被淹没。这里把已下发成目录卡的绝对路径做成排除集，
  // 虚拟根与真实根扫描时整棵跳过 —— 要看图走卡片上的「打开文件夹」。
  const batchFolderSkipSet = new Set()
  if (batchFolders.length > 0) {
    for (const f of batchFolders) {
      let abs = ''
      try { abs = path.resolve(String(f?.absPath ?? '')).toLowerCase() } catch { continue }
      if (abs !== '') batchFolderSkipSet.add(abs)
    }
  }

  const scanRoots = opts.roots.map((dir, i) => ({ dir, index: i, virtual: false }))
  // 2026-12-03：虚拟根目录清单要回传给宿主，让它挂 fs.watch ——
  // 老板手动往对话产出目录里拷图 / 删图，必须即时反映到面板，不能等兜底轮询。
  const outsideScanDirs = []
  {
    const virtualDirs = isSession
      ? (Array.isArray(scopeInfo.outsideDirsAbs) ? scopeInfo.outsideDirsAbs : [])
      : (Array.isArray(globalCurrentOutsideDirs) ? globalCurrentOutsideDirs : [])
    let vIndex = 0
    for (const dir of virtualDirs) {
      let ok = false
      try { ok = statSync(dir).isDirectory() } catch { ok = false }
      if (!ok) continue
      // 批量图库目录已出「文件夹卡」：整棵跳过，不再逐张收进图片列表
      let abs = ''
      try { abs = path.resolve(dir).toLowerCase() } catch { abs = '' }
      if (batchFolderSkipSet.has(abs)) continue
      outsideScanDirs.push(dir)
      scanRoots.push({ dir, index: -1 - vIndex, virtual: true })
      vIndex += 1
    }
  }
  // 虚拟根单独记账：它不属于「资产根」，扫爆了也不能顶掉正常根的预算
  let virtualEntries = 0
  const MAX_VIRTUAL_ENTRIES = 4000

  // 遍历所有扫描目录（多目录支持 + 对话根外工作目录）
  for (const scanRoot of scanRoots) {
    const rootDir = scanRoot.dir
    const isVirtual = scanRoot.virtual === true
    if (directories >= opts.maxDirectories || entries >= opts.maxEntries) {
      capped = true
      break
    }
    if (isVirtual && virtualEntries >= MAX_VIRTUAL_ENTRIES) continue
    let rootOk = false
    try {
      const st = await fsp.stat(rootDir)
      rootOk = st.isDirectory()
    } catch {
      rootOk = false
    }
    if (!rootOk) {
      // 虚拟根是「对话用过的目录」，它不在了不算资产根缺失，别让面板报红
      if (!isVirtual) missingRoots.push(rootDir)
      continue
    }
    if (!isVirtual) anyRootExists = true

    const dirQueue = [{ dir: rootDir, depth: 0 }]
    while (dirQueue.length > 0) {
      if (directories >= opts.maxDirectories || entries >= opts.maxEntries) {
        capped = true
        break
      }
      if (isVirtual && virtualEntries >= MAX_VIRTUAL_ENTRIES) break
      const { dir, depth } = dirQueue.shift()
      directories += 1
      let dirents
      try {
        dirents = await fsp.readdir(dir, { withFileTypes: true })
      } catch {
        continue
      }
      for (const dirent of dirents) {
        entries += 1
        if (isVirtual) virtualEntries += 1
        if (entries >= opts.maxEntries || (isVirtual && virtualEntries >= MAX_VIRTUAL_ENTRIES)) {
          capped = true
          break
        }
        const entryName = String(dirent.name)
        const fullPath = path.join(dir, entryName)
        if (dirent.isDirectory()) {
          if (depth + 1 > opts.maxDepth) continue
          if (skipSet.has(entryName.toLowerCase())) continue
          // 图库目录本身（虚拟根 / 真实根内）都不再逐张收录，只保留文件夹卡
          if (batchFolderSkipSet.has(path.resolve(fullPath).toLowerCase())) continue
          dirQueue.push({ dir: fullPath, depth: depth + 1 })
          continue
        }
        if (!dirent.isFile()) continue
        const ext = path.extname(entryName).toLowerCase()
        if (!extSet.has(ext)) continue
        // 2026-12-03：已经作为「本次产出 / 引用」单列的根外文件不再进主列表
        if (isVirtual && deliveredAbsSet.has(path.resolve(fullPath).toLowerCase())) continue
        // 当前对话范围：按精确相对路径判定（支持根目录文件与多层子目录）
        const relPath = path.relative(rootDir, fullPath).split(path.sep).join('/')
        // 当前对话：精确路径白名单优先；不在白名单但落在「本对话用过的目录」里，
        // 视作外部放进来的素材放行（v0.14.7）。其它目录一律不进当前对话。
        // 2026-12-03：虚拟根整个目录都是「本对话用过的」，直接放行。
        let looseDirHit = false
        if (isVirtual) {
          looseDirHit = true
        } else if (sessionRelSet !== null && !sessionRelSet.has(relPath.toLowerCase())) {
          if (sessionDirSet === null || !sessionDirSet.has(parentDirOf(relPath))) continue
          looseDirHit = true
        }
        // 被隐藏的直接跳过（隐藏只影响列表展示，文件仍在磁盘上）
        if (hiddenSet.has(relPath)) continue
        // 第一阶段只登记路径，stat 留到全部收集完再统一并发读（第一档性能优化）
        candidates.push({
          fullPath,
          // 2026-12-03：虚拟根的文件在产出根外，前端没有「相对某个根」的路径可用，
          // 统一套交付前缀携带绝对路径 —— media / raw / preview 路由本来就认这个形态
          // （v1.6.8 起交付卡片就是这么取图的），标签、隐藏的键也天然唯一、不会串味。
          relPath: isVirtual ? '@@delivery@@' + encodeURIComponent(fullPath) : relPath,
          absPath: isVirtual ? fullPath : undefined,
          entryName,
          rootDir,
          rootIndex: scanRoot.index,
          extension: ext,
          looseDirHit,
          ...(isVirtual ? { virtual: true } : {}),
        })
      }
    }
  }

  // 2026-11-21：深层交付文件保底。
  // BFS 受 opts.maxDepth（默认 3）限制，落在更深目录里的日志明确产出 / 交付
  // 文件（例如 .../正式成片/film/outputs/xxx.mp4 在第 6 层）根本走不到，
  // 于是「音视频」画廊里看不到 —— 但图片都在浅层，看起来就像"音视频丢了"。
  // 这里把「本对话日志 present/write 过的精确绝对路径」直接补进候选，
  // 不走 BFS 深度限制；仍照常经过下面的 stat（时间窗口 / 体积 / 隐藏）过滤。
  // 只补"日志明确记录过"的路径，不猜、不递归扫深目录，避免拖慢全库或扫进无关文件。
  if (isSession && Array.isArray(scopeInfo.paths) && scopeInfo.paths.length > 0) {
    // 已在 BFS 候选里的绝对路径（小写）不重复添加
    const have = new Set(candidates.map((c) => path.resolve(c.fullPath).toLowerCase()))
    for (const abs of scopeInfo.paths) {
      let absolute
      try { absolute = path.resolve(String(abs)) } catch { continue }
      if (have.has(absolute.toLowerCase())) continue
      // 2026-12-09：批量图库目录里的深层文件也不补录 —— 它们只该出文件夹卡
      let inBatch = false
      for (const b of batchFolderSkipSet) {
        if (absolute.toLowerCase() === b || absolute.toLowerCase().startsWith(b + path.sep.toLowerCase())) { inBatch = true; break }
      }
      if (inBatch) continue
      let ownerRoot = null
      for (const r of opts.roots) {
        if (isInside(r, absolute)) { ownerRoot = r; break }
      }
      if (ownerRoot === null) continue
      const ext = path.extname(absolute).toLowerCase()
      if (!extSet.has(ext)) continue
      const relPath = path.relative(ownerRoot, absolute).split(path.sep).join('/')
      if (hiddenSet.has(relPath)) continue
      have.add(absolute.toLowerCase())
      candidates.push({
        fullPath: absolute,
        relPath,
        entryName: path.basename(absolute),
        rootDir: ownerRoot,
        rootIndex: opts.roots.indexOf(ownerRoot),
        extension: ext,
        looseDirHit: false,
      })
    }
  }
  // 2026-11-16 第一档：第二阶段限流并发读 stat。
  // 全库五千多个文件逐个 await 要 7 秒左右，几十路并发能压到 1 秒内；
  // 过滤条件（时间窗口 / 体积 / 隐藏 / 同目录新鲜度）与串行时完全一致，
  // 只是把「等待」叠起来做，不改变任何一条判定。
  const statted = await mapPool(candidates, SCAN_CONCURRENCY, async (c) => {
    let stat
    try {
      stat = await fsp.stat(c.fullPath)
    } catch {
      return null
    }
    // 2026-11-24：分叉子会话分叉后的新产出不能倒灌回主线。
    // 主线日志自己精确记录过的路径优先保留（那种文件本来就是主线的，
    // 子会话可能再次 present 过），其余按绝对路径硬挡。
    if ((childForkAbsSet !== null && childForkAbsSet.has(path.resolve(c.fullPath).toLowerCase())
      || (childForkRelSet !== null && childForkRelSet.has(c.relPath.toLowerCase())))
      && !sessionRelSet.has(c.relPath.toLowerCase())) return null
    // 2026-11-24：继承资产照常走下面的过滤，只在返回条目上打 inherited 标记。
    // 2026-11-15：同目录放宽只收本对话期间新出现 / 改动的图；
    // 否则只读查一次图，就会把该目录里几百张历史图全算进这个新对话。
    // 2026-12-03：虚拟根跟随「当前对话开始」—— 全局模式下 sessionStartMs 是 0，
    // 要用 globalCurrentStartMs，否则这个门槛会把虚拟根的文件全部挡掉。
    const freshBase = c.virtual ? (isSession ? sessionStartMs : globalCurrentStartMs) : sessionStartMs
    if (c.looseDirHit && !isFreshSince(stat, freshBase)) return null
    if (stat.size <= 0 || stat.mtimeMs < cutoff) return null
    // 音视频：超过体积上限的直接跳过（视频可能几百 MB，列出来点开就卡）
    if (isMedia && stat.size > opts.maxMediaBytes) return null
    return {
      relPath: c.relPath,
      relKey: `${c.rootIndex}:${c.relPath}`,
      rootDir: c.rootDir,
      rootIndex: c.rootIndex,
      name: c.entryName,
      size: stat.size,
      mtime: stat.mtimeMs,
      // 手工拷贝旧文件时 mtime 仍是老的，但创建时间是新的；
      // 两个视图的同目录放宽判据都看它，不能只给 mtime 造成一边有一边没有。
      birthtimeMs: stat.birthtimeMs,
      extension: c.extension,
      // 2026-12-03：虚拟根的绝对路径随条目下发 —— relPath 是交付前缀形态，
      // 不能再拿它拼路径（拼出来的是假的），读尺寸 / 取图都以这里为准。
      ...(c.absPath !== undefined ? { absPath: c.absPath } : {}),
      // v0.14.7：外部素材标记，扫描阶段据此给出「素材」标签
      ...(c.looseDirHit ? { externalAsset: true } : {}),
      // 2026-12-03：来自「对话根外工作目录」的虚拟根，全局视图据此归到当前对话组
      ...(c.virtual ? { virtualRoot: true } : {}),
      // 音视频区分「视频 / 音频」，客户端据此选 <video> 还是 <audio>
      ...(isMedia ? { mediaType: VIDEO_EXTS.includes(c.extension) ? 'video' : 'audio' } : {}),
      // 2026-11-24：分叉会话继承自主线的资产照常进主列表，只打标记供前端区分来源。
      ...(inheritedAbsSet !== null && inheritedAbsSet.has(path.resolve(c.fullPath).toLowerCase())
        ? { inherited: true }
        : {}),
      // 2026-11-24：主线里被分叉会话带走的文件打 shared，交互照常、只加共享标记。
      ...(sharedAbsSet !== null && sharedAbsSet.has(path.resolve(c.fullPath).toLowerCase())
        ? { shared: true }
        : {}),
    }
  })
  for (const item of statted) {
    if (item !== null) matches.push(item)
  }

  const rootMissing = !anyRootExists

  // v0.14.2：手动标签覆写优先于机器预判的产出状态。
  // 覆写落在扫描阶段而不是客户端，分组计数 / 顶部筛选 / 组头统计才会一起跟着变。
  let manualLabels = {}
  try {
    manualLabels = (await readLabels(opts.settingsFile)).labels ?? {}
  } catch { /* 读不到就老老实实用机器标签，不阻断扫描 */ }

  // 2026-12-26：交付分区（本批产出 / 全局当前组 / 历史组）的 relPath 是
  // @@delivery@@<enc(abs)> 形态，不进上面的 matches 循环，此前从未应用 manualLabels。
  // 所以在「本批产出」里手动把「成稿」改「过程稿」，labels 写了、前端也认得
  // （琥珀印记），但重扫后角标仍显示自动判定的「成稿」。这里按 relPath 统一补齐；
  // 返回浅拷贝，绝不原地改 scopeInfo / session-index 的缓存对象。
  const applyManualToDelivery = (d) => {
    if (d === null || typeof d !== 'object') return d
    const rel = String(d?.relPath ?? '')
    const manual = rel === '' ? undefined : manualLabels[rel]
    if (manual !== undefined && LABEL_CATEGORIES.includes(manual?.category)) {
      return { ...d, category: manual.category, categoryManual: true }
    }
    return d.categoryManual === true ? { ...d, categoryManual: false } : d
  }

  // 给每个条目附加「分类」和「所属对话」
  for (const item of matches) {
    const abs = item.absPath !== undefined
      ? String(item.absPath)
      : path.join(item.rootDir, ...item.relPath.split('/'))
    const frame = frameByRel.get(item.relPath.toLowerCase())
    // 帧 / 遮罩来源元数据透传到卡片 / 反馈篮，草稿里才能写清来源。
    // 遮罩是「由某张原图的框选区域生成」的新资产（kind:'mask'），
    // 原图的反馈条目靠 maskOf.sourceRelPath 反查到它，路径随草稿带出、零自动发送。
    if (frame?.kind === 'mask') {
      item.maskOf = {
        relPath: String(item.relPath ?? ''),
        sourceRelPath: String(frame.sourceRelPath ?? ''),
        sourceName: String(frame.sourceName ?? ''),
        region: frame.region ?? null,
        // v0.14.6 右键多边形：像素级位置信息透传到反馈草稿
        polygon: Array.isArray(frame.polygon) ? frame.polygon : null,
        polygonPx: Array.isArray(frame.polygonPx) ? frame.polygonPx : null,
        bboxPx: Array.isArray(frame.bboxPx) ? frame.bboxPx : null,
        areaPx: Number(frame.areaPx) || 0,
        imageWidth: Number(frame.imageWidth) || 0,
        imageHeight: Number(frame.imageHeight) || 0,
        // v0.14.7 彩色填充预览图路径 + 颜色，随草稿带出（工作流仍用主遮罩）
        overlayRelPath: String(frame.overlayRelPath ?? ''),
        fillColor: String(frame.fillColor ?? ''),
      }
    } else if (frame !== undefined && (frame.kind === undefined || frame.kind === 'frame')) {
      // 只有「视频截帧」才带来源视频/时间码。粘贴 / 裁剪（v0.16.1 起也登记）
      // 没有取自哪一帧的概念，误设 frameOf 会让卡片显示「取自《…》」的假来源。
      item.frameOf = {
        videoName: String(frame.videoName ?? ''),
        videoRelPath: String(frame.videoRelPath ?? ''),
        timecode: String(frame.timecode ?? ''),
        frameMs: Number(frame.frameMs) || 0,
      }
    }
    // 登记不在会话日志里：ownerByAbs 查不到时，用登记里的会话信息补一个虚拟归属。
    // 日志里已有归属的文件（例如视频本身）一律沿用原归属，不受影响。
    const frameSid = String(frame?.sessionId ?? '')
    // 子会话截的帧同样并进根父会话（与 ownerByAbs 归一同一口径）
    const frameRootSid = frameSid === '' ? '' : rootSessionOf(frameSid)
    const virtualOwner = frame !== undefined && frameSid !== ''
      ? {
          sessionId: frameRootSid,
          title: String(frame.sessionTitle ?? '') || sessionIndex?.get(frameRootSid)?.title || '',
          createdAt: Number(frame.sessionCreatedAt) || sessionIndex?.get(frameRootSid)?.createdAt || 0,
          // 截帧 = 过程稿；粘贴 / 裁剪 = 素材（登记里带着 category，缺省回落过程稿）
          category: frameCategoryOf(frame),
        }
      : undefined
    const indexedList = ownerByAbs.get(abs) ?? []
    // 主归属：日志里「最近引用」它的那个对话（沿用原排序，保证历史行为不变）
    const indexedOwner = indexedList.length === 0
      ? undefined
      : indexedList.reduce((a, b) => (b.createdAt > a.createdAt ? b : a))
    // 2026-11-25：**产出者判定优先于「谁最近引用算谁的」**。
    //
    // 实测反例（老板 11-25 报）：a912「DSH辅助漫剧制作流程」（11-23 19:24）产出的
    // 11 张图卡，被 11-24 20:21 才开张的同名对话 94d7「引用」走了 —— 于是 a912 在
    // 全局只剩 2 张，而切进该对话能看见 13 张。两个视图用了两套尺子。
    //
    // 优先级：当前对话 > 截帧登记 > 目录 + 时间（产出者）> 日志精确引用。
    // 但**归属不止一个**：凡是认得这张图的对话，分组时各入各的组（见下面 refs）。
    const dirOwners = virtualOwner === undefined
      ? matchDirOwners({
        relPath: item.relPath,
        mtime: item.mtime,
      })
      : []
    const dirOwner = dirOwners.length > 0 ? dirOwners[0] : null
    /**
     * 这张图「属于」的对话清单（多值）。
     *
     * 老板的对账标准很朴素：**打开这个对话看到几张，全局这个组就该有几张**。
     * 原先一个文件只归一个对话，只要别的对话贴过同一张图，原对话的组就少一张
     * （实测「产线测试快速反馈」打开 21 张、全局只剩 5 张）。现在改成多归属。
     */
    const refs = []
    const refSids = new Set()
    const pushRef = (sessionId, title, createdAt, category) => {
      const sid = String(sessionId ?? '')
      if (sid === '' || refSids.has(sid)) return
      refSids.add(sid)
      refs.push({
        sessionId: sid,
        title: title ?? '',
        createdAt: Number(createdAt) || 0,
        category,
      })
    }
    // ① 日志里精确引用过它的对话 —— 最硬的证据，排最前
    for (const own of indexedList) pushRef(own.sessionId, own.title, own.createdAt, own.category)
    // ② 目录 + 时间窗：判定为产出者（分类用该对话自己的判定，没有则素材）。
    //    根直属层同样参与 —— 早年试过「有更具体归属就跳过根层」，结果 Chief 系列
    //    对话的组里各少 12 张素材（打开对话有、全局没有），对账失败。
    for (const cand of dirOwners) {
      const own = sessionIndex?.get(cand.sessionId)?.files?.get(abs)
      pushRef(cand.sessionId, cand.title, cand.createdAt,
        typeof own === 'string' ? own : ASSET_CATEGORY.INPUT)
    }
    // ③ 截帧 / 粘贴登记
    if (virtualOwner !== undefined) {
      pushRef(virtualOwner.sessionId, virtualOwner.title, virtualOwner.createdAt, virtualOwner.category)
    }
    item.absPath = abs
    if (isSession) {
      const autoCategory = scopeInfo.categoryByRel?.get(item.relPath.toLowerCase())
      // 外部放进本对话目录、日志里没引用的图 → 自动标「素材」(input)。
      // 手动改过的标签在下面仍然优先覆盖，刷新/重扫/重启都不回退。
      item.category = categoryForSessionAsset(autoCategory, item.externalAsset)
      item.sessionId = sessionId
    } else if (item.virtualRoot === true) {
      // 2026-12-03「对话即根」：本对话在产出根外的工作目录里新出现的文件。日志里
      // 没有它的影子（老板手动拷进去的素材），一律归当前对话组、标素材 ——
      // 与打开这个对话看到的分类完全一致，两边对账不会差一张。
      item.category = ASSET_CATEGORY.INPUT
      item.externalAsset = true
      item.sessionId = currentRootSid
      item.sessionTitle = currentRootMeta?.title ?? ''
      item.sessionCreatedAt = currentRootMeta?.createdAt ?? 0
      // 这些文件可能也被历史对话记录过（同一张图被几个会话 present），
      // 那样 refs 里已经有别人、且 length>1，buildGroups 只认 refs、忽略
      // item.sessionId —— 当前对话组就少这几张。把本对话补进归属表才对得上账。
      pushRef(currentRootSid, currentRootMeta?.title ?? '', currentRootMeta?.createdAt ?? 0, ASSET_CATEGORY.INPUT)
    } else if (globalCurrentExactRels !== null
      && (globalCurrentExactRels.has(item.relPath.toLowerCase())
        || (globalCurrentDirs !== null && globalCurrentDirs.has(parentDirOf(item.relPath))
          && isFreshSince({ mtimeMs: item.mtime, birthtimeMs: item.birthtimeMs }, globalCurrentStartMs)))
      && !(globalCurrentChildForkAbsSet !== null && globalCurrentChildForkAbsSet.has(abs.toLowerCase())
        || (globalCurrentChildForkRelSet !== null && globalCurrentChildForkRelSet.has(item.relPath.toLowerCase())))) {
      // 2026-11-15：本对话日志精确引用过、或落在本对话用过的目录里的资产，
      // 一律归到全局置顶的「当前对话」组；历史会话索引不能再把它抢走。
      // 分类与「当前对话」视图完全一致：精确命中用日志判定，目录命中按外部素材标 input。
      const relKey = item.relPath.toLowerCase()
      const exact = globalCurrentExactRels.has(relKey)
      item.category = categoryForSessionAsset(globalCurrentCategory?.get(relKey), !exact)
      if (!exact) item.externalAsset = true
      item.sessionId = currentRootSid
      item.sessionTitle = currentRootMeta?.title ?? ''
      item.sessionCreatedAt = currentRootMeta?.createdAt ?? 0
      // 2026-11-24：全局「当前对话」组里的共享文件同样加共享标记
      if (globalCurrentSharedAbsSet !== null && globalCurrentSharedAbsSet.has(abs.toLowerCase())) {
        item.shared = true
      }
      // 2026-11-25：全局「当前对话」组里的继承文件同样加继承标记（分叉会话视角）
      if (globalCurrentInheritedAbsSet !== null && globalCurrentInheritedAbsSet.has(abs.toLowerCase())) {
        item.inherited = true
      }
    } else if (virtualOwner !== undefined) {
      // 截帧 / 粘贴登记：本会话当场产出的硬证据，优先级最高
      item.category = virtualOwner.category
      item.sessionId = virtualOwner.sessionId
      item.sessionTitle = virtualOwner.title
      item.sessionCreatedAt = virtualOwner.createdAt
    } else if (dirOwner !== null) {
      // 2026-11-25：目录 + 时间窗口命中 —— 文件落在本会话用过的目录里，且晚于会话开始。
      // 分类：若该文件也被这个会话在日志里精确引用过，沿用日志分类（与「当前对话」
      // 视图同源判据），否则按外部素材标 input。
      const sameOwner = indexedList.find((x) => x.sessionId === dirOwner.sessionId)
      item.category = categoryForSessionAsset(sameOwner?.category, sameOwner === undefined)
      if (sameOwner === undefined) item.externalAsset = true
      item.sessionId = dirOwner.sessionId
      item.sessionTitle = dirOwner.title
      item.sessionCreatedAt = dirOwner.createdAt
      // 供诊断：这条是靠目录 + 时间判定的产出，不是日志精确记录
      item.dirOwner = true
    } else if (indexedOwner !== undefined) {
      item.category = indexedOwner.category
      item.sessionId = indexedOwner.sessionId
      item.sessionTitle = indexedOwner.title
      item.sessionCreatedAt = indexedOwner.createdAt
      // 子智能体产出：分组并进父会话，但保留原始产出会话，诊断时能分清是谁做的
      if (indexedOwner.ownerSessionId !== undefined) item.ownerSessionId = indexedOwner.ownerSessionId
    } else {
      // 2026-12-03 老板需求对齐：产出根内与对话无关、与产出无关的原有文件
      // 以「素材」展示（原来记「未归类」）。产出根外的无关文件本来就不进扫描。
      item.category = ASSET_CATEGORY.INPUT
      item.sessionId = null
    }

    // 2026-11-25：多归属表 —— 只有真的被多个对话认得才建（绝大多数条目只有一项）。
    // 主归属那条用「本分支判出来的分类」覆盖，保证置顶的当前对话组与视图完全一致。
    if (refs.length > 1) {
      const self = item.sessionId === null || item.sessionId === undefined
        ? undefined
        : refs.find((r) => r.sessionId === item.sessionId)
      if (self !== undefined) self.category = item.category
      item.sessionRefs = refs
    }

    // 手动改过的标签覆盖机器预判，且刷新 / 重扫 / 重启都不会回退。
    const manual = manualLabels[item.relPath]
    if (manual !== undefined && LABEL_CATEGORIES.includes(manual?.category)) {
      item.category = manual.category
      item.categoryManual = true
      // 2026-11-25：多归属的副本同样要跟着手动标签走，否则同一张图
      // 在「打开这个对话」里是定稿、在全局同组里却是素材（实测量过 1 张差异）。
      if (Array.isArray(item.sessionRefs)) {
        for (const ref of item.sessionRefs) ref.category = manual.category
      }
    } else {
      item.categoryManual = false
    }
  }

  // v1.7.26：「本次产出」区只显示最近一次有产出的对话。
  // 最新批次 present 里、落在产出根内的文件过去沉在主列表（老板：新图"跑到后面"）。
  // 这里把它们从 matches 提升成 delivered 卡片，和根外交付统一置顶；主列表同步移除，
  // 避免同一张图出现两遍。判定只认日志精确点名的路径，不靠 mtime 猜。
  if (isSession && latestBatchSinceMs > 0 && latestBatchAbsSet.size > 0) {
    const promoted = []
    const kept = []
    for (const item of matches) {
      const abs = item.absPath !== undefined
        ? String(item.absPath)
        : path.join(item.rootDir, ...item.relPath.split('/'))
      let low = ''
      try { low = path.resolve(abs).toLowerCase() } catch { low = '' }
      if (low !== '' && latestBatchAbsSet.has(low) && !delivered.some((d) => String(d?.absPath ?? '').toLowerCase() === low)) {
        // 只提升确实是本会话产出的（日志批次路径已足够精确，这里再要 relPath 稳定键）。
        // relPath 换成交付前缀，读图 / 隐藏 / 反馈都走 absPath，不会拼错根路径。
        promoted.push({
          ...item,
          absPath: abs,
          relPath: '@@delivery@@' + encodeURIComponent(abs),
          deliveryAbs: abs,
          presentedAt: Number(item.mtime) || latestBatchSinceMs,
        })
      } else {
        kept.push(item)
      }
    }
    if (promoted.length > 0) {
      promoted.sort((a, b) => (b.presentedAt || b.mtime) - (a.presentedAt || a.mtime))
      delivered = [...promoted, ...delivered]
      matches.length = 0
      for (const it of kept) matches.push(it)
    }
  }

  // 2026-12-26：本批产出（含根内提升项，relPath 已换成 @@delivery@@）应用手动标签
  delivered = delivered.map(applyManualToDelivery)

  matches.sort((a, b) => b.mtime - a.mtime)
  const total = matches.length
  // 分页：每页 maxItems 条，保留 total 供页码条使用
  // 全局分组模式下不分页（客户端自己分组折叠），所有条目都返回摘要
  const pageCount = isSession
    ? Math.max(1, Math.ceil(total / opts.maxItems))
    : Math.max(1, Math.ceil(total / opts.maxItems))
  const safePage = Math.min(currentPage, pageCount)
  const offset = (safePage - 1) * opts.maxItems
  const visible = matches.slice(offset, offset + opts.maxItems)

  // v1.7.0：图片尺寸持久缓存。首次调用只是把缓存读进内存（文件不在就空表），
  // 之后每张图只需一次 stat（本来就要做）就能拿到宽高，不再 open/read/close。
  // 实测全库 6983 张：1300ms → 约 300ms。
  await initSizeCache(opts.settingsFile)
  await Promise.all(visible.map(async (item) => {
    if (isFile || isMedia) {
      // 文件/音视频画廊不解析图片尺寸
      item.width = null
      item.height = null
      return
    }
    // 多目录：用该条目自己所属的 rootDir 拼绝对路径
    const absPath = item.absPath !== undefined
      ? String(item.absPath)
      : path.join(item.rootDir, ...item.relPath.split('/'))
    const cached = getCachedSize(absPath, item.mtime, item.size)
    if (cached !== null) {
      item.width = cached.width
      item.height = cached.height
      return
    }
    const measured = measureImage(await readHead(absPath, 65536), item.extension)
    item.width = measured?.width ?? null
    item.height = measured?.height ?? null
    setCachedSize(absPath, item.mtime, item.size, item.width, item.height)
  }))
  // 脏了且距上次写盘超过 10 秒才真写，扫描每秒一次也不会成为负担
  await maybeFlushSizeCache()

  // 会话状态只读判定：只给分组加标注，不改排序、不改显示范围（0.14.1 原样）
  const sessionStates = isSession ? null : await readSessionStates(DSH_HOME)

  // v1.6.5：已隐藏的对话（全局资产底部的「已隐藏对话」合集）。
  // 只下发 id 列表，不在后端过滤 —— 前端拿去分区，右键一点就立即生效，
  // 不必为了一次隐藏把整个扫描（全库约 6 秒）重跑一遍。
  const hiddenSessions = isSession ? [] : await readHiddenSessions(opts.settingsFile)

  // 全量统计：供「全局按对话分组」使用（不受分页限制）
  const allItemsSummary = []
  // 2026-12-03：历史对话产出根外的明确产出（并入全局组 + 登记媒体读取白名单）
  const globalHistoryDeliveries = []
  if (!isSession) {
    for (const item of matches) {
      allItemsSummary.push({
        absPath: item.absPath,
        relPath: item.relPath,
        sessionId: item.sessionId,
        sessionTitle: item.sessionTitle ?? '',
        sessionCreatedAt: item.sessionCreatedAt ?? 0,
        category: item.category,
        mtime: item.mtime,
        width: item.width ?? null,
        height: item.height ?? null,
        size: item.size,
        name: item.name,
        extension: item.extension,
        // 阶段 2：分组明细补齐遮罩关联与「手动改过标签」，
        // 让 Agent 拿到的信息和人双击写进输入框拿到的完全一致。
        ...(item.maskOf !== undefined ? { maskOf: item.maskOf } : {}),
        categoryManual: item.categoryManual === true,
        // 音视频类型（video / audio），客户端据此选 <video> 还是 <audio>
        ...(item.mediaType !== undefined ? { mediaType: item.mediaType } : {}),
        // 截帧来源：反馈篮与草稿正文据此写清取自哪段视频的哪一帧
        ...(item.frameOf !== undefined ? { frameOf: item.frameOf } : {}),
        // 2026-11-25：来源标记必须透传给全局分组，否则资产台卡片看不到角标
        ...(item.inherited ? { inherited: true } : {}),
        ...(item.shared ? { shared: true } : {}),
        // 2026-11-25：一张图可能同时属于用它产出过的多个对话 —— 这张副归属表
        // 必须带到分组里，否则只有主归属那组有它（全局就比对话里少几张）。
        ...(Array.isArray(item.sessionRefs) ? { sessionRefs: item.sessionRefs } : {}),
      })
    }
    /**
     * 2026-12-02：把本对话的「本次产出」并进全局分组。
     *
     * 老板实测：某个对话只在产出根外 present / 生成文件（资产根里一张都没有），
     * 全局资产列表里整个对话组都不出现；点进「当前对话」又是 0 / 0 条 ——
     * 交付分区里有 13 张，顶部统计却是空的。根因是 groups 只由 matches 构造，
     * 而交付项永远不在 matches 里。这里按当前 kind 补进去，组、组计数、
     * 顶部「定稿 / 素材 / 过程稿」才对得上。
     *
     * 2026-12-03 起历史对话也补：见下方「需求对齐」块（证据来自 session-index 缓存）。
     */
    const seenDeliveryRels = new Set(allItemsSummary.map((x) => x.relPath))
    /**
     * 2026-12-09 v1.7.21：当前对话的「引用资料」在 session 视图里单独成区、
     * 不计入顶部素材数；全局补齐交付项时若把它们也算进组头，
     * 同一会话就会出现「全局素材 183 / 当前对话素材 177」这种数量不一致。
     * 这里按绝对路径排除引用资料，只补真正的本次产出。
     */
    const referencedAbsSet = new Set()
    for (const d of globalCurrentReferenced) {
      const p = typeof d === 'string' ? d : d?.absPath
      if (typeof p === 'string' && p !== '') {
        try { referencedAbsSet.add(path.resolve(p).toLowerCase()) } catch { /* 跳过 */ }
      }
    }
    globalCurrentDeliveries = globalCurrentDeliveries.map(applyManualToDelivery)
    for (const d of globalCurrentDeliveries) {
      if (d === null || typeof d !== 'object') continue
      if (!deliveryKindMatch(d)) continue
      const dAbs = typeof d.absPath === 'string' ? d.absPath : ''
      if (dAbs !== '' && referencedAbsSet.has(path.resolve(dAbs).toLowerCase())) continue
      const rel = String(d.relPath ?? '')
      if (rel === '' || seenDeliveryRels.has(rel)) continue
      seenDeliveryRels.add(rel)
      allItemsSummary.push({
        absPath: d.absPath,
        relPath: rel,
        sessionId: currentRootSid,
        sessionTitle: currentRootMeta?.title ?? '',
        sessionCreatedAt: currentRootMeta?.createdAt ?? 0,
        category: d.category,
        mtime: d.mtime,
        width: d.width ?? null,
        height: d.height ?? null,
        size: d.size ?? 0,
        name: d.name,
        extension: d.extension,
        ...(d.mediaType !== undefined ? { mediaType: d.mediaType } : {}),
      })
    }

    // 2026-12-03 需求对齐：历史对话在产出根外的明确产出（present / write 日志证据）
    // 也并进各自的组 —— 「固定目录限定」就此取消，产出跟对话走。
    // 证据全部来自 session-index 的日志解析缓存（磁盘缓存热加载），不为面板多解压日志。
    for (const [sid, entry] of (sessionIndex ?? new Map())) {
      const list = Array.isArray(entry?.outsideProduced) ? entry.outsideProduced : []
      if (list.length === 0) continue
      const rootId = rootSessionOf(sid)
      // 2026-12-03：当前对话的产出已由 globalCurrentDeliveries 单独补过一遍，
      // 再从 session-index 补一次会重复计数，表现为「全局当前组张数 > 当前对话视图」。
      if (currentRootSid !== '' && rootId === currentRootSid) continue
      const rootEntry = rootId === sid ? entry : sessionIndex.get(rootId)
      for (const d of list) {
        if (d === null || typeof d !== 'object') continue
        if (!deliveryKindMatch(d)) continue
        const rel = String(d.relPath ?? '')
        if (rel === '' || seenDeliveryRels.has(rel)) continue
        seenDeliveryRels.add(rel)
        const md = applyManualToDelivery(d)
        globalHistoryDeliveries.push(md)
        allItemsSummary.push({
          absPath: d.absPath,
          relPath: rel,
          sessionId: rootId,
          sessionTitle: String(rootEntry?.title ?? entry.title ?? ''),
          sessionCreatedAt: Number(rootEntry?.createdAt) || Number(entry.createdAt) || 0,
          category: md.category,
          mtime: d.mtime,
          width: d.width ?? null,
          height: d.height ?? null,
          size: d.size ?? 0,
          name: d.name,
          extension: d.extension,
          ...(d.mediaType !== undefined ? { mediaType: d.mediaType } : {}),
        })
      }
    }
  }

  // v1.6.8：只有本次展示过的交付绝对路径才允许媒体路由按 abs 读取，
  // 30 分钟自动过期；没登记的一律 404。
  // 2026-12-02：全局视图的「当前对话」组也会渲染交付缩略图，同样要登记。
  // 2026-12-03：历史对话的产出根外交付同样要登记，否则卡片缩略图 404。
  rememberDeliveryPaths([
    ...delivered, ...referenced, ...globalCurrentDeliveries, ...globalHistoryDeliveries,
    // 2026-12-03：对话根外工作目录（虚拟根）里扫到的文件同样要登记 ——
    // 它们的 relPath 是 @@delivery@@ 前缀形态，media / raw 路由靠这份白名单放行，
    // 不登记就会「卡片出来了、图是 404」。
    ...matches.filter((m) => m.virtualRoot === true).map((m) => m.absPath),
  ].map((d) => (typeof d === 'string' ? d : d?.absPath)))

  // 2026-12-09：openDir 只认本次下发登记过的目录（batchFolders 定义已提前到扫描前）
  rememberBatchFolders(batchFolders.map((f) => f.absPath))

  /**
   * 2026-12-09：全局视图里「当前对话」组只有批量图库、没有单张资产时，
   * buildGroups 会因为 summary 为空而把这个组整个丢掉 —— 老板看到的就是
   * 「当前对话都不显示了」。这里补一个空组并把目录卡挂在组上。
   */
  const groups = isSession ? null : buildGroups(allItemsSummary, Number.MAX_SAFE_INTEGER, currentRootSid, sessionStates)
  if (!isSession && Array.isArray(groups) && batchFolders.length > 0) {
    let currentGroup = groups.find((g) => String(g?.sessionId ?? '') === String(currentRootSid))
    if (currentGroup === undefined) {
      currentGroup = {
        sessionId: currentRootSid,
        isHistory: false,
        isCurrent: true,
        sessionState: 'active',
        title: String(currentRootMeta?.title ?? ''),
        createdAt: Number(currentRootMeta?.createdAt ?? 0),
        fileCount: 0,
        returnedCount: 0,
        truncated: false,
        counts: { final: 0, input: 0, intermediate: 0, unknown: 0 },
        sharedCount: 0,
        files: [],
        latestMtime: 0,
      }
      groups.unshift(currentGroup)
    }
    currentGroup.batchFolders = batchFolders
  }

  return {
    kind,
    scope: isSession ? 'session' : 'global',
    // 2026-12-03：本对话在产出根外的工作目录（虚拟根）。
    // 宿主拿它去 syncExtraRoots 挂 fs.watch，拷入 / 删除文件即时刷新；
    // 只在 list 层消费，不下发给前端，避免响应体无谓变大。
    outsideDirs: {
      sessionId: isSession ? String(sessionId ?? '') : String(currentRootSid ?? ''),
      dirs: outsideScanDirs,
    },
    scopeInfo: {
      ok: scopeInfo.ok,
      reason: scopeInfo.reason,
      taskDirs: scopeInfo.taskDirs.length,
      paths: scopeInfo.paths.length,
      relPaths: (scopeInfo.relPaths ?? []).length,
      // 子智能体会话数：> 0 表示已纳入它们的产出
      subSessions: scopeInfo.subSessions ?? 0,
      // v0.14.7：本对话用过的目录数 / 自动纳入的外部素材数（诊断用）
      // v0.14.8：全局模式另给一份目录数，两种视图口径是否一致一眼可查
      sessionStartMs,
      globalCurrentStartMs,
      externalDirs: sessionDirSet?.size ?? 0,
      globalExternalDirs: globalCurrentDirs?.size ?? 0,
      externalAssets: matches.reduce((n, i) => n + (i.externalAsset ? 1 : 0), 0),
      // 2026-11-24：分叉会话继承自主线的资产数（条目本身带 inherited 在 items 里）
      inheritedAssets: (inheritedAbsSet ?? globalCurrentInheritedAbsSet)?.size ?? 0,
      // 2026-11-24：主线里被分叉会话带走的共享资产数
      sharedAssets: (sharedAbsSet ?? globalCurrentSharedAbsSet)?.size ?? 0,
    },
    root: opts.root,
    roots: opts.roots,
    rootSource: opts.rootSource,
    missingRoots,
    windowHours: opts.windowHours,
    maxItems: opts.maxItems,
    maxDepth: opts.maxDepth,
    generatedAt: now,
    items: visible,
    // v1.6.8：当前对话专属的只读交付分区（全局视图恒为空）
    delivered: isSession ? delivered.filter((d) => !hiddenSet.has(String(d?.relPath ?? ''))) : [],
    // 2026-12-02：Agent 读过但没有写出证据的文件，单独给「引用资料」分区
    // v1.7.5：引用类隐藏后不再展示（删除=隐藏），与文件画廊主列表同一套 hiddenSet。
    referenced: isSession ? referenced.filter((d) => !hiddenSet.has(String(d?.relPath ?? ''))) : [],
    total,
    // 2026-12-02：本对话「本次产出」里属于当前画廊类型的条数。
    // 单独给，不动 total —— total 是资产根内条数，分页页码靠它算；
    // 前端把两者相加显示「62 / 62 条」，交付分区本身不分页。
    // 2026-12-03：全局分支还要算上历史对话的产出根外交付（globalHistoryDeliveries），
    // 否则它们进了 groups 的 files 却不进这里，组内之和会大于「总数 + 交付」。
    // v1.7.5：引用资料的「删除」= 隐藏 = 取消展示。delivered / referenced 走的是
    // @@delivery@@ 虚拟路径，原来直接返回、没过 hiddenSet，导致隐藏写了设置但刷新后照样出现。
    // 这里按 relPath 精确过滤（文件仍在磁盘上，只是不列出），deliveredAbsSet 不动，
    // 避免隐藏后从分区消失却又从主列表冒出来。
    deliveredTotal: (isSession ? delivered.filter((d) => !hiddenSet.has(String(d?.relPath ?? '')))
      : [...globalCurrentDeliveries, ...globalHistoryDeliveries]).filter(deliveryKindMatch).length,
    // 2026-11-15：分类小数字按「本视图全部」算，不能只数第一页 60 张。
    // 全局视图靠 groups[].counts，当前对话视图没有 groups，前端以前只能数 items，
    // 结果与全局「当前对话」组的小标签对不上（老板 19:18 实测报的）。
    counts: (() => {
      const c = { final: 0, input: 0, intermediate: 0, unknown: 0 }
      for (const m of matches) {
        const k = String(m?.category ?? 'unknown')
        if (Object.prototype.hasOwnProperty.call(c, k)) c[k] += 1
      }
      // 2026-12-02：交付项也计入 —— 只在产出根外产出的对话，
      // 以前这里四个数全是 0，顶部统计整行不出现（老板实测）。
      for (const d of (isSession ? delivered : [])) {
        if (!deliveryKindMatch(d)) continue
        const k = String(d?.category ?? 'unknown')
        if (Object.prototype.hasOwnProperty.call(c, k)) c[k] += 1
      }
      return c
    })(),
    // 分页信息，客户端据此渲染页码条
    page: safePage,
    pageCount,
    pageSize: opts.maxItems,
    // 「还有 N 张」= 当前页之外的总数（不再只是「被截掉的」）
    hidden: Math.max(0, total - visible.length),
    // v1.6.5：全局视图下发「已隐藏对话」清单，前端据此把对应分组收进合集
    hiddenSessions,
    rootMissing,
    scan: { directories, entries, capped, batchFolders },
    // 全局模式额外返回：按对话分组的数据（客户端做折叠展示用）。
    // 🔴 明细一次算全（全量留在服务端缓存），不再按 120 条截断：
    // 历史组有 5000+ 张，截断后旧图永远翻不到。
    // 响应由 host/http.js 瘦身成每组 60 张，前端点「再显示」再按需取下一批。
    groups,
  }
}

/**
 * 把扁平的资产列表按「所属对话」分组。
 *
 * 分组规则：
 *   - 属于某个已知对话的文件 → 归到该对话（标题用会话标题）
 *   - 其余（日志里查不到归属的历史文件）→ 统一归到「历史资产」组
 *
 * 排序（v0.8.2 调整）：
 *   1. **当前对话永远置顶** —— 用户打开「全局资产」最想先看自己这次做了什么，
 *      按时间倒序会把它压到中间（当前对话可能很早创建、但一直在用）。
 *   2. 其余对话按创建时间倒序。
 *   3. 「历史资产」永远最后。
 *
 * ⚠️ 明细一次给全（调用方传极大 maxPerGroup）：历史组有 5000+ 个文件，
 * 以前每组截断到 120 条，旧图永远翻不到。现在由前端渐进渲染控制画面里的
 * 卡片数量；单次响应约 1.5 MB，解析开销远小于「几千张卡同时进画面」。
 *
 * @param summary - 扁平资产摘要数组。
 * @param maxPerGroup - 每组最多返回多少条明细（默认 120）。
 * @param currentSessionId - 当前打开的会话 id；匹配到的组会标记 isCurrent 并置顶。
 * @returns 分组数组。
 */
