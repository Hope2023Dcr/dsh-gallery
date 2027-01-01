/**
 * v0.16.0 「保存片段 HTTP 500」回归（老板 2026-11-13 12:15 截图实测，视频音频同时失败）。
 *
 * 根因：Host 把临时输出写成 `xxx.mp4.tmp-<pid>-<ts>`，**扩展名被吞掉了**。
 * ffmpeg 靠扩展名推断输出容器，直接报
 *   "Unable to choose an output format ... use a standard extension"
 * → crop-failed → HTTP 500。原来的 crop-media.test.mjs 一直用干净的
 * `cut.mp4` 直调 cropMediaFile，根本没走 Host 的临时命名，所以没拦住。
 *
 * 这里**走真链路**：Host 的 tmpPathFor → cropMediaFile → rename → ffprobe，
 * 视频和音频各跑一遍；并留一个「坏命名确实失败」的对照钉死根因。
 */
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import fs from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

import { tmpPathFor } from '../host/derive.js'
import { cropMediaFile, findFfmpeg, findFfprobe, probeDuration } from '../host/trim.js'
import { HTTP_SRC } from './_http-src.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const http = HTTP_SRC
const client = readFileSync(path.join(ROOT, 'client.js'), 'utf8')

function run(bin, args) {
  const r = spawnSync(bin, args, { encoding: 'utf8', windowsHide: true })
  if (r.status !== 0) throw new Error(`${bin} exit ${r.status}: ${String(r.stderr).slice(-500)}`)
  return r.stdout
}

const ffmpeg = await findFfmpeg()
const ffprobe = await findFfprobe(ffmpeg)

// 2026-12-03 换机：原先在模块顶层 `assert.ok(ffprobe !== null)` 硬断言，
// 本机没装 ffmpeg/ffprobe（旧机在 G:/Program Files/ffmpeg）时整份文件直接崩，
// 连带把纯源码契约用例也拖红。改为「真实二进制缺失时只跳过跑真链路的三条」，
// 与 crop-media.test.mjs 的 skip 口径一致，不制造假失败。
const canRunReal = ffprobe !== null && spawnSync(ffmpeg, ['-version'], { windowsHide: true }).status === 0
const skipReal = canRunReal ? false : '本机没有可用的 ffmpeg/ffprobe，跳过真实链路用例'

const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-crop-host-'))
after(async () => { await fs.rm(dir, { recursive: true, force: true }) })

const mp4 = path.join(dir, 'fixture.mp4')
const mp3 = path.join(dir, 'fixture.mp3')
if (canRunReal) {
  run(ffmpeg, ['-y', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi',
    '-i', 'testsrc=size=160x120:rate=25', '-t', '6',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-g', '25', mp4])
  run(ffmpeg, ['-y', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi',
    '-i', 'sine=frequency=440:duration=4', '-c:a', 'libmp3lame', mp3])
}

// ---- 1. 真函数命名契约 ----
test('tmpPathFor 保留扩展名（含中文名 / 大写扩展 / 目录带点）', () => {
  assert.equal(tmpPathFor('G:/a/裁剪-卖炭翁.mp4', 'x'), 'G:/a/裁剪-卖炭翁.tmp-x.mp4')
  assert.equal(tmpPathFor('G:/a/口播.MP3', 'x'), 'G:/a/口播.tmp-x.MP3')
  assert.equal(tmpPathFor('G:/a.b/无扩展名', 'x'), 'G:/a.b/无扩展名.tmp-x')
  assert.equal(path.extname(tmpPathFor('G:/a/x.mp4', 'x')), '.mp4')
  assert.notEqual(tmpPathFor('G:/a/x.mp4'), tmpPathFor('G:/a/x.mp4'), '默认 tag 应能区分并发')
})

// ---- 2. Host 链路：视频 ----
test('视频：tmpPathFor → cropMediaFile → rename → ffprobe 时长正确', { skip: skipReal }, async () => {
  const finalAbs = path.join(dir, '裁剪-卖炭翁_20261113-121500.mp4')
  const tmpAbs = tmpPathFor(finalAbs, 'unit')
  assert.equal(path.extname(tmpAbs), '.mp4')
  const r = await cropMediaFile({ ffmpeg, src: mp4, start: 1.5, end: 4, out: tmpAbs, outExt: 'mp4', kind: 'video' })
  assert.ok(['copy', 'reencode', 'copy-keyframe'].includes(r.mode), `mode 异常：${r.mode}`)
  await fs.rename(tmpAbs, finalAbs)
  const got = await probeDuration(ffprobe, finalAbs)
  assert.ok(got !== null && Math.abs(got - 2.5) <= 0.35, `期望 2.5s，实际 ${got}`)
})

// ---- 3. Host 链路：音频 ----
test('音频：tmpPathFor → cropMediaFile → rename → ffprobe 时长正确', { skip: skipReal }, async () => {
  const finalAbs = path.join(dir, '裁剪-口播_20261113-121500.MP3')
  const tmpAbs = tmpPathFor(finalAbs, 'unit')
  assert.equal(path.extname(tmpAbs), '.MP3')
  const r = await cropMediaFile({ ffmpeg, src: mp3, start: 1, end: 3, out: tmpAbs, outExt: 'mp3', kind: 'audio' })
  assert.ok(['copy', 'reencode', 'copy-keyframe'].includes(r.mode), `mode 异常：${r.mode}`)
  await fs.rename(tmpAbs, finalAbs)
  const got = await probeDuration(ffprobe, finalAbs)
  assert.ok(got !== null && Math.abs(got - 2) <= 0.3, `期望 2s，实际 ${got}`)
})

// ---- 4. 坏命名对照组：钉死根因，防有人改回 .tmp 后缀 ----
test('坏命名（xxx.mp4.tmp-x）确实会让 ffmpeg 无法推断容器', { skip: skipReal }, async () => {
  const bad = path.join(dir, 'bad.mp4.tmp-unit')
  await assert.rejects(
    () => cropMediaFile({ ffmpeg, src: mp4, start: 0.5, end: 2, out: bad, outExt: 'mp4', kind: 'video' }),
    (e) => /ffmpeg exit/.test(String(e.message)) && /Unable to choose an output format|Unable to find a suitable output format/.test(String(e.message)),
    '若这条不再失败，说明 ffmpeg 行为变了，需重新评估命名契约',
  )
})

// ---- 5. 源码契约：Host 必须走真函数；错误原因要能传到前端 ----
test('Host 用 tmpPathFor，且 callHost 把 error.message 带出来', () => {
  assert.match(http, /import \{[^}]*tmpPathFor[^}]*\} from '\.{1,2}\/derive\.js'/, 'http.js 未导入 tmpPathFor')
  assert.match(http, /const tmpAbs = tmpPathFor\(outAbs\)/, 'Host 未走真函数（可能又漂移回内联拼接）')
  assert.doesNotMatch(http, /\$\{outAbs\}\.tmp-/, '仍存在把 .tmp 追加到扩展名之后的旧写法')
  assert.match(client, /await response\.text\(\)/, 'callHost 未读取错误响应体')
  assert.match(client, /parsed\?\.error\?\.message/, 'callHost 未取 Host 的 error.message')
  assert.match(client, /HTTP \$\{response\.status\}: \$\{detail\}/, '错误信息仍只剩状态码')
})
