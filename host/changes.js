/**
 * 资产变动追踪（增量刷新用）—— 2026-11-16
 *
 * 目标：任何进程以任何方式在产出根里新增/修改/删除资产，都能被感知，
 *       并**只让前端刷新受影响的那个对话组**，不整表重绘。
 *
 * 为什么用 fs.watch 而不是 DSH 的 tools/post-execute 事件：
 *   tools/post-execute 只覆盖 Agent 的工具调用；用户在资源管理器里拷文件进来、
 *   ComfyUI 直接写盘、下载器落盘，这些它都看不到。只有文件系统监听能全覆盖。
 *
 * 关键纪律：
 *   · 不扫盘 —— watch 直接给路径，不需要重新遍历几千个文件
 *   · 防抖 300ms —— 一次跑图连写 20 个文件要算一批
 *   · 忽略临时件 —— .tmp / .part / .crdownload 等
 *   · 只记「哪个会话变了」，不把资产明细塞进状态里
 */

import { promises as fsp, watch } from 'node:fs'
import path from 'node:path'
import { isInside } from './fsutil.js'

/**
 * 与扫描器一致的资产扩展名（只关心这些，避免 node_modules 之类疯狂触发）。
 *
 * 🔴 2026-12-21：导出给「刷新链路自检」用 —— 它拿这份集合跟扫描器的
 * DEFAULTS.extensions / mediaExtensions / fileExtensions + VIEW_IMAGE_EXTS 做差集。
 * 12-16 那次 SVG/STL/OBJ/DAE 漏网就是因为这张表没跟上扫描器，
 * 靠人记住「加格式要改两处」防不住，必须开机自检。
 */
export const ASSET_EXTS = new Set([
  // 图片
  '.png', '.jpg', '.jpeg', '.webp', '.bmp', '.gif', '.avif', '.tif', '.tiff', '.heic', '.ico',
  // 音视频
  '.mp4', '.webm', '.mov', '.m4v', '.mkv', '.avi', '.ogv',
  '.mp3', '.wav', '.m4a', '.aac', '.flac', '.ogg', '.oga', '.opus', '.wma',
  // 文件
  '.md', '.markdown', '.txt', '.log',
  '.json', '.jsonl', '.csv', '.tsv', '.yaml', '.yml', '.xml', '.toml',
  '.pdf', '.docx', '.doc', '.xlsx', '.xls', '.pptx', '.ppt', '.rtf', '.odt',
  '.html', '.htm', '.mht',
  '.zip', '.7z', '.rar', '.tar', '.gz',
  '.py', '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx',
  '.ps1', '.sh', '.bat', '.cmd', '.sql', '.ipynb',
  '.url', '.lnk', '.webloc',
  '.dxf', '.dwg', '.skp', '.3dm',
  // 2026-12-16 补：下面四类 12-07 起就在扫描器的 fileExtensions 里，
  // 但这张白名单是 11-16 定的 —— fs.watch 收到事件后被 shouldIgnore 丢掉，
  // 表现就是「新生成的 SVG / STL / OBJ / DAE 不自动出现，手动刷新才看得到」。
  // 实测：png/jpg/dxf 触发，四类全部 IGNORED。改动后必须保持两张表同源。
  '.svg',
  '.stl', '.obj', '.dae',
])

/** 临时件后缀（下载中 / 写入中 / 插件自己的原子写中间文件） */
const TEMP_SUFFIX = /\.(tmp|part|partial|crdownload|download|swp)$/i
const TEMP_NAME = /\.tmp[-.]|~$|^\.#|^#.*#$/

/** 跳过的目录名（与扫描器 skipDirs 保持一致） */
const SKIP_DIRS = new Set([
  'node_modules', '.git', '.svn', '$recycle.bin', 'system volume information',
  '__pycache__', '.venv', 'venv', '.cache', 'library_merged',
])

const DEBOUNCE_MS = 300

/**
 * 2026-12-03：动态根（对话工作目录）的上限。
 * 这些目录是「本对话在产出根外真正用过的目录」，可能不止一个；
 * 每个都要一个递归句柄，所以设上限，超出部分按扫描顺序截断。
 */
const MAX_EXTRA_ROOTS = 16

/** 绝不递归监听的目录段（盘根、系统目录、依赖目录：句柄失控且全是噪音） */
const BANNED_ROOT_SEGS = new Set([
  'windows', 'program files', 'program files (x86)', 'programdata',
  '$recycle.bin', 'system volume information', 'appdata',
  'node_modules', '.git', '.svn', '.dsh', '__pycache__',
])

export function createChangeTracker({ roots = [], sessionOfPath = null } = {}) {
  /** 单调递增版本号：前端凭它判断「有没有新东西」 */
  let version = 0
  /**
   * 最后一次变动的时刻（v1.7.0）。
   *
   * 用途是「合并窗口」：agent 一次产出往往连着写好几个文件，
   * 每个都让版本号 +1，于是前端连着发起好几次整表重扫 —— 实测一次产出
   * 能触发 3~5 次扫描，白烧三四倍的时间，滚动时看着就像卡。
   * 宿主侧缓存键改为按 500ms 分桶，同一窗口内的多次变动只重扫一次，
   * 代价是最多 500ms 的陈旧，肉眼不可辨。
   */
  let lastChangeAtMs = 0
  /**
   * 未消费的变动，按 sessionId 聚合。
   *   key   : sessionId（'' 表示还不知道归属）
   *   value : { added:Set<relPath>, removed:Set<relPath>, at:number }
   */
  const pending = new Map()
  /** 监听器句柄 */
  const watchers = []
  /**
   * 2026-12-03：动态根 —— 「对话即根」下，一个对话在产出根外的工作目录。
   *   key   : 小写绝对路径
   *   value : { dir, sessionId }
   * 它们不属于配置的 roots，但必须同样被监听，否则往里面拷 / 删文件
   * 资产台只能等兜底刷新才同步（老板 19:40 报的就是这个）。
   */
  const extraRoots = new Map()
  /** 动态根的监听句柄，key 同上，便于随会话切换热插拔 */
  const extraWatchers = new Map()
  /** 防抖定时器 */
  let timer = null
  /** 递归扫描根时的初始快照，用来判断「是不是真新增」 */
  let stopped = false

  /** 路径是否该忽略 */
  function shouldIgnore(abs) {
    const base = path.basename(abs)
    if (base === '' ) return true
    if (base.startsWith('.')) return true
    if (TEMP_SUFFIX.test(base) || TEMP_NAME.test(base)) return true
    const parts = abs.split(path.sep).map((s) => s.toLowerCase())
    for (const seg of parts) {
      if (SKIP_DIRS.has(seg)) return true
    }
    const ext = path.extname(base).toLowerCase()
    if (!ASSET_EXTS.has(ext)) return true
    return false
  }

  /**
   * 2026-12-03：把绝对路径落到「相对路径 + 会话归属」上。
   *
   * 动态根优先于配置根：虚拟根里的文件在扫描器那边也是
   * `@@delivery@@<encodeURIComponent(绝对路径)>` 这个形态（见 scan.js），
   * 两边必须完全一致，否则前端拿到的键对不上、标签和隐藏会串味。
   * 动态根天然知道自己属于哪个会话，不必再查 frames.json。
   */
  function locate(abs) {
    for (const ent of extraRoots.values()) {
      try {
        if (isInside(ent.dir, abs)) {
          return { rel: '@@delivery@@' + encodeURIComponent(abs), sid: ent.sessionId, virtual: true }
        }
      } catch { /* 忽略 */ }
    }
    for (const r of roots) {
      try {
        const base = path.resolve(r)
        if (isInside(base, abs)) {
          const rel = path.relative(base, abs).split(path.sep).join('/')
          if (rel === '') continue
          return { rel, sid: '', virtual: false }
        }
      } catch { /* 忽略 */ }
    }
    return null
  }

  /** 记一条变动 */
  function mark(abs, kind) {
    if (stopped) return
    if (shouldIgnore(abs)) return
    const loc = locate(abs)
    if (loc === null) return
    const rel = loc.rel

    let sid = loc.sid
    if (!loc.virtual) {
      try {
        if (typeof sessionOfPath === 'function') sid = String(sessionOfPath(rel) ?? '')
      } catch { /* 查不到归属就归到 '' */ }
    }

    const key = sid
    let slot = pending.get(key)
    if (slot === undefined) {
      slot = { added: new Set(), removed: new Set(), at: Date.now() }
      pending.set(key, slot)
    }
    slot.at = Date.now()
    if (kind === 'removed') {
      slot.removed.add(rel)
      slot.added.delete(rel)
    } else {
      slot.added.add(rel)
      slot.removed.delete(rel)
    }
    version += 1
    lastChangeAtMs = Date.now()
    scheduleFlush()
  }

  /** 防抖：把连续变动合并成一批 */
  function scheduleFlush() {
    if (timer !== null) return
    timer = setTimeout(() => {
      timer = null
      // 什么都不做 —— 版本号已经递增，前端下次轮询就能看到
      // 这里留空是为了将来要接「主动推送」时有落点
    }, DEBOUNCE_MS)
    if (typeof timer.unref === 'function') timer.unref()
  }

  /** 开始监听 */
  function start() {
    stopped = false
    for (const root of roots) {
      const abs = path.resolve(String(root ?? ''))
      if (abs === '') continue
      try {
        const w = watch(abs, { recursive: true }, (eventType, filename) => {
          if (!filename) return
          const full = path.join(abs, String(filename))
          // eventType: 'rename'（增/删/改名）或 'change'（内容变）
          // fs.watch 不区分增删，只能按「文件现在在不在」判断
          fsp.stat(full).then(
            () => mark(full, eventType === 'rename' ? 'added' : 'changed'),
            () => mark(full, 'removed'),
          ).catch(() => { /* 忽略 */ })
        })
        w.on('error', () => { /* 根被删/权限变了，静默 */ })
        if (typeof w.unref === 'function') w.unref()
        watchers.push(w)
      } catch { /* 根不存在或权限不足，跳过 */ }
    }
    return watchers.length
  }

  /** 这个目录配不配递归监听（盘根 / 系统 / 依赖目录一律不配） */
  function rootAcceptable(abs) {
    const norm = String(abs).replace(/\\/g, '/')
    const segs = norm.split('/').filter((s) => s !== '' && s !== ':')
    // 盘根（C:/ 之类）：递归监听整块盘，句柄和事件量都失控
    if (segs.length < 2) return false
    for (const seg of segs) {
      if (BANNED_ROOT_SEGS.has(seg.toLowerCase())) return false
    }
    return true
  }

  /** 给一个目录挂递归监听，回调与配置根完全同一条路 */
  function watchDir(ent, key) {
    try {
      const w = watch(ent.dir, { recursive: true }, (eventType, filename) => {
        if (!filename) return
        const full = path.join(ent.dir, String(filename))
        // fs.watch 不区分增删：只能按「文件现在还在不在」判断
        fsp.stat(full).then(
          () => mark(full, eventType === 'rename' ? 'added' : 'changed'),
          () => mark(full, 'removed'),
        ).catch(() => { /* 忽略 */ })
      })
      w.on('error', () => {
        // 目录被删 / 盘被拔：句柄作废，清掉等下次 sync 重新挂
        try { w.close() } catch { /* 忽略 */ }
        extraWatchers.delete(key)
      })
      if (typeof w.unref === 'function') w.unref()
      extraWatchers.set(key, w)
    } catch { /* 目录还不存在或权限不足：下次 sync 再试 */ }
  }

  /**
   * 2026-12-03：同步「本对话的产出目录」清单。
   *
   * 由扫描层在每次 list 之后喂进来（那正是它算出虚拟根的时刻）。
   * 采取「整体替换」语义：不在新清单里的目录立刻停监听，避免切对话后
   * 还盯着上一个对话的目录白烧 IO。
   *
   * @param list      - 绝对目录数组
   * @param sessionId - 这些目录属于哪个会话
   * @returns 当前动态监听数
   */
  function syncExtraRoots(list, sessionId = '') {
    if (stopped) return extraWatchers.size
    const want = new Map()
    const arr = Array.isArray(list) ? list : []
    for (const d of arr) {
      if (want.size >= MAX_EXTRA_ROOTS) break
      let abs = ''
      try { abs = path.resolve(String(d ?? '')) } catch { continue }
      if (abs === '' || !rootAcceptable(abs)) continue
      want.set(abs.toLowerCase(), { dir: abs, sessionId: String(sessionId ?? '') })
    }

    for (const [key, w] of [...extraWatchers.entries()]) {
      if (want.has(key)) continue
      try { w.close() } catch { /* 忽略 */ }
      extraWatchers.delete(key)
    }
    for (const key of [...extraRoots.keys()]) {
      if (!want.has(key)) extraRoots.delete(key)
    }
    for (const [key, ent] of want.entries()) {
      extraRoots.set(key, ent)
      if (!extraWatchers.has(key)) watchDir(ent, key)
    }
    return extraWatchers.size
  }

  /** 停止监听 */
  function stop() {
    stopped = true
    for (const w of watchers) {
      try { w.close() } catch { /* 忽略 */ }
    }
    watchers.length = 0
    for (const w of extraWatchers.values()) {
      try { w.close() } catch { /* 忽略 */ }
    }
    extraWatchers.clear()
    extraRoots.clear()
    if (timer !== null) { clearTimeout(timer); timer = null }
  }

  /**
   * 前端轮询入口。
   * @param since - 前端上次看到的版本号
   * @returns { version, changed, unchanged }
   *
   * 返回体刻意极小：只有「哪个会话变了、增减多少」，不含任何资产明细。
   * 前端据此对某个组单独重取 groupMore，其它组不动。
   */
  function take(since) {
    const s = Number(since) || 0
    if (s >= version) {
      return { version, changed: [], unchanged: true }
    }
    const changed = []
    for (const [sessionId, slot] of pending.entries()) {
      if (slot.added.size === 0 && slot.removed.size === 0) continue
      changed.push({
        sessionId,
        added: slot.added.size,
        removed: slot.removed.size,
        at: slot.at,
      })
    }
    return { version, changed, unchanged: changed.length === 0 }
  }

  /** 前端消费掉变动后调用（可选；不清也能工作，只是 changed 会一直重复报） */
  function ack(since) {
    const s = Number(since) || 0
    if (s < version) {
      pending.clear()
    }
    return { version }
  }

  /** 新增资产时手动递增（插件自己的写操作走这条，不依赖 fs.watch 时序） */
  function bump(rel, kind = 'added') {
    const fake = rel
    if (fake === '') { version += 1; lastChangeAtMs = Date.now(); return version }
    let sid = ''
    try {
      if (typeof sessionOfPath === 'function') sid = String(sessionOfPath(String(fake)) ?? '')
    } catch { /* 忽略 */ }
    let slot = pending.get(sid)
    if (slot === undefined) {
      slot = { added: new Set(), removed: new Set(), at: Date.now() }
      pending.set(sid, slot)
    }
    slot.at = Date.now()
    if (kind === 'removed') { slot.removed.add(String(fake)); slot.added.delete(String(fake)) }
    else { slot.added.add(String(fake)); slot.removed.delete(String(fake)) }
    version += 1
    lastChangeAtMs = Date.now()
    return version
  }

  return {
    start,
    stop,
    take,
    ack,
    bump,
    syncExtraRoots,
    get version() { return version },
    /** 最后变动时刻；0 表示从启动起还没有任何变动 */
    get lastChangeAt() { return lastChangeAtMs },
    get watching() { return watchers.length + extraWatchers.size },
    /** 动态根清单（诊断用：面板上看得到到底盯着哪几个目录） */
    get extraDirs() { return [...extraRoots.values()].map((e) => e.dir) },
  }
}
