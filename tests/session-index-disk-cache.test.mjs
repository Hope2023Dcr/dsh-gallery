import test from 'node:test'
import assert from 'node:assert/strict'
import {
  mkdirSync, writeFileSync, readFileSync, existsSync, statSync, utimesSync,
  mkdtempSync, rmSync,
} from 'node:fs'
import { pathToFileURL, fileURLToPath } from 'node:url'
import os from 'node:os'
import path from 'node:path'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const MODULE = path.join(ROOT, 'host', 'session-index.js')
const SCAN = readFileSync(path.join(ROOT, 'host', 'scan.js'), 'utf8')
const INDEX = readFileSync(MODULE, 'utf8')

let freshSeq = 0
/** 拿一个全新的模块实例 —— 等价于「重启进程」，模块级内存缓存一定是空的。 */
async function freshModule() {
  freshSeq += 1
  return import(pathToFileURL(MODULE).href + '?fresh=' + freshSeq)
}

const LOG_TEXT = [
  JSON.stringify({ type: 'session', createdAt: 1700000000000, cwd: '', parentSession: '' }),
  JSON.stringify({ type: 'session/title', data: { title: '缓存测试会话' } }),
].join('\n')

/** 造一份假的会话目录 + 假的日志解析依赖；绝不碰真实 ~/.dsh。 */
function makeFixture(sessionIds = ['s1']) {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'dsh-idx-'))
  const sessions = path.join(tmp, 'sessions')
  for (const sid of sessionIds) {
    const dir = path.join(sessions, 'g1', sid)
    mkdirSync(dir, { recursive: true })
    writeFileSync(path.join(dir, 'session.v4.jsonl.zstd'), 'fake-zstd-bytes')
  }
  const out = path.join(tmp, 'out')
  mkdirSync(out, { recursive: true })
  const settingsFile = path.join(tmp, 'dsh-gallery.json')
  writeFileSync(settingsFile, '{}')
  return {
    tmp, sessions, out, settingsFile,
    logOf: (sid) => path.join(sessions, 'g1', sid, 'session.v4.jsonl.zstd'),
    opts: (roots = [out]) => ({ roots, settingsFile }),
  }
}

function makeDeps(out, counter) {
  return {
    readSessionLogText: async () => {
      counter.reads += 1
      return LOG_TEXT
    },
    extractAssetInfo: () => new Map([
      [path.join(out, 'a.png'), { category: 'final' }],
    ]),
  }
}

test('重启后从磁盘读回解析结果：完全不解压日志，Map/Set 还原正确', async (t) => {
  const fx = makeFixture(['s1'])
  t.after(() => rmSync(fx.tmp, { recursive: true, force: true }))
  const m1 = await freshModule()
  const cacheFile = m1.sessionIndexCacheFileFor(fx.settingsFile)
  assert.ok(!cacheFile.startsWith(fx.out), '缓存文件绝不能落在扫描根内')
  assert.ok(cacheFile.startsWith(fx.tmp), '缓存应与设置文件同目录')

  const c1 = { reads: 0 }
  const idx1 = await m1.buildSessionIndex(fx.sessions, fx.opts(), {
    ...makeDeps(fx.out, c1), cacheFile,
  })
  assert.equal(c1.reads, 1, '首轮必须真解析一次')
  assert.equal(idx1.size, 1)
  const e1 = [...idx1.values()][0]
  assert.equal(e1.title, '缓存测试会话')
  assert.equal(e1.files.get(path.join(fx.out, 'a.png')), 'final')
  assert.ok(e1.dirs.has(''))
  assert.ok(existsSync(cacheFile), '首轮要落盘')

  // 模拟重启：全新模块实例，磁盘缓存是唯一来源
  const m2 = await freshModule()
  const c2 = { reads: 0 }
  const idx2 = await m2.buildSessionIndex(fx.sessions, fx.opts(), {
    ...makeDeps(fx.out, c2), cacheFile,
  })
  assert.equal(c2.reads, 0, '重启后日志没变，绝不能解压/重解析')
  assert.equal(idx2.size, 1)
  const e2 = [...idx2.values()][0]
  assert.equal(e2.title, e1.title)
  assert.equal(e2.createdAt, 1700000000000)
  assert.ok(e2.files instanceof Map, 'files 必须还原成 Map，不能是数组')
  assert.equal(e2.files.get(path.join(fx.out, 'a.png')), 'final')
  assert.ok(e2.dirs instanceof Set, 'dirs 必须还原成 Set，不能是数组')
  assert.ok(e2.dirs.has(''))
})

test('不传 cacheFile（测试直调）行为与旧版一致：内存命中、绝不写盘', async (t) => {
  const fx = makeFixture(['s1'])
  t.after(() => rmSync(fx.tmp, { recursive: true, force: true }))
  const m = await freshModule()
  const cacheFile = m.sessionIndexCacheFileFor(fx.settingsFile)
  const c = { reads: 0 }
  await m.buildSessionIndex(fx.sessions, fx.opts(), makeDeps(fx.out, c))
  await m.buildSessionIndex(fx.sessions, fx.opts(), makeDeps(fx.out, c))
  assert.equal(c.reads, 1, '同进程内第二次应命中内存缓存（旧版行为）')
  assert.ok(!existsSync(cacheFile), '没启用持久化就不该写文件')

  const m2 = await freshModule()
  const c2 = { reads: 0 }
  await m2.buildSessionIndex(fx.sessions, fx.opts(), makeDeps(fx.out, c2))
  assert.equal(c2.reads, 1, '新实例（模拟重启）仍要重解，行为与旧版一致')
  assert.ok(!existsSync(cacheFile))
})

test('日志 mtime 变化只重算那一份，其余继续复用并回写', async (t) => {
  const fx = makeFixture(['s1', 's2'])
  t.after(() => rmSync(fx.tmp, { recursive: true, force: true }))
  const m = await freshModule()
  const cacheFile = m.sessionIndexCacheFileFor(fx.settingsFile)
  const c0 = { reads: 0 }
  await m.buildSessionIndex(fx.sessions, fx.opts(), { ...makeDeps(fx.out, c0), cacheFile })
  assert.equal(c0.reads, 2, '两份日志首轮都要解析')

  const log1 = fx.logOf('s1')
  const st = statSync(log1)
  const bumped = new Date(st.mtimeMs + 5000)
  utimesSync(log1, bumped, bumped)

  const c1 = { reads: 0 }
  await m.buildSessionIndex(fx.sessions, fx.opts(), { ...makeDeps(fx.out, c1), cacheFile })
  assert.equal(c1.reads, 1, '只该重解变了的那一个日志')

  const c2 = { reads: 0 }
  await m.buildSessionIndex(fx.sessions, fx.opts(), { ...makeDeps(fx.out, c2), cacheFile })
  assert.equal(c2.reads, 0, '重算结果要回写，下一轮不再重解')
})

test('roots 变化整表作废，绝不沿用旧 root 算出的归属', async (t) => {
  const fx = makeFixture(['s1'])
  t.after(() => rmSync(fx.tmp, { recursive: true, force: true }))
  const m1 = await freshModule()
  const cacheFile = m1.sessionIndexCacheFileFor(fx.settingsFile)
  const c1 = { reads: 0 }
  await m1.buildSessionIndex(fx.sessions, fx.opts(), { ...makeDeps(fx.out, c1), cacheFile })
  assert.equal(c1.reads, 1)

  const out2 = path.join(fx.tmp, 'out2')
  mkdirSync(out2, { recursive: true })
  const m2 = await freshModule()
  const c2 = { reads: 0 }
  const idx = await m2.buildSessionIndex(fx.sessions, fx.opts([out2]), {
    ...makeDeps(fx.out, c2), cacheFile,
  })
  assert.equal(c2.reads, 1, 'roots 变了必须重新解析')
  const e = [...idx.values()][0]
  assert.equal(e.files.size, 0, '旧 root 下的资产不能算到新 root')
})

test('缓存文件损坏 / 版本不符：优雅回退，不抛错且能自愈重写', async (t) => {
  const fx = makeFixture(['s1'])
  t.after(() => rmSync(fx.tmp, { recursive: true, force: true }))
  const m = await freshModule()
  const cacheFile = m.sessionIndexCacheFileFor(fx.settingsFile)
  writeFileSync(cacheFile, '{ this is not json')
  const c = { reads: 0 }
  const idx = await m.buildSessionIndex(fx.sessions, fx.opts(), { ...makeDeps(fx.out, c), cacheFile })
  assert.equal(c.reads, 1, '坏缓存要回退到正常解析')
  assert.equal(idx.size, 1)
  const raw = JSON.parse(readFileSync(cacheFile, 'utf8'))
  // 版本随证据规则升级（2026-12-07 已到 v6），测试从源码读当前版本，避免每次改规则都改断言。
  const source = readFileSync(new URL('../host/session-index.js', import.meta.url), 'utf8')
  const currentVersion = Number(/const DISK_CACHE_VERSION = (\d+)/.exec(source)?.[1] ?? 0)
  assert.ok(currentVersion > 0)
  assert.equal(raw.v, currentVersion, '要自愈重写成当前合法缓存版本')
  assert.equal(raw.entries.length, 1)

  // 版本不符同样作废
  const m2 = await freshModule()
  raw.v = 999
  writeFileSync(cacheFile, JSON.stringify(raw))
  const c2 = { reads: 0 }
  await m2.buildSessionIndex(fx.sessions, fx.opts(), { ...makeDeps(fx.out, c2), cacheFile })
  assert.equal(c2.reads, 1, '版本升级后旧缓存必须作废')
})

test('缓存里单条结构坏：只重算那一条，不整表作废', async (t) => {
  const fx = makeFixture(['s1', 's2'])
  t.after(() => rmSync(fx.tmp, { recursive: true, force: true }))
  const m1 = await freshModule()
  const cacheFile = m1.sessionIndexCacheFileFor(fx.settingsFile)
  await m1.buildSessionIndex(fx.sessions, fx.opts(), { ...makeDeps(fx.out, { reads: 0 }), cacheFile })

  const raw = JSON.parse(readFileSync(cacheFile, 'utf8'))
  const bad = raw.entries.find(([p]) => p.includes('s1'))
  assert.ok(bad !== undefined, '测试前置：缓存里应有 s1')
  bad[1].entry.files = 'BROKEN'
  writeFileSync(cacheFile, JSON.stringify(raw))

  const m2 = await freshModule()
  const c = { reads: 0 }
  const idx = await m2.buildSessionIndex(fx.sessions, fx.opts(), { ...makeDeps(fx.out, c), cacheFile })
  assert.equal(c.reads, 1, '只该重解被损坏的那一条')
  assert.equal(idx.size, 2)
})

test('clearSessionIndexCache() 后重算并覆盖写盘，不回灌旧数据', async (t) => {
  const fx = makeFixture(['s1'])
  t.after(() => rmSync(fx.tmp, { recursive: true, force: true }))
  const m = await freshModule()
  const cacheFile = m.sessionIndexCacheFileFor(fx.settingsFile)
  await m.buildSessionIndex(fx.sessions, fx.opts(), { ...makeDeps(fx.out, { reads: 0 }), cacheFile })
  m.clearSessionIndexCache()

  const c1 = { reads: 0 }
  await m.buildSessionIndex(fx.sessions, fx.opts(), { ...makeDeps(fx.out, c1), cacheFile })
  assert.equal(c1.reads, 1, 'clear 后必须重算，不能把旧盘灌回来')

  const m2 = await freshModule()
  const c2 = { reads: 0 }
  await m2.buildSessionIndex(fx.sessions, fx.opts(), { ...makeDeps(fx.out, c2), cacheFile })
  assert.equal(c2.reads, 0, '重算结果应已覆盖写盘')
})

test('静态契约：生产链路注入 cacheFile，判据仍是 mtime|size', () => {
  assert.match(SCAN, /cacheFile: sessionIndexCacheFileFor\(opts\.settingsFile\)/, 'scan.js 没接上持久化缓存')
  assert.match(SCAN, /import \{ buildSessionIndex, readSessionStates, sessionIndexCacheFileFor \}/, '缺少导入')
  assert.match(INDEX, /const key = `\$\{d\.logMtime\}\|\$\{d\.logSize\}`/, '缓存键必须仍是日志 mtime|size')
  assert.match(INDEX, /raw\.v !== DISK_CACHE_VERSION \|\| raw\.rootsKey !== rootsKey/, '版本/roots 校验不能丢')
  assert.match(INDEX, /deps\?\.cacheFile/, '必须由 deps 显式启用，不能默认写盘')
  assert.match(INDEX, /if \(cacheFile !== '' && dirty\) await flushDiskCache/, '热扫描不能每次都写盘')
  assert.ok(!existsSync(path.join(ROOT, 'host', 'scan-snapshot.js')), '盲从阶段的死文件应删除')
  assert.doesNotMatch(SCAN, /scan-snapshot/, '生产链路不该残留扫描快照引用')
})
