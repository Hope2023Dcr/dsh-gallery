/**
 * v1.3.0 回环自动化回归：gallery_reply 工具 + Agent 批示回流 + 终稿高亮。
 *
 * 钉死的链路（坏一处就回退到「Agent 改完人找不到、重新框重新说」）：
 *   · gallery_reply 只读校验 relPath（非空 / 越界 / 不存在都不写）
 *   · 写进 feedback.json 的是 kind=agent-reply 的一次性批示，不是资产改动
 *   · 红线：只写待处理批示，不 ack、不发送、不 cancel
 *   · getPendingFeedback 带出批示字段，但草稿过滤掉 agent-reply（不把 Agent 自己的话发回去）
 *   · 高亮口径：这批新增（lastBatchAt）里的终稿，上限 3 张
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  buildReplyToolDefinition, renderReply, REPLY_TOOL_NAME,
} from '../host/tools.js'
import { readFeedback } from '../host/feedback.js'

function tmpCase(tag) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `dg-reply-${tag}-`))
  const root = path.join(dir, 'out')
  fs.mkdirSync(root, { recursive: true })
  fs.writeFileSync(path.join(root, 'new.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]))
  const settingsFile = path.join(dir, 'dsh-gallery.json')
  fs.writeFileSync(settingsFile, '{}', 'utf8')
  return { dir, root, settingsFile }
}

function defFor(settingsFile, root) {
  return buildReplyToolDefinition({ settingsFile, roots: [root] })
}

// ---------------- 契约 / schema ----------------

test('T1 第 4 个工具契约合规：名字固定、output.render 是函数、必填 relPath+text', () => {
  assert.equal(REPLY_TOOL_NAME, 'gallery_reply')
  const def = defFor('', '')
  assert.equal(def.name, 'gallery_reply')
  assert.equal(typeof def.execute, 'function')
  assert.equal(typeof def.output.render, 'function')
  assert.deepEqual(def.parameters.required, ['relPath', 'text'])
  assert.ok(def.description.includes('批示') && def.description.includes('验收'))
  // description 必须讲清红线：不替用户确认/清空/发送
  assert.ok(def.description.includes('不会替用户确认、清空或发送'))
})

test('T1 render 把批示渲染成人能读的话，且不承诺已自动发送', () => {
  const out = renderReply({}, { ok: true, relPath: 'a/new.png', text: 'logo 已放大', hint: 'x' })
  assert.equal(Array.isArray(out), true)
  const text = out[0].text
  assert.ok(text.includes('new.png'))
  assert.ok(text.includes('logo 已放大'))
  assert.ok(text.includes('用户点头核准前'))
  const err = renderReply({}, { ok: false, error: '找不到' })
  assert.ok(err[0].text.includes('失败'))
})

// ---------------- 写入 ----------------

test('T2 正常写入：kind=agent-reply 落进 feedback.json，带 replyOf / text / pending', async () => {
  const { dir, root, settingsFile } = tmpCase('ok')
  try {
    const r = await defFor(settingsFile, root).execute({
      relPath: 'new.png', text: '门头 logo 已放大，构图锁死', replyOf: 'old.png',
    })
    assert.equal(r.ok, true)
    assert.equal(r.error, undefined)
    const fb = await readFeedback(settingsFile)
    const item = fb.feedback['new.png']
    assert.ok(item, '批示应按 relPath 落盘')
    assert.equal(item.kind, 'agent-reply')
    assert.equal(item.status, 'pending')
    assert.equal(item.action, 'review-reply')
    assert.equal(item.replyOf, 'old.png')
    assert.equal(item.text, '门头 logo 已放大，构图锁死')
    assert.ok(item.markedAt > 0)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

test('T2 同一路径再写覆盖旧批示（一个资产一条当前批示，不攒矛盾）', async () => {
  const { dir, root, settingsFile } = tmpCase('overwrite')
  try {
    const def = defFor(settingsFile, root)
    await def.execute({ relPath: 'new.png', text: '第一版批示' })
    await def.execute({ relPath: 'new.png', text: '第二版批示' })
    const fb = await readFeedback(settingsFile)
    assert.equal(fb.feedback['new.png'].text, '第二版批示')
    assert.equal(Object.keys(fb.feedback).length, 1)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

test('T2 不传 replyOf 也能写，且不产生空字段', async () => {
  const { dir, root, settingsFile } = tmpCase('noreply')
  try {
    const r = await defFor(settingsFile, root).execute({ relPath: 'new.png', text: '改好了' })
    assert.equal(r.ok, true)
    const fb = await readFeedback(settingsFile)
    assert.equal('replyOf' in fb.feedback['new.png'], false)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

// ---------------- 路径校验（防挂错图 / 防恶意路径）----------------

test('T3 空 relPath / 空 text 被拒，且不落盘', async () => {
  const { dir, root, settingsFile } = tmpCase('empty')
  try {
    const def = defFor(settingsFile, root)
    assert.equal((await def.execute({ relPath: '', text: 'x' })).ok, false)
    assert.equal((await def.execute({ relPath: 'new.png', text: '' })).ok, false)
    const fb = await readFeedback(settingsFile)
    assert.deepEqual(fb.feedback, {})
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

test('T3 路径越界 / 不存在的文件被拒，不写反馈', async () => {
  const { dir, root, settingsFile } = tmpCase('badpath')
  try {
    const def = defFor(settingsFile, root)
    for (const bad of ['../../evil.png', 'nope.png', '/absolute/evil.png']) {
      const r = await def.execute({ relPath: bad, text: 'x' })
      assert.equal(r.ok, false, `${bad} 应被拒`)
      assert.ok(r.error.includes('找不到') || r.error.includes('越界'))
    }
    const fb = await readFeedback(settingsFile)
    assert.deepEqual(fb.feedback, {})
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

test('T3 超长 text 被截断到 2000 字（防滥用刷屏）', async () => {
  const { dir, root, settingsFile } = tmpCase('long')
  try {
    const long = '改'.repeat(3000)
    const r = await defFor(settingsFile, root).execute({ relPath: 'new.png', text: long })
    assert.equal(r.ok, true)
    const fb = await readFeedback(settingsFile)
    assert.equal(fb.feedback['new.png'].text.length, 2000)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

// ---------------- 红线 ----------------

test('T4 源码红线：gallery_reply 只写 feedback，不 ack、不 submit、不 cancel', async () => {
  const src = fs.readFileSync(new URL('../host/tools.js', import.meta.url), 'utf8')
  const start = src.indexOf('export function buildReplyToolDefinition')
  assert.ok(start > 0, '应存在 buildReplyToolDefinition')
  const end = src.indexOf('/**', start + 10)
  const body = src.slice(start, end === -1 ? undefined : end)
  assert.match(body, /setFeedback/, '应写 feedback')
  assert.doesNotMatch(body, /ackFeedback/, '绝不 ack')
  assert.doesNotMatch(body, /submit/, '绝不发送')
  assert.doesNotMatch(body, /cancel/, '绝不 cancel')
  assert.match(body, /isInside/, '写之前必须校验路径在产出根内')
})

test('T4 既有三个工具仍声明只读；注释区分第四个为唯一写入口', async () => {
  const src = fs.readFileSync(new URL('../host/tools.js', import.meta.url), 'utf8')
  assert.match(src, /gallery_find \/ gallery_context \/ gallery_regions 三个\*\*只读\*\*/)
  assert.match(src, /第四个工具 gallery_reply（2026-11-19）是唯一的写入口/)
})

// ---------------- 前端接线（源码级断言，防回退）----------------

test('T5 前端：批示卡片独立渲染、不进草稿序号、有核准/驳回入口', async () => {
  const src = fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  // 批示在 rows 构造里被跳过（不占 Annotation N）
  assert.match(src, /if \(it\.reply !== undefined && it\.reply !== null\) continue/)
  // 独立的批示区块
  assert.match(src, /dg-replyBlock/)
  assert.match(src, /data-gallery-reply-approve/)
  assert.match(src, /data-gallery-reply-reject/)
  // 草稿生成时把批示从 ack 路径里排掉
  assert.match(src, /Agent 批示不随普通草稿被清/)
  assert.match(src, /\.filter\(\(it\) => it\.reply === undefined \|\| it\.reply === null\)/)
})

test('T5 前端：高亮口径 = 这批新增 + 终稿 + 上限 3 张', async () => {
  const src = fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  assert.match(src, /freshFinalSet/)
  assert.match(src, /String\(it\?\.category \?\? ''\) !== 'final'/)
  assert.match(src, /fresh\.slice\(0, 3\)/, '高亮上限 3 张')
  assert.match(src, /mt < lastBatchAt - 5000/, '只认最近新增批次')
  assert.match(src, /dg-cardFreshFinal/)
  // 只认 added>0 的变动，避免删除/改标签也触发高亮
  assert.match(src, /Number\(c\?\.added\) > 0/)
})

test('T5 Host：getPendingFeedback 带出批示字段、草稿过滤掉 agent-reply', async () => {
  const src = fs.readFileSync(new URL('../host/http.js', import.meta.url), 'utf8')
  assert.match(src, /replyText: String\(item\.text \?\? ''\)/)
  assert.match(src, /!== 'agent-reply'/, '草稿应过滤 agent-reply')
})
