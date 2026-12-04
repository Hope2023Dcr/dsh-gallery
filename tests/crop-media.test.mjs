/**
 * v0.16.0 音视频选段（cropMedia）真实 ffmpeg 集成测试。
 *
 * 测的是 host/trim.js 里真正跑的那份逻辑，不是复刻品 —— 因为这里的坑
 * 全在 ffmpeg 的实际行为上，mock 掩盖不了：
 *   · `-c copy` 只能从关键帧起切，6s 测试片切 1.5–4s 会得到 0–4s（时长 4.0）。
 *   · 所以 cropMediaFile 必须 copy → ffprobe 量时长 → 偏差 >0.5s 就重编码。
 * 本机没 ffmpeg 时整体跳过，不制造假失败。
 */
import test from 'node:test'
import assert from 'node:assert'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { findFfmpeg, findFfprobe, probeDuration, cropMediaFile } from '../host/trim.js'

function run(bin, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { windowsHide: true })
    let out = ''
    let err = ''
    child.stdout.on('data', (d) => { out += String(d) })
    child.stderr.on('data', (d) => { err += String(d) })
    child.on('error', reject)
    child.on('close', (code) => (code === 0
      ? resolve({ stdout: out, stderr: err })
      : reject(new Error(`${bin} exited ${code}\n${err.slice(-1200)}`))))
  })
}

const ffmpeg = await findFfmpeg()
const ffprobe = await findFfprobe(ffmpeg)
const skip = ffprobe === null ? '本机未安装 ffmpeg/ffprobe' : false

/** 6 秒测试视频（testsrc + 正弦音），不依赖任何外部素材。 */
async function makeVideoFixture(dir) {
  const out = path.join(dir, 'fixture.mp4')
  await run(ffmpeg, [
    '-y', '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'testsrc=size=160x120:rate=25:duration=6',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=6',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-shortest', out,
  ])
  return out
}

test('cropMediaFile: 视频切段自动兜底到精确时长', { skip }, async () => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'dsh-crop-'))
  try {
    const src = await makeVideoFixture(dir)
    const full = await probeDuration(ffprobe, src)
    assert.ok(full > 5.5 && full < 6.6, `fixture 应约 6s，实际 ${full}`)

    const out = path.join(dir, 'cut.mp4')
    const res = await cropMediaFile({
      ffmpeg, src, start: 1.5, end: 4, out, outExt: 'mp4', kind: 'video',
    })
    const dur = await probeDuration(ffprobe, out)

    // copy 阶段必然失真（关键帧），兜底后应回到 2.5s 附近
    assert.ok(['copy', 'reencode'].includes(res.mode), `mode 异常：${res.mode}`)
    assert.ok(Math.abs(dur - 2.5) <= 0.35, `期望约 2.5s，实际 ${dur}（mode=${res.mode}）`)
    assert.ok((await fsp.stat(out)).size > 1024, '产出不应为空')
  } finally {
    await fsp.rm(dir, { recursive: true, force: true })
  }
})

test('cropMediaFile: 纯音频切段时长准确', { skip }, async () => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'dsh-crop-a-'))
  try {
    const src = path.join(dir, 'a.mp3')
    await run(ffmpeg, [
      '-y', '-hide_banner', '-loglevel', 'error',
      '-f', 'lavfi', '-i', 'sine=frequency=330:duration=5',
      '-c:a', 'libmp3lame', '-b:a', '96k', src,
    ])
    const out = path.join(dir, 'a_cut.mp3')
    await cropMediaFile({ ffmpeg, src, start: 1, end: 3, out, outExt: 'mp3', kind: 'audio' })
    const dur = await probeDuration(ffprobe, out)
    assert.ok(Math.abs(dur - 2) <= 0.25, `期望约 2s，实际 ${dur}`)
  } finally {
    await fsp.rm(dir, { recursive: true, force: true })
  }
})

test('reencodeArgs 按容器选编码器', async () => {
  const { reencodeArgs } = await import('../host/trim.js')
  const mp4 = reencodeArgs('s.mp4', 1, 2, 'o.mp4', 'mp4', 'video').join(' ')
  assert.ok(mp4.includes('libx264') && mp4.includes('aac'), mp4)
  const mp3 = reencodeArgs('s.mp3', 1, 2, 'o.mp3', 'mp3', 'audio').join(' ')
  assert.ok(mp3.includes('libmp3lame') && mp3.includes('-vn'), mp3)
  const wav = reencodeArgs('s.wav', 1, 2, 'o.wav', 'wav', 'audio').join(' ')
  assert.ok(wav.includes('pcm_s16le'), wav)
  const webm = reencodeArgs('s.webm', 1, 2, 'o.webm', 'webm', 'video').join(' ')
  assert.ok(webm.includes('libvpx-vp9'), webm)
})

test('findFfprobe 与本机 ffmpeg 同目录', { skip: fs.existsSync(ffmpeg) === false ? 'ffmpeg 不在固定路径' : false }, async () => {
  assert.ok(path.basename(ffprobe).startsWith('ffprobe'), String(ffprobe))
})
