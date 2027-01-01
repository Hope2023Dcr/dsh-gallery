/**
 * 扫描子模块 · 目录遍历与扩展名分派（2027-01-01 拆分自 scan.js，行为零变化）。
 *
 * 负责：命令目录提取（extractCommandMediaDirs / extractCommandWorkDirs）、
 * 批量下载图库检测（extractBatchOutDirs / measureBatchFolder / collectBatchFolders）、
 * 命令结果媒体提取（extractResultMediaFiles / extractLooseMediaEvidence）、
 * 乱码路径复原、可扫描根外目录判定（isScannableOutsideDir）。
 */

import { promises as fsp, statSync } from 'node:fs'
import path from 'node:path'
import { BASH_TOOLS } from '../constants.js'
import { isInside } from '../fsutil.js'
import { linesOf } from './index-cache.js'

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
export async function collectBatchFolders(logText, opts) {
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

/** 2026-12-03：单次扫描最多把多少个「对话根外目录」当虚拟根扫（防日志里目录爆炸）。 */
export const MAX_OUTSIDE_DIRS = 12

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
