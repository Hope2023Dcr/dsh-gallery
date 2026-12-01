// v1.5.0 隐私：浏览记录 TTL 清扫 + clearState 的安全契约
import test from 'node:test'
import assert from 'node:assert/strict'
import { promises as fsp } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { readFileSync } from 'node:fs'

import { sweepContext, contextFilePath } from '../host/context.js'
import { DEFAULTS } from '../host/constants.js'

const httpJs = readFileSync(new URL('../host/http.js', import.meta.url), 'utf8')
const clientJs = readFileSync(new URL('../client.js', import.meta.url), 'utf8')

async function makeCtx(recent, extra = {}) {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'dsh-privacy-'))
  const settingsFile = path.join(dir, 'dsh-gallery.json')
  const file = contextFilePath(settingsFile)
  await fsp.writeFile(file, JSON.stringify({ schema: 2, updatedAt: Date.now(), panel: {}, recent, item: null, ...extra }), 'utf8')
  return { dir, settingsFile, file }
}

const HOUR = 3600 * 1000

test('contextTtlHours 默认是 0（不自动清用户数据）', () => {
  assert.equal(DEFAULTS.contextTtlHours, 0, '默认值不是 0 会在用户不知情时删掉浏览记录')
})

test('sweepContext：TTL<=0 一律不动文件', async () => {
  const { dir, settingsFile, file } = await makeCtx([{ relPath: 'old.png', updatedAt: Date.now() - 999 * HOUR }])
  const before = await fsp.readFile(file, 'utf8')
  assert.equal((await sweepContext(settingsFile, 0)).removed, 0)
  assert.equal((await sweepContext(settingsFile, -1)).removed, 0)
  assert.equal(await fsp.readFile(file, 'utf8'), before, 'TTL 为 0 时文件被改动了')
  await fsp.rm(dir, { recursive: true, force: true })
})

test('sweepContext：只删过期，没时间戳的一律保留（宁可少删）', async () => {
  const now = Date.now()
  const { dir, settingsFile, file } = await makeCtx([
    { relPath: 'ancient.png', updatedAt: now - 10 * HOUR },
    { relPath: 'fresh.png', updatedAt: now - 1 * HOUR },
    { relPath: 'noStamp.png' },
  ])
  const r = await sweepContext(settingsFile, 5)
  assert.equal(r.removed, 1)
  assert.equal(r.kept, 2)
  const after = JSON.parse(await fsp.readFile(file, 'utf8'))
  assert.deepEqual(after.recent.map((x) => x.relPath), ['fresh.png', 'noStamp.png'])
  assert.equal(after.schema, 2, 'schema 字段被弄丢了')
  await fsp.rm(dir, { recursive: true, force: true })
})

test('sweepContext：文件不存在 / 格式坏都不抛错', async () => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'dsh-privacy-bad-'))
  const settingsFile = path.join(dir, 'dsh-gallery.json')
  assert.equal((await sweepContext(settingsFile, 5)).removed, 0)
  await fsp.writeFile(contextFilePath(settingsFile), '{不是 json', 'utf8')
  assert.equal((await sweepContext(settingsFile, 5)).removed, 0)
  await fsp.rm(dir, { recursive: true, force: true })
})

test('clearState：必须是两阶段（dryRun 报数 + digest 校验）', () => {
  const block = httpJs.slice(httpJs.indexOf("if (op === 'clearState') {"), httpJs.indexOf("if (op === 'groupMore') {"))
  assert.ok(block.length > 0, '找不到 clearState 的实现')
  assert.ok(block.includes('if (body?.dryRun !== false)'), 'dryRun 逻辑丢了：会一点就真删')
  assert.ok(block.includes('digest'), '没有 digest 校验')
  assert.ok(block.includes("createHash('sha1')"), 'digest 算法丢了')
  assert.ok(block.includes('digest-mismatch'), 'digest 不匹配时没有拒绝')
  // 白名单：不接受任意 scope
  assert.ok(block.includes("const single = ['context', 'labels', 'frames', 'feedback', 'marks']"), 'scope 白名单丢了')
  assert.ok(block.includes("asked === 'annotations'"), 'annotations 组合口径丢了')
})

test('clearState：只清登记文件，绝不碰资产文件', () => {
  const block = httpJs.slice(httpJs.indexOf("if (op === 'clearState') {"), httpJs.indexOf("if (op === 'groupMore') {"))
  // 唯一的 rm 必须是 context 文件
  const rms = block.match(/fsp\.rm\([^)]*\)/g) ?? []
  assert.equal(rms.length, 1, `rm 出现了 ${rms.length} 次，只该删浏览记录`)
  assert.ok(rms[0].includes('contextFilePath'), '删的不是浏览记录文件')
  // 不允许出现删资产目录的操作
  assert.ok(!block.includes('rmdir'), '出现了 rmdir')
  assert.ok(!block.includes('unlink('), '出现了 unlink')
  // 其余四类走「写空结构」，保留 schema
  assert.ok(block.includes("JSON.stringify({ schema: 1, [name]: {} }, null, 2)"), '清空方式不是写空结构')
})

test('前端：清空全部标注必须点两次才发请求', () => {
  assert.ok(clientJs.includes("if (clearArm !== 'annotations')"), '少了arming 判断，一次点击就会删标注')
  assert.ok(clientJs.includes("setPrivacyNote(t('privacyArmHint'))"), '缺少「什么都没动」的提示')
  assert.ok(clientJs.includes("callHost('clearState', { scope, dryRun: true })"), '前端没有先 dryRun')
  assert.ok(clientJs.includes('digest: dry.digest'), '前端没回传 digest')
})
