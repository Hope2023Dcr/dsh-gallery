/**
 * 2026-12-01：「对话交付」只读路由的白名单测试。
 *
 * 交付文件在产出根之外，媒体路由必须按绝对路径读盘；
 * 只放行本次扫描登记过的路径，且遵守体积上限 —— 绝不能变成任意本地文件读取通道。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { rememberDeliveryPaths, resolveDeliveryAbsolute } from '../host/media.js'

function fixture() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-wl-'))
  const a = path.join(base, 'a.png')
  const b = path.join(base, 'b.png')
  fs.writeFileSync(a, Buffer.alloc(4096, 3))
  fs.writeFileSync(b, Buffer.alloc(4096, 4))
  return { base, a, b }
}

test('R1 未登记的路径一律 404', async () => {
  const fx = fixture()
  assert.equal(await resolveDeliveryAbsolute(fx.a, 1024 * 1024), null)
})

test('R2 登记后可读，返回真实 stat', async () => {
  const fx = fixture()
  rememberDeliveryPaths([fx.a])
  const found = await resolveDeliveryAbsolute(fx.a, 1024 * 1024)
  assert.ok(found !== null)
  assert.equal(found.absolute, fx.a)
  assert.equal(found.stat.size, 4096)
})

test('R3 同目录下没登记的另一张图仍 404', async () => {
  const fx = fixture()
  rememberDeliveryPaths([fx.a])
  assert.equal(await resolveDeliveryAbsolute(fx.b, 1024 * 1024), null)
})

test('R4 体积上限照旧生效', async () => {
  const fx = fixture()
  rememberDeliveryPaths([fx.a])
  assert.equal(await resolveDeliveryAbsolute(fx.a, 1000), null)
})

test('R5 登记了但文件已删除仍 404', async () => {
  const fx = fixture()
  rememberDeliveryPaths([fx.b])
  fs.unlinkSync(fx.b)
  assert.equal(await resolveDeliveryAbsolute(fx.b, 1024 * 1024), null)
})
