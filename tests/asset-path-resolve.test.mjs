/**
 * v1.8.0 · 路径解析与 explorer 定位的行为契约。
 *
 * 老板实测：「ppt 打开文件所在位置，路径不对，指向了此电脑-文档」。
 * 两个独立故障叠在一起，这里各锁一条：
 *   ① 前端传的是 relPath，虚拟根 / 同名文件会拼错 → 统一用 absPath；
 *   ② Node 的 spawn 把含空格的参数**整体**加引号 → explorer 解析失败退回「文档」。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { resolveAssetPath } from '../host/http.js'

function makeRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dg-root-'))
  fs.mkdirSync(path.join(root, 'sub dir'), { recursive: true })
  fs.writeFileSync(path.join(root, 'a.txt'), 'hello')
  fs.writeFileSync(path.join(root, 'sub dir', '配色 方案.pptx'), 'pptx')
  return root
}

const BIG = Number.MAX_SAFE_INTEGER

test('A1 相对根路径照旧命中', async () => {
  const root = makeRoot()
  const found = await resolveAssetPath('a.txt', { roots: [root] }, BIG)
  assert.ok(found)
  assert.equal(found.absolute, path.join(root, 'a.txt'))
})

test('A2 含空格的绝对路径在根内必须命中（不再靠 relPath 拼）', async () => {
  const root = makeRoot()
  const abs = path.join(root, 'sub dir', '配色 方案.pptx')
  const found = await resolveAssetPath(abs, { roots: [root] }, BIG)
  assert.ok(found, '根内绝对路径必须可解析')
  assert.equal(found.absolute, abs)
  assert.equal(found.stat.isFile(), true)
})

test('A3 正斜杠形态的绝对路径同样命中（配置根是 G:/ 开头的情况）', async () => {
  const root = makeRoot()
  const abs = path.join(root, 'sub dir', '配色 方案.pptx').replace(/\\/g, '/')
  const found = await resolveAssetPath(abs, { roots: [root] }, BIG)
  assert.ok(found, '斜杠归一化后必须命中')
})

test('A4 根外绝对路径一律拒绝（限权口径没放宽）', async () => {
  const root = makeRoot()
  const outside = path.join(os.tmpdir(), 'dg-outside-' + Date.now() + '.txt')
  fs.writeFileSync(outside, 'nope')
  const found = await resolveAssetPath(outside, { roots: [root] }, BIG)
  assert.equal(found, null, '既不在配置根内、也不在交付白名单，必须拒')
})

test('A5 上跳路径仍然拒绝', async () => {
  const root = makeRoot()
  const found = await resolveAssetPath('../secret.txt', { roots: [root] }, BIG)
  assert.equal(found, null)
})
