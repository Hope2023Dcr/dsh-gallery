/**
 * 2026-12-26 回归：当前对话主列表按产出时间分时段（可折叠）。
 *
 * 老板要求：当前对话扁平主列表按本地自然日分时段（今天 / 昨天 / 近 7 天 /
 * 近 30 天 / 更早），7 天以内默认展开、超过 7 天默认折叠，点标题可切换；
 * 排序仍按 mtime 倒序、段内保持原序。全局分组视图不动。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const CLIENT = fs.readFileSync(path.join(ROOT, 'client.js'), 'utf8')

function loadFn() {
  const start = CLIENT.indexOf('    function dgTimeSegmentsOf(')
  assert.ok(start >= 0, '找不到 dgTimeSegmentsOf')
  const end = CLIENT.indexOf('\r\n    }\r\n', start)
  assert.ok(end > start, '找不到函数结尾')
  return new Function(`${CLIENT.slice(start, end + 8)}\nreturn dgTimeSegmentsOf`)()
}

const NOW = new Date(2026, 11, 26, 22, 0, 0).getTime()
const day = (n) => new Date(2026, 11, 26 - n, 12, 0, 0).getTime()

test('T1 按本地自然日分五段，空段不返回，段内保持原序', () => {
  const fn = loadFn()
  const items = [
    { relPath: 'today1.png', mtime: day(0) - 3600000 },
    { relPath: 'today2.png', mtime: day(0) },
    { relPath: 'yest.png', mtime: day(1) },
    { relPath: 'd3.png', mtime: day(3) },
    { relPath: 'd7.png', mtime: day(7) },
    { relPath: 'd8.png', mtime: day(8) },
    { relPath: 'd30.png', mtime: day(30) },
    { relPath: 'd31.png', mtime: day(31) },
    { relPath: 'd90.png', mtime: day(90) },
  ]
  const segs = fn(items, NOW)
  assert.deepEqual(segs.map((s) => s.key), ['today', 'yesterday', 'd7', 'd30', 'older'])
  assert.deepEqual(segs[0].items.map((i) => i.relPath), ['today1.png', 'today2.png'], '段内保持输入顺序')
  assert.deepEqual(segs[1].items.map((i) => i.relPath), ['yest.png'])
  assert.deepEqual(segs[2].items.map((i) => i.relPath), ['d3.png', 'd7.png'])
  assert.deepEqual(segs[3].items.map((i) => i.relPath), ['d8.png', 'd30.png'])
  assert.deepEqual(segs[4].items.map((i) => i.relPath), ['d31.png', 'd90.png'])
})

test('T2 默认展开 7 天以内、折叠超过 7 天', () => {
  const fn = loadFn()
  const segs = fn([{ relPath: 'a.png', mtime: day(0) }], NOW)
  const byKey = Object.fromEntries(segs.map((s) => [s.key, s.defaultOpen]))
  // 用全段再核一次 defaultOpen
  const all = fn([0, 1, 7, 8, 31].map((n) => ({ relPath: `${n}.png`, mtime: day(n) })), NOW)
  const opens = Object.fromEntries(all.map((s) => [s.key, s.defaultOpen]))
  assert.equal(opens.today, true)
  assert.equal(opens.yesterday, true)
  assert.equal(opens.d7, true)
  assert.equal(opens.d30, false)
  assert.equal(opens.older, false)
  assert.equal(byKey.today, true)
})

test('T3 空输入返回空数组；缺失 mtime 归「更早」；未来时间归「今天」', () => {
  const fn = loadFn()
  assert.deepEqual(fn([], NOW), [])
  const segs = fn([
    { relPath: 'no-mtime.png' },
    { relPath: 'future.png', mtime: NOW + 86400000 },
  ], NOW)
  assert.equal(segs.length, 2)
  assert.equal(segs[0].key, 'today')
  assert.deepEqual(segs[0].items.map((i) => i.relPath), ['future.png'])
  assert.equal(segs[1].key, 'older')
  assert.deepEqual(segs[1].items.map((i) => i.relPath), ['no-mtime.png'])
})

test('T4 仅当前对话扁平主列表分时段，点标题切换折叠，文案齐全', () => {
  assert.ok(CLIENT.includes("scope === 'session' ? dgTimeSegmentsOf(visibleItems) : []"),
    '分时段只作用于当前对话，全局视图不动')
  assert.ok(CLIENT.includes("'data-gallery-time-seg': seg.key"))
  assert.ok(CLIENT.includes('setTimeSegOpen((prev) => ({ ...prev, [seg.key]: !open }))'),
    '点标题切换该段展开状态')
  assert.ok(CLIENT.includes('const [timeSegOpen, setTimeSegOpen] = React.useState({})'),
    '用户覆写状态独立于 defaultOpen')
  assert.ok(CLIENT.includes('const flatGridNode = timeSegments.length > 0'))
  for (const key of ['segToday', 'segYesterday', 'seg7d', 'seg30d', 'segOlder']) {
    assert.ok(CLIENT.includes(`${key}: '`), `缺少文案 ${key}`)
  }
})
