/**
 * 2026-11-24 回归：脚本直接下载的媒体（配音 mp3）在「音视频」里不显示。
 *
 * 真缺陷：脚本调接口把 mp3 直接写盘，日志里没有 present/write/meta.path 记录，
 * 只在 bash 命令里以 `cd "绝对目录" + *.mp3` 通配符出现。extractAssetInfo
 * 只认精确路径，提不到音频；音频目录不在 sessionDirs，BFS 遍历时被丢弃。
 *
 * 修法：extractCommandMediaDirs 从命令里认「cd 到产出根内的绝对目录 + 媒体通配符」，
 * 把这些目录登记进 sessionDirs，让真实存在的媒体文件经既有 BFS + 新鲜度门槛放行。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import { extractCommandMediaDirs, resolveSessionScope, scanGallery } from '../host/scan.js'

function makeFixture() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-cmdmedia-'))
  const outRoot = path.join(base, '产出根')
  const audioDir = path.join(outRoot, '项目', '音频')
  const scriptsDir = path.join(outRoot, '项目', 'scripts')
  fs.mkdirSync(audioDir, { recursive: true })
  fs.mkdirSync(scriptsDir, { recursive: true })
  const mp3 = path.join(audioDir, '语音1.mp3')
  fs.writeFileSync(mp3, Buffer.alloc(2048, 1))

  const sessGroup = path.join(base, 'grp')
  const sessDir = path.join(sessGroup, 'group1', 'session-test')
  fs.mkdirSync(sessDir, { recursive: true })

  const t0 = Date.now() - 10000
  const cmd = `cd "${audioDir.replace(/\\/g, '/')}"; for f in *.mp3; do md5sum "$f"; done`
  const lines = [
    JSON.stringify({ type: 'session', version: 4, id: 'session-test', cwd: outRoot, createdAt: t0 }),
    JSON.stringify({
      type: 'tool/call', time: Date.now(),
      data: { name: 'ops_bash', arguments: JSON.stringify({ command: cmd }) },
    }),
  ].join('\n')
  fs.writeFileSync(path.join(sessDir, 'session.v4.jsonl.zstd'), zstdCompressSync(Buffer.from(lines, 'utf8')))
  const settingsFile = path.join(base, 'settings.json')
  fs.writeFileSync(settingsFile, JSON.stringify({ roots: [outRoot.replace(/\\/g, '/')] }))
  return { base, outRoot, audioDir, scriptsDir, sessGroup, settingsFile, mp3 }
}

function configOf(f) {
  return {
    roots: [f.outRoot.replace(/\\/g, '/')],
    settingsFile: f.settingsFile,
    sessionsDir: f.sessGroup,
  }
}

test('命令里 cd + *.mp3 的目录被识别，脚本下载的 mp3 能进音视频', async () => {
  const f = makeFixture()
  try {
    const dirs = await import('node:fs')
    const zlib = await import('node:zlib')
    const M = Buffer.from([0x28, 0xb5, 0x2f, 0xfd])
    const buf = dirs.readFileSync(path.join(f.sessGroup, 'group1', 'session-test', 'session.v4.jsonl.zstd'))
    let c = 0; const parts = []
    while (c < buf.length) {
      const h = buf.indexOf(M, c); if (h < 0) break
      try { parts.push(zlib.zstdDecompressSync(buf.subarray(h)).toString('utf8')) } catch {}
      c = h + 4
    }
    const found = extractCommandMediaDirs(parts.join(''))
    assert.ok([...found.values()].some(d => path.resolve(d) === f.audioDir), '应识别到音频目录')

    const scope = await resolveSessionScope(configOf(f), 'session-test', [f.outRoot])
    assert.ok(scope.sessionDirs.some(d => d.includes('音频')), '音频目录应进 sessionDirs')

    const media = await scanGallery(configOf(f), 'media', 'session', 'session-test', 1)
    assert.equal(media.total, 1, 'mp3 应进音视频画廊')
    assert.equal((media.items ?? [])[0]?.mediaType, 'audio', '应标成 audio')
  } finally {
    fs.rmSync(f.base, { recursive: true, force: true })
  }
})

test('普通文字里提到 .mp3 但没有 cd 命令，不登记目录', () => {
  const text = [
    JSON.stringify({ type: 'session', isSeeded: false }),
    JSON.stringify({ type: 'assistant/message', data: { text: '看 G:/产出/音频/语音.mp3 这个文件' } }),
  ].join('\n')
  const dirs = extractCommandMediaDirs(text)
  assert.equal(dirs.size, 0, '非命令工具不该登记媒体目录')
})

test('命令有 cd 但没有媒体通配符，不登记目录', () => {
  const text = [
    JSON.stringify({ type: 'tool/call', data: { name: 'ops_bash', arguments: JSON.stringify({ command: 'cd "G:/产出/音频"; ls -la' }) } }),
  ].join('\n')
  const dirs = extractCommandMediaDirs(text)
  assert.equal(dirs.size, 0, '没有 *.mp3 之类通配符不该登记')
})
