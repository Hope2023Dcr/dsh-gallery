/**
 * 反馈 TTL（2026-11-19）
 *
 * 两条必须同时成立的纪律：
 *   · readFeedback **纯读**：只过滤内存结果，落盘文件一个字节都不能变
 *     （getPendingFeedback 的红线，asset-console 另有断言）；
 *   · 没有 markedAt 的老记录**不能**当过期丢掉（regions-tool R9 靠它拿批注）。
 * 真正把过期项从盘上删掉的只有 sweepExpiredFeedback，且只在启动时调一次。
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { promises as fsp } from 'node:fs'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  readFeedback, setFeedbackBatch, sweepExpiredFeedback, feedbackFilePath,
} from '../host/feedback.js'

const DAY = 24 * 60 * 60 * 1000

function tempSettings(tag) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ttl-' + tag + '-'))
  const settingsFile = path.join(dir, 'dsh-gallery.json')
  fs.writeFileSync(settingsFile, '{}', 'utf8')
  return { dir, settingsFile, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) }
}

const keysOf = (fb) => Object.keys(fb.feedback).sort()

test('T1 纯读过滤：过期的读不到，落盘文件一字节不变', async () => {
  const t = tempSettings('read')
  try {
    const now = Date.now()
    await setFeedbackBatch(t.settingsFile, [
      { path: 'old.png', item: { action: 'approve', markedAt: now - 8 * DAY } },
      { path: 'new.png', item: { action: 'reject', markedAt: now - 1 * DAY } },
    ])
    const file = feedbackFilePath(t.settingsFile)
    const before = await fsp.readFile(file, 'utf8')

    const fb = await readFeedback(t.settingsFile)
    assert.deepEqual(keysOf(fb), ['new.png'], '8 天前的那条应被过滤掉')

    const after = await fsp.readFile(file, 'utf8')
    assert.equal(after, before, '读操作绝不允许改盘')
  } finally { t.cleanup() }
})

test('T2 缺 markedAt 的老记录必须保留（R9 依赖）', async () => {
  const t = tempSettings('nomat')
  try {
    fs.writeFileSync(feedbackFilePath(t.settingsFile), JSON.stringify({
      schema: 1,
      feedback: { 'b.png': { action: 'annotate', annotations: [{ note: '把字母改成小雨点' }] } },
    }), 'utf8')
    const fb = await readFeedback(t.settingsFile)
    assert.deepEqual(keysOf(fb), ['b.png'], '没有 markedAt 不等于过期，不能吞掉')
  } finally { t.cleanup() }
})

test('T3 边界：6.9 天保留，7.1 天过期', async () => {
  const t = tempSettings('edge')
  try {
    const now = Date.now()
    await setFeedbackBatch(t.settingsFile, [
      { path: 'in.png', item: { action: 'approve', markedAt: now - Math.floor(6.9 * DAY) } },
      { path: 'out.png', item: { action: 'approve', markedAt: now - Math.floor(7.1 * DAY) } },
    ])
    assert.deepEqual(keysOf(await readFeedback(t.settingsFile)), ['in.png'])
  } finally { t.cleanup() }
})

test('T4 sweepExpiredFeedback：真删盘，且只删过期的', async () => {
  const t = tempSettings('sweep')
  try {
    const now = Date.now()
    await setFeedbackBatch(t.settingsFile, [
      { path: 'old.png', item: { action: 'approve', markedAt: now - 30 * DAY } },
      { path: 'new.png', item: { action: 'reject', markedAt: now - 1 * DAY } },
      { path: 'legacy.png', item: { action: 'annotate', annotations: [] } },
    ])
    const r = await sweepExpiredFeedback(t.settingsFile)
    assert.equal(r.removed, 1, '只应清 1 条')

    const raw = JSON.parse(await fsp.readFile(feedbackFilePath(t.settingsFile), 'utf8'))
    assert.deepEqual(Object.keys(raw.feedback).sort(), ['legacy.png', 'new.png'], '盘上真的删掉了')
  } finally { t.cleanup() }
})

test('T5 feedbackTtlHours=0 关闭过期：读不过滤，清扫也不动盘', async () => {
  const t = tempSettings('off')
  try {
    const now = Date.now()
    await setFeedbackBatch(t.settingsFile, [
      { path: 'ancient.png', item: { action: 'approve', markedAt: now - 400 * DAY } },
    ])
    const file = feedbackFilePath(t.settingsFile)
    const before = await fsp.readFile(file, 'utf8')

    const fb = await readFeedback(t.settingsFile, { feedbackTtlHours: 0 })
    assert.deepEqual(keysOf(fb), ['ancient.png'], '关掉过期后老记录照样能读到')

    const r = await sweepExpiredFeedback(t.settingsFile, { feedbackTtlHours: 0 })
    assert.equal(r.removed, 0)
    assert.equal(await fsp.readFile(file, 'utf8'), before, '关闭状态下不许改盘')
  } finally { t.cleanup() }
})

test('T6 feedbackTtlHours=1：1 小时前的保留，2 小时前的过期', async () => {
  const t = tempSettings('hours')
  try {
    const now = Date.now()
    const H = 3600 * 1000
    await setFeedbackBatch(t.settingsFile, [
      { path: 'recent.png', item: { action: 'approve', markedAt: now - 0.5 * H } },
      { path: 'stale.png', item: { action: 'approve', markedAt: now - 2 * H } },
    ])
    const fb = await readFeedback(t.settingsFile, { feedbackTtlHours: 1 })
    assert.deepEqual(keysOf(fb), ['recent.png'], '配置的 TTL 必须真的生效')
  } finally { t.cleanup() }
})
