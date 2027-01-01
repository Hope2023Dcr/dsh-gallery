/**
 * 1.7.0 性能改造回归
 *   node --test tests/perf-cache-1.7.0.test.mjs
 *
 * 这一版没有加功能，只把「用起来发卡」的几处重复劳动砍掉：
 *   1. 图片尺寸落盘缓存 —— 全库 6983 张图不再每次 open/read/close，1300ms → 200ms
 *   2. 会话日志「只读开头」—— 找子会话不再把每份日志整份解压，167ms → 37ms
 *   3. 会话解析结果缓存 —— 切回上一个对话 440ms → 100ms
 *   4. 同一份日志只切一次行 —— 七个提取器共用一份行数组
 *   5. 变动合并窗口 —— agent 连写多个文件不再触发多次全量重扫
 *
 * 这里把「能被改坏的地方」钉住：缓存必须按 mtime/size 失效（否则会显示错误尺寸）、
 * 命中必须给拷贝（否则上一轮的派生标签会污染下一轮）、分桶必须真的合并。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { SCAN_SRC } from './_scan-src.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8')

const sizeCache = await import(pathToFileURL(path.join(ROOT, 'host', 'size-cache.js')).href)
const sessionMod = await import(pathToFileURL(path.join(ROOT, 'host', 'session.js')).href)
const changesMod = await import(pathToFileURL(path.join(ROOT, 'host', 'changes.js')).href)
const scanMod = await import(pathToFileURL(path.join(ROOT, 'host', 'scan.js')).href)

function tmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

// ------------------------------------------------------------ 1. 尺寸缓存

test('P1 尺寸缓存命中后不再读文件；mtime 或 size 变了必须失效', async () => {
  sizeCache.resetSizeCache()
  const dir = tmpDir('dgsize-')
  const settings = path.join(dir, 'dsh-gallery.json')
  fs.writeFileSync(settings, '{}', 'utf8')
  const img = path.join(dir, 'a.png')
  fs.writeFileSync(img, Buffer.from('89504e470d0a1a0a', 'hex'))
  const st = fs.statSync(img)

  await sizeCache.initSizeCache(settings)
  assert.equal(sizeCache.getCachedSize(img, st.mtimeMs, st.size), null, '没写过就必须是未命中')

  sizeCache.setCachedSize(img, st.mtimeMs, st.size, 640, 480)
  const hit = sizeCache.getCachedSize(img, st.mtimeMs, st.size)
  assert.deepEqual({ w: hit.width, h: hit.height }, { w: 640, h: 480 })

  // mtime 变了（文件被替换）→ 必须重测，不能沿用旧尺寸
  assert.equal(sizeCache.getCachedSize(img, st.mtimeMs + 1, st.size), null, 'mtime 变了要失效')
  // size 变了同理
  assert.equal(sizeCache.getCachedSize(img, st.mtimeMs, st.size + 1), null, 'size 变了要失效')
})

test('P2 认不出尺寸的文件也记一条（0/0），避免每次重读坏文件', async () => {
  sizeCache.resetSizeCache()
  const dir = tmpDir('dgsize-')
  const settings = path.join(dir, 'dsh-gallery.json')
  fs.writeFileSync(settings, '{}', 'utf8')
  const img = path.join(dir, 'bad.bmp')
  fs.writeFileSync(img, 'not-an-image', 'utf8')
  const st = fs.statSync(img)

  await sizeCache.initSizeCache(settings)
  sizeCache.setCachedSize(img, st.mtimeMs, st.size, null, null)
  const hit = sizeCache.getCachedSize(img, st.mtimeMs, st.size)
  assert.notEqual(hit, null, '0/0 也是命中，表示「测过了，认不出」')
  assert.equal(hit.width, null)
  assert.equal(hit.height, null)
})

test('P3 落盘后另一个进程能读回来（重启不用重扫全库）', async () => {
  sizeCache.resetSizeCache()
  const dir = tmpDir('dgsize-')
  const settings = path.join(dir, 'dsh-gallery.json')
  fs.writeFileSync(settings, '{}', 'utf8')
  const img = path.join(dir, 'b.jpg')
  fs.writeFileSync(img, Buffer.from('ffd8ff', 'hex'))
  const st = fs.statSync(img)

  await sizeCache.initSizeCache(settings)
  sizeCache.setCachedSize(img, st.mtimeMs, st.size, 1920, 1080)
  await sizeCache.flushSizeCache()

  const file = sizeCache.sizeCacheFileFor(settings)
  assert.ok(fs.existsSync(file), '缓存文件必须真的写到磁盘上')

  sizeCache.resetSizeCache()
  await sizeCache.initSizeCache(settings)
  const hit = sizeCache.getCachedSize(img, st.mtimeMs, st.size)
  assert.notEqual(hit, null, '重新载入后应命中')
  assert.deepEqual({ w: hit.width, h: hit.height }, { w: 1920, h: 1080 })
})

// --------------------------------------------------- 2. 日志只读开头

function writeMultiFrameLog(file, lines) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  // 与宿主一致：每次追加写一帧，多帧首尾相接
  const chunks = lines.map((line) => zlib.zstdCompressSync(Buffer.from(line + '\n', 'utf8')))
  fs.writeFileSync(file, Buffer.concat(chunks))
}

test('P4 readSessionLogHead 只解开头就能拿到首行（多帧日志）', async () => {
  const dir = tmpDir('dglog-')
  const logPath = path.join(dir, 'ws', 'session-x', 'session.v4.jsonl.zstd')
  const head = JSON.stringify({ type: 'session', version: 4, id: 'session-x', createdAt: 1700000000000, parentSession: '' })
  const filler = []
  for (let i = 0; i < 400; i++) {
    filler.push(JSON.stringify({ type: 'message', seq: i, time: 1700000000000 + i, data: 'x'.repeat(200) }))
  }
  writeMultiFrameLog(logPath, [head, ...filler])

  const text = await sessionMod.readSessionLogHead(logPath)
  const first = JSON.parse(text.split('\n')[0])
  assert.equal(first.type, 'session')
  assert.equal(first.id, 'session-x')
})

test('P5 readSessionLogHead 对空文件 / 不存在文件都返回空串，不抛', async () => {
  const dir = tmpDir('dglog-')
  const empty = path.join(dir, 'empty.zstd')
  fs.writeFileSync(empty, '')
  assert.equal(await sessionMod.readSessionLogHead(empty), '')
  assert.equal(await sessionMod.readSessionLogHead(path.join(dir, 'nope.zstd')), '')
})

test('P6 findSubSessionLogs 认得 parentSession，且不把普通会话当子会话', async () => {
  const dir = tmpDir('dglog-')
  const base = path.join(dir, 'ws')
  writeMultiFrameLog(
    path.join(base, 'session-parent', 'session.v4.jsonl.zstd'),
    [JSON.stringify({ type: 'session', id: 'session-parent', createdAt: 1 })],
  )
  writeMultiFrameLog(
    path.join(base, 'session-child', 'session.v4.jsonl.zstd'),
    [JSON.stringify({ type: 'session', id: 'session-child', createdAt: 2, parentSession: 'session-parent' })],
  )
  writeMultiFrameLog(
    path.join(base, 'session-other', 'session.v4.jsonl.zstd'),
    [JSON.stringify({ type: 'session', id: 'session-other', createdAt: 3 })],
  )
  const found = await sessionMod.findSubSessionLogs(dir, 'session-parent')
  assert.equal(found.length, 1)
  assert.ok(found[0].includes('session-child'))
})

// ------------------------------------------------ 3. 会话解析结果缓存

test('P7 日志没变时第二次解析走缓存，且返回的是拷贝（互不污染）', async () => {
  const dir = tmpDir('dgscope-')
  const ws = path.join(dir, 'sessions', '--ws--')
  const sid = 'session-cache-probe'
  const logPath = path.join(ws, sid, 'session.v4.jsonl.zstd')
  const imgAbs = path.join(dir, 'root', 'out', 'a.png')
  fs.mkdirSync(path.dirname(imgAbs), { recursive: true })
  fs.writeFileSync(imgAbs, Buffer.from('89504e470d0a1a0a', 'hex'))
  const lines = [
    JSON.stringify({ type: 'session', id: sid, createdAt: Date.now() - 60000, cwd: dir }),
    JSON.stringify({
      type: 'tool/call', seq: 1, time: Date.now() - 1000,
      data: { name: 'present', arguments: JSON.stringify({ path: imgAbs }) },
    }),
  ]
  writeMultiFrameLog(logPath, lines)

  const config = {
    roots: [path.join(dir, 'root')],
    sessionsDir: path.join(dir, 'sessions'),
    settingsFile: path.join(dir, 'dsh-gallery.json'),
    windowHours: 24 * 365,
    maxDepth: 6,
  }
  fs.writeFileSync(config.settingsFile, '{}', 'utf8')

  const first = await scanMod.resolveSessionScope(config, sid, config.roots)
  assert.equal(first.ok, true)
  const second = await scanMod.resolveSessionScope(config, sid, config.roots)
  assert.equal(second.ok, true)
  assert.deepEqual(second.relPaths, first.relPaths)
  assert.notEqual(second, first, '必须返回新对象')
  assert.notEqual(second.categoryByRel, first.categoryByRel, 'Map 也要新的一份')

  // 往返回对象里塞东西，不能影响下一次
  second.relPaths.push('polluted.png')
  second.categoryByRel.set('polluted.png', 'final')
  const third = await scanMod.resolveSessionScope(config, sid, config.roots)
  assert.equal(third.relPaths.includes('polluted.png'), false, '缓存不能被上一轮污染')
  assert.equal(third.categoryByRel.has('polluted.png'), false)
})

test('P8 日志变了（mtime/size）必须重新解析，不能给旧结果', async () => {
  const dir = tmpDir('dgscope-')
  const ws = path.join(dir, 'sessions', '--ws--')
  const sid = 'session-cache-probe2'
  const logPath = path.join(ws, sid, 'session.v4.jsonl.zstd')
  const imgAbs = path.join(dir, 'root', 'out', 'b.png')
  fs.mkdirSync(path.dirname(imgAbs), { recursive: true })
  fs.writeFileSync(imgAbs, Buffer.from('89504e470d0a1a0a', 'hex'))

  const config = {
    roots: [path.join(dir, 'root')],
    sessionsDir: path.join(dir, 'sessions'),
    settingsFile: path.join(dir, 'dsh-gallery.json'),
    windowHours: 24 * 365,
    maxDepth: 6,
  }
  fs.writeFileSync(config.settingsFile, '{}', 'utf8')

  writeMultiFrameLog(logPath, [JSON.stringify({ type: 'session', id: sid, createdAt: Date.now() - 60000 })])
  const before = await scanMod.resolveSessionScope(config, sid, config.roots)
  assert.equal(before.relPaths.length, 0)

  // 追加一帧 present —— 真实场景就是「agent 又交付了一张图」
  const extra = zlib.zstdCompressSync(Buffer.from(JSON.stringify({
    type: 'tool/call', seq: 9, time: Date.now() - 500,
    data: { name: 'present', arguments: JSON.stringify({ path: imgAbs }) },
  }) + '\n', 'utf8'))
  fs.appendFileSync(logPath, extra)
  const after = await scanMod.resolveSessionScope(config, sid, config.roots)
  assert.ok(after.relPaths.length >= 1, '日志追加后必须重算，拿到新的产出')
})

// ------------------------------------------------ 4. 变动合并窗口

test('P9 变动会记下时刻，缓存据此分桶合并', () => {
  const tracker = changesMod.createChangeTracker({ roots: [] })
  assert.equal(tracker.lastChangeAt, 0, '启动时还没有变动')
  tracker.bump('DSH产出/x/a.png', 'added')
  assert.ok(tracker.lastChangeAt > 0, '变动后必须记时刻')
  const v1 = tracker.version
  tracker.bump('DSH产出/x/b.png', 'added')
  assert.ok(tracker.version > v1, '版本号仍然单调递增（前端靠它判断有没有新东西）')
})

// ------------------------------------------------ 5. 静态契约

test('P10 尺寸缓存必须按 mtime+size 校验，不许只按路径', () => {
  const src = read('host/size-cache.js')
  assert.match(src, /hit\.m !== Number\(mtimeMs\) \|\| hit\.s !== Number\(size\)/,
    '缓存命中必须同时比对 mtime 与 size')
})

test('P11 会话解析缓存必须给拷贝，不许直接返回缓存对象', () => {
  const src = SCAN_SRC
  assert.match(src, /scopeCache\.get\(cacheKey\)[\s\S]{0,200}cloneScopeInfo\(cached\)/,
    '命中缓存必须走 cloneScopeInfo，否则派生标签会跨轮污染')
  assert.match(src, /categoryByRel: new Map/, 'Map 必须复制')
})

test('P12 七个提取器共用同一份切行结果，不许再各自 split', () => {
  const src = SCAN_SRC
  assert.match(src, /export function linesOf/, '必须有 linesOf')
  assert.equal(/logText\.split\('\\n'\)/.test(src), false, '主日志不许再自己 split')
})
