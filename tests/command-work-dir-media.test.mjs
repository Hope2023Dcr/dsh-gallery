/**
 * 2026-12-01：渲染命令只打印日志路径、媒体名等 present 才出现 →
 * 视频已经落盘，资产台却要等几十分钟才显示。
 *
 * 修法只认「BASH_TOOLS 命令里明确 cd 过的工作目录」，再按命令时刻
 * ±RESULT_MEDIA_WINDOW_MS 找该目录里真实新写出的媒体，按精确路径并入。
 * 不在结果文本里猜文件名，不做无条件目录级放宽。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import {
  extractCommandWorkDirs,
  RESULT_MEDIA_WINDOW_MS,
  resolveSessionScope,
  scanGallery,
} from '../host/scan.js'

const SCAN_SRC = fs.readFileSync(new URL('../host/scan.js', import.meta.url), 'utf8')

function posixOf(abs) {
  return '/' + abs.replace(/\\/g, '/').replace(/^([A-Za-z]):/, (_, d) => d.toLowerCase())
}

function logLines({ callTime, workDir, tool = 'ops_bash', hint = true, style = 'posix' }) {
  const dir = style === 'posix' ? posixOf(workDir) : workDir
  const cmd = hint
    ? `cd "${dir}" && bash "$SK/explainer/tools/render.sh" film ep2-v8 outputs 2>&1 | tail -3`
    : `cd "${dir}" && ls -la`
  const resultText = `  share: 12.1 MB\r\n日志: ${path.join(workDir, 'outputs', 'run.log')}\r\n[status: completed, exit code: 0]`
  return [
    JSON.stringify({ type: 'session', version: 4, id: 'session-test', createdAt: callTime - 60_000 }),
    JSON.stringify({
      type: 'tool/call', time: callTime,
      data: { name: tool, callId: 'call-1', arguments: JSON.stringify({ command: cmd }) },
    }),
    JSON.stringify({
      type: 'tool/result', time: callTime + 10_000,
      data: {
        message: {
          source: { callId: 'call-1' }, toolCallId: 'call-1',
          content: [{ type: 'text', text: resultText }],
        },
      },
    }),
  ].join('\n')
}

function makeFixture() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-workdir-'))
  const outRoot = path.join(base, '产出根')
  const workDir = path.join(outRoot, 'p4-v8')
  const outputs = path.join(workDir, 'outputs')
  const renders = path.join(workDir, 'film', 'renders')
  const other = path.join(outRoot, 'other')
  for (const d of [outputs, renders, other]) fs.mkdirSync(d, { recursive: true })

  const callTime = Date.now() - 5 * 60_000
  const put = (p, mtime) => {
    fs.writeFileSync(p, Buffer.alloc(2048, 7))
    const t = new Date(mtime)
    fs.utimesSync(p, t, t)
  }
  // 刚写出的视频：一个在主输出目录，一个在两级子目录
  put(path.join(outputs, 'ep2-v8-share.mp4'), callTime + 60_000)
  put(path.join(renders, 'ep2-v8.mp4'), callTime + 90_000)
  // 老视频 + 无关目录新视频：都必须挡掉
  put(path.join(outputs, 'old.mp4'), callTime - 3 * 24 * 3600 * 1000)
  put(path.join(other, 'new.mp4'), callTime + 30_000)

  const sessGroup = path.join(base, 'grp')
  const sessDir = path.join(sessGroup, 'group1', 'session-test')
  fs.mkdirSync(sessDir, { recursive: true })
  const logText = logLines({ callTime, workDir })
  fs.writeFileSync(path.join(sessDir, 'session.v4.jsonl.zstd'),
    zstdCompressSync(Buffer.from(logText, 'utf8')))

  const settingsFile = path.join(base, 'settings.json')
  fs.writeFileSync(settingsFile, JSON.stringify({ roots: [outRoot.replace(/\\/g, '/')] }))
  return { base, outRoot, workDir, sessGroup, settingsFile, callTime, logText }
}

function configOf(f) {
  return {
    roots: [f.outRoot.replace(/\\/g, '/')],
    settingsFile: f.settingsFile,
    sessionsDir: f.sessGroup,
  }
}

test('时间窗口常量沿用 30 分钟', () => {
  assert.equal(RESULT_MEDIA_WINDOW_MS, 30 * 60 * 1000)
})

test('POSIX / Windows 两种 cd 路径都能识别；非媒体命令与非命令工具不认', () => {
  const f = makeFixture()
  try {
    const posix = extractCommandWorkDirs(f.logText)
    assert.equal(posix.size, 1, 'POSIX /g/... 要认出来')
    const got = [...posix.values()][0]
    assert.equal(path.resolve(got.dir), path.resolve(f.workDir))
    assert.equal(got.at, f.callTime)

    assert.equal(extractCommandWorkDirs(logLines({
      callTime: f.callTime, workDir: f.workDir, style: 'win',
    })).size, 1, 'Windows 原生路径也要认')
    assert.equal(extractCommandWorkDirs(logLines({
      callTime: f.callTime, workDir: f.workDir, hint: false,
    })).size, 0, '纯 ls 不算媒体命令')
    assert.equal(extractCommandWorkDirs(logLines({
      callTime: f.callTime, workDir: f.workDir, tool: 'write',
    })).size, 0, '非命令工具不认')
  } finally {
    fs.rmSync(f.base, { recursive: true, force: true })
  }
})

test('端到端：命令结束后立刻能在当前对话看到视频，老视频与无关目录不进', async () => {
  const f = makeFixture()
  try {
    const scope = await resolveSessionScope(configOf(f), 'session-test', [f.outRoot])
    const rels = (scope.relPaths ?? []).map((p) => String(p).replace(/\\/g, '/'))
    assert.ok(rels.some((p) => p.endsWith('outputs/ep2-v8-share.mp4')), '主输出目录视频要进精确白名单')
    assert.ok(rels.some((p) => p.endsWith('film/renders/ep2-v8.mp4')), '两级子目录视频也要进')
    assert.ok(!rels.some((p) => p.endsWith('old.mp4')), '30 分钟外的老视频必须挡掉')
    assert.ok(!rels.some((p) => p.startsWith('other/')), '无关目录不能进')

    const media = await scanGallery(configOf(f), 'media', 'session', 'session-test', 1)
    const names = (media.items ?? []).map((x) => String(x.relPath).replace(/\\/g, '/'))
    assert.ok(media.total >= 2, '两条新视频都要出现')
    assert.ok(names.some((p) => p.endsWith('outputs/ep2-v8-share.mp4')))
    assert.ok(names.some((p) => p.endsWith('film/renders/ep2-v8.mp4')))
    // old.mp4 的 birthtime 在本测试里是「刚创建」，既有同目录放宽（isFreshSince
    // 取 mtime/birthtime 较大者）会放进列表 —— 与 result-media-files.test.mjs
    // 里已注明的夹具特性一致；真实磁盘老文件的 birthtime 也是老的，不会混入。
    assert.ok(!names.some((p) => p.startsWith('other/')))
  } finally {
    fs.rmSync(f.base, { recursive: true, force: true })
  }
})

test('接线守卫：主日志与子会话都接了新提取器，时间窗仍生效', () => {
  assert.ok(SCAN_SRC.includes('await mergeCommandWorkMedia(logText)'), '主日志要接')
  assert.ok(SCAN_SRC.includes('await mergeCommandWorkMedia(subText)'), '子会话日志要接')
  assert.ok(SCAN_SRC.includes('Math.abs(st.mtimeMs - callTime) > RESULT_MEDIA_WINDOW_MS'),
    '时间窗口判据要真实生效')
  assert.ok(SCAN_SRC.includes('if (depth > 3) return'), '子目录深度要有上限')
})
