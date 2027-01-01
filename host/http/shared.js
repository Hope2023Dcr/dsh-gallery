/**
 * HTTP 子模块 · 共享状态与公共工具（2027-01-01 拆分自 http.js，行为零变化）。
 *
 * 负责：列表/分组缓存与去重、根外指纹、缓存键、导出索引、交付路径解析、
 * changeTracker 状态、统一 JSON 响应等所有 op 域共用的东西。
 */
import { DSH_HOME } from '../constants.js'
import { framesFilePath } from '../frames.js'
import { promises as fsp } from 'node:fs'
import { isInside } from '../fsutil.js'
import { labelsFilePath } from '../labels.js'
import { marksFilePath } from '../marks.js'
import path from 'node:path'
import { resolveDeliveryAbsolute, resolveReadable } from '../media.js'
import { resolveOptions } from '../settings.js'
import { resolveSessionScope, scanGallery } from '../scan.js'
import { writeFileAtomic } from '../atomic.js'

/**
 * 列表请求的短缓存 + 并发去重（加载提速，不改变返回内容与分组顺序）。
 *
 * 客户端会自动刷新，切换对话又会再发一次；旧实现每次都真扫一遍，
 * 多个请求叠在一起会把 Host CPU 占满，面板就一直停在「正在扫描…」。
 * 4 秒内的相同请求直接复用，同一时刻的相同请求只跑一次。
 */
export const LIST_CACHE_MS = 4000

export const listCache = new Map()

export const listInflight = new Map()

/**
 * 2026-12-03：列表缓存按「过期 + 容量」清一遍。
 *
 * 缓存键里加了变动版本号之后，每来一批新文件就是一个新键；原来只有写操作
 * 才 clear，长期跑下来旧键会一直挂着（每条都含整份 slim 列表）。这里在每次
 * 查询前顺手清过期项，再按容量封顶，避免内存随产出次数线性增长。
 */
export function pruneListCache(now = Date.now()) {
  for (const [key, hit] of listCache) {
    if (now - Number(hit?.at ?? 0) >= LIST_CACHE_MS) listCache.delete(key)
  }
  if (listCache.size <= 16) return
  const byAge = [...listCache.entries()].sort((a, b) => Number(a[1]?.at ?? 0) - Number(b[1]?.at ?? 0))
  for (const [key] of byAge.slice(0, listCache.size - 16)) listCache.delete(key)
}

/**
 * 根外收录「统一指纹」（P0 第二项 · 2026-12-21）。
 *
 * 根外收录源一共有四类，fs.watch 全都看不到，只能靠会话日志轮询补信号：
 *   ① present 到产出根之外的交付（老板把 I 盘工作目录里的图 present 出来）
 *   ② 看过的图（read_image）落在 AppData\Temp / Downloads —— 明确禁止当虚拟根
 *   ③ 本对话在产出根外的工作目录（虚拟根，syncExtraRoots 只监听其中的文件变动）
 *   ④ 批量下载图库目录卡（一张文件夹卡，目录本身的新增也要能触发刷新）
 *
 * 旧实现是两套各算各的：presentedCountOf 数日志里 deliverables/presented 的行数，
 * referenceCountOf 数 referencedDeliveries 的条数，两个 baseline Map、两路 bump。
 * 12-16 那次就是只补了 ② 忘了 ①，同一病根反复发作；③④ 至今完全没有指纹。
 *
 * 现在收敛成一个函数：直接从 resolveSessionScope 的一次结果里取全部四类源的
 * 唯一路径（小写去重），排序拼接成稳定字符串。它自带按日志 mtime/size 的缓存，
 * list 阶段刚算过，changes 轮询复用同一份，不额外增加扫描开销。
 * 变化即 bump（含删除/改名），list 缓存键也带同一个指纹，根治「扫到了不刷新」。
 */
export function outsideFingerprintOf(scope) {
  if (scope?.ok !== true) return ''
  const paths = new Set()
  const addList = (list) => {
    if (!Array.isArray(list)) return
    for (const d of list) {
      const p = typeof d === 'string' ? d : d?.absPath
      if (typeof p === 'string' && p !== '') paths.add(p.toLowerCase())
    }
  }
  addList(scope.presentedDeliveries)
  addList(scope.referencedDeliveries)
  addList(scope.outsideDirsAbs)
  addList(scope.batchFolders)
  if (paths.size === 0) return ''
  return [...paths].sort().join('|')
}

export const outsideBaselineBySid = new Map() // sessionId -> 上次轮询看到的根外统一指纹

export async function outsideFingerprint(sessionId, cfg) {
  if (typeof sessionId !== 'string' || sessionId === '') return ''
  try {
    const opts = resolveOptions(cfg)
    const scope = await resolveSessionScope(cfg, sessionId, opts.roots)
    return outsideFingerprintOf(scope)
  } catch { return '' }
}

// 2026-11-15：全局分组的全量明细留在服务端，响应只带每组前 60 张。
// 前端点「再显示 60 张」时用 groupMore 分批取，避免一次传 2 MB 拖慢加载。
export const GROUP_PAGE = 60

/**
 * 「再显示」单次最多给 60，但**增量刷新要整组全量重取**（2026-11-25 修）。
 *
 * 前端每秒轮询 changes，发现某组有变动就把该组明细整个换新。它必须拿到全量，
 * 否则大组会被截成 60 条 —— 这正是「全局里这组只剩 2 张」的成因之一
 * （另一半是漏传 groupKey，服务端找不到组直接回空数组）。
 */
export const GROUP_MORE_LIMIT_MAX = 5000

export const GROUPS_FULL_CACHE_MS = 10 * 60 * 1000

export const groupsFullCache = new Map()

/**
 * 缓存键带上了派生登记指纹之后，每画一次遮罩就会换一个新键 ——
 * 旧条目再也没人取，不清就会一直堆着（每次全局扫描的全量分组都不小）。
 * 这里限制条目数：超了按写入时间淘汰最旧的，同时顺手清掉过期的。
 */
export const GROUPS_FULL_CACHE_MAX = 24

export function pruneGroupsFullCache(now) {
  for (const [k, v] of groupsFullCache) {
    if (now - v.at > GROUPS_FULL_CACHE_MS) groupsFullCache.delete(k)
  }
  while (groupsFullCache.size > GROUPS_FULL_CACHE_MAX) {
    const oldest = groupsFullCache.keys().next()
    if (oldest.done === true) break
    groupsFullCache.delete(oldest.value)
  }
}

/**
 * 派生登记的「指纹」：frames / labels / marks 三个文件的修改时间拼起来。
 *
 * 🔴 为什么必须有这个（2026-11-15 老板实测报的 bug）：
 *   缓存键原来只带 settingsFile（dsh-gallery.json）的 mtime。可是**画一张遮罩**
 *   写的是 dsh-gallery-frames.json —— settingsFile 没变 → 缓存键没变 →
 *   4 秒内（全局分组缓存更是 10 分钟）返回的仍是「画遮罩之前」的旧快照。
 *   表现：产出台「当前对话」视图已见 12 张（素材 8 / 过程稿 4），
 *   全局资产里置顶的「当前对话」组还停在「素材 3 / 过程稿 3」，
 *   两个视图的图对不上、数字也对不上。
 *
 * 只取 mtime、不读内容：一个 stat 很便宜，且足以捕捉「有没有被改过」。
 * 文件不存在时给 0，仍能正常拼键。
 */
export async function derivedStamp(resolved) {
  const files = [
    framesFilePath(resolved.settingsFile),
    labelsFilePath(resolved.settingsFile),
    marksFilePath(resolved.settingsFile),
  ]
  const parts = []
  for (const f of files) {
    try {
      parts.push(Math.trunc((await fsp.stat(f)).mtimeMs))
    } catch {
      parts.push(0)
    }
  }
  return parts.join('-')
}

/**
 * 变动合并窗口（v1.7.0）。
 *
 * 原来是「版本号直接进缓存键」—— 每变一次缓存就换一份，等于缓存永远不命中。
 * agent 一次产出常常连写好几个文件，前端就跟着发起 3~5 次全量扫描，
 * 每次都从零扫全库；这是「用起来发卡」的主要来源。
 *
 * 现在按 500ms 分桶：同一窗口里的连续变动只触发一次重扫。
 * 代价是最多 500ms 的陈旧 —— 人手感知不到，换来的是扫描次数成倍下降。
 */
export const CHANGE_BUCKET_MS = 500

export function changeBucket() {
  if (changeTracker === null) return 0
  const at = Number(changeTracker.lastChangeAt) || 0
  if (at === 0) return 0
  return Math.floor(at / CHANGE_BUCKET_MS)
}

/** 全量分组缓存的键：配置 / 根目录 / 设置文件 / 派生登记变了都必须换一份。 */
export function groupsCacheKey(kind, scope, sessionId, resolved, settingsStamp, derived) {
  return JSON.stringify([kind, scope, sessionId, resolved.roots,
    resolved.windowHours, resolved.maxDepth, resolved.maxItems, settingsStamp,
    derived ?? '',
    // 2026-12-03：目录变动也要算进来。往对话产出目录里拷 / 删文件只会动这个，
    // 目录本身没有「设置文件 mtime」这类指纹；不带进键的话旧缓存会原样返回，
    // 界面看着就像没刷新。v1.7.0 起用 500ms 分桶，连续变动只重扫一次。
    changeBucket()])
}

/**
 * 导出目录：放在 DSH_HOME 下，**绝不能**放进扫描根。
 * 清单是 .csv / .json，而扫描扩展名里正好有这两个（host/constants.js 第 106–109 行）——
 * 写进产出目录，下次刷新它就成了一个「文件资产」出现在资产台里，越导越多。
 */
/** 只裁每组明细，不动整组计数：counts / fileCount 仍是全量，顶部数字才对得上。 */
/**
* 导出目录：放在 DSH_HOME 下，**绝不能**放进扫描根。
* 清单是 .csv / .json，而扫描扩展名里正好有这两个（host/constants.js 第 106–109 行）——
* 写进产出目录，下次刷新它就成了一个「文件资产」出现在资产台里，越导越多。
*/
export function manifestExportDir() {
  return path.join(DSH_HOME, 'gallery-exports')
}

/**
 * 导出索引（v1.6.2）：`<导出目录>/index.json`，一份「我给谁导过什么」的流水账。
 *
 * 2026-11-25（老板报）：导出完只有一条几秒就消失的提示，关掉面板就再也找不回来；
 * 多次导出后一堆 `交付清单_...` 在文件夹里也认不出谁是谁。这里每导一次记一条
 * （来源视图 / 对话标题 / 条数 / 分类计数 / 文件名），面板的「导出记录」读它，
 * 目录里实际存在的文件为准 —— 索引只是让每条记录带上「这是哪个对话导的」。
 * 索引本身也落在导出目录，且**不参与扫描**（导出目录不在 roots 内）。
 */
export function exportIndexFile() {
  return path.join(manifestExportDir(), 'index.json')
}

export async function readExportIndex() {
  try {
    const raw = await fsp.readFile(exportIndexFile(), 'utf8')
    const doc = JSON.parse(raw)
    return Array.isArray(doc?.entries) ? doc.entries.filter((e) => e !== null && typeof e === 'object') : []
  } catch {
    return []   // 还没有索引 / 索引坏了：都按「没有」，靠目录兜底
  }
}

/** 新记录放最前，最多留 200 条（清单文件本身不删，只是不再列进索引）。 */
export async function appendExportIndex(entry) {
  const list = await readExportIndex()
  list.unshift(entry)
  await writeFileAtomic(exportIndexFile(), `${JSON.stringify({ version: 1, entries: list.slice(0, 200) }, null, 2)}\n`)
}

/** 同名不覆盖：加 -2 / -3。连点两次导出，两份都留着。 */
export async function uniqueFilePath(dir, filename) {
  const ext = path.extname(filename)
  const stem = filename.slice(0, filename.length - ext.length)
  let candidate = path.join(dir, filename)
  for (let i = 2; i <= 99; i += 1) {
    try {
      await fsp.access(candidate)
    } catch {
      return candidate
    }
    candidate = path.join(dir, `${stem}-${i}${ext}`)
  }
  return path.join(dir, `${stem}-${Date.now()}${ext}`)
}

/**
 * 收集「某个视图下的全部条目」。
 * categoryPaths（按分类圈选）与 exportManifest（导出清单）都走这里 ——
 * 两处各写一份，迟早出现「圈中 300 张、导出只有 60 张」这种对不上的事。
 */
export async function collectAllEntries(config, kind, scope, sessionId, optsResolved, settingsStamp, derived) {
  const entries = []
  let truncated = false
  if (scope === 'global') {
    const gKey = groupsCacheKey(kind, scope, sessionId, optsResolved, settingsStamp, derived)
    const hit = groupsFullCache.get(gKey)
    if (hit !== undefined && Date.now() - hit.at < GROUPS_FULL_CACHE_MS) {
      for (const g of hit.groups) {
        for (const f of (Array.isArray(g?.files) ? g.files : [])) entries.push(f)
      }
    } else {
      const fresh = await scanGallery(config, kind, scope, sessionId, 1)
      const groups = Array.isArray(fresh?.groups) ? fresh.groups : []
      groupsFullCache.set(gKey, { at: Date.now(), groups })
      pruneGroupsFullCache(Date.now())
      for (const g of groups) {
        for (const f of (Array.isArray(g?.files) ? g.files : [])) entries.push(f)
      }
      for (const f of (Array.isArray(fresh?.items) ? fresh.items : [])) entries.push(f)
    }
  } else {
    // 5000 是这一路的上限：单个对话的产出远到不了这个量
    const full = await scanGallery(config, kind, scope, sessionId, 1, { maxItems: 5000 })
    const got = Array.isArray(full?.items) ? full.items : []
    for (const f of got) entries.push(f)
    for (const g of (Array.isArray(full?.groups) ? full.groups : [])) {
      for (const f of (Array.isArray(g?.files) ? g.files : [])) entries.push(f)
    }
    if (got.length >= 5000) truncated = true
  }
  return { entries, truncated }
}

export function slimGroups(value, pageSize) {
  if (!Array.isArray(value?.groups)) return value
  return {
    ...value,
    groups: value.groups.map((g) => {
      const files = Array.isArray(g.files) ? g.files.slice(0, pageSize) : []
      return {
        ...g,
        files,
        returnedCount: files.length,
        truncated: (Number(g.fileCount) || 0) > files.length,
      }
    }),
  }
}

export const DELIVERY_REL_PREFIX = '@@delivery@@'

/** 交付项 relPath -> 绝对路径；非交付项返回空串。 */
export function deliveryRelToAbs(rel) {
  if (typeof rel !== 'string' || rel.startsWith(DELIVERY_REL_PREFIX) !== true) return ''
  try { return decodeURIComponent(rel.slice(DELIVERY_REL_PREFIX.length)) } catch { return '' }
}

/**
 * 统一解析「资产台给的路径」（v1.7.1）。
 *
 * 卡片现在会带上 absPath：全局视图里同名的两份文件（不同目录）只靠 relPath
 * 分不开，而且虚拟根 / 交付项的 relPath 是编码形态。reveal 与 preview 都走这里，
 * 三种形态一次认全：
 *   · `@@delivery@@<enc(abs)>` → 交付白名单校验
 *   · 裸绝对路径（`G:\...` / `\\server\...`）→ 必须在配置根内，或命中交付白名单
 *   · 其余按相对根路径解析
 *
 * 限权口径没有放宽：根外 + 非交付白名单的绝对路径照样返回 null。
 */
export async function resolveAssetPath(rawPath, resolved, byteCap) {
  const text = String(rawPath ?? '')
  if (text === '') return null
  const deliveryAbs = deliveryRelToAbs(text)
  if (deliveryAbs !== '') return await resolveDeliveryAbsolute(deliveryAbs, byteCap)
  const looksAbsolute = /^[a-zA-Z]:[\\/]/.test(text) || text.startsWith('\\\\')
  if (looksAbsolute) {
    let absolute
    try { absolute = path.resolve(text) } catch { return null }
    for (const root of Array.isArray(resolved.roots) ? resolved.roots : []) {
      if (!isInside(root, absolute)) continue
      try {
        const stat = await fsp.stat(absolute)
        if (stat.isFile() && stat.size > 0 && stat.size <= byteCap) return { absolute, stat, root }
      } catch {
        // 这个根下打不开，继续看下一个
      }
    }
    return await resolveDeliveryAbsolute(absolute, byteCap)
  }
  return await resolveReadable(resolved.roots, text, resolved, byteCap)
}

/**
 * 资产变动追踪器（增量刷新）。由 index.js 注入；未注入时为 null，
 * 所有相关逻辑都会安全跳过，不影响原有行为。
 */
export let changeTracker = null

/** 供 index.js 注入 tracker */
export function setChangeTracker(t) { changeTracker = t }

/**
 * 把相对路径解析到 roots 内的绝对路径（v0.13.7，删除闸门用）。
 * 解析不出 / 越界返回 null。
 */
/** reveal 相关的排查日志（失败/异常时便于定位，不影响功能）。 */
/**
* 把相对路径解析到 roots 内的绝对路径（v0.13.7，删除闸门用）。
* 解析不出 / 越界返回 null。
*/
export function resolveUnderRoots(roots, relPath) {
  if (!Array.isArray(roots) || roots.length === 0) return null
  for (const root of roots) {
    if (typeof root !== "string" || root === "") continue
    const abs = path.resolve(root, relPath)
    if (!isInside(root, abs)) continue
    return abs
  }
  return null
}

export function LOG_RESOLVE(label, detail) {
  if (process.env.DSH_GALLERY_DEBUG === '1') {
    try { console.info('dsh-gallery ' + label, JSON.stringify(detail)) } catch { /* 忽略 */ }
  }
}

/**
 * 把相对路径解析成绝对路径（按 roots 依次试，第一个命中的即用）。
 * 解析不出返回空串 —— 调用方自行决定要不要跳过。
 */
export function absoluteOf(roots, relPath) {
  if (!Array.isArray(roots)) return ''
  for (const root of roots) {
    if (typeof root !== 'string' || root === '') continue
    const abs = path.resolve(root, relPath)
    if (isInside(root, abs)) return abs
  }
  return ''
}

/** 统一 JSON 响应。 */
export function json(body, status) {

  return new Response(JSON.stringify(body), {

    status: status ?? 200,

    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },

  })

}
