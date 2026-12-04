/**
 * 2026-11-26 回归：脚本生成的配音 mp3 不自动出现在产出台。
 *
 * 真因不是扫描口径：1.6.5 的 host 本来就能扫到那 9 个 mp3（实测当前对话
 * media 有 24 条、含 audio/s1..s9.mp3）。真因在前端增量轮询 ——
 * index.js 的 sessionOfPath 只查 frames.json，Agent 新写的文件查不到归属，
 * 变动记成 sessionId=''；原设计是「前端退化成整表 refresh 兜底」，但 1.6.5
 * 加「历史资产池也收起」时把 '' 映射成 '__history__' 一起被 tuckedRef 过滤，
 * activeChanged 变空 → 直接 ack 掉，既不局部刷也不整表刷 → 面板永远停在旧数据。
 *
 * 修法：'' 改映射成一个永不进 tuckedRef 的键 '__unknown__'，保留下来；
 * 下面 canPartial 因 every(sid !== '') 为 false，自然走 refresh 整表刷新。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const CLIENT = fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8')

/** 复现 client.js 里被测试的那段决策（契约，不是实现细节拷贝）。 */
function decide(changed, tucked, scope) {
  const keyOfChange = (c) => {
    const sid = String(c?.sessionId ?? '')
    return sid === '' ? '__unknown__' : sid
  }
  const activeChanged = changed.filter((c) => !tucked.has(keyOfChange(c)))
  if (activeChanged.length === 0) return 'ack-only'
  const canPartial = scope !== 'session'
    && activeChanged.length > 0
    && activeChanged.every((c) => String(c?.sessionId ?? '') !== '')
  return canPartial ? 'partial' : 'refresh'
}

/** 1.6.5 的旧映射，用来锁死「这个 bug 不能回来」。 */
const legacyKey = (c) => {
  const sid = String(c?.sessionId ?? '')
  return sid === '' ? '__history__' : sid
}

const TUCKED = new Set(['__history__', 'sess-hidden', 'sess-archived'])

test('无归属变动（sessionId 为空）不再被历史池收起组吞掉', () => {
  const changed = [{ sessionId: '', added: 9, at: Date.now() }]
  // 旧映射：被 tucked 里的 '__history__' 命中，一条都不剩
  assert.equal(changed.filter((c) => !TUCKED.has(legacyKey(c))).length, 0,
    '旧行为确实会吞掉无归属变动（回归的成因）')
  // 新映射：当前对话与全局视图都应走整表刷新兜底
  assert.equal(decide(changed, TUCKED, 'session'), 'refresh')
  assert.equal(decide(changed, TUCKED, 'global'), 'refresh')
})

test('收起组（隐藏/归档/历史池）的变动仍只 ack，不整表刷', () => {
  assert.equal(decide([{ sessionId: 'sess-hidden', added: 1 }], TUCKED, 'global'), 'ack-only')
  assert.equal(decide([{ sessionId: 'sess-archived', added: 1 }], TUCKED, 'global'), 'ack-only')
  assert.equal(decide([
    { sessionId: 'sess-hidden', added: 1 },
    { sessionId: 'sess-archived', added: 2 },
  ], TUCKED, 'global'), 'ack-only')
})

test('展开组有明确会话时仍走局部刷新，不被这次修复影响', () => {
  assert.equal(decide([{ sessionId: 'sess-open', added: 3 }], TUCKED, 'global'), 'partial')
})

test('混合批次含无归属变动时整表刷新优先（canPartial 要求每条都有 sid）', () => {
  assert.equal(decide([
    { sessionId: 'sess-open', added: 3 },
    { sessionId: '', added: 1 },
  ], TUCKED, 'global'), 'refresh')
})

test('源码层面的硬约束：映射、canPartial、tuckedRef 都不回退', () => {
  assert.ok(CLIENT.includes("return sid === '' ? '__unknown__' : sid"),
    'keyOfChange 必须把无归属变动映射到 __unknown__')
  assert.ok(!CLIENT.includes("return sid === '' ? '__history__' : sid"),
    '不得再映射回 __history__（会把兜底吞掉）')
  assert.ok(!CLIENT.includes("tuckedNow.add('__unknown__')"),
    '__unknown__ 永远不能进收起组集合')
  assert.ok(CLIENT.includes("activeChanged.every((c) => String(c?.sessionId ?? '') !== '')"),
    'canPartial 仍须要求每条变动都有明确会话')
  assert.ok(CLIENT.includes('if (!canPartial) { void refresh(); return }'),
    '无归属变动必须能落到整表 refresh 兜底')
  assert.ok(CLIENT.includes('if (activeChanged.length === 0) {'),
    '收起组变动只 ack 的省资源分支要保留')
})
