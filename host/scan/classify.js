/**
 * 扫描子模块 · 分类与标签判定（2027-01-01 拆分自 scan.js，行为零变化）。
 *
 * 负责：文件资产分类（CATEGORY_RANK / categoryForSessionAsset / frameCategoryOf）、
 * 会话资产提取（extractAssetInfo）、present 交付提取与最近一批判定、
 * 根外产出/引用资料收集与归类（describeOutsideAsset / collectSessionOutsideAssets）。
 */

import { promises as fsp, statSync, openSync, readSync, closeSync } from 'node:fs'
import path from 'node:path'
import { ASSET_CATEGORY, classifyAsset } from '../classify.js'
import { AUDIO_EXTS, BASH_TOOLS, MACHINE_FILE_EXTS, OUTPUT_TOOLS, VIDEO_EXTS, VIEW_IMAGE_EXTS, VIEW_TOOLS } from '../constants.js'
import { isInside, measureImage } from '../fsutil.js'
import { collectAbsolutePaths } from '../session.js'
import { linesOf } from './index-cache.js'
import { RESULT_MEDIA_WINDOW_MS, extractCommandWorkDirs } from './walk.js'

/**
 * 分类的「确定性」排序。同一对话多次引用同一张图（父会话 + 子智能体会话）时，
 * 取更确定的那个 —— 不能因为子会话只看了一眼就把定稿降级成素材。
 */
export const CATEGORY_RANK = { final: 3, intermediate: 2, input: 1, unknown: 0 }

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
export function frameCategoryOf(frame) {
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

export const DELIVERY_MEDIA_EXTS = new Set([...VIEW_IMAGE_EXTS, ...VIDEO_EXTS, '.m4a', '.wav', '.mp3', '.aac', '.flac', '.ogg', '.wma'])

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
  // 2026-12-28：对话时刻（read_image / present / 命令写出发生在对话里的时刻）。
  // 与文件 mtime 分开：老参考图按「这次对话什么时候读的」排，不沉到列表末尾。
  const dialogAt = Number(meta.dialogAt) || 0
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
    // 排序用对话时刻（>0 时优先），无对话时刻再退回文件 mtime
    dialogAt,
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
      // present 时刻即对话里交付的时刻
      dialogAt: d.presentedAt || 0,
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
    const callAt = Number(rec?.time) || 0
    for (const text of strings) {
      for (const m of text.matchAll(RAW_OUT_RE)) {
        let abs
        try { abs = path.resolve(m[0]) } catch { continue }
        add(produced, abs, { category: 'intermediate', origin: 'produced', dialogAt: callAt })
      }
      for (const m of text.matchAll(BARE_SVG_RE)) {
        const name = String(m[1] ?? '')
        if (name !== '') bareSvgNames.add(name)
      }
    }
  }

  for (const [abs, info] of extractAssetInfo(logText, sessionStartMs)) {
    // info.lastMs = 最后一次工具调用（read_image / write / present / bash）的时刻，
    // 即「对话读取 / 产出时刻」。引用资料用它排，老参考图不会沉底。
    const dialogAt = info.lastMs || 0
    if (info.presented === true || info.written === true || info.bashMentioned === true) {
      add(produced, abs, {
        presentedAt: info.presented === true ? (info.lastMs || 0) : 0,
        category: info.presented === true ? 'final' : 'intermediate',
        origin: 'produced',
        dialogAt,
      })
    } else if (info.viewed === true) {
      add(references, abs, { category: 'input', origin: 'reference', allowOld: true, dialogAt })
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

  // 2026-12-28：按「对话时刻」倒序，无对话时刻再退回文件 mtime。
  // 老参考图若是本对话刚读过的，dialogAt 最新就排前面，不再按文件生成时间沉底。
  const sortAt = (x) => Number(x?.dialogAt) > 0 ? Number(x.dialogAt) : (Number(x?.mtime) || 0)
  const asList = (map) => [...map.values()]
    .sort((a, b) => sortAt(b) - sortAt(a))
    .slice(0, SESSION_OUTSIDE_MAX)
  return { produced: asList(produced), references: asList(references) }
}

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
