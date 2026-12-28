/**
 * 2026-12-28：根外产出与引用资料并入主列表，按「对话时刻」倒序。
 *
 * 老板定的口径：
 *   ① 排序逻辑回到最初的一条时间倒序，习惯性看最上面几张即可掌握最新变化；
 *   ② 根外及引用按「对话读取时间」排，而不是文件生成时间 ——
 *      一张很老但本对话刚读过的参考图，应排在最近读的时刻，不沉到末尾；
 *   ③ 根内产出仍按文件 mtime，两者落在同一条时间轴上竞争。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import { collectSessionOutsideAssets, scanGallery } from '../host/scan.js'

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')

function fixture() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-dialog-time-'))
  const outRoot = path.join(base, '产出根')
  const outside = path.join(base, '外部')
  fs.mkdirSync(outRoot, { recursive: true })
  fs.mkdirSync(outside, { recursive: true })

  const start = Date.now() - 120_000
  // 根外老参考图：文件生成时间很老（会话开始前 1 天），但本对话末尾才读它
  const oldRef = path.join(outside, '老参考图.png')
  fs.writeFileSync(oldRef, PNG)
  const ancient = new Date(start - 86_400_000)
  fs.utimesSync(oldRef, ancient, ancient)

  // 根外新交付：对话中段 present
  const delivered = path.join(outside, '根外交付.png')
  fs.writeFileSync(delivered, PNG)

  // 根内产出：文件 mtime 在对话最末（比所有对话时刻都新）
  const inRoot = path.join(outRoot, '根内新图.png')
  fs.writeFileSync(inRoot, PNG)
  const newest = new Date(start + 9000)
  fs.utimesSync(inRoot, newest, newest)

  const sessGroup = path.join(base, 'grp')
  const sessDir = path.join(sessGroup, 'group1', 'session-dialog')
  fs.mkdirSync(sessDir, { recursive: true })
  const lines = [
    JSON.stringify({ type: 'session', version: 4, id: 'session-dialog', cwd: outside, createdAt: start }),
    JSON.stringify({
      type: 'tool/call', time: start + 2000,
      data: { name: 'present', arguments: JSON.stringify({ files: [{ path: delivered }] }) },
    }),
    // 对话末尾读老参考图：dialogAt 最新，但 mtime 最老
    // 根内新图：给一条写出证据让它进当前对话范围；根内项排序仍用文件 mtime
    JSON.stringify({
      type: 'tool/call', time: start + 1000,
      data: { name: 'write', arguments: JSON.stringify({ file_path: inRoot }) },
    }),
    JSON.stringify({
      type: 'tool/call', time: start + 8000,
      data: { name: 'read_image', arguments: JSON.stringify({ file_path: oldRef }) },
    }),
    JSON.stringify({
      type: 'deliverables/presented', time: start + 2000,
      data: { turn: 1, callId: 'c1', files: [{ path: delivered, description: '交付' }] },
    }),
  ].join('\n')
  fs.writeFileSync(path.join(sessDir, 'session.v4.jsonl.zstd'), zstdCompressSync(Buffer.from(lines, 'utf8')))

  const settingsFile = path.join(base, 'settings.json')
  fs.writeFileSync(settingsFile, JSON.stringify({ roots: [outRoot.replace(/\\/g, '/')] }))
  return { base, outRoot, outside, sessGroup, settingsFile, oldRef, delivered, inRoot, start }
}

function configOf(f) {
  return {
    roots: [f.outRoot.replace(/\\/g, '/')],
    settingsFile: f.settingsFile,
    sessionsDir: f.sessGroup,
  }
}

test('M1 根外产出与引用资料都带 dialogAt，排序按对话时刻而非文件 mtime', async () => {
  const f = fixture()
  try {
    const { produced, references } = await collectSessionOutsideAssets(
      [JSON.stringify({ type: 'session', version: 4, id: 's', cwd: f.outside, createdAt: f.start }),
        JSON.stringify({ type: 'tool/call', time: f.start + 2000,
          data: { name: 'present', arguments: JSON.stringify({ files: [{ path: f.delivered }] }) } }),
        JSON.stringify({ type: 'tool/call', time: f.start + 8000,
          data: { name: 'read_image', arguments: JSON.stringify({ file_path: f.oldRef }) } })]
        .join('\n'),
      [f.outRoot], f.start, [])
    assert.equal(references.length, 1, '老参考图进引用')
    assert.equal(references[0].dialogAt, f.start + 8000, '引用按 read_image 时刻')
    assert.ok(produced.some((x) => x.absPath === f.delivered && x.dialogAt === f.start + 2000), '交付按 present 时刻')
  } finally {
    fs.rmSync(f.base, { recursive: true, force: true })
  }
})

test('M2 主列表一条时间倒序：老图按对话读取时刻排前，根内按 mtime 同轴竞争', async () => {
  const f = fixture()
  try {
    const res = await scanGallery(configOf(f), 'image', 'session', 'session-dialog', 1)
    // 对话时刻：老参考图 start+8000 > 根内 mtime start+9000? 不，根内 mtime 更大
    // 排序键 = dialogAt>0 ? dialogAt : mtime：
    //   老参考图 8000（dialogAt）、根内新图 9000（mtime）、根外交付 2000（dialogAt）
    const names = (res.items ?? []).map((it) => it.name)
    assert.equal(names.indexOf('根内新图.png'), 0, '根内 mtime 最晚排第一')
    assert.equal(names.indexOf('老参考图.png'), 1, '老图按对话读取时刻排第二，不沉到末尾')
    assert.equal(names.indexOf('根外交付.png'), 2, '交付按 present 时刻排第三')
    assert.equal(res.items.length, 3, '根内、根外、引用同在主列表，各出现一次')
    assert.equal(res.delivered.length, 0, '旧交付分区字段为空')
    assert.equal(res.referenced.length, 0, '旧引用分区字段为空')
    assert.equal(res.counts.input, 1, '引用按素材计入统计')
  } finally {
    fs.rmSync(f.base, { recursive: true, force: true })
  }
})

test('M3 全局当前对话组：引用资料并入且与当前对话张数、角标、顺序一致', async () => {
  const f = fixture()
  try {
    const cfg = configOf(f)
    const sess = await scanGallery(cfg, 'image', 'session', 'session-dialog', 1)
    const glob = await scanGallery(cfg, 'image', 'global', 'session-dialog', 1)
    const cur = (glob.groups ?? []).find((g) => g.isCurrent === true)
    assert.ok(cur, '全局应有当前对话组')
    const names = (cur.files ?? []).map((it) => it.name)
    assert.deepEqual(names, (sess.items ?? []).map((it) => it.name), '全局当前组与当前对话视图张数、顺序一致')
    const ref = (cur.files ?? []).find((it) => it.name === '老参考图.png')
    assert.ok(ref, '全局当前组应包含引用资料')
    assert.equal(ref.origin, 'reference', '引用项带来源标记供卡片挂「引用」角标')
    assert.equal(ref.dialogAt, f.start + 8000, '引用按对话读取时刻排位')
    assert.equal(cur.fileCount, sess.total, '分组计数与当前对话总数一致')
  } finally {
    fs.rmSync(f.base, { recursive: true, force: true })
  }
})
