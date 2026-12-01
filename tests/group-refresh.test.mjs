/**
 * 增量刷新（每秒 changes 轮询）取组明细的守卫。
 *
 * 2026-11-25 老板实测：全局资产里「其他对话」的资产显示不全，一个 28 张的组只剩 2 张，
 * 切到那个对话又齐全。根因在局部刷新那一步：
 *   · 前端调 groupMore 只传 { kind, scope, sessionId, page }，**漏了 groupKey**；
 *   · 服务端按 groupKey 找不到组 → 回 { ok: true, files: [] }；
 *   · 前端拿到空数组就把整组 files 覆盖成空。
 * 这几条守卫锁住三个关键动作，改坏了会立刻红。
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '..')
const clientSrc = readFileSync(path.join(root, 'client.js'), 'utf8')
const httpSrc = readFileSync(path.join(root, 'host', 'http.js'), 'utf8')

test('局部刷新取组明细必须带 groupKey（漏传会回空数组）', () => {
  assert.ok(clientSrc.includes('groupKey: sid'), 'groupMore 调用又漏了 groupKey')
})

test('局部刷新必须一次拿全量，不能停在 60 条', () => {
  assert.ok(clientSrc.includes('limit: 5000'), '局部刷新没要全量，大组会被截断')
  assert.ok(httpSrc.includes('GROUP_MORE_LIMIT_MAX = 5000'), '服务端上限没放宽，前端要 5000 也只给 60')
  assert.ok(httpSrc.includes('Math.min(GROUP_MORE_LIMIT_MAX'), 'limit 仍在按 GROUP_PAGE 截断')
})

test('服务端 groupMore 缺 groupKey 时用 sessionId 兜底', () => {
  assert.ok(
    httpSrc.includes("const groupKey = String(body?.groupKey ?? '') || sessionId"),
    'groupKey 只剩空串时服务端会直接回空组',
  )
})

test('空返回不许覆盖原本非空的组', () => {
  assert.ok(
    clientSrc.includes('files.length === 0 && Number(nextGroups[idx].fileCount) > 0'),
    '空返回仍会清空整组 —— 就是「资产显示不全」的那个事故',
  )
  // 声称有内容却给空数组 → 整表重来，而不是接受空
  assert.ok(clientSrc.includes('got.length === 0 && Number(p?.total) > 0'), '缺少「空返回但声称有内容」的兜底')
})

test('组明细条数优先认 total（groupMore 只回 total）', () => {
  assert.ok(clientSrc.includes('Number(p.total) || files.length'), 'fileCount 仍只认 fileCount 字段，会一直用旧值')
})
