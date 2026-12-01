/**
 * 2026-11-21 回归：深层目录里的 present 交付文件扫不到。
 *
 * 真缺陷：BFS 扫描受 maxDepth（默认 3）限制，落在更深目录的
 * present/write 文件（如 .../正式成片/film/outputs/xxx.mp4 在第 6 层）
 * 根本进不了候选，导致「音视频」画廊一条都不显示，而浅层图片正常，
 * 看起来像"音视频丢了"。
 *
 * 修法：scanGallery 在 BFS 之后，把会话日志明确记录过的绝对路径补进候选，
 * 跳过深度限制，仍走 stat（时间窗口/体积/隐藏）过滤。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import { scanGallery } from '../host/scan.js'

function makeFixture() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-deep-'))
  const outRoot = path.join(base, '产出根')
  // 浅层图片（第 2 层）
  const shallowDir = path.join(outRoot, '项目A')
  // 深层视频（第 5 层，超过 maxDepth=3）
  const deepDir = path.join(outRoot, '项目A', '正式成片', 'kv-cache', 'film', 'outputs')
  fs.mkdirSync(shallowDir, { recursive: true })
  fs.mkdirSync(deepDir, { recursive: true })
  const png = path.join(shallowDir, '封面.png')
  const mp4 = path.join(deepDir, 'master.mp4')
  // 1x1 PNG 头 + 一个非空假 mp4（扫描只看 stat，不解码）
  fs.writeFileSync(png, Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'))
  fs.writeFileSync(mp4, Buffer.alloc(2048, 1))

  // 会话 root（单独目录，避免被扫描根 BFS 到）
  // locateSessionDir 找的是 <sessionsDir>/<分组>/<sessionId>，所以要有一层分组
  const sessGroup = path.join(base, 'grp')
  const sessDir = path.join(sessGroup, 'group1', 'session-test')
  fs.mkdirSync(sessDir, { recursive: true })

  // 伪造会话日志：首行 session 元信息 + 一条 present 工具调用。
  // extractAssetInfo 只认 type:'tool/call' + name:'present' + arguments(JSON 字符串)。
  const presentArgs = JSON.stringify({
    files: [{ path: png, description: '封面' }, { path: mp4, description: '成片' }],
  })
  const lines = [
    JSON.stringify({ type: 'session', version: 4, id: 'session-test', cwd: outRoot, createdAt: Date.now() - 10000 }),
    JSON.stringify({ type: 'tool/call', data: { name: 'present', arguments: presentArgs } }),
  ].join('\n')
  fs.writeFileSync(path.join(sessDir, 'session.v4.jsonl.zstd'), zstdCompressSync(Buffer.from(lines, 'utf8')))

  const settingsFile = path.join(base, 'settings.json')
  fs.writeFileSync(settingsFile, JSON.stringify({ roots: [outRoot.replace(/\\/g, '/')] }))

  return { base, outRoot, sessGroup, settingsFile, png, mp4 }
}

function configOf(f) {
  return {
    roots: [f.outRoot.replace(/\\/g, '/')],
    settingsFile: f.settingsFile,
    sessionsDir: f.sessGroup,
  }
}

test('当前对话：深层 present 视频能进音视频画廊，浅层图片不受影响', async () => {
  const f = makeFixture()
  try {
    const media = await scanGallery(configOf(f), 'media', 'session', 'session-test', 1)
    const rels = (media.items ?? []).map((x) => x.relPath.replace(/\\/g, '/'))
    assert.equal(media.total, 1, '深层 mp4 应被扫到')
    assert.ok(rels.some((r) => r.endsWith('master.mp4')), `未找到深层 mp4: ${JSON.stringify(rels)}`)

    const image = await scanGallery(configOf(f), 'image', 'session', 'session-test', 1)
    assert.ok((image.items ?? []).some((x) => x.relPath.replace(/\\/g, '/').endsWith('封面.png')), '浅层图片仍要在')
  } finally {
    fs.rmSync(f.base, { recursive: true, force: true })
  }
})

test('当前对话：不在日志里的深层文件不会被误扫进来', async () => {
  const f = makeFixture()
  try {
    const stray = path.join(f.outRoot, '项目A', '深', '更深', 'tmp', 'stray.mp4')
    fs.mkdirSync(path.dirname(stray), { recursive: true })
    fs.writeFileSync(stray, Buffer.alloc(1024, 2))
    const media = await scanGallery(configOf(f), 'media', 'session', 'session-test', 1)
    const rels = (media.items ?? []).map((x) => x.relPath.replace(/\\/g, '/'))
    assert.ok(!rels.some((r) => r.endsWith('stray.mp4')), '日志没记录的深层文件不该被补进来')
  } finally {
    fs.rmSync(f.base, { recursive: true, force: true })
  }
})
