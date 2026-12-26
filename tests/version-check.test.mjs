// 版本提醒（方案 A：只提示不更新，2026-12-26）的回归测试
//
// 老板要的是「有新版让用户知道、去让 DSH 推」，不是自动装：
//   · Host 只查 npmmirror latest，超时/离线静默、6h 缓存，绝不下载安装
//   · 前端右上角常驻版本按钮，点开看当前 vs 线上，有新版提示 + 更新说明链接
import test from 'node:test'
import assert from 'node:assert/strict'
import { promises as fsp } from 'node:fs'

import { compareVersions, createVersionChecker, RELEASE_URL, VERSION_CHECK_URL } from '../host/version.js'

const pkgUrl = new URL('../package.json', import.meta.url)
const localVersion = JSON.parse(await fsp.readFile(pkgUrl, 'utf8')).version

test('V1 compareVersions：三段数字比较，不被字符串顺序骗', () => {
  assert.equal(compareVersions('1.7.10', '1.7.9'), 1)
  assert.equal(compareVersions('1.7.4', '1.7.4'), 0)
  assert.equal(compareVersions('1.7.3', '1.7.4'), -1)
  assert.equal(compareVersions('2.0.0', '1.99.99'), 1)
  assert.equal(compareVersions('1.7.4-rc.1', '1.7.4'), 0)
})

test('V2 查到新版时 hasUpdate=true，且带当前版本与更新说明链接', async () => {
  let hits = 0
  const checker = createVersionChecker({
    pkgUrl,
    fetchImpl: async () => {
      hits += 1
      return { ok: true, json: async () => ({ version: '9.9.9' }) }
    },
  })
  const r = await checker(false)
  assert.equal(r.ok, true)
  assert.equal(r.current, localVersion)
  assert.equal(r.latest, '9.9.9')
  assert.equal(r.hasUpdate, true)
  assert.equal(r.releaseUrl, RELEASE_URL)
  assert.equal(hits, 1)
})

test('V3 线上与本地一致时 hasUpdate=false', async () => {
  const checker = createVersionChecker({
    pkgUrl,
    fetchImpl: async () => ({ ok: true, json: async () => ({ version: localVersion }) }),
  })
  const r = await checker(false)
  assert.equal(r.hasUpdate, false)
  assert.equal(r.latest, localVersion)
})

test('V4 超时 / 离线静默：latest=null、hasUpdate=false，不抛错', async () => {
  const checker = createVersionChecker({
    pkgUrl,
    fetchImpl: async () => { throw new Error('network down') },
  })
  const r = await checker(false)
  assert.equal(r.ok, true)
  assert.equal(r.latest, null)
  assert.equal(r.hasUpdate, false)

  const checker2 = createVersionChecker({
    pkgUrl,
    fetchImpl: async () => ({ ok: false }),
  })
  const r2 = await checker2(false)
  assert.equal(r2.latest, null)
  assert.equal(r2.hasUpdate, false)
})

test('V5 6 小时缓存命中不再联网，force=true 才强制重查', async () => {
  let hits = 0
  let clock = 1_700_000_000_000
  const checker = createVersionChecker({
    pkgUrl,
    now: () => clock,
    fetchImpl: async () => {
      hits += 1
      return { ok: true, json: async () => ({ version: '1.7.4' }) }
    },
  })
  await checker(false)
  clock += 60 * 60 * 1000
  const cached = await checker(false)
  assert.equal(cached.cached, true)
  assert.equal(hits, 1, '缓存期内重复点按钮又联网了')
  clock += 7 * 60 * 60 * 1000
  await checker(false)
  assert.equal(hits, 2, '超过 TTL 未重查')
  await checker(true)
  assert.equal(hits, 3, 'force=true 未强制重查')
})

test('V6 契约：Host 只查国内镜像、只回版本不安装；前端有常驻入口与弹窗', async () => {
  assert.match(VERSION_CHECK_URL, /registry\.npmmirror\.com/, '应走国内镜像')
  const versionJs = await fsp.readFile(new URL('../host/version.js', import.meta.url), 'utf8')
  assert.match(versionJs, /AbortSignal\.timeout\(/, '缺超时保护')
  assert.doesNotMatch(versionJs, /spawn|exec|install|download/, '版本检查绝不能触发安装或下载')

  const httpSrc = await fsp.readFile(new URL('../host/http.js', import.meta.url), 'utf8')
  assert.match(httpSrc, /if \(op === 'versionCheck'\)/, 'Host 缺 versionCheck op')
  assert.match(httpSrc, /checkPluginVersion\(body\?\.force === true\)/, 'Host 未调用版本检查器')

  const clientSrc = await fsp.readFile(new URL('../client.js', import.meta.url), 'utf8')
  assert.match(clientSrc, /'data-gallery-version': true/, '标题栏没有常驻版本按钮')
  assert.match(clientSrc, /callHost\('versionCheck'/, '前端没调 versionCheck')
  assert.match(clientSrc, /'data-gallery-version-panel': true/, '缺版本信息弹窗')
  assert.match(clientSrc, /'data-gallery-version-update': true/, '有新版时缺醒目提示')
  assert.match(clientSrc, /'data-gallery-version-link': true/, '缺更新说明链接')
  assert.match(clientSrc, /if \(event\.key === 'Escape'\) setVersionOpen\(false\)/, '版本弹窗不支持 Esc 关闭')
  assert.match(clientSrc, /versionHasUpdate:/, '版本文案字典缺字段')
})
