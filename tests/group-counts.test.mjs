/**
 * 2026-11-15 回归：全局资产「数字对不上 / 显示不全 / 加载卡」。
 *
 * 起因（真缺陷）：顶部「60 / 5826 条」和四个分类数字按 items（最新一页 60 条）
 * 统计，下面渲染的却是 data.groups（全库 5826 条按对话分组）——两批数据，
 * 数字当然对不上。同时后端每组只回传 120 条明细，历史组 5347 张里
 * 5227 张永远翻不到。
 *
 * 修法：顶部条数与分类图例改按全库分组口径；明细一次算全但**留在服务端缓存**，
 * 首次响应只带每组 60 张（约 0.26 MB），前端点「再显示 60 张」再用 groupMore
 * 取下一批 —— 加载轻、能翻到底，也不一次画几千张卡。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildGroups } from '../host/groups.js'
import { registerOpsRoute } from '../host/http.js'
import { ROUTE } from '../host/constants.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const client = fs.readFileSync(path.join(ROOT, 'client.js'), 'utf8')
const scanSrc = fs.readFileSync(path.join(ROOT, 'host', 'scan.js'), 'utf8')
const httpSrc = fs.readFileSync(path.join(ROOT, 'host', 'http.js'), 'utf8')

function summaryOf(n) {
  const cats = ['final', 'input', 'intermediate', 'unknown']
  return Array.from({ length: n }, (_, i) => ({
    relPath: `proj/${i}.png`,
    absPath: `G:\\out\\proj\\${i}.png`,
    sessionId: 'sid-a',
    sessionTitle: '对话甲',
    sessionCreatedAt: 1000,
    category: cats[i % cats.length],
    mtime: 2000 + i,
    width: 100,
    height: 100,
    size: 1,
    name: `${i}.png`,
    extension: '.png',
  }))
}

test('后端：明细一次算全，不再按 120 条截断；显式传 120 仍向后兼容', () => {
  const summary = summaryOf(300)
  const full = buildGroups(summary, Number.MAX_SAFE_INTEGER, '', null)
  assert.equal(full.length, 1)
  assert.equal(full[0].fileCount, 300)
  assert.equal(full[0].files.length, 300, '一张都不能少')
  assert.equal(full[0].returnedCount, 300)
  assert.equal(full[0].truncated, false)
  const counted = Object.values(full[0].counts).reduce((a, b) => a + b, 0)
  assert.equal(counted, 300, 'counts 必须覆盖整组')

  const cut = buildGroups(summary, 120, '', null)
  assert.equal(cut[0].files.length, 120)
  assert.equal(cut[0].truncated, true)
  assert.equal(cut[0].counts.final, 75, '截断只影响明细，不影响整组计数')
})

test('顶部图例按全库分组统计，才与各组小标签加总相等', () => {
  const groups = buildGroups(summaryOf(300), Number.MAX_SAFE_INTEGER, '', null)
  const c = { final: 0, input: 0, intermediate: 0, unknown: 0 }
  for (const g of groups) for (const k of Object.keys(c)) c[k] += Number(g.counts?.[k] ?? 0)
  assert.equal(Object.values(c).reduce((a, b) => a + b, 0), 300)
  assert.equal(c.final + c.input + c.intermediate + c.unknown, groups[0].fileCount)
  assert.ok(client.includes('for (const g of data.groups)'), '前端图例必须走全库汇总分支')
  assert.ok(client.includes('}, [items, bucketOf, scope, data])'))
})

test('前端：全局分组下顶部条数改成「共 N 条 · M 个对话」，非分组视图保持原样', () => {
  assert.ok(client.includes("subCountGroups: '共 {total} 条 · {groups} 个对话'"))
  assert.ok(client.includes("subCountGroups: '{total} items · {groups} chats'"))
  assert.ok(client.includes("scope === 'global' && Array.isArray(data.groups) && data.groups.length > 0"))
  // 2026-12-02：交付项已补进全局「当前对话」组，总数必须一起加，否则组里看得见、顶部少一截
  assert.ok(client.includes('total: data.total + Number(data.deliveredTotal ?? 0)'))
  assert.ok(client.includes('groups: data.groups.length'))
  assert.ok(client.includes('shown: visibleItems.length + deliveredVisibleItems.length'),
    '当前对话等非分组视图把交付也计入 x / y 条')
})

test('前端：首次每组 60 张，点「再显示」向后台再取 60 张', () => {
  assert.ok(client.includes('const GROUP_PAGE = 60'))
  assert.ok(client.includes('const [groupExtras, setGroupExtras] = React.useState(() => new Map())'))
  assert.ok(client.includes('const allFiles = [...(Array.isArray(group.files) ? group.files : []), ...extra]'))
  assert.ok(client.includes('visibleFiles.map((f) => cardFor(f, headKey, visibleFiles, group, groupNameCounts))'),
    '大图左右切换范围要和当前已取到的卡片一致')
  assert.ok(client.includes("void callHost('groupMore', {"))
  assert.ok(client.includes("'data-gallery-group-more': groupKey"))
  assert.ok(client.includes('offset: allFiles.length, limit: GROUP_PAGE'))
  assert.ok(client.includes('next.set(groupKey, [...(prev.get(groupKey) ?? []), ...r.files])'))
  assert.ok(client.includes('allFiles.length < Number(group.fileCount ?? 0)'))
  assert.ok(client.includes('disabled: groupBusy.has(groupKey)'), '防连点重复取同一批')
})

test('「再显示」只追加本组明细：不发消息、不改数据、不自动发送', () => {
  const at = client.indexOf("'data-gallery-group-more': groupKey")
  const block = client.slice(at - 300, at + 1400)
  assert.match(block, /callHost\('groupMore'/)
  assert.match(block, /setGroupExtras/)
  assert.doesNotMatch(block, /submit\(|sendMessage|\.send\(|writeDraftToComposer|setFeedback/)
})

test('后端：首次响应瘦身、按需接口能取到下一批（真跑接口）', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-gallery-groups-'))
  const root = path.resolve(path.join(dir, 'out'))
  fs.mkdirSync(root, { recursive: true })
  // 造 150 个假图片，完全不碰老板真实资产。
  // 必须写点字节：扫描会跳过 0 字节文件（stat.size <= 0）。
  for (let i = 0; i < 150; i += 1) fs.writeFileSync(path.join(root, `f${i}.png`), Buffer.alloc(64, 1))
  const settings = path.join(dir, 'dsh-gallery.json')
  // 2026-12-03：会话目录必须隔离 —— 不隔离就会捡到开发机的真实会话索引，
  // 历史交付并入全局组后 groups[0] 变成真实对话组，断言全崩。
  const sessionsDir = path.join(dir, 'sessions')
  let handler = null
  const ctx = {
    effect: (fn) => fn(),
    connection: { fetch: { register: (d) => { handler = d.fetch; return () => {} } } },
  }
  registerOpsRoute(ctx, { roots: [root], settingsFile: settings, sessionsDir, windowHours: 24 * 366 })
  assert.equal(typeof handler, 'function')
  const call = async (body) => {
    const res = await handler(new Request('http://local' + ROUTE, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }))
    assert.equal(res.status, 200)
    return res.json()
  }

  const first = await call({ op: 'list', kind: 'image', scope: 'global', page: 1 })
  assert.equal(first.total, 150)
  assert.ok(Array.isArray(first.groups) && first.groups.length > 0)
  const g = first.groups[0]
  assert.equal(g.fileCount, 150, '整组总数仍是全量')
  assert.equal(g.files.length, 60, '首次只回传 60 张')
  assert.equal(g.truncated, true)
  assert.equal(Object.values(g.counts).reduce((a, b) => a + b, 0), 150, '分类计数仍是整组')
  assert.ok(Buffer.byteLength(JSON.stringify(first), 'utf8') < 200 * 1024, '响应必须瘦下来')

  const more = await call({
    op: 'groupMore', kind: 'image', sessionId: '', groupKey: '__history__',
    offset: 60, limit: 60,
  })
  assert.equal(more.ok, true)
  assert.equal(more.files.length, 60)
  assert.equal(more.total, 150)
  assert.equal(more.hasMore, true)
  const seen = new Set(g.files.map((f) => f.relPath))
  assert.equal(more.files.filter((f) => seen.has(f.relPath)).length, 0, '不能重复取同一批')

  const last = await call({
    op: 'groupMore', kind: 'image', sessionId: '', groupKey: '__history__',
    offset: 120, limit: 60,
  })
  assert.equal(last.files.length, 30, '最后一批只剩 30 张')
  assert.equal(last.hasMore, false)

  const unknown = await call({ op: 'groupMore', kind: 'image', groupKey: 'no-such-group', offset: 0, limit: 60 })
  assert.equal(unknown.ok, true)
  assert.deepEqual(unknown.files, [], '找不到的组要安全返回空，不能抛错')
})

test('后台缓存与瘦身函数都在，扫描注释与实现一致', () => {
  // 第 3 个参数从 sessionId 换成 currentRootSid（2026-11-25 子会话归一），
  // 守卫要守的是「明细一次给全」这件事，别再锁死变量名。
  assert.match(scanSrc, /buildGroups\(allItemsSummary,\s*Number\.MAX_SAFE_INTEGER,\s*[A-Za-z_$][\w$]*,\s*sessionStates\)/)
  assert.doesNotMatch(scanSrc, /buildGroups\(allItemsSummary,\s*120\s*,/)
  assert.ok(scanSrc.includes('响应由 host/http.js 瘦身成每组 60 张'))
  assert.ok(httpSrc.includes('const GROUP_PAGE = 60'))
  assert.ok(httpSrc.includes('function slimGroups(value, pageSize)'))
  assert.ok(httpSrc.includes("if (op === 'groupMore')"))
  assert.ok(httpSrc.includes('groupsFullCache.set('))
})
