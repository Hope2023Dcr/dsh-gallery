/**
 * 老板 2026-11-10 二次反馈的 bug 回归：
 * 截图里「Chief (2)」「PluginResearcher (1)」被标「已归档」并禁用「打开对话」，
 * 但左侧列表里 Chief / PluginResearcher 明明还在，能点开。
 *
 * 根因：宿主渐进渲染，折叠行不在 DOM；旧裁决只按「ID 查行 + aria-description」判断，
 * 查不到就当成打不开，还顺手禁用了按钮。
 *
 * 本测试把 client.js 里的纯裁决函数抽出来真跑一遍，钉死新口径：
 *   实测成功 > 左侧可见 > 实测失败 > 宿主归档字段。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const client = fs.readFileSync(path.join(ROOT, 'client.js'), 'utf8')

/** 按花括号配对抽出一个顶层函数声明（这几个函数体内没有易混淆的字符串花括号）。 */
function extractFn(name) {
  const start = client.indexOf(`function ${name}(`)
  assert.ok(start >= 0, `client.js 里找不到 ${name}`)
  let depth = 0
  for (let i = client.indexOf('{', start); i < client.length; i += 1) {
    if (client[i] === '{') depth += 1
    else if (client[i] === '}') {
      depth -= 1
      if (depth === 0) return client.slice(start, i + 1)
    }
  }
  throw new Error(`抽取 ${name} 失败`)
}

const sandbox = new Function(`
  const GROUP_STATE_LABEL = { archived: ['groupStateArchived', 'groupStateHintArchived'] };
  const t = (k) => k;
  ${extractFn('normalizeSessionTitle')}
  ${extractFn('sessionVisibleInSidebar')}
  ${extractFn('groupStateBadge')}
  return { normalizeSessionTitle, sessionVisibleInSidebar, groupStateBadge };
`)()

test('静态：不再用 DOM 行存在 / aria-description 预判，也不再禁用打开按钮', () => {
  assert.ok(!client.includes('function sessionRowOpenable('), '旧裁决函数还在')
  assert.ok(client.includes('function readSidebarSessions()'), '缺少左侧列表快照')
  assert.ok(client.includes("if (openResult === 'ok') return null"), '实测成功没优先级')
  assert.ok(client.includes('const canOpenSession = !group.isHistory && group.isCurrent !== true && !!group.sessionId'),
    '「打开对话」仍被状态徽标禁用')
  assert.ok(!client.includes("if (row.getAttribute('aria-description')) return { ok: false"),
    '仍因 aria-description 拒绝点击会话行')
  assert.ok(client.includes("if (key.startsWith('session:')) ids.add"), '没有收集左侧会话 ID')
  assert.ok(client.includes('sidebar.titles.has(title)'), '没有按标题兜底')
})

test('标题归一化：Chief (2) / PluginResearcher (1) 视作左侧同名会话', () => {
  const { normalizeSessionTitle } = sandbox
  assert.equal(normalizeSessionTitle('Chief (2)'), 'chief')
  assert.equal(normalizeSessionTitle('PluginResearcher (1)'), 'pluginresearcher')
  assert.equal(normalizeSessionTitle('Chief 3 天前'), 'chief')
  assert.equal(normalizeSessionTitle('  云上仙宫 2:19 横版图生成  '), '云上仙宫 2:19 横版图生成')
})

test('裁决顺序：左侧可见 / 实测成功一律不标，实测失败才标无法重建', () => {
  const { sessionVisibleInSidebar, groupStateBadge } = sandbox
  const sidebar = {
    ids: new Set(['session-live']),
    titles: new Set(['chief', 'pluginresearcher', '云上仙宫 2:19 横版图生成']),
  }

  // 截图里被误标的两组：归一化后与左侧同名 → 不标
  const chief = { sessionId: 'session-old', title: 'Chief (2)', sessionState: 'archived' }
  assert.equal(sessionVisibleInSidebar(chief, sidebar), true)
  assert.equal(groupStateBadge(chief, (k) => k, undefined, sidebar), null)
  const pr = { sessionId: 'session-old-2', title: 'PluginResearcher (1)', sessionState: 'archived' }
  assert.equal(groupStateBadge(pr, (k) => k, undefined, sidebar), null)

  // 同 ID 直接命中
  assert.equal(groupStateBadge(
    { sessionId: 'session-live', title: '任意标题', sessionState: 'archived' },
    (k) => k, undefined, sidebar,
  ), null)

  // 左侧确实没有、宿主标了归档 → 才标「已归档」
  const realArchived = { sessionId: 'session-gone', title: '批量生成角色定妆照', sessionState: 'archived' }
  const badge = groupStateBadge(realArchived, (k) => k, undefined, sidebar)
  assert.ok(badge !== null)
  assert.equal(badge.label, 'groupStateArchived')

  // 实测能打开 → 连真归档的标注也撤掉
  assert.equal(groupStateBadge(realArchived, (k) => k, 'ok', sidebar), null)
  // 实测打不开 → 改标无法重建
  const failed = groupStateBadge(realArchived, (k) => k, 'failed', sidebar)
  assert.equal(failed.label, 'groupStateCannotReopen')
  assert.equal(failed.state, 'unreachable')

  // 当前对话 / 历史资产一律不标
  assert.equal(groupStateBadge({ ...realArchived, isCurrent: true }, (k) => k, undefined, sidebar), null)
  assert.equal(groupStateBadge({ ...realArchived, isHistory: true }, (k) => k, undefined, sidebar), null)
  // 普通 active 会话、左侧也没找到 → 不标（不臆测已删除）
  assert.equal(groupStateBadge(
    { sessionId: 'session-x', title: '没见过的会话', sessionState: 'active' },
    (k) => k, undefined, sidebar,
  ), null)
})
