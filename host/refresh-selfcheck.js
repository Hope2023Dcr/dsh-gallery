/**
 * 刷新链路自检（P0 · 2026-12-21）
 *
 * 背景：91 条需求里「扫到了但不刷新」复现 6 次，每次根因都不同 ——
 *   1. 无归属变动键被收起组吞掉（前端 __unknown__ 兜底）
 *   2. 乱码路径导致 relPath 对不上
 *   3. present 交付不产生磁盘事件（根外统一指纹补信号）
 *   4. 对话工作目录（虚拟根）无人监听（syncExtraRoots + 统一指纹）
 *   5. SVG/STL/OBJ/DAE 漏进变动信号白名单（12-16 修）
 *   6. Temp 引用资料（read_image）无信号（根外统一指纹补信号）
 *   7. 批量下载目录卡新增无信号（根外统一指纹补信号，P0 第二项）
 *
 * 它们的共同本质：**改了一处、忘了另一处**。靠人记住「加格式要改两处」防不住。
 * 本模块把三张表（扫描器白名单 / 变动信号白名单 / 列表缓存键）的一致性
 * 做成开机自检 + 面板诊断条，一旦脱节直接告警。
 *
 * 纪律：
 *   · 只读、零副作用；不修改任何业务数据
 *   · 开销极小：只在启动时和面板首次读取时跑，不在每次 list 里跑
 *   · 失败要能降级：任何一项读不到源码，标成 warn 而不是让面板崩掉
 */

import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

import {
  DEFAULTS,
  IMAGE_EXTS,
  VIDEO_EXTS,
  AUDIO_EXTS,
  VIEW_IMAGE_EXTS,
} from './constants.js'
import { ASSET_EXTS } from './changes.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const APP_ROOT = path.dirname(HERE)

/** 安全地读一份源码：host/*.js 在 HOST 侧，client.js 在插件根。读不到返回空串。 */
function readSource(name) {
  const candidates = name === 'client.js'
    ? [path.join(APP_ROOT, name), path.join(HERE, name)]
    : [path.join(HERE, name), path.join(APP_ROOT, name)]
  for (const p of candidates) {
    try { return readFileSync(p, 'utf8') } catch { /* 试下一个 */ }
  }
  return ''
}

/**
 * 读取整个 http 模块（入口 http.js + host/http/ 子模块）合并源码。
 * 2027-01-01 按 op 域拆分后，cacheKey / changes 分支落在子模块里；
 * 合并读取后自检仍能跨文件核对，口径与拆分前一致。
 */
function readHttpSource() {
  const parts = [readSource('http.js')]
  try {
    const dir = path.join(HERE, 'http')
    for (const f of readdirSync(dir).filter((n) => n.endsWith('.js')).sort()) {
      parts.push(readFileSync(path.join(dir, f), 'utf8'))
    }
  } catch { /* 未拆分时没有 http/ 子目录，退回只读入口 */ }
  return parts.join('\n')
}

/** 扫描器实际收录的扩展名 = 图片 + 音视频 + 文件 + 看过的图。 */
function scannerExts() {
  const exts = new Set()
  for (const group of [
    IMAGE_EXTS, VIDEO_EXTS, AUDIO_EXTS,
    VIEW_IMAGE_EXTS,
    DEFAULTS.extensions, DEFAULTS.mediaExtensions, DEFAULTS.fileExtensions,
  ]) {
    if (!group) continue
    for (const e of (group instanceof Set ? [...group] : (Array.isArray(group) ? group : []))) {
      if (typeof e === 'string' && e.startsWith('.')) exts.add(e.toLowerCase())
    }
  }
  return exts
}

/**
 * 取 http.js 里 `const cacheKey = JSON.stringify([...])` 的构造体。
 * 用文本断言而不是运行时调用：脱节是源码层面的，只有交叉比对能抓住。
 */
function cacheKeyBlock(src) {
  const m = src.match(/const cacheKey\s*=\s*JSON\.stringify\(\[([\s\S]*?)\]\)/)
  return m ? m[1] : ''
}

/** 取 `if (op === 'changes')` 到 `if (op === 'changesAck')` 之间的变动分支。 */
function changesBlock(src) {
  const a = src.indexOf("if (op === 'changes')")
  if (a < 0) return ''
  const b = src.indexOf("if (op === 'changesAck')", a)
  return b < 0 ? src.slice(a) : src.slice(a, b)
}

/**
 * 跑一遍自检。
 * @returns {{ok:boolean, at:number, checks:Array, problems:Array, summary:Object}}
 */
export function runRefreshSelfCheck() {
  const checks = []
  const add = (id, label, ok, detail, severity = 'error') => {
    checks.push({ id, label, ok: Boolean(ok), detail: String(detail ?? ''), severity })
  }

  // ── 表 1 ↔ 表 2：扫描器白名单 ⊆ 变动信号白名单 ──────────────────
  // 这是 12-16 那次实打实的 bug：扫描器收 SVG/STL/OBJ/DAE，watcher 却没有，
  // 表现就是「新生成的这几类不自动出现，手动刷新才有」。
  const scan = scannerExts()
  const missingExts = [...scan].filter((e) => !ASSET_EXTS.has(e)).sort()
  add(
    'ext-whitelist',
    '扫描器与变动信号的扩展名白名单一致',
    missingExts.length === 0,
    missingExts.length === 0
      ? `扫描器 ${scan.size} 类格式全部在变动信号白名单内`
      : `这些格式会被收录但不会自动刷新：${missingExts.join(' ')}（改动 host/constants.js 时须同步 host/changes.js 的 ASSET_EXTS）`,
  )

  // ── 表 3：列表缓存键四要素 ──────────────────────────────────────
  // 四个指纹缺一个，就会出现「信号到了但 4 秒内命中旧快照」。
  const httpSrc = readHttpSource()
  const cacheBlock = cacheKeyBlock(httpSrc)
  const cacheFingerprints = [
    ['outsideFingerprint', '根外收录统一指纹'],
    ['changeBucket', '目录变动指纹'],
    ['derived', '派生登记指纹'],
  ]
  if (httpSrc === '') {
    add('cache-fingerprint', '列表缓存键指纹完备', false, '读不到 host/http.js，无法核对缓存键', 'warn')
  } else {
    const miss = cacheFingerprints.filter(([token]) => !cacheBlock.includes(token)).map(([, label]) => label)
    add(
      'cache-fingerprint',
      '列表缓存键指纹完备',
      cacheBlock !== '' && miss.length === 0,
      cacheBlock === ''
        ? '未在 host/http.js 中找到 cacheKey 构造，无法核对'
        : (miss.length === 0
            ? '根外统一 / 目录变动 / 派生登记三类指纹齐全'
            : `缓存键缺少：${miss.join('、')}（新产出可能在 4 秒内命中旧快照）`),
    )
  }

  // ── 变动信号补充：四类根外源走统一指纹、一路 bump ───────────────
  // 这些源不落在产出根、fs.watch 看不到，只能靠轮询统一指纹补信号。
  // 旧实现 present/reference 各一路，加一类源就要改三处、已经漏过两次。
  const chBlock = changesBlock(httpSrc)
  const signalTokens = [
    ['outsideFingerprint', '根外统一指纹'],
    ["'@@delivery@@outside'", '统一变动信号'],
  ]
  // 统一指纹必须同时收齐四类根外源，少收一类就退化成旧的「有源无信号」。
  const fpBodyMatch = httpSrc.match(/export function outsideFingerprintOf\(scope\) \{([\s\S]*?)\n\}/)
  const fpBody = fpBodyMatch ? fpBodyMatch[1] : ''
  const outsideSources = [
    ['presentedDeliveries', 'present 交付'],
    ['referencedDeliveries', 'Temp 引用资料'],
    ['outsideDirsAbs', '虚拟根工作目录'],
    ['batchFolders', '批量下载目录卡'],
  ]
  const missedSources = outsideSources.filter(([token]) => !fpBody.includes(token)).map(([, label]) => label)
  if (httpSrc === '') {
    add('delivery-signal', '根外产出的变动补信号', false, '读不到 host/http.js，无法核对补信号', 'warn')
  } else {
    const miss = signalTokens.filter(([token]) => !chBlock.includes(token)).map(([, label]) => label)
    const ok = chBlock !== '' && miss.length === 0 && fpBody !== '' && missedSources.length === 0
    add(
      'delivery-signal',
      '根外产出的变动补信号',
      ok,
      chBlock === ''
        ? '未找到 changes 变动分支，无法核对补信号'
        : (!ok
            ? ([
                ...miss.map((m) => `变动分支缺少：${m}`),
                ...(fpBody === '' ? ['读不到 outsideFingerprintOf 函数体'] : []),
                ...missedSources.map((s) => `统一指纹漏收：${s}`),
              ].join('；') + '（这类产出生成后不会自动刷新）')
            : '四类根外源（present / 引用 / 虚拟根 / 目录卡）走同一指纹补发变动信号'),
    )
  }

  // ── 前端兜底：无归属变动不能被收起组吞掉 ───────────────────────
  // 1.6.5 曾把无归属变动映射成 '__history__'，脚本生成的配音 mp3 永远不出现。
  const clientSrc = readSource('client.js')
  if (clientSrc === '') {
    add('unknown-change-fallback', '无归属变动的整表刷新兜底', false, '读不到 client.js，无法核对兜底', 'warn')
  } else {
    const hasUnknown = clientSrc.includes("'__unknown__'")
    const hasFullRefresh = /canPartial\s*\)\s*\{\s*void refresh\(\)/.test(clientSrc)
      || clientSrc.includes('if (!canPartial) { void refresh(); return }')
    add(
      'unknown-change-fallback',
      '无归属变动的整表刷新兜底',
      hasUnknown && hasFullRefresh,
      hasUnknown && hasFullRefresh
        ? '无归属变动会退化成整表刷新，不会被收起组吞掉'
        : '前端缺少无归属变动兜底（__unknown__ / canPartial 整表回退），脚本产出可能不自动出现',
    )
  }

  const problems = checks.filter((c) => !c.ok).map((c) => `${c.label}：${c.detail}`)
  const hardFailures = checks.filter((c) => !c.ok && c.severity === 'error').length
  return {
    ok: hardFailures === 0,
    at: Date.now(),
    checks,
    problems,
    summary: {
      total: checks.length,
      passed: checks.filter((c) => c.ok).length,
      failed: checks.filter((c) => !c.ok).length,
      hardFailures,
    },
  }
}

export default runRefreshSelfCheck
