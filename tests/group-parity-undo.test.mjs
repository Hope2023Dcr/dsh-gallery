/**
 * 2026-11-25 回归：全局对话组「张数与打开对话对不上」+ 撤销跨视图乱撤。
 *
 * 老板实测两件事：
 *   ① 全局里「DSH辅助漫剧制作流程」只剩 2 张，点进该对话却有 13 张；
 *   ② Ctrl+Z 按删除倒序撤，跟当前看的是哪个对话无关。
 *
 * ① 的根因：分组时一个文件只归一个对话（谁最近引用算谁的），只要别的对话
 *    贴过同一张图，原对话的组就少一张。修法是「一张图属于每个用过它的对话」，
 *    buildGroups 按 sessionRefs 复制。
 * ② 的根因：撤销栈只有先进后出，没有视图概念。修法是每批记下 view，
 *    Ctrl+Z 只撤当前视图那一批。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8')
const { buildGroups } = await import(new URL('../host/groups.js', import.meta.url).href)

test('多归属：同一张图按 sessionRefs 进多个对话组，各组条目一条不少', () => {
  const shared = {
    absPath: 'G:/x/a.png',
    relPath: '目录/a.png',
    mtime: 1000,
    category: 'final',
    name: 'a.png',
    extension: '.png',
    sessionId: 'sid-A',
    sessionTitle: '对话 A',
    sessionCreatedAt: 10,
    sessionRefs: [
      { sessionId: 'sid-A', title: '对话 A', createdAt: 10, category: 'final' },
      { sessionId: 'sid-B', title: '对话 B', createdAt: 20, category: 'input' },
    ],
  }
  const solo = {
    absPath: 'G:/x/b.png',
    relPath: '目录/b.png',
    mtime: 900,
    category: 'intermediate',
    name: 'b.png',
    extension: '.png',
    sessionId: null,
    sessionTitle: '',
    sessionCreatedAt: 0,
  }
  const groups = buildGroups([shared, solo], Number.MAX_SAFE_INTEGER, '', null)
  const a = groups.find((g) => g.sessionId === 'sid-A')
  const b = groups.find((g) => g.sessionId === 'sid-B')
  const hist = groups.find((g) => g.sessionId === null)
  assert.equal(a.files.length, 1, 'A 组应有那张图')
  assert.equal(b.files.length, 1, 'B 组也应有 —— 这就是「打开对话有、全局没有」的修法')
  assert.equal(hist.files.length, 1)
  // 分类跟各自对话的判定走，不能一律照抄主归属
  assert.equal(a.files[0].category, 'final')
  assert.equal(b.files[0].category, 'input')
  assert.equal(a.files[0].relPath, b.files[0].relPath)
  // 组内不许重复
  assert.equal(new Set(a.files.map((f) => f.relPath)).size, a.files.length)
})

test('静态契约：多归属链路四段都在（scan 产 refs、摘要透传、groups 复制）', () => {
  const scan = read('host/scan.js')
  assert.match(scan, /const matchDirOwners = \(item\) =>/, '目录 + 时间的产出者判定')
  assert.match(scan, /const pushRef = \(sessionId, title, createdAt, category\) =>/, '多归属表构造')
  assert.match(scan, /item\.sessionRefs = refs/, '多归属表挂到条目上')
  assert.match(scan, /\.\.\.\(Array\.isArray\(item\.sessionRefs\) \? \{ sessionRefs: item\.sessionRefs \} : \{\}\)/, '全量摘要必须透传 sessionRefs')
  // 只认 mtime：birthtime 会被跨盘复制污染（实测把 a912 的图判成新对话产出）
  assert.match(scan, /const mtime = Number\(item\.mtime\) \|\| 0/, '时间门槛必须只用 mtime')
  assert.doesNotMatch(scan, /isFreshSince\(fresh/, '不许再用含 birthtime 的判定做归属')
  // 手动标签要同步到副本，否则同一张图两组分类不一致
  assert.match(scan, /for \(const ref of item\.sessionRefs\) ref\.category = manual\.category/)

  const groups = read('host/groups.js')
  assert.match(groups, /Array\.isArray\(item\.sessionRefs\)/, 'buildGroups 必须认多归属')
  assert.match(groups, /g\.files\.push\(fileOf\(item, sid, ref\.title, ref\.category\)\)/)
})

test('静态契约：撤销栈按视图分区，跨视图不乱撤', () => {
  const src = read('client.js')
  assert.match(src, /const viewKeyOf = React\.useCallback/, '要能算出当前视图键')
  assert.match(src, /view: viewKeyOf\(\)/, '入栈时必须记下发生在哪个视图')
  assert.match(src, /if \(stack\[i\]\.view === key\) \{ idx = i; break \}/, '出栈必须按视图匹配')
  assert.match(src, /undoOtherScope/, '当前视图没有时要说明最近一批在哪')
  // 旧写法「直接 pop 栈顶」必须消失
  assert.doesNotMatch(src, /undoStackRef\.current\.pop\(\)/, '不许再盲取栈顶')
})

test('静态契约：多归属不许破坏「当前对话组优先」与「历史组兜底」', () => {
  const scan = read('host/scan.js')
  const currentAt = scan.indexOf('} else if (globalCurrentExactRels !== null')
  const indexedAt = scan.indexOf('} else if (indexedOwner !== undefined) {')
  // 2026-12-03 需求对齐：历史兜底分类改标「素材」（INPUT），但兜底位置不变
  const historyAt = scan.indexOf('item.category = ASSET_CATEGORY.INPUT', indexedAt)
  assert.ok(currentAt >= 0 && indexedAt > currentAt, '当前对话必须排在精确归属之前')
  assert.ok(historyAt > indexedAt, '历史资产兜底必须排最后')
})
