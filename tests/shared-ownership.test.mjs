/**
 * v1.6.4 跨对话共用：后端按全量算 sharedCount / sharedPeers，前端只在组头标「共用 N」。
 *
 * 老板 11-25 定的口径：两个对话都真用过同一张图时**不合并、也不去重**，
 * 但界面要标出归属 —— 让人一眼看出这不是重复数据，而是同一个文件同时属于两个对话。
 * 同时确认边界：同名不同路径的两份真文件互不影响，同一路径的共用件删/隐必然一起生效。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { buildGroups } from '../host/groups.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const client = readFileSync(path.join(ROOT, 'client.js'), 'utf8')

/** 造一条扫描摘要；refs 为空表示无主（进历史池）。 */
function item(relPath, refs, category = 'final') {
  const first = refs[0]
  return {
    absPath: `C:/assets/${relPath}`,
    relPath,
    category,
    mtime: 1_700_000_000_000,
    width: 100,
    height: 100,
    size: 1024,
    name: relPath.split('/').pop(),
    extension: '.png',
    sessionId: first?.sessionId ?? null,
    sessionTitle: first?.title ?? '',
    sessionCreatedAt: first?.createdAt ?? 0,
    ...(refs.length > 1 ? { sessionRefs: refs } : {}),
  }
}

const A = { sessionId: 'session-a', title: '对话 A', createdAt: 2 }
const B = { sessionId: 'session-b', title: '对话 B', createdAt: 1 }

test('同一文件被两个对话引用：两组各记共用数，且互指对方', () => {
  const groups = buildGroups([
    item('shared/one.png', [A, B]),
    item('only-a/two.png', [A]),
    item('shared/three.png', [A, B]),
  ], Number.MAX_SAFE_INTEGER)

  const ga = groups.find((g) => g.sessionId === 'session-a')
  const gb = groups.find((g) => g.sessionId === 'session-b')

  assert.equal(ga.fileCount, 3, 'A 组明细仍是 3 条（不丢文件）')
  assert.equal(ga.sharedCount, 2, 'A 组有 2 张与 B 共用')
  assert.deepEqual(ga.sharedPeers, ['对话 B'])

  assert.equal(gb.fileCount, 2, 'B 组明细仍是 2 条')
  assert.equal(gb.sharedCount, 2, 'B 组两张都是共用的')
  assert.deepEqual(gb.sharedPeers, ['对话 A'])
})

test('没有共用件时 sharedCount 归零，且不下发 sharedPeers', () => {
  const groups = buildGroups([item('solo/only.png', [A])], Number.MAX_SAFE_INTEGER)
  const ga = groups[0]

  assert.equal(ga.sharedCount, 0)
  assert.equal(
    Object.prototype.hasOwnProperty.call(ga, 'sharedPeers'),
    false,
    '没有共用对象时不该带空数组字段',
  )
})

test('明细被截断也不影响共用数（必须在 slice 之前按全量算）', () => {
  // 前端经 slimGroups 每组只拿 60 条；若在截断后统计，大组的共用数会被严重低估。
  const groups = buildGroups([
    item('s/1.png', [A, B]),
    item('s/2.png', [A, B]),
    item('s/3.png', [A, B]),
  ], 1)

  const ga = groups.find((g) => g.sessionId === 'session-a')
  assert.equal(ga.files.length, 1, '明细按 maxPerGroup 截到 1 条')
  assert.equal(ga.sharedCount, 3, '共用数必须按全量算')
  assert.equal(ga.truncated, true, '要如实标记明细被截断')
})

test('历史池（无主资产）不被标成共用', () => {
  const groups = buildGroups([
    item('shared/one.png', [A, B]),
    item('loose/x.png', []),
    item('loose/y.png', []),
  ], Number.MAX_SAFE_INTEGER)

  const hist = groups.find((g) => g.isHistory === true)
  assert.ok(hist, '应当有历史池组')
  assert.equal(hist.sharedCount, 0, '历史池不是真实归属，不能被标成共用')
})

test('前端契约：组头标共用、优先后端字段、样式与中英双语文案齐全', () => {
  assert.match(client, /\.dg-groupShared \{/, '缺少 .dg-groupShared 样式')
  assert.match(client, /'data-gallery-group-shared': String\(sharedCount\)/, '组头未输出共用标记')
  assert.match(client, /typeof group\.sharedCount === 'number'/, '未优先采用后端算好的 sharedCount')
  assert.match(client, /Array\.isArray\(group\.sharedPeers\)/, '未优先采用后端算好的 sharedPeers')
  assert.match(client, /group\.isHistory !== true\s*\r?\n\s*\? h\('span', \{\s*\r?\n\s*className: 'dg-groupShared'/, '历史池不该出现共用标注')

  const titleHits = client.match(/groupSharedTip: /g) ?? []
  const labelHits = client.match(/groupShared: /g) ?? []
  assert.ok(titleHits.length >= 2, 'groupSharedTip 要有中文与英文两份')
  assert.ok(labelHits.length >= 2, 'groupShared 要有中文与英文两份')
})
