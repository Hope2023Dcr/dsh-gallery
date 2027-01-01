/**
 * v0.14.3 视频截帧回归测试。
 *
 * 钉死四件事：
 *   1. 不再触发浏览器下载 / 系统保存框（旧实现的 <a download> 必须消失）
 *   2. 帧时间码与文件名写清「哪个视频的哪一帧」
 *   3. 截帧登记能把它挂回当前对话，全局组与「当前对话」视图都看得到
 *   4. 反馈草稿正文带出帧来源，模型才知道反馈针对哪一帧
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  frameTimecode, makeFrameName, registerFrame, readFrames, deleteFrames,
} from '../host/frames.js'
import { scanGallery } from '../host/scan.js'
import { makeFeedback, renderFeedbackText } from '../host/feedback-text.js'
import { HTTP_SRC } from './_http-src.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')

test('静态：截帧不再走浏览器下载，改走 Host 的 saveFrame', () => {
  const client = read('client.js')
  assert.ok(!/a\.download\s*=/.test(client), '仍残留 <a download> 下载实现')
  assert.ok(client.includes("callHost('saveFrame'"), '客户端没有调用 saveFrame')
  assert.ok(client.includes('mediaGrabFrameSaved'), '缺少「已存入当前对话资产」提示')
  assert.ok(client.includes('frameOf: it.frameOf'), '反馈篮条目没有带出帧来源')

  const http = HTTP_SRC
  assert.ok(http.includes("if (op === 'saveFrame')"), 'Host 没有 saveFrame 路由')
  assert.ok(http.includes('0x89 && buf[1] === 0x50'), '缺少 PNG 魔数校验')
  assert.ok(http.includes('listCache.clear()'), '保存后没有清列表缓存，新资产不会立刻出现')

  const scan = read('host/scan.js')
  assert.ok(scan.includes('frameByRel'), '扫描没有读截帧登记')
  assert.ok(scan.includes('virtualOwner'), '截帧没有挂回所属会话')
  assert.ok(read('host/groups.js').includes('frameOf'), '分组明细没有透传帧来源')
})

test('帧时间码精确到毫秒，文件名带视频名与「帧」字样', () => {
  assert.equal(frameTimecode(0), '00-00-00-000')
  assert.equal(frameTimecode(60000), '00-01-00-000')
  assert.equal(frameTimecode(61500), '00-01-01-500')
  assert.equal(frameTimecode(3661001), '01-01-01-001')
  assert.equal(frameTimecode(-5), '00-00-00-000')

  const name = makeFrameName('卖斋翁_EP01_这是救命钱.mp4', 60000)
  assert.equal(name, '卖斋翁_EP01_这是救命钱_帧_00-01-00-000.png')
  assert.ok(makeFrameName('a:b?c.mp4', 1000).includes('_帧_'), '非法字符清洗后仍需带帧标记')
  assert.ok(!/[\\/:*?"<>|]/.test(makeFrameName('a:b?c|d.mp4', 1000)), '文件名仍含 Windows 非法字符')
  assert.notEqual(makeFrameName('v.mp4', 1000, '-2'), makeFrameName('v.mp4', 1000), '重复截帧应有后缀')
})

test('登记文件读写与删除；文件身份不随反馈篮清空而消失', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-frames-'))
  try {
    const settingsFile = path.join(dir, 'dsh-gallery.json')
    fs.writeFileSync(settingsFile, '{}')
    const frame = {
      relPath: 'clip_帧_00-01-00-000.png',
      sessionId: 'session-test',
      sessionTitle: '试片反馈',
      sessionCreatedAt: 1700000000000,
      videoRelPath: 'clip.mp4',
      videoName: 'clip.mp4',
      frameMs: 60000,
      timecode: '00-01-00-000',
    }
    const written = await registerFrame(settingsFile, frame)
    assert.equal(Object.keys(written).length, 1)
    const loaded = await readFrames(settingsFile)
    assert.equal(loaded.frames[frame.relPath].timecode, '00-01-00-000')
    assert.equal(loaded.frames[frame.relPath].sessionId, 'session-test')
    assert.ok(loaded.frames[frame.relPath].savedAt > 0)
    const cleaned = await deleteFrames(settingsFile, [frame.relPath])
    assert.equal(Object.keys(cleaned).length, 0)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('端到端：截帧出现在当前对话分组，且当前对话视图也可见', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-frame-scan-'))
  try {
    const root = path.join(dir, 'assets')
    const sessions = path.join(dir, 'sessions')
    fs.mkdirSync(root, { recursive: true })
    fs.mkdirSync(sessions, { recursive: true })
    const settingsFile = path.join(dir, 'dsh-gallery.json')
    fs.writeFileSync(settingsFile, JSON.stringify({ roots: [root] }), 'utf8')
    // 假视频 + 一张「刚截出来的」PNG（PNG 魔数即可，尺寸测量失败不影响分组）
    fs.writeFileSync(path.join(root, 'clip.mp4'), Buffer.from('fake-video'))
    const frameRel = 'clip_帧_00-01-00-000.png'
    fs.writeFileSync(path.join(root, frameRel), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]))
    await registerFrame(settingsFile, {
      relPath: frameRel,
      sessionId: 'session-test',
      sessionTitle: '试片反馈',
      sessionCreatedAt: 1700000000000,
      videoRelPath: 'clip.mp4',
      videoName: 'clip.mp4',
      frameMs: 60000,
      timecode: '00-01-00-000',
    })
    const config = { settingsFile, sessionsDir: sessions, windowHours: 24 * 366 }

    const global = await scanGallery(config, 'image', 'global', 'session-test', 1)
    const group = global.groups.find((g) => g.sessionId === 'session-test')
    assert.ok(group !== undefined, '截帧没被挂回当前对话，掉进历史资产了')
    const card = group.files.find((f) => f.relPath === frameRel)
    assert.ok(card !== undefined, '当前对话组里找不到截帧')
    assert.equal(card.frameOf.timecode, '00-01-00-000')
    assert.equal(card.frameOf.videoName, 'clip.mp4')
    assert.equal(card.category, 'intermediate', '截帧应归过程稿，可再手动改标签')
    assert.equal(global.groups[0].isCurrent, true, '当前对话组仍须置顶')

    const inSession = await scanGallery(config, 'image', 'session', 'session-test', 1)
    assert.ok(inSession.items.some((it) => it.relPath === frameRel), '当前对话视图里看不到截帧')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('反馈草稿带出帧来源，中英文都写清是哪段视频的哪一帧', () => {
  const frameOf = {
    videoName: 'clip.mp4', videoRelPath: 'clip.mp4',
    timecode: '00-01-00-000', frameMs: 60000,
  }
  const fb = makeFeedback({
    sessionId: 'session-test',
    items: [{ relPath: 'clip_帧_00-01-00-000.png', action: 'redo-one-dim', frameOf }],
  })
  const zh = renderFeedbackText(fb, { locale: 'zh' })
  assert.ok(zh.includes('帧来源：取自视频《clip.mp4》00-01-00-000'), '中文草稿缺帧来源')
  assert.ok(zh.includes('第 60000 毫秒'), '中文草稿缺毫秒精度')
  const en = renderFeedbackText(fb, { locale: 'en' })
  assert.ok(en.includes('Frame source: taken from "clip.mp4"'), '英文草稿缺帧来源')
  assert.ok(fb.items[0].frameOf.timecode === '00-01-00-000', 'makeItem 把帧来源丢了')
})
