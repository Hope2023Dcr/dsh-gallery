/**
 * 媒体支撑：路径解析、HTTP Range、流式下发、MIME。
 *
 * S1 拆分自 index.js（行为零变化）。
 */

import { promises as fsp, readFileSync, statSync, createReadStream } from 'node:fs'
import path from 'node:path'
import { isInside } from './fsutil.js'

export async function resolveReadable(roots, relPath, opts, byteCap) {
  const list = Array.isArray(roots) ? roots : [roots]
  if (typeof relPath !== 'string' || relPath === '') return null
  const cap = typeof byteCap === 'number' && byteCap > 0 ? byteCap : opts.maxImageBytes
  const normalized = relPath.replace(/\\/g, '/')
  if (normalized.split('/').some((segment) => segment === '..' || segment === '')) return null
  for (const root of list) {
    const absolute = path.resolve(root, ...normalized.split('/'))
    if (!isInside(root, absolute)) continue
    try {
      const stat = await fsp.stat(absolute)
      if (!stat.isFile() || stat.size <= 0 || stat.size > cap) continue
      return { absolute, stat, root }
    } catch {
      // 换下一个 root
    }
  }
  return null
}

/**
 * 解析 `Range: bytes=...` 头。
 * 支持：常规 (0-99)、开放 (100-)、后缀 (-50)、不可满足 (416)。
 * 多区间取第一个（HTTP 规范允许）。
 */

export function parseMediaRange(raw, size) {
  if (raw === undefined) return null
  const m = /^bytes=(.+)$/i.exec(String(raw).trim())
  if (!m) return null
  const spec = m[1].split(',')[0].trim()
  if (spec === '') return null
  if (spec.startsWith('-')) {
    const suffix = Number(spec.slice(1))
    if (!Number.isFinite(suffix) || suffix <= 0) return null
    if (suffix >= size) return { start: 0, end: size - 1 }
    return { start: size - suffix, end: size - 1 }
  }
  const dash = spec.indexOf('-')
  if (dash === -1) return null
  const startText = spec.slice(0, dash)
  const endText = spec.slice(dash + 1)
  const start = startText === '' ? 0 : Number(startText)
  const end = endText === '' ? size - 1 : Number(endText)
  if (!Number.isInteger(start) || start < 0 || !Number.isInteger(end)) return null
  if (start >= size) return { unsatisfiable: true }
  return { start, end: Math.min(end, size - 1) }
}

/**
 * 用 Node 原生 res 输出一个媒体文件，支持 HTTP Range。
 * 这是 206 能工作的关键：req/res 直写，不经过 DSH 的 fetch 网关。
 */

export function serveMedia(req, res, filePath, size, type) {
  const headers = {
    'content-type': type,
    'accept-ranges': 'bytes',
    'cache-control': 'no-cache',
    'x-content-type-options': 'nosniff',
  }
  const range = parseMediaRange(req.headers.range, size)

  if (range !== null && range.unsatisfiable === true) {
    res.writeHead(416, { ...headers, 'content-range': `bytes */${size}` })
    res.end()
    return
  }

  if (range !== null) {
    const { start, end } = range
    res.writeHead(206, {
      ...headers,
      'content-range': `bytes ${start}-${end}/${size}`,
      'content-length': String(end - start + 1),
    })
    if (req.method === 'HEAD') { res.end(); return }
    const stream = createReadStream(filePath, { start, end })
    stream.on('error', () => res.destroy())
    stream.pipe(res)
    return
  }

  res.writeHead(200, { ...headers, 'content-length': String(size) })
  if (req.method === 'HEAD') { res.end(); return }
  const stream = createReadStream(filePath)
  stream.on('error', () => res.destroy())
  stream.pipe(res)
}

export function contentTypeFor(ext) {
  // 2026-12-03：PDF 交给 Chromium 自带阅读器渲染（前端浮层用 iframe 接 blob）。
  // 没有这一行会落到 octet-stream，<iframe> 会变成下载提示而不是预览。
  if (ext === '.pdf') return 'application/pdf'
  if (ext === '.png') return 'image/png'
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg'
  if (ext === '.webp') return 'image/webp'
  if (ext === '.gif') return 'image/gif'
  if (ext === '.bmp') return 'image/bmp'
  if (ext === '.svg') return 'image/svg+xml'
  // 音视频（v0.10.1）：让浏览器 <video>/<audio> 能直接解码
  if (ext === '.mp4' || ext === '.m4v') return 'video/mp4'
  if (ext === '.webm') return 'video/webm'
  if (ext === '.ogv') return 'video/ogg'
  if (ext === '.mov') return 'video/quicktime'
  if (ext === '.mkv') return 'video/x-matroska'
  if (ext === '.mp3') return 'audio/mpeg'
  if (ext === '.wav') return 'audio/wav'
  if (ext === '.m4a' || ext === '.aac') return 'audio/mp4'
  if (ext === '.flac') return 'audio/flac'
  if (ext === '.ogg' || ext === '.oga') return 'audio/ogg'
  if (ext === '.opus') return 'audio/opus'
  return 'application/octet-stream'
}

/** 统一 JSON 响应。 */

/**
 * v1.6.8：对话交付路径的临时读白名单。
 *
 * 只由 scanGallery 在扫描「当前对话」时登记：present 到产出根外的媒体文件。
 * 媒体路由 / raw 操作要按绝对路径读盘时先在这里核对，避免把任意本地路径
 * 变成可通过插件 HTTP 接口读取的通道。30 分钟自动过期，重启进程即清空。
 */
const deliveryAllowMap = new Map()
const DELIVERY_ALLOW_TTL_MS = 30 * 60 * 1000

export function rememberDeliveryPaths(paths) {
  const now = Date.now()
  if (Array.isArray(paths)) {
    for (const raw of paths) {
      if (typeof raw !== 'string' || raw === '') continue
      try { deliveryAllowMap.set(path.resolve(raw).toLowerCase(), now + DELIVERY_ALLOW_TTL_MS) } catch { /* 非法路径忽略 */ }
    }
  }
  for (const [key, exp] of deliveryAllowMap) {
    if (exp <= now) deliveryAllowMap.delete(key)
  }
}

/**
 * 批量图库目录白名单（2026-12-09）。
 *
 * 「用资源管理器打开目录」是一个能被任意路径触发的动作 —— 不设白名单，
 * 前端就能让宿主打开 C:\Windows 或任何位置。这里沿用交付白名单同一套思路：
 * 只有**本次扫描真正下发过**的目录才允许打开，30 分钟过期。
 */
const batchFolderAllowMap = new Map()

export function rememberBatchFolders(paths) {
  const now = Date.now()
  if (Array.isArray(paths)) {
    for (const raw of paths) {
      if (typeof raw !== 'string' || raw === '') continue
      try { batchFolderAllowMap.set(path.resolve(raw).toLowerCase(), now + DELIVERY_ALLOW_TTL_MS) } catch { /* 非法路径忽略 */ }
    }
  }
  for (const [key, exp] of batchFolderAllowMap) {
    if (exp <= now) batchFolderAllowMap.delete(key)
  }
}

export function isBatchFolderAllowed(rawAbs) {
  if (typeof rawAbs !== 'string' || rawAbs === '') return false
  let absolute
  try { absolute = path.resolve(rawAbs) } catch { return false }
  return batchFolderAllowMap.has(absolute.toLowerCase())
}

export async function resolveDeliveryAbsolute(rawAbs, byteCap) {  if (typeof rawAbs !== 'string' || rawAbs === '') return null
  let absolute
  try { absolute = path.resolve(rawAbs) } catch { return null }
  if (deliveryAllowMap.has(absolute.toLowerCase()) !== true) return null
  const cap = typeof byteCap === 'number' && byteCap > 0 ? byteCap : 200 * 1024 * 1024
  try {
    const stat = await fsp.stat(absolute)
    if (!stat.isFile() || stat.size <= 0 || stat.size > cap) return null
    return { absolute, stat }
  } catch {
    return null
  }
}
