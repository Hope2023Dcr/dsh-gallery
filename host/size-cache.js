import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'

/**
 * 图片尺寸持久缓存（v1.7.0）。
 *
 * 为什么要它：全局图片视图每次刷新都要给每张图读文件头算宽高。
 * 实测 20025 张图光这一步 2945ms —— open / stat / read / close 四次系统调用，
 * 比目录遍历（213ms）和 stat（345ms）加起来还贵一个数量级。
 * 而这些尺寸对同一个文件永远不变，没有任何理由每次重算。
 *
 * 判据：绝对路径 → [mtimeMs, size, width, height]。
 * 只有 mtime 与 size 都对得上才采用；文件被替换过就重新读。
 * width/height 记 0 表示「测过，但格式认不出尺寸」，避免每次都去重读一个坏文件。
 *
 * - 缓存文件放在设置文件同目录（DSH_HOME 下），绝不在扫描根内，
 *   否则下次刷新会把它自己扫成一份资产。
 * - 写盘节流 + tmp/rename 原子写。缓存是加速器，任何一步失败都只吞掉，
 *   绝不让扫描因此报错。
 * - 测试里不初始化（cacheFile 为空）就退化成「不缓存」，行为与旧版一致。
 */

const CACHE_VERSION = 1
/** 最多记多少条。6 万条约 3.5MB，够覆盖本机全库十倍有余。 */
const MAX_ENTRIES = 60000
/** 写盘节流：扫描很频繁，但没必要每次都落盘。 */
const FLUSH_DELAY_MS = 8000

/** key(绝对路径，小写) → { m: mtimeMs, s: size, w, h, at: 最后一次用到的时间 } */
const store = new Map()
let cacheFile = ''
let loadPromise = null
let loaded = false
let dirty = false
let flushTimer = null
let flushPromise = null
let hits = 0
let misses = 0

/** 缓存文件路径：与设置文件同目录。 */
export function sizeCacheFileFor(settingsFile) {
  return path.join(path.dirname(String(settingsFile)), 'gallery-size-cache.json')
}

function keyOf(abs) {
  return String(abs).toLowerCase()
}

/** tmp + rename 原子写；失败只吞。 */
async function writeDisk() {
  if (cacheFile === '' || !dirty) return
  dirty = false
  const entries = {}
  for (const [k, v] of store) entries[k] = [v.m, v.s, v.w, v.h]
  const payload = { v: CACHE_VERSION, at: Date.now(), entries }
  const tmp = `${cacheFile}.tmp`
  try {
    await fsp.writeFile(tmp, JSON.stringify(payload), 'utf8')
    await fsp.rename(tmp, cacheFile)
  } catch {
    try { await fsp.unlink(tmp) } catch { /* 清不掉就算了 */ }
  }
}

function scheduleFlush() {
  if (cacheFile === '' || flushTimer !== null) return
  flushTimer = setTimeout(() => {
    flushTimer = null
    void flushNow()
  }, FLUSH_DELAY_MS)
  // 缓存写盘不该拖住进程退出
  if (typeof flushTimer.unref === 'function') flushTimer.unref()
}

async function flushNow() {
  if (flushPromise !== null) return flushPromise
  flushPromise = writeDisk().finally(() => { flushPromise = null })
  return flushPromise
}

/**
 * 载入磁盘缓存（幂等，可并发调用）。
 * @param settingsFile - 设置文件路径；缓存落在它同目录。
 */
export async function initSizeCache(settingsFile) {
  const file = sizeCacheFileFor(settingsFile)
  if (cacheFile === file && loaded) return
  if (cacheFile !== file) {
    // 换了设置文件（换了工作区/面板配置）：旧表作废
    store.clear()
    loaded = false
    loadPromise = null
  }
  cacheFile = file
  if (loadPromise !== null) return loadPromise
  loadPromise = (async () => {
    try {
      const raw = await fsp.readFile(file, 'utf8')
      const parsed = JSON.parse(raw)
      if (Number(parsed?.v) !== CACHE_VERSION) return
      const entries = parsed?.entries
      if (entries === null || typeof entries !== 'object') return
      const now = Date.now()
      for (const [k, v] of Object.entries(entries)) {
        if (!Array.isArray(v) || v.length < 4) continue
        const m = Number(v[0])
        const s = Number(v[1])
        const w = Number(v[2])
        const h = Number(v[3])
        if (!(m > 0) || !(s > 0) || !(w >= 0) || !(h >= 0)) continue
        store.set(k, { m, s, w, h, at: now })
      }
    } catch { /* 没有缓存 / 文件坏了：当作空表 */ }
    loaded = true
  })()
  return loadPromise
}

/**
 * 查尺寸。mtime 与 size 都匹配才返回。
 * @returns { width, height } | null —— 命中时 width/height 可能是 null（测过但认不出）
 */
export function getCachedSize(abs, mtimeMs, size) {
  const hit = store.get(keyOf(abs))
  if (hit === undefined) { misses += 1; return null }
  if (hit.m !== Number(mtimeMs) || hit.s !== Number(size)) { misses += 1; return null }
  hit.at = Date.now()
  hits += 1
  if (hit.w === 0 && hit.h === 0) return { width: null, height: null, cached: true }
  return { width: hit.w, height: hit.h, cached: true }
}

/** 记一条尺寸。width/height 传 0/0 表示「测过但认不出」。 */
export function setCachedSize(abs, mtimeMs, size, width, height) {
  if (cacheFile === '') return
  const k = keyOf(abs)
  const w = Number(width) > 0 ? Math.trunc(Number(width)) : 0
  const h = Number(height) > 0 ? Math.trunc(Number(height)) : 0
  const prev = store.get(k)
  if (prev !== undefined && prev.m === Number(mtimeMs) && prev.s === Number(size)
    && prev.w === w && prev.h === h) return
  store.set(k, { m: Number(mtimeMs), s: Number(size), w, h, at: Date.now() })
  dirty = true
  if (store.size > MAX_ENTRIES) {
    // 超限：按最后使用时间淘汰最老的一批，一次清掉 10%，避免频繁整理
    const byAge = [...store.entries()].sort((a, b) => a[1].at - b[1].at)
    const drop = Math.max(1, Math.floor(MAX_ENTRIES * 0.1))
    for (let i = 0; i < drop && i < byAge.length; i++) store.delete(byAge[i][0])
  }
  scheduleFlush()
}

/** 立即落盘（测试与体面退出用）。 */
export async function flushSizeCache() {
  if (flushTimer !== null) {
    clearTimeout(flushTimer)
    flushTimer = null
  }
  await flushNow()
}

/** 上次真正写盘的时刻。 */
let lastDiskWriteAt = 0
/** 两次写盘的最小间隔：扫描可能每秒一次，没必要每次都写 500KB。 */
const MIN_WRITE_GAP_MS = 10000

/**
 * 扫描结束后调用：脏了且距上次写盘超过 10 秒就写一次。
 *
 * 为什么不能只靠 scheduleFlush 的定时器：宿主进程长期驻留时它没问题，
 * 但命令行 / 测试里进程一退出，unref 的定时器就没了 ——
 * 于是缓存只活在内存里，下次重启仍要全量重读（实测首轮 1370ms）。
 */
export async function maybeFlushSizeCache() {
  if (cacheFile === '' || !dirty) return
  if (lastDiskWriteAt !== 0 && Date.now() - lastDiskWriteAt < MIN_WRITE_GAP_MS) return
  lastDiskWriteAt = Date.now()
  await flushNow()
}

/** 诊断用：命中率与条目数。 */
export function sizeCacheStats() {
  return { entries: store.size, hits, misses, loaded, cacheFile }
}

/** 测试用：清空内存表（不动磁盘）。 */
export function resetSizeCache() {
  store.clear()
  hits = 0
  misses = 0
  loaded = false
  loadPromise = null
  cacheFile = ''
  dirty = false
  if (flushTimer !== null) {
    clearTimeout(flushTimer)
    flushTimer = null
  }
}
