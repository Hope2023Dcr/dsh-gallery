/**
 * v1.7.26：「本次产出」区只显示最近一次有产出的对话。
 * v1.7.27：批次边界由 30 分钟改成「当天」（本地自然日）。
 * 锁定 extractLatestDeliveryBatch 的批次边界：只取最后一条 present 所在
 * 本地自然日的全部 present，跨天即截断；同一天内不论间隔多久都算同一批。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { extractLatestDeliveryBatch, localDayKey } from '../host/scan.js'

function line(type, time, files) {
  return JSON.stringify({ type, time, data: { files: files.map((p) => ({ path: p, description: '' })) } })
}
// 用本地时间构造，避免测试机时区差异
const at = (h, m = 0, s = 0, dayOffset = 0) => {
  const d = new Date(2026, 11, 21 + dayOffset, h, m, s)
  return d.getTime()
}

test('无 present 记录时返回空批次', () => {
  const r = extractLatestDeliveryBatch(line('turn/start', at(10), []))
  assert.equal(r.sinceMs, 0)
  assert.deepEqual(r.paths, [])
})

test('只取最后一天：跨天的旧 present 被截断', () => {
  const old = line('deliverables/presented', at(9, 0, 0, -1), ['C:\\out\\old.png'])
  const middle = line('deliverables/presented', at(23, 59, 0, -1), ['C:\\out\\middle.png'])
  const a = line('deliverables/presented', at(9, 0, 0), ['C:\\out\\new1.png'])
  const b = line('deliverables/presented', at(10, 0, 0), ['C:\\out\\new2.png'])
  const r = extractLatestDeliveryBatch([old, middle, a, b].join('\n'))
  assert.equal(r.sinceMs, at(9, 0, 0))
  assert.deepEqual(r.paths.sort(), ['C:\\out\\new1.png', 'C:\\out\\new2.png'].sort())
  assert.equal(r.lastMs, at(10, 0, 0))
})

test('同一天内相隔很久的两次产出仍算同一批（不再按 30 分钟截断）', () => {
  const morning = line('deliverables/presented', at(9, 0, 0), ['C:\\out\\morning.png'])
  const evening = line('deliverables/presented', at(21, 0, 0), ['C:\\out\\evening.png'])
  const r = extractLatestDeliveryBatch([morning, evening].join('\n'))
  assert.equal(r.sinceMs, at(9, 0, 0))
  assert.equal(r.paths.length, 2)
  assert.ok(r.paths.includes('C:\\out\\morning.png'))
  assert.ok(r.paths.includes('C:\\out\\evening.png'))
})

test('同一批内多个 present 路径去重', () => {
  const a = line('deliverables/presented', at(10, 0, 0), ['C:\\out\\dup.png'])
  const b = line('deliverables/presented', at(11, 0, 0), ['C:\\out\\dup.png', 'C:\\out\\second.png'])
  const r = extractLatestDeliveryBatch([a, b].join('\n'))
  assert.equal(r.sinceMs, at(10, 0, 0))
  assert.equal(r.paths.length, 2)
  assert.ok(r.paths.includes('C:\\out\\dup.png'))
  assert.ok(r.paths.includes('C:\\out\\second.png'))
})

test('非 present 类型的行被忽略', () => {
  const noise = line('tool/call', at(9, 0, 0), ['C:\\out\\noise.png'])
  const real = line('deliverables/presented', at(9, 30, 0), ['C:\\out\\real.png'])
  const r = extractLatestDeliveryBatch([noise, real].join('\n'))
  assert.deepEqual(r.paths, ['C:\\out\\real.png'])
})

test('跨午夜边界：00:00 后的新一天独立成批，不含前一天 23:59 的产出', () => {
  const before = line('deliverables/presented', at(23, 59, 0, -1), ['C:\\out\\before.png'])
  const after = line('deliverables/presented', at(0, 1, 0), ['C:\\out\\after.png'])
  const r = extractLatestDeliveryBatch([before, after].join('\n'))
  assert.equal(r.sinceMs, at(0, 1, 0))
  assert.deepEqual(r.paths, ['C:\\out\\after.png'])
})

test('localDayKey：同一本地自然日得到同一键，跨天不同', () => {
  assert.equal(localDayKey(at(0, 0, 1)), localDayKey(at(23, 59, 59)))
  assert.notEqual(localDayKey(at(23, 59, 59, -1)), localDayKey(at(0, 0, 1)))
})
