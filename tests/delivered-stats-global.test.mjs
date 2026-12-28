/**
 * 2026-12-02：只在产出根外产出的对话，产出台统计与全局分组。
 *
 * 老板实测两处症状：
 *   ① 当前对话顶部「0 / 0 条」，定稿 / 素材 / 过程稿整行不出现，
 *      可下面交付分区明明有 13 张；
 *   ② 全局资产列表里这个最新对话整个组都不见。
 *
 * 根因是统计与分组只数 matches（资产根内条目），交付项永远在根外。
 * 本测试锁住：total 不被粉饰（分页仍按根内），交付单独给 deliveredTotal，
 * counts 合并交付分类，全局 groups 必须出现该对话组且带交付明细。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import { scanGallery } from '../host/scan.js'

const CLIENT = fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8')
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')

function makeFixture() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-stats-'))
  // 产出根：故意留空 —— 这一整个对话没有一张落在根内
  const outRoot = path.join(base, '产出根')
  fs.mkdirSync(outRoot, { recursive: true })
  const outside = path.join(base, '工作目录')
  fs.mkdirSync(outside, { recursive: true })
  const a = path.join(outside, '参考答案_p1.png')
  const b = path.join(outside, '参考答案_高清.png')
  for (const p of [a, b]) fs.writeFileSync(p, PNG)

  const sessGroup = path.join(base, 'grp')
  const sessDir = path.join(sessGroup, 'group1', 'session-stats')
  fs.mkdirSync(sessDir, { recursive: true })
  const start = Date.now() - 60_000
  const lines = [
    JSON.stringify({ type: 'session', version: 4, id: 'session-stats', cwd: outside, createdAt: start }),
    JSON.stringify({
      type: 'tool/call',
      time: start + 5_000,
      data: { name: 'present', arguments: JSON.stringify({ files: [{ path: a }, { path: b }] }) },
    }),
  ].join('\n')
  fs.writeFileSync(path.join(sessDir, 'session.v4.jsonl.zstd'), zstdCompressSync(Buffer.from(lines, 'utf8')))

  const settingsFile = path.join(base, 'settings.json')
  fs.writeFileSync(settingsFile, JSON.stringify({ roots: [outRoot.replace(/\\/g, '/')] }))
  return { base, outRoot, sessGroup, settingsFile, a, b }
}

function configOf(f) {
  return {
    roots: [f.outRoot.replace(/\\/g, '/')],
    settingsFile: f.settingsFile,
    sessionsDir: f.sessGroup,
  }
}

test('T1 当前对话：根内为空时，根外交付并入主列表、分类统计不为 0', async () => {
  const f = makeFixture()
  try {
    const res = await scanGallery(configOf(f), 'image', 'session', 'session-stats', 1)
    assert.equal(res.total, 2, '2026-12-28：根外交付并入 matches，total 含它们')
    assert.equal(res.items.length, 2, '交付进了主列表，不再单独成区')
    assert.equal(res.delivered.length, 0, '旧交付分区字段保留为空')
    assert.equal(res.deliveredTotal, 0, '交付已计入 total，不再额外叠加')
    assert.equal(res.counts.final, 2, 'present 过的交付记成稿，统计不能是 0')
    assert.equal(res.counts.intermediate, 0)
  } finally {
    fs.rmSync(f.base, { recursive: true, force: true })
  }
})

test('T2 全局资产：根内没有文件的当前对话也要成组，并带交付明细', async () => {
  const f = makeFixture()
  try {
    const res = await scanGallery(configOf(f), 'image', 'global', 'session-stats', 1)
    const group = (res.groups ?? []).find((g) => g.sessionId === 'session-stats')
    assert.ok(group !== undefined, '只在根外产出的对话，全局列表必须有它')
    assert.equal(group.fileCount, 2)
    assert.equal(group.counts.final, 2)
    assert.equal(group.isCurrent, true)
    assert.ok(
      (group.files ?? []).every((x) => String(x.relPath).startsWith('@@delivery@@')),
      '交付明细要带 @@delivery@@ 前缀，媒体路由才认')
    assert.equal(res.deliveredTotal, 2, '全局顶部总数也要把交付算进去')
  } finally {
    fs.rmSync(f.base, { recursive: true, force: true })
  }
})

test('T3 交付项按画廊类型分账：图片不进音视频统计', async () => {
  const f = makeFixture()
  try {
    const media = await scanGallery(configOf(f), 'media', 'session', 'session-stats', 1)
    assert.equal(media.deliveredTotal, 0, 'png 不该算进音视频')
    assert.equal(media.items.filter((x) => x.extension === '.png').length, 0,
      '2026-12-28：合并前先按当前画廊类型过滤，png 不进音视频主列表')
    const g = await scanGallery(configOf(f), 'media', 'global', 'session-stats', 1)
    assert.equal((g.groups ?? []).some((x) => x.sessionId === 'session-stats'), false,
      '音视频视图下这个组没有内容，不该凭空出现')
  } finally {
    fs.rmSync(f.base, { recursive: true, force: true })
  }
})

test('T4 前端：顶部总数含交付、统计条在只有交付时也渲染、不再有裸问号', () => {
  assert.ok(CLIENT.includes('const deliveredVisibleItems = React.useMemo('))
  assert.ok(CLIENT.includes('shown: visibleItems.length + deliveredVisibleItems.length'))
  assert.ok(CLIENT.includes('total: data.total + Number(data.deliveredTotal ?? 0)'))
  assert.ok(CLIENT.includes('(items.length > 0 || deliveredItems.length > 0 || referencedItems.length > 0)'))
  assert.equal(CLIENT.includes("className: 'dg-hintDot'"), false,
    '裸问号提示已下线，说明挂到整行 title 上')
})
