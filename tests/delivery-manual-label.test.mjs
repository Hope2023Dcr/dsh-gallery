/**
 * 2026-12-26 回归：「本批产出」手动改标签不生效。
 *
 * 真缺陷：交付项的 relPath 是 @@delivery@@<enc(abs)> 形态，不进 scan.js 的
 * matches 循环；而手动标签只在 matches 循环里应用，于是「本批产出」里把
 * 自动判定的「成稿」手动改「过程稿」，labels 写了、前端认得（琥珀印记），
 * 但重扫后角标仍是「成稿」。
 *
 * 修法：对 delivered / 全局当前组 / 历史组的交付项，按 @@delivery@@ relPath
 * 统一应用 manualLabels（浅拷贝，不改缓存对象）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import { scanGallery } from '../host/scan.js'
import { setLabelsBatch } from '../host/labels.js'

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')
const REL = (abs) => '@@delivery@@' + encodeURIComponent(abs)

function makeFixture() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-deliv-label-'))
  const outRoot = path.join(base, '产出根')
  const outside = path.join(base, '外部')
  fs.mkdirSync(outRoot, { recursive: true })
  fs.mkdirSync(outside, { recursive: true })
  const outsideImg = path.join(outside, '根外成稿.png')
  const inRootImg = path.join(outRoot, '根内成稿.png')
  fs.writeFileSync(outsideImg, PNG)
  fs.writeFileSync(inRootImg, PNG)

  const sessGroup = path.join(base, 'grp')
  const sessDir = path.join(sessGroup, 'group1', 'session-test')
  fs.mkdirSync(sessDir, { recursive: true })
  const at = Date.now() - 10000
  const lines = [
    JSON.stringify({ type: 'session', version: 4, id: 'session-test', cwd: outRoot, createdAt: at }),
    // extractAssetInfo 认 tool/call present，根内文件据此进 sessionRelSet 放行
    JSON.stringify({
      type: 'tool/call', time: at + 500,
      data: { name: 'present', arguments: JSON.stringify({ files: [{ path: inRootImg }] }) },
    }),
    JSON.stringify({
      type: 'deliverables/presented', time: at + 1000,
      data: {
        turn: 1, callId: 'c1', files: [
          { path: outsideImg, description: '根外交付' },
          { path: inRootImg, description: '根内产出' },
        ],
      },
    }),
  ].join('\n')
  fs.writeFileSync(path.join(sessDir, 'session.v4.jsonl.zstd'), zstdCompressSync(Buffer.from(lines, 'utf8')))

  const settingsFile = path.join(base, 'settings.json')
  fs.writeFileSync(settingsFile, JSON.stringify({ roots: [outRoot.replace(/\\/g, '/')] }))
  return { base, outRoot, outside, sessGroup, settingsFile, outsideImg, inRootImg }
}

function configOf(f) {
  return {
    roots: [f.outRoot.replace(/\\/g, '/')],
    settingsFile: f.settingsFile,
    sessionsDir: f.sessGroup,
  }
}

test('DL1 根外交付并入主列表后手动改标签，角标与统计同步变化', async () => {
  const f = makeFixture()
  try {
    const before = await scanGallery(configOf(f), 'image', 'session', 'session-test', 1)
    const d0 = (before.items ?? []).find((d) => d.absPath === f.outsideImg)
    assert.ok(d0, '2026-12-28：根外交付应并入主列表')
    assert.equal(d0.category, 'final', '自动判定应为成稿')
    assert.equal(d0.relPath, REL(f.outsideImg))

    await setLabelsBatch(f.settingsFile, [
      { path: d0.relPath, label: { category: 'intermediate', from: 'final' } },
    ])

    const after = await scanGallery(configOf(f), 'image', 'session', 'session-test', 1)
    const d1 = (after.items ?? []).find((d) => d.absPath === f.outsideImg)
    assert.equal(d1?.category, 'intermediate', '手动改为过程稿后角标应跟着变')
    assert.equal(d1?.categoryManual, true, '应标出手动改过')
    assert.equal(d0.category, 'final', '扫描不得原地改脏上次的缓存对象')
    assert.equal(after.counts?.intermediate ?? 0, 1, '顶部过程稿统计应同步')
  } finally {
    fs.rmSync(f.base, { recursive: true, force: true })
  }
})

test('DL2 根内产出与根外交付同在主列表，各自改标签生效且不重复', async () => {
  const f = makeFixture()
  try {
    const before = await scanGallery(configOf(f), 'image', 'session', 'session-test', 1)
    const root0 = (before.items ?? []).find((d) => d.absPath === f.inRootImg)
    const out0 = (before.items ?? []).find((d) => d.absPath === f.outsideImg)
    assert.ok(root0, '根内产出在主列表')
    assert.ok(out0, '根外交付也在主列表')
    assert.equal(root0.relPath.startsWith('@@delivery@@'), false, '根内产出不再提升为交付前缀')

    await setLabelsBatch(f.settingsFile, [
      { path: root0.relPath, label: { category: 'intermediate', from: root0.category } },
    ])

    const after = await scanGallery(configOf(f), 'image', 'session', 'session-test', 1)
    const root1 = (after.items ?? []).find((d) => d.absPath === f.inRootImg)
    assert.equal(root1?.category, 'intermediate', '根内产出手动标签必须生效')
    assert.equal(root1?.categoryManual, true)
    assert.equal((after.items ?? []).filter((it) => it.absPath === f.inRootImg).length, 1, '不得出现两遍')
  } finally {
    fs.rmSync(f.base, { recursive: true, force: true })
  }
})

test('DL3 全局当前对话组与主列表同口径', async () => {
  const f = makeFixture()
  try {
    const before = await scanGallery(configOf(f), 'image', 'session', 'session-test', 1)
    const rel = REL(f.outsideImg)
    await setLabelsBatch(f.settingsFile, [
      { path: rel, label: { category: 'intermediate', from: 'final' } },
    ])
    const g = await scanGallery(configOf(f), 'image', 'global', 'session-test', 1)
    const cur = (g.groups ?? []).find((x) => x.sessionId === 'session-test' || x.isCurrent === true)
    const item = (cur?.files ?? []).find((x) => x.absPath === f.outsideImg)
    assert.ok(item, '全局当前对话组应包含该交付项')
    assert.equal(item.category, 'intermediate', '全局组分类不得与主列表漂移')
    assert.ok(before.items.length > 0)
  } finally {
    fs.rmSync(f.base, { recursive: true, force: true })
  }
})
