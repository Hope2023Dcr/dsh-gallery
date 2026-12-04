/**
 * 子智能体会话 → 根父会话归一（2026-11-25）
 *
 * 背景（老板实测）：全局资产里「DSH辅助漫剧制作流程」只有 5 张，点进对话却有 35 张。
 * 根因是「当前对话」视图会合并子会话产出（resolveSessionScope 修法 C），
 * 而全局按对话分组时子会话按 owner 单独成组 —— 两套尺子。
 * 归一函数就是把全局这把尺子掰成一致。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { buildRootSessionResolver } from '../host/groups.js'

/** 造一个最小 index：只要 parentSession 字段够用 */
function fakeIndex(pairs) {
  const m = new Map()
  for (const [sid, parent] of Object.entries(pairs)) {
    m.set(sid, { parentSession: parent ?? null, title: sid, createdAt: 0, files: new Map() })
  }
  return m
}

test('子会话归到父会话', () => {
  const root = buildRootSessionResolver(fakeIndex({ parent: null, child: 'parent' }))
  assert.equal(root('child'), 'parent')
  assert.equal(root('parent'), 'parent', '父会话必须原样返回')
})

test('多级父子一路走到根（孙 → 子 → 父）', () => {
  const root = buildRootSessionResolver(fakeIndex({
    gp: null, pa: 'gp', kid: 'pa',
  }))
  assert.equal(root('kid'), 'gp')
  assert.equal(root('pa'), 'gp')
  assert.equal(root('gp'), 'gp')
})

test('父会话不在索引时不归一', () => {
  // 父会话没有产出就不会进索引。硬归一等于把资产挂进一个空组，
  // 那个对话永远打不开展示 —— 比现状更糟。
  const root = buildRootSessionResolver(fakeIndex({ orphan: 'absent-parent' }))
  assert.equal(root('orphan'), 'orphan')
})

test('parentSession 指向自己时不死循环', () => {
  const root = buildRootSessionResolver(fakeIndex({ selfish: 'selfish' }))
  assert.equal(root('selfish'), 'selfish')
})

test('两个会话互相指认（脏数据）也不会挂死', () => {
  const root = buildRootSessionResolver(fakeIndex({ a: 'b', b: 'a' }))
  const got = root('a')
  assert.ok(got === 'a' || got === 'b', '终值必须落在环内，实际 ' + got)
})

test('空值 / 非字符串原样返回', () => {
  const root = buildRootSessionResolver(fakeIndex({ child: 'parent', parent: null }))
  assert.equal(root(''), '')
  assert.equal(root(undefined), undefined)
  assert.equal(root(null), null)
  assert.equal(root(42), 42)
})

test('索引为空 / 不是 Map 时不抛错', () => {
  for (const bad of [null, undefined, new Map(), {}]) {
    const root = buildRootSessionResolver(bad)
    assert.equal(root('whatever'), 'whatever')
  }
})

test('一个父会话下多个子会话全部归一（真实形状：8 个子智能体）', () => {
  const pairs = { boss: null }
  for (let i = 0; i < 8; i += 1) pairs['kid' + i] = 'boss'
  const root = buildRootSessionResolver(fakeIndex(pairs))
  for (let i = 0; i < 8; i += 1) assert.equal(root('kid' + i), 'boss')
})
