/**
 * 版本检查（方案 A：只提示不更新）。
 *
 * 只查 npmmirror 的 latest 版本号，不下载、不安装、不自动发送；
 * 超时/离线一律静默返回 latest:null，绝不打扰面板。
 * 6 小时内重复点版本按钮直接复用缓存，不再联网。
 */
import { promises as fsp } from 'node:fs'

export const VERSION_CHECK_URL = 'https://registry.npmmirror.com/dsh-gallery/latest'
export const VERSION_CHECK_TTL_MS = 6 * 60 * 60 * 1000
export const RELEASE_URL = 'https://github.com/Hope2023Dcr/dsh-gallery/releases'

/** 语义化版本三段数字比较：a > b 返回 1，a < b 返回 -1，相等返回 0（忽略 pre-release 后缀）。 */
export function compareVersions(a, b) {
  const pa = String(a ?? '').split('-')[0].split('.').map((n) => Number.parseInt(n, 10) || 0)
  const pb = String(b ?? '').split('-')[0].split('.').map((n) => Number.parseInt(n, 10) || 0)
  const len = Math.max(3, pa.length, pb.length)
  for (let i = 0; i < len; i += 1) {
    const x = pa[i] || 0
    const y = pb[i] || 0
    if (x > y) return 1
    if (x < y) return -1
  }
  return 0
}

/** 构造一个带缓存的版本检查器；依赖均可注入，便于离线单测。 */
export function createVersionChecker({
  pkgUrl = new URL('../package.json', import.meta.url),
  registryUrl = VERSION_CHECK_URL,
  ttlMs = VERSION_CHECK_TTL_MS,
  timeoutMs = 5000,
  readFile = fsp.readFile,
  fetchImpl = globalThis.fetch,
  now = Date.now,
} = {}) {
  let cache = null
  return async function checkPluginVersion(force = false) {
    let current = ''
    try {
      const raw = await readFile(pkgUrl, 'utf8')
      current = String(JSON.parse(raw)?.version ?? '')
    } catch { /* 读不到本地版本就留空，不影响查线上 */ }

    const t = now()
    if (!force && cache !== null && t - cache.at < ttlMs && cache.current === current) {
      return { ...cache.data, cached: true }
    }

    let latest = null
    try {
      const res = await fetchImpl(registryUrl, {
        signal: AbortSignal.timeout(timeoutMs),
        headers: { accept: 'application/json' },
      })
      if (res?.ok) {
        const j = await res.json()
        const v = String(j?.version ?? '').trim()
        if (/^\d+\.\d+\.\d+/.test(v)) latest = v
      }
    } catch { /* 离线 / 超时静默：只回 latest:null，不报错、不弹窗 */ }

    const data = {
      ok: true,
      current,
      latest,
      hasUpdate: Boolean(latest && current && compareVersions(latest, current) > 0),
      checkedAt: t,
      releaseUrl: RELEASE_URL,
      cached: false,
    }
    cache = { at: t, current, data }
    return data
  }
}
