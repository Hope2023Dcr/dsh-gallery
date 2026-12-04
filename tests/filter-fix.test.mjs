/**
 * v0.14.3 筛选修复回归（离线静态断言）
 *   node --test tests/filter-fix.test.mjs
 *
 * 钉死三件事：
 *   ① 「当前对话」等非分组视图也按顶部分类开关裁卡片，不再点了没反应
 *   ② 组内「隐藏 / 显示中间产物」第二套开关彻底移除，过程稿只认顶部开关
 *   ③ 头部计数跟随筛选变化，全关掉时筛选条仍在、空态有提示，能点回来
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const raw = fs.readFileSync(path.join(ROOT, 'client.js'))
const src = raw.toString('utf8')

test('F1 当前对话视图按分类开关渲染', () => {
  assert.match(src, /const visibleItems = React\.useMemo\(/)
  assert.match(src, /items\.filter\(\(it\) => categoryFilter\[bucketOf\(it\)\] !== false\)/)
  assert.match(src, /const mediaGridChildren = visibleItems\.map\(/)
  assert.match(src, /const gridChildren = visibleItems\.map\(/)
  assert.match(src, /openViewer\(visibleItems\.indexOf\(opened\), anchorEl, visibleItems\)/)
  // 非分组网格里不能再出现 items.map 渲染卡片
  assert.doesNotMatch(src, /const gridChildren = items\.map\(/)
  assert.doesNotMatch(src, /const mediaGridChildren = items\.map\(/)
})

test('F2 重复的组内中间产物开关已移除', () => {
  for (const gone of [
    'data-gallery-toggle-interim', 'toggleInterim', 'setShowInterim',
    'showInterim[groupKey]', 'showIntermediate', 'const hiddenCount =', 'interimBtn',
    'groupHideIntermediate\')', 'groupShowIntermediate\')',
  ]) {
    assert.ok(!src.includes(gone), 'still present: ' + gone)
  }
  // 分组过滤只剩一行、只认顶部开关。
  // 2026-11-15 起明细是「首次 60 张 + 按需追加」，所以数据源是 allFiles，
  // 但过滤条件本身仍只有一条、仍只认顶部开关。
  assert.match(src, /const allFiles = \[\.\.\.\(Array\.isArray\(group\.files\) \? group\.files : \[\]\), \.\.\.extra\]/)
  assert.match(src, /const visibleFiles = allFiles\.filter\(\s*\(f\) => categoryFilter\[bucketOf\(f\)\] !== false\)/)
  // 分组操作区只留「打开对话」
  assert.match(src, /canOpenSession\s*\? h\('div', \{ className: 'dg-groupActions'/)
})

test('F3 计数、空态、可恢复', () => {
  // 2026-12-02：顶部总数把「本次产出」交付项算进去，只在根外产出的对话不再显示 0 / 0
  assert.match(src, /format\(t\('subCount'\), \{\s*shown: visibleItems\.length \+ deliveredVisibleItems\.length,/)
  assert.match(src, /total: data\.total \+ Number\(data\.deliveredTotal \?\? 0\),/)
  assert.match(src, /const legend = data !== null && \(items\.length > 0 \|\| deliveredItems\.length > 0 \|\| referencedItems\.length > 0\)/)
  assert.match(src, /key: 'filterEmpty'.*t\('filterEmptyHint'\)/)
  assert.match(src, /filterEmptyHint: '当前筛选下没有可显示的文件/)
  assert.match(src, /filterEmptyHint: 'Nothing to show under the current filters/)
  // 没有残留的重复计数计算
  assert.ok(!src.includes('const visibleStats'))
})

test('F4 CRLF 与发布包一致', () => {
  const crlf = (raw.toString('latin1').match(/\r\n/g) || []).length
  const lf = (raw.toString('latin1').match(/\n/g) || []).length
  assert.equal(crlf, lf, 'mixed line endings')
  assert.ok(crlf > 7000)
})
