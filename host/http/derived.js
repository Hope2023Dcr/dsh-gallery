/**
 * HTTP 子模块 · 派生资产落盘辅助（2027-01-01 拆分自 http.js，行为零变化）。
 *
 * 粘贴 / 裁剪 / 落目录时用：归属根查找、会话落点目录解析、新对话兜底目录、
 * 会话标题读取、派生登记（registerDerivedAsset）、源文件解析、重名处理、ffmpeg 执行。
 */
import { DEFAULT_SESSIONS_DIR } from '../constants.js'
import { bumpName } from '../derive.js'
import { extractSessionTitleFast } from '../session-index.js'
import { promises as fsp } from 'node:fs'
import { isInside } from '../fsutil.js'
import { locateSessionDir, readSessionLogText } from '../session.js'
import path from 'node:path'
import { registerFrame } from '../frames.js'
import { resolveOptions } from '../settings.js'
import { resolveSessionScope } from '../scan.js'
import { spawn } from 'node:child_process'

/**
 * 按绝对路径找它所属的产出根（多根环境必备）。
 *
 * 以前一律取 `roots[0]` 算 relPath：粘贴目标在第二个根（G:/DSH任务文件）时，
 * 算出来的相对路径会变成 `../DSH任务文件/xxx`，登记与列表全都对不上。
 * 找不到返回空串，调用方按「无法归属」处理。
 */
// ---- v0.16.0 粘贴 / 裁剪：把外部素材或派生资产落进当前对话目录 ----

/**
* 按绝对路径找它所属的产出根（多根环境必备）。
*
* 以前一律取 `roots[0]` 算 relPath：粘贴目标在第二个根（G:/DSH任务文件）时，
* 算出来的相对路径会变成 `../DSH任务文件/xxx`，登记与列表全都对不上。
* 找不到返回空串，调用方按「无法归属」处理。
*/
export function rootOfAbs(roots, abs) {
  const list = Array.isArray(roots) ? roots : []
  // 两侧都归一成平台路径再比：配置里常写正斜杠，落盘路径是反斜杠，
  // isInside 只做字符串前缀判断，不归一就会把同一条路径判成根外。
  const target = path.resolve(abs)
  for (const r of list) {
    if (typeof r === 'string' && r !== '' && isInside(path.resolve(r), target)) return r
  }
  return ''
}

/**
 * 由 sessionId 解析「这次要落进去的对话目录」（绝对路径），拿不到返回 null。
 *
 * v0.16.2 起调用方不一定传当前对话：全局视图里在别组的资产区粘贴/裁剪，
 * 前端会把**那个组**的 sessionId 传进来，这里就落到它的工作目录。
 *
 * 目录选择顺序（都很保守，宁可返回 null 也不凭空造目录）：
 *   ① `sessionDirsAbs` 里**已存在**的目录（带 root，跨产出根不会拼错）；
 *   ② 相对路径 + 本 root 拼出来的目录（旧行为，会话目录被清掉时靠 mkdir 恢复）。
 */
export async function resolveSessionDir(config, sessionId) {
  if (typeof sessionId !== 'string' || sessionId === '') return null
  const opts = resolveOptions(config)
  let scope
  try { scope = await resolveSessionScope(config, sessionId, opts.roots) } catch { return null }
  if (!scope?.ok) return null
  const roots = (opts.roots ?? []).filter((r) => typeof r === 'string' && r !== '')
  if (roots.length === 0) return null
  const absDirs = (scope.sessionDirsAbs ?? [])
    .map((d) => String(d ?? ''))
    .filter((d) => d !== '')
    .map((d) => path.resolve(d))
    // 同上：正/反斜杠混用时 isInside 会误判，两侧都先归一
    .filter((d) => roots.some((r) => isInside(path.resolve(r), d)))
  for (const abs of absDirs) {
    try { if ((await fsp.stat(abs)).isDirectory()) return abs } catch { /* 目录不在，试下一个 */ }
  }
  const dirs = (scope.sessionDirs ?? []).map((d) => String(d)).filter((d) => d !== '')
  if (dirs.length === 0) return null
  const root = roots[0]
  const abs = path.resolve(root, dirs[0])
  if (!isInside(root, abs)) return null
  return abs
}

/**
 * 新对话「空状态」粘贴兜底目录（2026-11-15，本机补丁，未进 1.0.0 发布包）。
 *
 * 背景：resolveSessionDir 靠会话日志里出现过的路径反推落点目录；新对话还没有
 * 任何产出时反推不出来，返回 null，三个粘贴入口直接报「无法确定当前对话目录」，
 * 形成死锁 —— 想放素材进来，却因为里面没素材而不让放。
 *
 * 兜底策略：落在第一个真实存在的产出根下 `_对话素材/<会话短id>/`。
 *   · 目录在 root 内 → rootOfAbs / relPath / 扫描都正常，粘进去的文件看得见；
 *   · 带会话短 id → 多个新对话各落各的，互不串；
 *   · 正常解析出的目录优先，这里只在拿不到时才用，不改 resolveSessionDir 原语义；
 *   · 归属仍靠调用方 registerDerivedAsset(sessionId) + 扫描 frameByRel 收进当前对话。
 */
export async function resolveFallbackDir(config, sessionId) {
  const opts = resolveOptions(config)
  const roots = (opts.roots ?? []).filter((r) => typeof r === "string" && r !== "")
  if (roots.length === 0) return null
  // 会话短 id：清洗到安全字符集，空则给固定名，避免路径注入
  const sidRaw = typeof sessionId === "string" ? sessionId : ""
  const sid = sidRaw.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 12) || "current"
  for (const root of roots) {
    try {
      const absRoot = path.resolve(root)
      const st = await fsp.stat(absRoot)
      if (!st.isDirectory()) continue
      const dir = path.join(absRoot, "_对话素材", sid)
      if (!isInside(absRoot, dir)) continue
      return dir
    } catch { /* 这个根不可用，试下一个 */ }
  }
  return null
}

/**
 * 读会话标题 / 创建时间（派生资产登记用）。
 *
 * 为什么 Host 自己读、不靠前端传：粘贴走 document 级监听、裁剪走
 * MediaPlayer 内部按钮，两处拿「当前对话组」的上下文方式不同，
 * 前端每处都传一遍容易漏；这里按 sessionId 统一兜底，
 * 前端传了就更优先（个别对话日志缺失时仍能正确归组）。
 *
 * 读不到就返回空标题 / 0，不抛错 —— 归组只靠 sessionId，
 * 标题缺失最多退化成 sessionId 前 8 位，绝不能因此让粘贴失败。
 */
export async function sessionMetaOf(config, sessionId) {
  const meta = { title: '', createdAt: 0 }
  if (typeof sessionId !== 'string' || sessionId === '') return meta
  const sessionsDir = typeof config?.sessionsDir === 'string' && config.sessionsDir !== ''
    ? path.resolve(config.sessionsDir)
    : DEFAULT_SESSIONS_DIR
  try {
    const dir = await locateSessionDir(sessionsDir, sessionId)
    if (dir === null) return meta
    try { meta.createdAt = (await fsp.stat(dir)).birthtimeMs || 0 } catch { /* 忽略 */ }
    // v4 会话日志是 zstd 分帧，readSessionLogText 逐帧解压 + 按 mtime 缓存。
    // 解压后实测 390 万字符，标题事件位置不固定（本次在第 9.8 万字符处），
    // 所以用不 split 全文的 extractSessionTitleFast，别在粘贴热路径上白烧内存。
    const text = await readSessionLogText(path.join(dir, 'session.v4.jsonl.zstd'))
    meta.title = extractSessionTitleFast(text)
  } catch { /* 会话目录不可读就当没有标题 */ }
  return meta
}

/**
 * 登记派生资产（粘贴 / 裁剪）到 frames.json，让它挂回产出它的对话。
 *
 * 🔴 不登记会发生什么（2026-11-13 老板实测）：文件确实落盘了，但全局资产
 * 视图按「会话日志里出现过的路径」分组，日志里没有这条 → 掉进「未归类」
 * （5000+ 条的历史池底部），界面上等于「粘贴/裁剪没生成」。同一份登记
 * 同时解决「归到当前对话」和「自动标素材(input)」两件事。
 *
 * 登记失败不回滚文件：宁可归组不准，也不能让老板刚粘的素材凭空消失。
 */
export async function registerDerivedAsset(opts, entry) {
  try {
    await registerFrame(opts.settingsFile, {
      relPath: entry.relPath,
      kind: entry.kind,
      // 粘贴进来的外部素材、裁剪出的片段一律算「素材」(input)
      category: 'input',
      sessionId: entry.sessionId,
      sessionTitle: entry.sessionTitle ?? '',
      sessionCreatedAt: entry.sessionCreatedAt ?? 0,
      sourceRelPath: entry.sourceRelPath ?? '',
      sourceName: entry.sourceName ?? '',
      savedAt: Date.now(),
    })
    return true
  } catch { return false }
}


/**
 * 探测本机 ffmpeg。
 *
 * 2026-12-03 换机：这里原先内联了一份把路径写死成旧机 G:/Program Files/ffmpeg
 * 的副本，与 host/trim.js 的 findFfmpeg 重复且会各自漂移。改为直接复用
 * trim.js 的同一实现（支持 DSH_GALLERY_FFMPEG、常见安装位、PATH 兜底）。
 */

/** 跑一次 ffmpeg，收集 stderr 便于失败定位；非 0 退出码视为失败。 */
export function runFfmpeg(ffmpeg, args) {
  return new Promise((resolve, reject) => {
    let child
    try { child = spawn(ffmpeg, args, { windowsHide: true }) } catch (err) { reject(err); return }
    let stderr = ''
    child.stderr?.on('data', (d) => { stderr += String(d) })
    child.on('error', (err) => reject(err))
    child.on('close', (code) => {
      if (code === 0) resolve()
      else reject(new Error('ffmpeg exit ' + code + ': ' + stderr.slice(-800)))
    })
  })
}

export async function resolveSourceUnderRoots(opts, relPath) {
  for (const root of opts.roots) {
    if (typeof root !== 'string' || root === '') continue
    const abs = path.resolve(root, relPath)
    if (!isInside(root, abs)) continue
    try { const st = await fsp.stat(abs); if (st.isFile()) return { abs, ownerRoot: root } } catch { /* 换下一个 */ }
  }
  return null
}

/** 在目标目录里找一个不重名的名字（重复时加 -n）。 */
export async function uniqueName(dir, base) {
  let name = base
  let abs = path.join(dir, name)
  let n = 2
  while (n <= 999) {
    let exists = true
    try { await fsp.access(abs) } catch { exists = false }
    if (!exists) break
    name = bumpName(base, n)
    abs = path.join(dir, name)
    n += 1
  }
  return { name, abs }
}
