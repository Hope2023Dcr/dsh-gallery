/**
 * 2026-11-29：脚本 print 中文路径时被 GBK 破坏，产出台认不出刚生成的媒体。
 *
 * 现场（第三期视频配音）：
 *   python 脚本在 Windows GBK 控制台 print 路径，宿主按 UTF-8 收，
 *   `G:\DSH产出\p3-deliver\film\assets\audio\sfx.wav`
 *   变成 `G:\DSH????\p3-deliver\film\assets\audio\sfx.wav`（`????` 是 U+FFFD）。
 *   另一条命令只打印裸名 `narration.wav: ok`，既无目录也无通配符。
 *
 * 11-26 的精确白名单（裸名 + 绝对路径同现）对这两种现场全部失效，
 * 于是当天三个音频一条都没出现在「当前对话」。
 *
 * 本补丁两条旁路，判据仍是「命令时刻 ±30 分钟内的真实文件」：
 *   ① repairMojibakeMediaPath：丢掉坏段，把相对尾部拼回每个扫描根；
 *   ② 裸名兜底：全根「文件名 → 路径」索引（60 秒缓存）+ 时间窗收敛。
 * 都不做目录级放宽 —— 不会连带吸进同目录老文件。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import {
  extractLooseMediaEvidence,
  repairMojibakeMediaPath,
  resolveSessionScope,
  scanGallery,
  RESULT_MEDIA_WINDOW_MS,
} from '../host/scan.js'

const FFFD = '\uFFFD'
const SCAN_SRC = fs.readFileSync(new URL('../host/scan.js', import.meta.url), 'utf8')

/** 造一个「盘符 + 坏段 + 相对尾部」的日志路径，正是 GBK 破坏后的形状。 */
function mojibakePath(rel) {
  return 'G:\\' + FFFD.repeat(4) + '\\' + rel.split('/').join('\\')
}

function logText({ callTime, text, name = 'ops_bash', callId = 'call-1', resultCallId = 'call-1' }) {
  return [
    JSON.stringify({ type: 'session', version: 4, id: 'session-test', createdAt: callTime - 60_000 }),
    JSON.stringify({
      type: 'tool/call', time: callTime,
      data: { name, callId, arguments: JSON.stringify({ command: '& $py "p3_build.py"' }) },
    }),
    JSON.stringify({
      type: 'tool/result', time: callTime + 1000,
      data: {
        message: {
          source: { callId: resultCallId },
          toolCallId: resultCallId,
          content: [{ type: 'text', text }],
        },
      },
    }),
  ].join('\n')
}

function makeFixture() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-mojibake-'))
  const root = path.join(base, '产出根')
  const audioDir = path.join(root, '项目', 'audio')
  const copyDir = path.join(root, '副本', 'story', 'audio')
  const staleDir = path.join(root, '旧批', 'story', 'audio')
  for (const d of [audioDir, copyDir, staleDir]) fs.mkdirSync(d, { recursive: true })

  const callTime = Date.now() - 5 * 60_000
  const put = (p, mtime) => {
    fs.writeFileSync(p, Buffer.alloc(1024, 7))
    const t = new Date(mtime)
    fs.utimesSync(p, t, t)
    return p
  }
  put(path.join(audioDir, 'sfx.wav'), callTime + 10_000)
  put(path.join(audioDir, 'narration.wav'), callTime + 20_000)
  // 同名副本：同一份料被复制到交付目录，老板已拍板「同名不同路径互不影响，都收」
  put(path.join(copyDir, 'narration.wav'), callTime + 20_000)
  // 同名但早了三天的老文件：时间窗必须挡掉
  put(path.join(staleDir, 'narration.wav'), callTime - 3 * 24 * 3600 * 1000)

  const sessGroup = path.join(base, 'grp')
  const sessDir = path.join(sessGroup, 'group1', 'session-test')
  fs.mkdirSync(sessDir, { recursive: true })
  const text = [
    '=== 1. build ===',
    mojibakePath('项目/audio/sfx.wav') + ' peak -25.0 dBFS',
    'narration.wav: ok',
  ].join('\n')
  const log = logText({ callTime, text })
  fs.writeFileSync(path.join(sessDir, 'session.v4.jsonl.zstd'),
    zstdCompressSync(Buffer.from(log, 'utf8')))

  const settingsFile = path.join(base, 'settings.json')
  fs.writeFileSync(settingsFile, JSON.stringify({ roots: [root.replace(/\\/g, '/')] }))
  return { base, root, audioDir, copyDir, staleDir, sessGroup, settingsFile, callTime, text }
}

function configOf(f) {
  return {
    roots: [f.root.replace(/\\/g, '/')],
    settingsFile: f.settingsFile,
    sessionsDir: f.sessGroup,
  }
}

test('R1 坏段在中间：丢掉坏段，把尾部拼回扫描根', () => {
  const roots = ['G:\\DSH产出', 'G:\\DSH任务文件']
  const got = repairMojibakeMediaPath(mojibakePath('p3-deliver/film/assets/audio/sfx.wav'), roots)
  assert.equal(got.length, 2, '每个根各给一个候选')
  assert.ok(got.some((p) => p.endsWith(path.join('p3-deliver', 'film', 'assets', 'audio', 'sfx.wav'))))
  assert.ok(got.every((p) => !p.includes(FFFD)), '复原结果不能残留坏字符')
})

test('R2 坏段在末尾 / 无坏段 / 空根：一律不给候选', () => {
  assert.deepEqual(repairMojibakeMediaPath('G:\\DSH' + FFFD.repeat(3), ['G:\\DSH产出']), [], '全坏不给')
  assert.deepEqual(repairMojibakeMediaPath('G:\\DSH产出\\a\\b.wav', ['G:\\DSH产出']), [], '没坏段不动')
  assert.deepEqual(repairMojibakeMediaPath(mojibakePath('a/b.wav'), []), [], '没根不给')
})

test('R3 只有完整路径、没有裸名，也要产出乱码证据（本次踩过的坑）', () => {
  const ev = extractLooseMediaEvidence(logText({
    callTime: Date.now(),
    text: 'sfxlib ok\n' + mojibakePath('p3-deliver/film/assets/audio/sfx.wav') + ' peak -25.0 dBFS',
  }))
  assert.equal(ev.length, 1, '一条结果一条证据')
  assert.equal(ev[0].mojibake.length, 1, '坏路径要被抓到')
  assert.deepEqual(ev[0].bare, [], '裸名集合本来就是空的，不能因此跳过')
})

test('R4 只给裸名、没有路径 → 记进 bare 待兜底', () => {
  const ev = extractLooseMediaEvidence(logText({
    callTime: Date.now(),
    text: '=== 3. sync ===\n  narration.wav: ok\n  story.js: ok',
  }))
  assert.equal(ev.length, 1)
  assert.deepEqual(ev[0].bare, ['narration.wav'])
  assert.deepEqual(ev[0].mojibake, [])
})

test('R5 非命令工具 / callId 不匹配 → 不作为证据', () => {
  const t = Date.now()
  assert.equal(extractLooseMediaEvidence(logText({
    callTime: t, text: mojibakePath('a/b.wav'), name: 'write',
  })).length, 0, '非 BASH_TOOLS 不认')
  assert.equal(extractLooseMediaEvidence(logText({
    callTime: t, text: mojibakePath('a/b.wav'), resultCallId: 'call-other',
  })).length, 0, 'callId 不匹配不认')
})

test('R6 端到端：乱码路径复原 + 裸名兜底 + 同名副本都收，窗口外老文件挡住', async () => {
  const f = makeFixture()
  try {
    const scope = await resolveSessionScope(configOf(f), 'session-test', [f.root])
    const rels = (scope.relPaths ?? []).map((p) => String(p).replace(/\\/g, '/'))
    assert.ok(rels.some((p) => p.endsWith('项目/audio/sfx.wav')), '乱码路径要能复原')
    assert.ok(rels.some((p) => p.endsWith('项目/audio/narration.wav')), '裸名兜底要命中主目录')
    assert.ok(rels.some((p) => p.endsWith('副本/story/audio/narration.wav')), '同名不同路径要各自保留')
    assert.ok(!rels.some((p) => p.includes('旧批')), '窗口外的同名老文件不能被兜底吸进来')

    const media = await scanGallery(configOf(f), 'media', 'session', 'session-test', 1)
    const names = (media.items ?? []).map((x) => String(x.relPath).replace(/\\/g, '/'))
    assert.ok(names.some((p) => p.endsWith('项目/audio/sfx.wav')), '面板上要真的出现')
    assert.ok(names.some((p) => p.endsWith('narration.wav')))
    assert.ok(!names.some((p) => p.includes('旧批')))
  } finally {
    fs.rmSync(f.base, { recursive: true, force: true })
  }
})

test('R7 零回归：精确白名单仍在，两条旁路都挂在同一个窗口门槛上', () => {
  assert.equal(RESULT_MEDIA_WINDOW_MS, 30 * 60 * 1000)
  assert.ok(SCAN_SRC.includes('extractResultMediaFiles(text)'), '11-26 的精确配对不能被替换掉')
  assert.ok(SCAN_SRC.includes('repairMojibakeMediaPath(bad, roots)'), '乱码复原要接线')
  assert.ok(SCAN_SRC.includes('buildBareMediaIndex(roots, resultMediaExt, ev.callTime)'), '裸名兜底要接线（带 freshAfter）')
  assert.ok(SCAN_SRC.includes('hit.at >= freshAfter'),
    '命令晚于索引建立时必须重建缓存，否则新音频被旧索引挡住')
  assert.ok(!SCAN_SRC.includes('if (bareIndex === null)'),
    '不能再用「只建一次」的旧写法，那样同一次扫描里后面的新命令会失效')
  assert.ok(SCAN_SRC.includes('Math.abs(st.mtimeMs - callTime) > RESULT_MEDIA_WINDOW_MS'),
    '窗口门槛必须在 addResultMedia 里真实生效')
  assert.ok(SCAN_SRC.includes('await mergeResultMedia(logText)'), '主日志要 await')
  assert.ok(SCAN_SRC.includes('await mergeResultMedia(subText)'), '子会话日志也要 await')
})
