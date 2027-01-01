/**
 * 扫描子模块 · 会话索引与磁盘缓存（2027-01-01 拆分自 scan.js，行为零变化）。
 *
 * 负责：日志切行缓存（linesOf）、分叉会话边界与子会话反查（parseForkBoundary /
 * findForkedChildren）、会话起始时间解析（parseSessionStartMs）、
 * 全根媒体文件名索引缓存（buildBareMediaIndex）、会话解析结果缓存（scopeCache）。
 */

import { promises as fsp } from 'node:fs'
import path from 'node:path'
import { OUTPUT_TOOLS } from '../constants.js'
import { collectAbsolutePaths, locateSessionDir, readSessionLogHead, readSessionLogText } from '../session.js'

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
export async function buildBareMediaIndex(roots, extSet, freshAfter = 0) {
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
export const SCOPE_CACHE_MAX = 8

export const scopeCache = new Map()

export function cloneScopeInfo(info) {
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
