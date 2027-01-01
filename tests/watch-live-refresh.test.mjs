/**
 * 2026-12-03「拷入 / 删除文件即时刷新」回归
 *   node --test tests/watch-live-refresh.test.mjs
 *
 * 老板 19:40 报：素材放进对话产出目录、或从目录里删掉，资产台不同步，
 * 必须手动刷新。并追问「定时刷新不是取消了吗，改成产出触发了」。
 *
 * 事实是两条都成立、但都不是这个问题的原因：
 *   · 每 1 秒的 changes 轮询只问「版本号变了没」，版本没变不扫盘、不重绘；
 *   · 还有一条 15 秒的兜底整表刷新（AUTO_REFRESH_MS），防 fs.watch 漏报。
 *
 * 真因是**没人盯着那些目录**：changeTracker 只在插件启动时给配置的产出根
 * 挂了 fs.watch，「对话即根」新引入的虚拟根（对话在根外的工作目录）压根
 * 没被监听。于是手动拷入 / 删除只能等 15 秒兜底。
 *
 * 修法：扫描层把虚拟根清单交回宿主（outsideDirs），宿主 syncExtraRoots
 * 热插拔监听；命中动态根的变动直接用该目录的会话归属，rel 用
 * `@@delivery@@<encodeURIComponent(绝对路径)>` —— 与 scan.js 完全同形，
 * 前端标签 / 隐藏的键才对得上。
 *
 * 防回退要点：
 *   · 缓存键必须带 changeTracker.version，否则 4 秒内的旧缓存会把
 *     「刚变过的目录」原样返回，看着像没刷新（这条最容易漏）。
 *   · 盘根 / 系统目录 / 依赖目录绝不递归监听。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { HTTP_SRC } from './_http-src.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8')
const changesJs = read('host/changes.js')
const scanJs = read('host/scan.js')
const httpJs = HTTP_SRC

const { createChangeTracker } = await import(pathToFileURL(path.join(ROOT, 'host/changes.js')).href)

const FIXTURE = path.join(ROOT, 'tests', '.watch-fixture')

function makeFixture() {
  fs.rmSync(FIXTURE, { recursive: true, force: true })
  fs.mkdirSync(FIXTURE, { recursive: true })
  return FIXTURE
}

function cleanupFixture() {
  try { fs.rmSync(FIXTURE, { recursive: true, force: true }) } catch { /* 忽略 */ }
}

/** 等到 fn() 返回真值，超时返回 null */
async function waitFor(fn, ms = 3000) {
  const t0 = Date.now()
  while (Date.now() - t0 < ms) {
    const v = fn()
    if (v) return v
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  return null
}

// ---------- W1 静态契约：这条链上的每一环都不能被删掉 ----------

test('W1 扫描交出虚拟根清单，宿主据此挂监听', () => {
  // 扫描层要回传目录清单（否则宿主不知道该盯哪儿）
  assert.match(scanJs, /outsideDirs:\s*\{/)
  assert.match(scanJs, /dirs:\s*outsideScanDirs/)

  // 宿主在 list 拿到结果后立刻同步给变动监听
  assert.match(httpJs, /syncExtraRoots\(value\?\.outsideDirs\?\.dirs/)

  // 变动监听必须提供这个入口
  assert.match(changesJs, /function syncExtraRoots\(/)
  assert.match(changesJs, /syncExtraRoots,/)
})

test('W1 缓存键随目录变动而变，否则 4 秒旧缓存会把刚变的目录原样返回', () => {
  // v1.7.0：从「直接用版本号」改成 changeBucket()（500ms 分桶）——
  // 目的不变（变动必须让缓存换一份），但同一窗口内的连写只重扫一次。
  assert.match(httpJs, /function changeBucket\(\)/)
  assert.match(httpJs, /changeTracker\.lastChangeAt/)
  // list 缓存与全量分组缓存都要带
  const hits = httpJs.match(/changeBucket\(\)/g) ?? []
  assert.ok(hits.length >= 3, `缓存键里只找到 ${hits.length} 处变动指纹，至少要 3 处（定义 1 + 两个键）`)
  // 不许退回「版本号直接进键」——那会让缓存永不命中，连写文件时反复全扫
  assert.equal(/changeTracker === null \? 0 : changeTracker\.version/.test(httpJs), false)
})

test('W1 动态根里的 rel 与扫描器同形（@@delivery@@ 前缀）', () => {
  assert.match(changesJs, /'@@delivery@@' \+ encodeURIComponent\(abs\)/)
})

// ---------- W2 该拒的目录一个都不挂 ----------

test('W2 盘根 / 系统目录 / AppData 不参与递归监听', () => {
  const tracker = createChangeTracker({ roots: [] })
  try {
    tracker.syncExtraRoots(['C:\\', 'C:\\Windows\\System32', 'C:\\Users\\x\\AppData\\Local\\Temp'], 's1')
    assert.deepEqual(tracker.extraDirs, [], '这些目录不该被盯着')
  } finally {
    tracker.stop()
  }
})

test('W2 同一目录重复同步不会重复挂句柄', () => {
  const dir = makeFixture()
  const tracker = createChangeTracker({ roots: [] })
  try {
    tracker.syncExtraRoots([dir, dir, dir], 's1')
    assert.equal(tracker.extraDirs.length, 1)
    const before = tracker.watching
    tracker.syncExtraRoots([dir], 's1')
    assert.equal(tracker.watching, before, '重复同步不该新增句柄')
  } finally {
    tracker.stop()
    cleanupFixture()
  }
})

// ---------- W3 真正的实时：放进去 / 删掉都要立刻收到信号 ----------

test('W3 往动态根放文件立刻产生该会话的新增信号', async () => {
  const dir = makeFixture()
  const tracker = createChangeTracker({ roots: [] })
  try {
    tracker.syncExtraRoots([dir], 'session-watch-test')
    fs.writeFileSync(path.join(dir, 'drop.png'), 'x')

    const hit = await waitFor(() => {
      const r = tracker.take(0)
      return r.changed.find((c) => c.sessionId === 'session-watch-test' && c.added > 0) ?? null
    })
    // 会话归属必须来自动态根：配置根为空、也没给 sessionOfPath，
    // 能报出这个 sid 就证明走的是动态根分支，不是别处蒙对的。
    assert.ok(hit, '放进去的图没有触发变动信号（面板就不会自动刷新）')
  } finally {
    tracker.stop()
    cleanupFixture()
  }
})

test('W3 从动态根删文件立刻产生删除信号', async () => {
  const dir = makeFixture()
  const file = path.join(dir, 'gone.png')
  fs.writeFileSync(file, 'x')
  const tracker = createChangeTracker({ roots: [] })
  try {
    tracker.syncExtraRoots([dir], 'session-watch-test')
    tracker.ack(tracker.version)  // 清掉建夹具时的噪音
    fs.rmSync(file)

    const hit = await waitFor(() => {
      const r = tracker.take(0)
      return r.changed.find((c) => c.sessionId === 'session-watch-test' && c.removed > 0) ?? null
    })
    assert.ok(hit, '删掉的文件没有触发变动信号（卡片会一直挂在界面上）')
  } finally {
    tracker.stop()
    cleanupFixture()
  }
})

// ---------- W4 切对话要收手，不能一直盯着上一个对话的目录 ----------

test('W4 同步新清单后旧目录立即停止监听', () => {
  const a = makeFixture()
  const b = path.join(ROOT, 'tests', '.watch-fixture-b')
  fs.rmSync(b, { recursive: true, force: true })
  fs.mkdirSync(b, { recursive: true })
  const tracker = createChangeTracker({ roots: [] })
  try {
    tracker.syncExtraRoots([a], 'session-a')
    assert.deepEqual(tracker.extraDirs, [a])
    tracker.syncExtraRoots([b], 'session-b')
    assert.deepEqual(tracker.extraDirs, [b], '旧会话目录必须被换下去')
  } finally {
    tracker.stop()
    fs.rmSync(b, { recursive: true, force: true })
    cleanupFixture()
  }
})
