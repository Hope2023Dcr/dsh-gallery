/**
 * v0.16.1 粘贴 / 裁剪产物归属回归测试。
 *
 * 背景（2026-11-13 老板实测）：
 *   粘贴和裁剪的文件**确实落盘了**，但全局资产里看不到 —— 因为画廊按「会话日志里
 *   出现过的路径」分组，派生资产不在日志里，全掉进 5000+ 条的「未归类」池底部。
 *   同一份登记同时解决「归到当前对话」与「自动标素材(input)」。
 *
 * 钉死四件事：
 *   1. Host 五个派生 op（pasteImage/pasteFile/pasteFiles/cropImage/cropMedia）落盘后都登记
 *   2. 前端裁剪 / 选段调用必须带 sessionId（不带 == 没登记）
 *   3. 登记为 kind:'paste'|'crop' 的条目：归当前对话组、category=input、不带假 frameOf
 *   4. 截帧（无 kind / 无 category）行为不变：intermediate + 带 frameOf
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { registerFrame } from '../host/frames.js'
import { scanGallery } from '../host/scan.js'
import { extractSessionTitle, extractSessionTitleFast } from '../host/session-index.js'
import { HTTP_SRC } from './_http-src.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3])

test('静态：五个派生 op 落盘后都登记归属', () => {
  const http = HTTP_SRC
  for (const op of ['pasteImage', 'pasteFile', 'pasteFiles', 'cropImage', 'cropMedia']) {
    assert.ok(http.includes(`if (op === '${op}')`), `Host 缺少 op ${op}`)
  }
  // 每个 op 段内都要调 registerDerivedAsset（pasteFiles 在循环里）
  const calls = http.match(/registerDerivedAsset\(opts,/g) ?? []
  assert.ok(calls.length >= 5, `registerDerivedAsset 调用次数不足（实际 ${calls.length}）`)
  assert.ok(http.includes("kind: 'paste'"), '粘贴没有标 kind:paste')
  assert.ok(http.includes("kind: 'crop'"), '裁剪没有标 kind:crop')
  assert.ok(http.includes("category: 'input'"), '派生资产没有标素材(input)')
  // 标题 / 创建时间要能自己补齐，不能只靠前端传
  assert.ok(http.includes('sessionMetaOf'), '缺少 Host 侧会话标题兜底')
})

test('静态：前端裁剪与选段都带落点 sessionId', () => {
  const client = read('client.js')
  // v0.16.2：不再固定用槽位 sessionId，改成「图片/视频来源组优先」
  assert.match(client, /callHost\('cropImage', \{\s*path: relPath, data: base64,\s*sessionId: originSid !== '' \? originSid : pasteTargetSid\(\)/, '图片裁剪必须带来源组 sessionId，产物才会落到对的对话')
  assert.match(client, /callHost\('cropMedia', \{[^}]*sessionId:/s, '音视频选段没带 sessionId')
})

test('端到端：粘贴产物归当前对话组、标素材、不带假 frameOf', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-derived-'))
  try {
    const root = path.join(dir, 'assets')
    const sessions = path.join(dir, 'sessions')
    fs.mkdirSync(root, { recursive: true })
    fs.mkdirSync(sessions, { recursive: true })
    const settingsFile = path.join(dir, 'dsh-gallery.json')
    fs.writeFileSync(settingsFile, JSON.stringify({ roots: [root] }), 'utf8')

    const pasteRel = '粘贴_20261113-133924.png'
    const cropRel = '裁剪-粘贴_20261113-133924_20261113-134041.png'
    fs.writeFileSync(path.join(root, pasteRel), PNG)
    fs.writeFileSync(path.join(root, cropRel), PNG)
    for (const [rel, kind] of [[pasteRel, 'paste'], [cropRel, 'crop']]) {
      await registerFrame(settingsFile, {
        relPath: rel,
        kind,
        category: 'input',
        sessionId: 'session-test',
        sessionTitle: '当前对话',
        sessionCreatedAt: 1700000000000,
      })
    }

    const config = { settingsFile, sessionsDir: sessions, windowHours: 24 * 366 }
    const global = await scanGallery(config, 'image', 'global', 'session-test', 1)
    const group = global.groups.find((g) => g.sessionId === 'session-test')
    assert.ok(group !== undefined, '粘贴/裁剪产物没挂回当前对话，掉进「未归类」了')
    assert.equal(group.isCurrent, true, '当前对话组应标记 isCurrent')
    assert.equal(global.groups[0].isCurrent, true, '当前对话组仍须置顶')
    for (const rel of [pasteRel, cropRel]) {
      const card = group.files.find((f) => f.relPath === rel)
      assert.ok(card !== undefined, `当前对话组里找不到 ${rel}`)
      assert.equal(card.category, 'input', `${rel} 应标「素材」(input)`)
      assert.equal(card.frameOf, undefined, `${rel} 不该带 frameOf（会显示假来源视频）`)
    }

    const inSession = await scanGallery(config, 'image', 'session', 'session-test', 1)
    for (const rel of [pasteRel, cropRel]) {
      const hit = inSession.items.find((it) => it.relPath === rel)
      assert.ok(hit !== undefined, `当前对话视图里看不到 ${rel}`)
      assert.equal(hit.category, 'input', `${rel} 在当前对话视图也应标素材`)
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('回归：截帧行为不变（intermediate + 带 frameOf）', async () => {  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-frame-keep-'))
  try {
    const root = path.join(dir, 'assets')
    const sessions = path.join(dir, 'sessions')
    fs.mkdirSync(root, { recursive: true })
    fs.mkdirSync(sessions, { recursive: true })
    const settingsFile = path.join(dir, 'dsh-gallery.json')
    fs.writeFileSync(settingsFile, JSON.stringify({ roots: [root] }), 'utf8')

    const frameRel = 'clip_帧_00-01-00-000.png'
    fs.writeFileSync(path.join(root, 'clip.mp4'), Buffer.from('fake-video'))
    fs.writeFileSync(path.join(root, frameRel), PNG)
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
    const card = group.files.find((f) => f.relPath === frameRel)
    assert.equal(card.category, 'intermediate', '截帧应仍是过程稿')
    assert.equal(card.frameOf.timecode, '00-01-00-000', '截帧来源被改坏了')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('标题提取：省内存版与原版结果一致（标题不在开头也不在末尾）', () => {
  const mk = (title) => JSON.stringify({ type: 'session/title', data: { title } })
  // 模拟真实日志：标题事件埋在 9.8 万字符处，前后都是大段普通事件
  const filler = (n) => JSON.stringify({ type: 'message', data: { text: 'x'.repeat(200) } }) + '\n'
  let log = ''
  while (log.length < 90000) log += filler()
  log += mk('验证Qwen Image遮罩局部重绘工作流') + '\n'
  while (log.length < 200000) log += filler()
  log += mk('改过的标题') + '\n'

  assert.equal(extractSessionTitleFast(log), '改过的标题', '省内存版没取到最后一个标题')
  assert.equal(extractSessionTitleFast(log), extractSessionTitle(log), '两个实现结果不一致')
  assert.equal(extractSessionTitleFast(''), '')
  assert.equal(extractSessionTitleFast('没有标题事件\n'), '')
  // 超长单行（整个会话塞一行）不应被当成标题行解析
  assert.equal(extractSessionTitleFast(JSON.stringify({ type: 'session/title', data: { title: 'y'.repeat(9000) } })), '')
})
