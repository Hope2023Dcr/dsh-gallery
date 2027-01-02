/**
 * 2027-01-02（1.7.8）：设置面板显示当前版本号 + 侧栏更新胶囊对比度。
 *
 * 版本号由 host 的 readSettingsPayload 读自身 package.json 提供，
 * client 在设置面板头部渲染成 vX.Y.Z 小徽标（老 host 不返回 version 字段时不渲染）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { readPluginVersion, readSettingsPayload } from '../host/settings.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.join(here, '..')
const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'))
const client = readFileSync(path.join(root, 'client.js'), 'utf8')

test('设置 payload 带当前版本号，与 package.json 一致', async () => {
  const payload = await readSettingsPayload({})
  assert.equal(payload.version, pkg.version)
  assert.equal(readPluginVersion(), pkg.version)
})

test('设置面板头部渲染版本号，并备齐中英文案与样式', () => {
  assert.match(client, /'data-gallery-settings-version': info\.version/)
  assert.match(client, /settingsVersion: '当前版本'/)
  assert.match(client, /settingsVersion: 'Current version'/)
  assert.match(client, /\.dg-settingsVersion \{/)
})

test('侧栏更新胶囊在深色按钮上用浅色硬编码文字（不再跟随宿主品牌色）', () => {
  assert.match(client, /\.dg-openMark \{[^}]*color: #c3d4ff/)
  assert.doesNotMatch(client, /\.dg-openMark \{[^}]*color: var\(--dsw-alias-brand-primary/)
  assert.match(client, /\.dg-openMark\[data-gallery-update-pill="failed"\] \{[^}]*color: #ffc1c1/)
})
