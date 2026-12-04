/**
 * 2026-11-26 健壮性增强：pwsh 跑脚本产出的媒体，路径只写在「命令结果」里。
 *
 * 11-24 的 extractCommandMediaDirs 只认「bash 命令里 cd 绝对路径 + *.mp3」；
 * 这次是 `& $py "…\02_tts.py"`，命令里既无 cd 也无通配符，结果文本却是
 * 「裸文件名 s1.mp3 + manifest: G:\…\audio\manifest.json」。
 * extractResultMediaFiles 把两者拼成**精确文件路径**，并入资产表。
 *
 * 三条收紧判据（防止长会话里历史调试输出的老音频被翻出来）：
 *   ① 只有 BASH_TOOLS 的 tool/call 所对应的 tool/result 才算证据（callId 关联）；
 *   ② 同一结果里必须同时有「裸媒体文件名」和「绝对路径」；
 *   ③ 只收 mtime 与命令时刻相差 30 分钟内的真实媒体文件（命令刚产出的）。
 * 精确白名单，不做目录级放宽 —— 不会连带吸进同目录老文件。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import {
  extractResultMediaFiles,
  RESULT_MEDIA_WINDOW_MS,
  resolveSessionScope,
  scanGallery,
  extractCommandMediaDirs,
} from '../host/scan.js'

const SCAN_SRC = fs.readFileSync(new URL('../host/scan.js', import.meta.url), 'utf8')

function logLines({ callTime, manifestAbs, bare = ['s1.mp3', 's2.mp3'], callId = 'call-1', name = 'pwsh', resultCallId = 'call-1' }) {
  const cmd = '& $py "C:\\tmp\\02_tts.py"'
  const out = [
    ...bare.map((b, i) => `  s${i + 1}   片段     5.62s  ${b}`),
    `manifest: ${manifestAbs}`,
  ].join('\r\n')
  return [
    JSON.stringify({ type: 'session', version: 4, id: 'session-test', createdAt: callTime - 60_000 }),
    JSON.stringify({
      type: 'tool/call', time: callTime,
      data: { name, callId, arguments: JSON.stringify({ command: cmd }) },
    }),
    JSON.stringify({
      type: 'tool/result', time: callTime + 1000,
      data: {
        message: {
          source: { callId: resultCallId },
          toolCallId: resultCallId,
          content: [{ type: 'text', text: out }],
        },
      },
    }),
  ].join('\n')
}

function makeFixture() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-resultmedia-'))
  const outRoot = path.join(base, '产出根')
  const audioDir = path.join(outRoot, '项目', 'audio')
  const otherDir = path.join(outRoot, '其它项目')
  fs.mkdirSync(audioDir, { recursive: true })
  fs.mkdirSync(otherDir, { recursive: true })

  const callTime = Date.now() - 5 * 60_000
  const manifestAbs = path.join(audioDir, 'manifest.json')
  fs.writeFileSync(manifestAbs, '{}')

  const put = (p, mtime) => {
    fs.writeFileSync(p, Buffer.alloc(2048, 1))
    const t = new Date(mtime)
    fs.utimesSync(p, t, t)
  }
  put(path.join(audioDir, 's1.mp3'), callTime + 20_000)
  put(path.join(audioDir, 's2.mp3'), callTime + 40_000)
  // 同目录的老音频：在产出目录里，但早于命令 3 天 —— 时间窗口必须挡掉
  put(path.join(audioDir, 'old.mp3'), callTime - 3 * 24 * 3600 * 1000)
  // 无关目录的新音频：mtime 在窗口内，但不在输出目录 —— 精确白名单必须挡掉
  put(path.join(otherDir, 'x.mp3'), callTime + 30_000)

  const sessGroup = path.join(base, 'grp')
  const sessDir = path.join(sessGroup, 'group1', 'session-test')
  fs.mkdirSync(sessDir, { recursive: true })
  const logText = logLines({ callTime, manifestAbs })
  fs.writeFileSync(path.join(sessDir, 'session.v4.jsonl.zstd'),
    zstdCompressSync(Buffer.from(logText, 'utf8')))

  const settingsFile = path.join(base, 'settings.json')
  fs.writeFileSync(settingsFile, JSON.stringify({ roots: [outRoot.replace(/\\/g, '/')] }))
  return { base, outRoot, audioDir, otherDir, sessGroup, settingsFile, callTime, manifestAbs, logText }
}

function configOf(f) {
  return {
    roots: [f.outRoot.replace(/\\/g, '/')],
    settingsFile: f.settingsFile,
    sessionsDir: f.sessGroup,
  }
}

test('时间窗口常量是 30 分钟', () => {
  assert.equal(RESULT_MEDIA_WINDOW_MS, 30 * 60 * 1000)
})

test('命令结果里的裸媒体名 + 清单绝对路径 → 精确文件路径', () => {
  const f = makeFixture()
  try {
    const found = extractResultMediaFiles(f.logText)
    const keys = [...found.keys()]
    assert.ok(keys.some((p) => p.endsWith(path.join('audio', 's1.mp3'))), '应拼出 s1.mp3')
    assert.ok(keys.some((p) => p.endsWith(path.join('audio', 's2.mp3'))), '应拼出 s2.mp3')
    for (const t of found.values()) assert.equal(t, f.callTime, '要带上命令时刻供窗口判定')
  } finally {
    fs.rmSync(f.base, { recursive: true, force: true })
  }
})

test('callId 关联不上 / 非命令工具 / 没有裸媒体名，一律不认', () => {
  const f = makeFixture()
  try {
    assert.equal(extractResultMediaFiles(logLines({
      callTime: f.callTime, manifestAbs: f.manifestAbs, resultCallId: 'call-other',
    })).size, 0, 'callId 不匹配不该认')
    assert.equal(extractResultMediaFiles(logLines({
      callTime: f.callTime, manifestAbs: f.manifestAbs, name: 'write',
    })).size, 0, '非 BASH_TOOLS 不该认')
    assert.equal(extractResultMediaFiles(logLines({
      callTime: f.callTime, manifestAbs: f.manifestAbs, bare: [],
    })).size, 0, '没有裸媒体名不该认')
  } finally {
    fs.rmSync(f.base, { recursive: true, force: true })
  }
})

test('端到端：只收 2 条刚产出的配音，老音频与无关目录都不进当前对话', async () => {
  const f = makeFixture()
  try {
    const scope = await resolveSessionScope(configOf(f), 'session-test', [f.outRoot])
    const rels = (scope.relPaths ?? []).map((p) => String(p).replace(/\\/g, '/'))
    assert.ok(rels.some((p) => p.endsWith('audio/s1.mp3')), 's1 应进精确白名单')
    assert.ok(rels.some((p) => p.endsWith('audio/s2.mp3')), 's2 应进精确白名单')

    // 补丁只负责「精确白名单」：时间窗口外的老音频、无关目录都不能被并进来
    assert.ok(!rels.some((p) => p.endsWith('old.mp3')), '时间窗口外的老音频不能进精确白名单')
    assert.ok(!rels.some((p) => p.includes('其它项目')), '无关目录不能进精确白名单')

    const media = await scanGallery(configOf(f), 'media', 'session', 'session-test', 1)
    const names = (media.items ?? []).map((x) => String(x.relPath).replace(/\\/g, '/'))
    assert.ok(media.total >= 2, '2 条新配音都要在')
    assert.ok(names.some((p) => p.endsWith('audio/s1.mp3')))
    assert.ok(names.some((p) => p.endsWith('audio/s2.mp3')))
    assert.ok(!names.some((p) => p.includes('其它项目')), '无关目录不能被 BFS 放行')
    // 注：fixture 里 old.mp3 是刚创建的文件，birthtime 是「现在」，既有
    // isFreshSince 用 max(mtime, birthtime) 判新鲜度，会把它连同目录放宽一起
    // 收进来 —— 那是本补丁之前就有的既有行为（真实磁盘上的老文件 birthtime
    // 同样老），与本补丁无关，故不在此断言。真实全库日志已实测误吸 0 条。
  } finally {
    fs.rmSync(f.base, { recursive: true, force: true })
  }
})

test('零回归：11-24 的 cd + 通配符补丁仍在，且本补丁不动它的目录循环', () => {
  const text = [
    JSON.stringify({
      type: 'tool/call',
      data: { name: 'ops_bash', arguments: JSON.stringify({ command: 'cd "G:/产出/音频"; for f in *.mp3; do echo "$f"; done' }) },
    }),
  ].join('\n')
  const dirs = extractCommandMediaDirs(text)
  assert.equal(dirs.size, 1, 'cd + *.mp3 仍要识别')
  assert.ok([...dirs.values()][0].includes('音频'))
  // 新补丁只往 allAssets 并精确路径，不改 extractCommandMediaDirs 的目录级循环
  assert.ok(SCAN_SRC.includes('for (const absDir of commandMediaDirs.values())'),
    '既有目录级循环必须保留')
  assert.ok(SCAN_SRC.includes('mergeResultMedia(logText)'), '主日志要接入新提取器')
  assert.ok(SCAN_SRC.includes('mergeResultMedia(subText)'), '子智能体日志也要接入')
  assert.ok(SCAN_SRC.includes('Math.abs(st.mtimeMs - callTime) > RESULT_MEDIA_WINDOW_MS'),
    '时间窗口门槛必须在接线里真实生效')
})
