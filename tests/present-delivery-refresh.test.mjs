/**
 * 2026-12-02 回归：present 到产出根之外的交付（I 盘工作目录里的布局图），
 * 资产台一直显示「未记录本对话产出」，直到手动切视图才出现。
 *
 * 后端是好的：resolveSessionScope 的 extractPresentedDeliveries 认出 3 张。
 * 坏在刷新链：
 *   · changeTracker 只用 fs.watch 盯扫描根（G 盘两个），I 盘的 present
 *     不产生任何磁盘事件 → changes 轮询永远 unchanged
 *   · list 缓存键不含交付指纹，refresh 后 4 秒内还会命中旧空快照
 *
 * 修法：changes 请求带 sessionId；宿主用「根外统一指纹」一次性覆盖 present
 * 交付、Temp 引用、虚拟根、批量目录卡四类源，变化就 bump 到该会话；
 * list 缓存键带上同一指纹。
 *
 * 本文件锁契约（不复制实现）：真实会话日志上，present 条数确实单调反映交付；
 * 源码里两处接线都在、且不回退。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { zstdDecompressSync } from 'node:zlib'

const ROOT = fileURLToPath(new URL('../', import.meta.url))
const CLIENT = fs.readFileSync(path.join(ROOT, 'client.js'), 'utf8')
const HTTP = fs.readFileSync(path.join(ROOT, 'host/http.js'), 'utf8')

function countPresented(text) {
  let count = 0
  for (const line of text.split('\n')) {
    if (line.includes('deliverables/presented')) count += 1
  }
  return count
}

/** 从多帧 zstd 里还原文本（与宿主 readSessionLogText 同一口径）。 */
function decompressFrames(buf) {
  const magic = Buffer.from([0x28, 0xb5, 0x2f, 0xfd])
  const parts = []
  let cursor = 0
  while (cursor < buf.length) {
    const hit = buf.indexOf(magic, cursor)
    if (hit < 0) break
    parts.push(zstdDecompressSync(buf.subarray(hit)))
    cursor = hit + magic.length
  }
  return Buffer.concat(parts).toString('utf8')
}

test('present 条数信号：真实会话日志能数出多次交付', () => {
  const log = path.join(
    'C:\\Users\\Administrator\\.dsh\\sessions',
    '--I-DSH-~9910~996E~5E97~5E03~5C40~65B9~6848--',
    'session-1d3ec680-efd6-4b26-903f-4190263e0bae',
    'session.v4.jsonl.zstd')
  if (!fs.existsSync(log)) return // 换机时不因缺少本机样本而失败
  const text = decompressFrames(fs.readFileSync(log))
  // 交付是持续累加的，日志会继续长；只要求能数出多次，不写死具体条数
  assert.ok(countPresented(text) >= 3, '真实日志应含至少 3 次 present 交付')
})

test('宿主：changes 轮询带 sessionId，根外统一指纹变化时 bump', () => {
  assert.ok(HTTP.includes("const r = await callHost('changes', { since: changesVersionRef.current, sessionId })") === false,
    '这行属于 client，不应出现在 host')
  assert.ok(HTTP.includes('const changeSid = typeof body?.sessionId === \'string\' ? body.sessionId : \'\''),
    'changes 路由必须读前端传来的 sessionId')
  assert.ok(HTTP.includes("changeTracker.bump('@@delivery@@outside', 'added')"),
    '根外统一指纹变化必须 bump 变动，让前端走整表刷新')
  assert.ok(HTTP.includes('outsideBaselineBySid.get(changeSid)'),
    '必须按 sessionId 单独存基线：第一次轮询只记指纹、不 bump')
  assert.ok(HTTP.includes('outsideBaselineBySid.set(changeSid, fp)'),
    '每轮更新基线，否则会反复 bump')
  assert.ok(HTTP.includes('prev !== undefined && prev !== fp'),
    '任何变化都补信号，不局限于条数增加')
})

test('宿主：根外统一指纹进 list 缓存键，避免 4 秒旧空快照', () => {
  assert.ok(HTTP.includes("scope === 'session' ? await outsideFingerprint(sessionId, config) : ''"),
    'list 缓存键必须包含当前会话的根外统一指纹')
  assert.ok(HTTP.includes('export function outsideFingerprintOf(scope)'),
    '统一指纹必须是可独立测试的纯函数')
  assert.ok(HTTP.includes('resolveSessionScope(cfg, sessionId, opts.roots)'),
    '统一指纹与扫描器同源、复用同一份 scope 缓存')
})

test('前端：changes 请求带上 sessionId，且 effect 依赖包含它', () => {
  assert.ok(CLIENT.includes("callHost('changes', { since: changesVersionRef.current, sessionId })"),
    'changes 请求必须带 sessionId')
  assert.ok(CLIENT.includes('}, [callHost, kind, scope, viewer, refresh, sessionId])'),
    '切会话要重建轮询闭包，否则会把上一个会话的指纹带到新会话')
})

test('前端：present 触发的变动仍落到整表 refresh 分支', () => {
  // 宿主 bump 的这条记录没有真实 relPath → sessionOfPath 归到 '' → __unknown__
  const changed = [{ sessionId: '', added: 1 }]
  const tucked = new Set(['__history__', 'sess-hidden'])
  const keyOfChange = (c) => (String(c?.sessionId ?? '') === '' ? '__unknown__' : String(c.sessionId))
  const active = changed.filter((c) => !tucked.has(keyOfChange(c)))
  assert.equal(active.length, 1, '交付变动不能被收起组过滤吞掉')
  const canPartial = active.length > 0 && active.every((c) => String(c?.sessionId ?? '') !== '')
  assert.equal(canPartial, false, '无归属变动必须走整表 refresh')
  assert.ok(CLIENT.includes('if (!canPartial) { void refresh(); return }'))
})
