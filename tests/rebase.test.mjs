/**
 * 0.14.1 回退基线 + 三点改动的回归测试（离线，可重复运行）。
 *   node --test tests/rebase.test.mjs
 *
 * 目的：把「排序不动 / 显示范围不动 / 当前对话仍置顶默认展开」钉死，
 * 防止后续再把归档降权、首屏裁剪等逻辑带回来。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { HTTP_SRC } from './_http-src.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8')
const client = read('client.js')
const groupsSrc = read('host/groups.js')
const scanSrc = read('host/scan.js')
const httpSrc = HTTP_SRC
const indexSrc = read('host/session-index.js')

test('T1 分组排序与 0.14.1 逐字一致，sessionState 只展示不排序', () => {
  const sortBlock = `  out.sort((a, b) => {
    if (a.isCurrent !== b.isCurrent) return a.isCurrent ? -1 : 1
    if (a.isHistory && !b.isHistory) return 1
    if (b.isHistory && !a.isHistory) return -1
    return b.createdAt - a.createdAt
  })`
  // 0.14.1 发布包是 CRLF，这里统一成 LF 再逐字比较
  assert.ok(groupsSrc.replace(/\r\n/g, '\n').includes(sortBlock), '排序代码块被改动')
  assert.ok(!/demoted/.test(groupsSrc), '仍残留降权排序')
  assert.ok(!/sessionState[\s\S]{0,80}sort|sort[\s\S]{0,80}sessionState/.test(groupsSrc), '状态参与了排序')
  // 2026-11-15 起分组明细一次给全（改由前端渐进渲染控制画面里的卡片数），
  // 否则历史组 5000+ 张里只有前 120 张永远翻得到，旧图等于丢了。
  // 2026-11-25：第 3 个参数由 sessionId 换成 currentRootSid（子会话归一到父会话），
  // 这里只守「不是 120」这个意图。
  assert.ok(
    /buildGroups\(allItemsSummary,\s*Number\.MAX_SAFE_INTEGER,\s*[A-Za-z_$][\w$]*,\s*sessionStates\)/.test(scanSrc),
    '分组明细仍被后端按 120 条截断',
  )
})

test('T2 显示范围保持 0.14.1：无首屏分组裁剪、当前对话仍置顶并默认展开', () => {
  // 0.14.1 禁的是「首屏整组裁剪」（把后面的整个对话组删掉）；
  // 2026-11-15 新增的是「组内渐进渲染」（数据全给、画面分批画），两者不是一回事。
  assert.ok(!/groupsMeta|GROUP_PAGE_SIZE/.test(client), '仍残留首屏整组裁剪')
  // 2026-11-17 收紧：原正则 /\.groups\.slice\(/ 把「无参浅拷贝」prev.data.groups.slice()
  // 也判成了裁剪，属于误伤（局部替换时复制数组、只换引用，显示范围一点没变）。
  // 这条要禁的是「按组数量裁掉整个对话」，也就是带数字的 slice。
  assert.ok(!/\.groups\.slice\(\s*\d/.test(client), '不许再按组数量裁掉整个对话')
  assert.ok(client.includes('const GROUP_PAGE = 60'), '组内渐进渲染步长丢失')
  assert.ok(client.includes("'data-gallery-group-more': groupKey"), '「再显示」按钮丢失')
  assert.ok(!/buildGroups\([\s\S]{0,80},\s*120\s*,/.test(scanSrc), 'Host 仍按 120 条截断分组明细')
  assert.ok(client.includes('groupsInitRef.current = true'))
  assert.ok(client.includes("const target = data.groups.find((g) => g.isCurrent === true) ?? data.groups[0]"))
  assert.ok(client.includes('groupCurrentBadge'), '当前对话徽标丢失')
})

test('T3 01 通过资产打开对话：纯 DOM 路线，有失败兜底', () => {
  assert.ok(client.includes('async function openSessionById(sessionId)'))
  assert.ok(client.includes("const wanted = 'session:' + id"))
  assert.ok(client.includes('startsWith(\'overflow:\')'))
  assert.ok(client.includes('data-gallery-open-session'))
  assert.ok(client.includes('function GroupOpenButton'))
  assert.ok(client.includes('await copyText(sessionId)'), '找不到会话时应复制 ID 兜底')
  assert.ok(!/inject|sessionController/.test(client.slice(client.indexOf('async function openSessionById'), client.indexOf('const GROUP_STATE_LABEL'))), '不得注入宿主服务')
})

test('T4 02 归档只标注、不禁用打开入口；实测与左侧列表优先', () => {
  assert.ok(groupsSrc.includes("sessionState: isCurrent ? 'active' : stateOfSession(g.sessionId, states)"))
  assert.ok(indexSrc.includes("global?.archivedSessionIds"), '归档判定应读宿主官方字段')
  assert.ok(indexSrc.includes('tables?.workspaces'), '删除判定应读会话注册表')
  assert.ok(!/writeFile|mkdir/.test(indexSrc.slice(indexSrc.indexOf('export async function readSessionStates'))), '状态判定必须只读')
  assert.ok(client.includes('archived: [\'groupStateArchived\', \'groupStateHintArchived\']'))
  assert.ok(!client.includes("deleted: ['groupStateDeleted'"), '不得再按注册表推断「已删除」')
  assert.ok(!client.includes('&& stateBadge === null'), '状态徽标不得再禁用「打开对话」')
  assert.ok(client.includes('const canOpenSession = !group.isHistory && group.isCurrent !== true && !!group.sessionId'),
    '所有非当前 / 非历史组都必须保留打开入口（老板 2026-11-10 二次反馈）')
  assert.ok(client.includes("if (openResult === 'ok') return null"), '实测打开成功必须撤掉标注')
  assert.ok(client.includes('function sessionVisibleInSidebar('), '左侧列表可见裁决丢失')
  assert.ok(client.includes('无法重建对话'))
  assert.ok(!client.includes('groupStateLegacy'), '不该再出现「旧版会话」等额外状态')
  const keys = [
    'groupOpenSession', 'groupOpenTip', 'groupOpenDone', 'groupOpenMissed', 'groupOpenArchived',
    'groupStateArchived', 'groupStateDeleted', 'groupStateCannotReopen',
    'groupStateHintArchived', 'groupStateHintDeleted', 'groupStateRebuildHint', 'listTimeout',
  ]
  for (const k of keys) {
    assert.equal((client.match(new RegExp('\\b' + k + ':', 'g')) || []).length, 2, `${k} 应中英各一处`)
  }
})

test('T5 03 加载提速：索引缓存 + 请求缓存 + 超时兜底 + 刷新降频', () => {
  assert.ok(indexSrc.includes('sessionEntryCache'), '逐日志索引缓存缺失')
  assert.ok(indexSrc.includes('indexRootsKey'), '扫描目录变化时缓存应失效')
  assert.ok(httpSrc.includes('LIST_CACHE_MS') && httpSrc.includes('listInflight'))
  assert.ok(httpSrc.includes('sessionId, body?.page ?? 1'), '缓存键必须带 sessionId')
  assert.ok(client.includes('HOST_TIMEOUT_MS = 12000'))
  assert.ok(client.includes("err.code = 'gallery-timeout'"))
  // 刷新降频：从 15s 调到 60s，保留具名常量防回退
  assert.ok(/AUTO_REFRESH_MS = \d+/.test(client))
})

test('T6 buildGroups 行为：当前置顶、状态不换位、历史最后', async () => {
  const { buildGroups } = await import(pathToFileURL(path.join(ROOT, 'host/groups.js')).href)
  const mk = (sid, t, name) => ({
    sessionId: sid, sessionTitle: sid ?? '', sessionCreatedAt: t,
    category: 'final', mtime: t, relPath: name, absPath: 'C:/x/' + name, size: 1,
  })
  const states = {
    ok: true,
    archived: new Set(['s-arch']),
    known: new Set(['s-arch', 's-ok', 's-cur']),
  }
  const out = buildGroups([
    mk('s-arch', 1000, 'a.png'), mk('s-del', 4000, 'b.png'), mk('s-ok', 3000, 'c.png'),
    mk('s-cur', 2000, 'd.png'), mk(null, 0, 'e.png'),
  ], 120, 's-cur', states)
  assert.deepEqual(out.map((g) => g.sessionId), ['s-cur', 's-del', 's-ok', 's-arch', null])
  assert.equal(out[0].sessionState, 'active', '当前对话不能被误标成已删除')
  assert.equal(out[1].sessionState, 'active', '注册表里没有 ≠ 已删除，不能乱标')
  assert.equal(out[2].sessionState, 'active')
  assert.equal(out[3].sessionState, 'archived')
  assert.equal(out[4].isHistory, true)
})

test('T7 真实宿主数据：状态注册表只读可用', async () => {
  const { readSessionStates, stateOfSession } = await import(pathToFileURL(path.join(ROOT, 'host/session-index.js')).href)
  const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
  const states = await readSessionStates(home)
  assert.equal(stateOfSession(null, states), 'unassigned')
  if (!states.ok) return // 本机没有 workspace.json 时降级，不判失败
  assert.ok(states.archived instanceof Set && states.known instanceof Set)
  for (const id of states.archived) assert.equal(stateOfSession(id, states), 'archived')
  // 注册表只挂了少量会话，缺项不能推断成「已删除」（老板 2026-11-10 报的误标 bug）
  assert.equal(stateOfSession('session-definitely-not-in-registry', states), 'active')
})
