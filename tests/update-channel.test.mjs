/**
 * 自更新通道回归测试（2026-12-28）
 *
 * 老板要的形态（对齐 @kadaliao/dsh-images 的更新条）：
 *   有新版本 → 顶部提示条 + 侧栏入口「更新」标签，
 *   提供「更新 / 稍后 / 跳过此版本」三个选择；点「更新」才走宿主
 *   remote.pluginManager.updateBundle 装包，插件自己只查版本、不下载不安装。
 *
 * 这里测三块：
 *   1) 纯函数：版本选择、可见性（跳过 / 稍后）、展示态推导；
 *   2) 状态机：attach → check（仅 registry 安装才提示）→ update / later / skip；
 *   3) 源码契约：注入的宿主服务、DOM 标记与按钮文案都在。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const CLIENT = fs.readFileSync(path.join(ROOT, 'client.js'), 'utf8')

function makeFakeWindow() {
  const local = new Map()
  const session = new Map()
  const storage = (map) => ({
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)) },
    removeItem: (k) => { map.delete(k) },
  })
  let n = 0
  const win = {
    localStorage: storage(local),
    sessionStorage: storage(session),
    crypto: { randomUUID: () => `req-${++n}` },
  }
  return { win, local, session }
}

function loadUpdateModule() {
  const start = CLIENT.indexOf("const DG_UPDATE_NAME = 'dsh-gallery'")
  const end = CLIENT.indexOf('/** 订阅自更新通道的 React hook', start)
  assert.ok(start > 0, '找不到自更新通道模块起点')
  assert.ok(end > start, '找不到自更新通道模块终点')
  const code = CLIENT.slice(start, end)
  const { win, local, session } = makeFakeWindow()
  const api = new Function('window', `${code}
    return {
      dgUpdateChannel, dgCompareSemver, dgChooseUpdateVersion, dgFormatReleaseDate,
      dgUpdateOfferVisible, dgUpdatePresentation, dgUpdateMarkOf, dgUpdateReadPrefs,
      DG_UPDATE_SETTLE_MS, DG_UPDATE_REUSE_MS,
    }`) (win)
  return { ...api, win, local, session }
}

function makeRemote(over = {}) {
  const calls = { bundles: 0, versions: 0, updates: [] }
  const bundle = { name: 'dsh-gallery', version: '1.7.5', update: 'registry', enabled: true, ...(over.bundle ?? {}) }
  const versions = over.versions ?? [
    { version: '1.8.0', bundle: true, publishedAt: '2026-01-01T00:00:00.000Z' },
    { version: '1.8.1', bundle: true, prerelease: true, publishedAt: '2026-01-01T00:00:00.000Z' },
    { version: '1.7.5', bundle: true, publishedAt: '2025-12-01T00:00:00.000Z' },
  ]
  const remote = {
    pluginManager: {
      listBundles: async () => { calls.bundles += 1; return { ok: true, value: [bundle] } },
      listVersions: async () => { calls.versions += 1; return { ok: true, value: { status: 'listed', installed: bundle.version, registry: 'https://registry.npmmirror.com', versions } } },
      updateBundle: async (name, version, opts) => {
        calls.updates.push({ name, version, opts })
        return over.updateResult ?? { ok: true, value: { result: { application: 'applied' } } }
      },
    },
  }
  return { remote, calls }
}

const tick = () => new Promise((r) => setTimeout(r, 15))

test('U1 dgCompareSemver：三段数字比较，不被字符串顺序骗', () => {
  const m = loadUpdateModule()
  assert.equal(m.dgCompareSemver('1.7.10', '1.7.9'), 1)
  assert.equal(m.dgCompareSemver('1.7.4', '1.7.4'), 0)
  assert.equal(m.dgCompareSemver('1.7.3', '1.7.4'), -1)
  assert.equal(m.dgCompareSemver('2.0.0', '1.99.99'), 1)
  assert.equal(m.dgCompareSemver('1.7.4-rc.1', '1.7.4'), 0)
})

test('U2 dgChooseUpdateVersion：只挑 bundle、稳定、发布够 10 分钟且比当前新的最高版', () => {
  const m = loadUpdateModule()
  const now = Date.parse('2026-12-28T12:00:00.000Z')
  const versions = [
    { version: '1.7.9', bundle: true, publishedAt: '2026-12-20T00:00:00.000Z' },
    { version: '1.8.2', bundle: true, publishedAt: '2026-12-20T00:00:00.000Z' },
    { version: '1.8.3', bundle: true, prerelease: true, publishedAt: '2026-12-20T00:00:00.000Z' },
    { version: '1.8.4', bundle: true, incompatible: 'x', publishedAt: '2026-12-20T00:00:00.000Z' },
    { version: '1.8.5', bundle: true, deprecated: 'y', publishedAt: '2026-12-20T00:00:00.000Z' },
    { version: '1.8.6', bundle: false, publishedAt: '2026-12-20T00:00:00.000Z' },
    { version: '1.8.7', bundle: true, publishedAt: '2026-12-28T11:55:00.000Z' },
  ]
  const chosen = m.dgChooseUpdateVersion(versions, '1.7.5', now)
  assert.equal(chosen?.version, '1.8.2')
  // 刚发布 5 分钟（不到 10 分钟沉淀）不提示
  const fresh = m.dgChooseUpdateVersion(
    [{ version: '1.8.8', bundle: true, publishedAt: '2026-12-28T11:55:00.000Z' }], '1.7.5', now)
  assert.equal(fresh, null)
  // 不比当前新 → 不提示
  assert.equal(m.dgChooseUpdateVersion([{ version: '1.7.5', bundle: true }], '1.7.5', now), null)
})

test('U3 dgUpdateOfferVisible：跳过该版本 / 24h 内稍后不显示，更高版本照常显示', () => {
  const m = loadUpdateModule()
  const now = 1_800_000_000_000
  const offer = { version: '1.8.0', installed: '1.7.5' }
  assert.equal(m.dgUpdateOfferVisible({ skipped: '', snoozedVersion: '', snoozedUntil: 0 }, offer, now), true)
  assert.equal(m.dgUpdateOfferVisible({ skipped: '1.8.0', snoozedVersion: '', snoozedUntil: 0 }, offer, now), false)
  assert.equal(m.dgUpdateOfferVisible({ skipped: '', snoozedVersion: '1.8.0', snoozedUntil: now + 1000 }, offer, now), false)
  assert.equal(m.dgUpdateOfferVisible({ skipped: '', snoozedVersion: '1.8.0', snoozedUntil: now - 1 }, offer, now), true)
  // 更高版本不受「跳过 1.8.0」影响
  assert.equal(m.dgUpdateOfferVisible({ skipped: '1.8.0', snoozedVersion: '', snoozedUntil: 0 }, { version: '1.9.0' }, now), true)
})

test('U4 dgUpdatePresentation：运行中 / 失败 / 完成 / 待重启 / 有新版五种形态', () => {
  const m = loadUpdateModule()
  const now = 1_800_000_000_000
  const prefs = { skipped: '', snoozedVersion: '', snoozedUntil: 0 }
  const offer = { version: '1.8.0', installed: '1.7.5', publishedAt: '2026-12-27T00:00:00.000Z' }
  const got = (state) => m.dgUpdatePresentation(state, prefs, now)
  assert.equal(got({ phase: null, offer }).kind, 'offer')
  assert.equal(got({ phase: { step: 'installing', to: '1.8.0', from: '1.7.5' }, offer: null }).kind, 'running')
  assert.equal(got({ phase: { step: 'failed', to: '1.8.0', from: '1.7.5', reason: 'ENOENT' }, offer: null }).reason, 'ENOENT')
  assert.equal(got({ phase: { step: 'done', to: '1.8.0', from: '1.7.5', restart: false }, offer: null }).kind, 'done')
  assert.equal(got({ phase: { step: 'done', to: '1.8.0', from: '1.7.5', restart: true }, offer: null }).kind, 'restart')
  assert.equal(got({ phase: null, offer: null }), null)
  // 跳过后的 offer 不展示
  assert.equal(m.dgUpdatePresentation({ phase: null, offer }, { ...prefs, skipped: '1.8.0' }, now), null)
})

test('U5 dgUpdateMarkOf：侧栏标签只在 offer / 进行中 / 失败 / 待重启出现', () => {
  const m = loadUpdateModule()
  assert.equal(m.dgUpdateMarkOf({ kind: 'offer' }), 'updateMarkOffer')
  assert.equal(m.dgUpdateMarkOf({ kind: 'running' }), 'updateMarkRunning')
  assert.equal(m.dgUpdateMarkOf({ kind: 'failed' }), 'updateMarkFailed')
  assert.equal(m.dgUpdateMarkOf({ kind: 'restart' }), 'updateMarkRestart')
  assert.equal(m.dgUpdateMarkOf({ kind: 'done' }), null)
  assert.equal(m.dgUpdateMarkOf(null), null)
})

test('U6 dgFormatReleaseDate：ISO 转 YYYY-MM-DD，非法值返回空', () => {
  const m = loadUpdateModule()
  assert.equal(m.dgFormatReleaseDate('2026-12-25T04:00:00.000Z'), '2026-12-25')
  assert.equal(m.dgFormatReleaseDate(''), '')
  assert.equal(m.dgFormatReleaseDate('not-a-date'), '')
})

test('U7 attach 自动检查：只要自己是 registry 安装且有新版就给出 offer', async () => {
  const m = loadUpdateModule()
  const { remote, calls } = makeRemote()
  m.dgUpdateChannel.attach(remote)
  await tick()
  const snap = m.dgUpdateChannel.snapshot()
  assert.equal(snap.installed, '1.7.5')
  assert.equal(snap.offer?.version, '1.8.0', '应提示稳定版 1.8.0，跳过预发布 1.8.1')
  assert.equal(calls.bundles, 1)
  assert.equal(calls.versions, 1)
  assert.equal(calls.updates.length, 0, '只查版本，绝不能在检查阶段装包')
  assert.equal(m.dgUpdatePresentation(snap, m.dgUpdateReadPrefs(), Date.now()).kind, 'offer')
})

test('U8 非 registry 安装（folder/link）不提示更新，免得冲掉本地开发副本', async () => {
  const m = loadUpdateModule()
  const { remote, calls } = makeRemote({ bundle: { update: 'file' } })
  m.dgUpdateChannel.attach(remote)
  await tick()
  const snap = m.dgUpdateChannel.snapshot()
  assert.equal(snap.offer, null)
  assert.equal(calls.versions, 0, '非 registry 安装不该去查版本列表')
})

test('U9 稍后 / 跳过此版本：偏好写进 localStorage，展示态随之消失', async () => {
  const a = loadUpdateModule()
  const ra = makeRemote()
  a.dgUpdateChannel.attach(ra.remote)
  await tick()
  assert.equal(a.dgUpdatePresentation(a.dgUpdateChannel.snapshot(), a.dgUpdateReadPrefs(), Date.now()).kind, 'offer')
  a.dgUpdateChannel.later()
  assert.equal(a.dgUpdatePresentation(a.dgUpdateChannel.snapshot(), a.dgUpdateReadPrefs(), Date.now()), null, '点了稍后，提示应消失')
  const prefs = a.dgUpdateReadPrefs()
  assert.equal(prefs.snoozedVersion, '1.8.0')
  assert.ok(prefs.snoozedUntil > Date.now(), '稍后应设置未来时间')

  const b = loadUpdateModule()
  const rb = makeRemote()
  b.dgUpdateChannel.attach(rb.remote)
  await tick()
  b.dgUpdateChannel.skip()
  assert.equal(b.dgUpdateReadPrefs().skipped, '1.8.0', '跳过此版本应落到本地记忆')
  assert.equal(b.dgUpdatePresentation(b.dgUpdateChannel.snapshot(), b.dgUpdateReadPrefs(), Date.now()), null, '跳过后提示应消失')
})

test('U10 点「更新」：调宿主 updateBundle，参数带版本与 registry，成功后 done 且 offer 清空', async () => {
  const m = loadUpdateModule()
  const { remote, calls } = makeRemote()
  m.dgUpdateChannel.attach(remote)
  await tick()
  const ok = await m.dgUpdateChannel.update()
  assert.equal(ok, true)
  assert.equal(calls.updates.length, 1)
  assert.equal(calls.updates[0].name, 'dsh-gallery')
  assert.equal(calls.updates[0].version, '1.8.0')
  assert.ok(calls.updates[0].opts?.requestId, '应带 requestId')
  assert.equal(calls.updates[0].opts?.registry, 'https://registry.npmmirror.com')
  const snap = m.dgUpdateChannel.snapshot()
  assert.equal(snap.phase?.step, 'done')
  assert.equal(snap.phase?.to, '1.8.0')
  assert.equal(snap.offer, null)
  assert.equal(snap.installed, '1.8.0')
  assert.equal(m.dgUpdatePresentation(snap, m.dgUpdateReadPrefs(), Date.now()).kind, 'done')
})

test('U11 更新失败：phase 记为 failed 并保留原因，横幅可显示', async () => {
  const m = loadUpdateModule()
  const { remote } = makeRemote({
    updateResult: { ok: true, value: { result: { application: 'failed', error: { code: 'ERR_STORE', diagnostic: 'tarball timeout' } } } },
  })
  m.dgUpdateChannel.attach(remote)
  await tick()
  const ok = await m.dgUpdateChannel.update()
  assert.equal(ok, false)
  const snap = m.dgUpdateChannel.snapshot()
  assert.equal(snap.phase?.step, 'failed')
  assert.equal(snap.phase?.reason, 'tarball timeout')
  const pres = m.dgUpdatePresentation(snap, m.dgUpdateReadPrefs(), Date.now())
  assert.equal(pres.kind, 'failed')
  assert.equal(pres.reason, 'tarball timeout')
})

test('U12 源码契约：注入宿主服务、横幅三按钮与侧栏标签齐全，插件自身不下载/不安装', () => {
  assert.ok(CLIENT.includes("ctx.inject(['remote', 'remote.pluginManager']"), '未接入宿主 pluginManager 服务')
  assert.ok(CLIENT.includes("callPluginManager('listBundles')"), '未查已装 bundle')
  assert.ok(CLIENT.includes("callPluginManager('listVersions', DG_UPDATE_NAME, {})"), '未查可装版本')
  assert.ok(CLIENT.includes("callPluginManager('updateBundle', DG_UPDATE_NAME, offer.version"), '未调宿主更新')
  assert.ok(CLIENT.includes("self.update !== 'registry'"), '缺 registry 安装门控')
  assert.ok(CLIENT.includes("'data-gallery-update-banner': updPres.kind"), '缺顶部提示条')
  assert.ok(CLIENT.includes("'data-gallery-update-action': 'update'"), '缺「更新」按钮')
  assert.ok(CLIENT.includes("'data-gallery-update-action': 'later'"), '缺「稍后」按钮')
  assert.ok(CLIENT.includes("'data-gallery-update-action': 'skip'"), '缺「跳过此版本」按钮')
  assert.ok(CLIENT.includes("'data-gallery-update-pill': updPres.kind"), '缺侧栏「更新」标签')
  assert.ok(CLIENT.includes("updateAction: '更新'") && CLIENT.includes("updateLater: '稍后'") && CLIENT.includes("updateSkip: '跳过此版本'"),
    '中文按钮文案缺失')
  // 插件自身不下载、不安装：自更新通道里不出现 fetch / spawn / exec
  const start = CLIENT.indexOf("const DG_UPDATE_NAME = 'dsh-gallery'")
  const end = CLIENT.indexOf('/** 订阅自更新通道的 React hook', start)
  const block = CLIENT.slice(start, end)
  assert.ok(!/\bfetch\s*\(/.test(block), '自更新通道不得自己发 fetch，联网走宿主插件管理器')
  assert.ok(!/spawn|exec\(|download/i.test(block), '自更新通道不得自行下载 / 安装')
})
