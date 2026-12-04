/**
 * v1.6.5：已归档对话单独成合集 + 收起组「默认继承上次扫描结果」。
 *
 * 老板 2026-11-25 原话：
 *   ①「已归档的对话也单独建一个合集」（22:29）；
 *   ②「为减少卡顿和资源占用，已归档 和 已隐藏 的资产默认继承上次扫描结果，
 *      只有点开对应对话才激活当前对话的一次刷新」（22:29）；
 *   ③「全局资产下 已归档对话、已隐藏对话，设置了不用每次扫描，
 *      历史资产数量更多，也同样处理」（23:07）。
 *
 * 为什么值得单开一个测试（不是普通小改）：
 *   · groupMore 缓存过期时会触发 **一次全库扫描**（本机 6941 张 / 约 5.8 秒）；
 *     每秒的 changes 轮询若把收起组也算进去，等于反复全库扫，这就是卡顿源头。
 *   · 历史资产池有 3000+ 张、没有 sessionId，之前特意放过了它；现在同样收进
 *     '__history__' 这个键，点开才刷一次。
 *   · 因此这里有五条硬契约，缺一条就会退回「收起来也照样费资源」：
 *       1. 轮询先按 tuckedRef 过滤，收起组的变动既不 groupMore 也不整表 refresh；
 *       2. tuckedRef 必须在渲染体每帧回写，否则轮询闭包读到的是旧集合；
 *       3. 点开（toggleGroup）才发一次 force:true 的 groupMore，且同一个组只发一次；
 *       4. 后端 groupMore 认 force:true，绕开 10 分钟缓存真扫一次，
 *          否则「点开刷新」拿到的还是旧快照，等于没刷；
 *       5. 历史池用 '__history__' 键，且用主列表同一把尺子（props.sessionId）扫描。
 *   · 归档认宿主官方 sessionState='archived'；既归档又隐藏按「隐藏优先」，
 *     同一个组不能同时出现在两个合集里。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const client = readFileSync(path.join(ROOT, 'client.js'), 'utf8')
const httpSrc = readFileSync(path.join(ROOT, 'host', 'http.js'), 'utf8')

test('后端：groupMore 认 force:true，强制绕过 10 分钟缓存真扫一次', () => {
  assert.match(
    httpSrc,
    /if \(body\?\.force === true \|\| entry === undefined \|\| Date\.now\(\) - entry\.at > GROUPS_FULL_CACHE_MS\)/,
    'groupMore 没接 force，点开收起组拿到的还是缓存旧快照',
  )
  // 强制分支里仍要真扫描并回写缓存，不能只清缓存不扫
  const block = httpSrc.slice(httpSrc.indexOf('if (op === \'groupMore\')'), httpSrc.indexOf('if (op === \'setContext\')'))
  assert.match(block, /await scanGallery\(config, kind, 'global', sessionId, 1\)/, '强制刷新没真扫')
  assert.match(block, /groupsFullCache\.set\(gKey, entry\)/, '强制刷新没回写缓存')
  // 后端按 groupKey 找组时，历史池的 key 必须和前端一致
  assert.match(block, /String\(g\?\.sessionId \?\? '__history__'\)/, '后端没认 __history__ 键')
})

test('前端：每秒轮询过滤收起组，全部收起时只 ack 不刷新', () => {
  assert.match(client, /const tucked = tuckedRef\.current/, '轮询没读收起集合')
  assert.match(
    client,
    /const activeChanged = changed\.filter\(\(c\) => !tucked\.has\(keyOfChange\(c\)\)\)/,
    '轮询没把收起组的变动过滤掉',
  )
  // 2026-11-26：这条断言原本锁的是 1.6.5 的**错误**行为 —— 把无归属变动
  // 归到 '__history__' 一起被收起组过滤，结果 Agent 脚本新生成的配音 mp3
  // 永远不自动出现在产出台。现在无归属变动必须用独立键保留，走整表兜底。
  assert.match(client, /return sid === '' \? '__unknown__' : sid/,
    '无归属变动必须用独立键保留，走整表 refresh 兜底')
  assert.doesNotMatch(client, /return sid === '' \? '__history__' : sid/,
    '不得再归到历史池键（会被收起组过滤吞掉）')
  assert.match(
    client,
    /if \(activeChanged\.length === 0\) \{\s*void callHost\('changesAck', \{ since: v \}\)/,
    '全是收起组时不能整表 refresh，只该 ack 掉版本号',
  )
  // 后续三处都改用 activeChanged，不能漏一处又变回全量
  assert.match(client, /const addTimes = activeChanged/, '高亮批次没用过滤后的变动')
  assert.match(client, /&& activeChanged\.every\(/, '局部刷判定没用过滤后的变动')
  assert.match(client, /for \(const c of activeChanged\)/, 'groupMore 循环没用过滤后的变动')
  // 无归属变动始终进 activeChanged（不再是收起组），整表兜底不能被吃掉
  assert.match(client, /if \(!canPartial\) \{ void refresh\(\); return \}/, '整表兜底被误删')
})

test('前端：tuckedRef 在渲染体每帧回写，且不在 setState updater 里发副作用', () => {
  assert.match(client, /tuckedRef\.current = tuckedNow/, '收起集合没有每帧回写')
  assert.match(client, /const openGroupsRef = React\.useRef\(openGroups\)\s*\n\s*openGroupsRef\.current = openGroups/, '展开状态没做 ref 镜像')
  // 刷新判断必须在 setOpenGroups 之前、基于 ref，不能在 updater 内触发
  const toggle = client.slice(client.indexOf('const toggleGroup = React.useCallback'), client.indexOf('// 组内中间产物开关已并入'))
  assert.ok(toggle.indexOf('forceRefreshTuckedGroup(key)') < toggle.indexOf('setOpenGroups((prev)'),
    '刷新副作用跑进 setState updater 了（严格模式会发两次）')
  assert.match(toggle, /!openGroupsRef\.current\.has\(key\)/, '没按「展开」而非「折叠」判断')
  assert.match(toggle, /!tuckedRefreshedRef\.current\.has\(key\)/, '同一个组会反复强制刷新')
})

test('前端：点开收起组发一次 force:true 的全量 groupMore，失败不抹掉旧卡片', () => {
  const fn = client.slice(client.indexOf('const forceRefreshTuckedGroup'), client.indexOf('const toggleGroup = React.useCallback'))
  assert.match(fn, /force: true/, '展开刷新没带 force')
  assert.match(fn, /limit: 5000/, '展开刷新没要全量')
  assert.match(fn, /groupKey: key/, '展开刷新没带 groupKey（会回空数组覆盖整组）')
  assert.match(fn, /if \(p\?\.ok !== true \|\| !Array\.isArray\(p\.files\) \|\| p\.files\.length === 0\) return/,
    '空返回会抹掉上次扫描结果')
  assert.match(fn, /\.catch\(\(\) => \{/, '刷新失败没兜底')
})

test('历史资产（无 sessionId）同样默认不刷，点开才刷一次', () => {
  const fn = client.slice(client.indexOf('const forceRefreshTuckedGroup'), client.indexOf('const toggleGroup = React.useCallback'))
  assert.doesNotMatch(fn, /sid === '__history__'\) return/, '历史池不该被刷新函数直接跳过')
  assert.match(fn, /const isHistory = key === '__history__'/, '没识别历史池键')
  assert.match(fn, /const scanSid = isHistory \? sessionId : key/, '历史池没用主列表同一把尺子扫')
  assert.match(fn, /String\(g\?\.sessionId \?\? '__history__'\) === key/, '历史池局部替换找不到组')
  assert.match(client, /\}, \[callHost, kind, sessionId\]\)/, 'sessionId 没进依赖数组')

  const zone = client.slice(client.indexOf('const visibleGroups = []'), client.indexOf('const renderGroupNode ='))
  assert.match(zone, /const isHistoryGroup = g\?\.isHistory === true/, '分区没识别历史池')
  assert.match(zone, /isHiddenGroup \|\| isArchivedGroup \|\| isHistoryGroup/, '收起集合漏了历史资产')
  assert.match(zone, /tuckedNow\.add\(isHistoryGroup \? '__history__' : sid\)/, '历史池没用 __history__ 键')
  assert.match(zone, /g\?\.isHistory !== true/, '历史资产池仍不该进隐藏/归档合集')
})

test('前端：三分区 —— 主列表 / 已归档 / 已隐藏，隐藏优先且不重复', () => {
  const zone = client.slice(client.indexOf('const visibleGroups = []'), client.indexOf('const renderGroupNode ='))
  assert.match(zone, /const archivedGroups = \[\]/, '没有归档分区')
  assert.match(zone, /const hiddenGroups = \[\]/, '没有隐藏分区')
  assert.match(zone, /const isArchivedGroup = realGroup && g\?\.sessionState === 'archived'/, '归档没认宿主官方字段')
  assert.match(zone, /if \(isHiddenGroup\) hiddenGroups\.push\(g\)\s*\n\s*else if \(isArchivedGroup\) archivedGroups\.push\(g\)/,
    '既归档又隐藏会同时进两个合集')
  assert.match(zone, /g\?\.isHistory !== true/, '历史资产池没被排除')
})

test('前端：底部两个独立折叠合集，默认都收起', () => {
  assert.match(client, /'data-gallery-archived-toggle': '1'/, '缺归档合集头')
  assert.match(client, /'data-gallery-hidden-toggle': '1'/, '缺隐藏合集头')
  assert.match(client, /const \[archivedOpen, setArchivedOpen\] = React\.useState\(false\)/, '归档合集没默认收起')
  assert.match(client, /setArchivedOpen\(\(v\) => !v\)/, '归档合集点了不展开')
  assert.match(client, /const archivedGroupNodes = archivedGroups\.map/, '归档组没渲染')
  // 两个合集都在 groups 容器内，顺序是 主列表 → 归档 → 隐藏
  const atArchived = client.indexOf("key: 'archivedWrap'")
  const atHidden = client.indexOf("key: 'hiddenWrap'")
  assert.ok(atArchived > 0 && atHidden > atArchived, '两个合集顺序不对或缺其一')
})

test('中英文案齐全（归档合集 + 继承上次扫描结果的说明）', () => {
  for (const key of ['archivedGroupTitle', 'archivedGroupHint', 'hiddenGroupHint']) {
    const hits = client.match(new RegExp(`\\n\\s+${key}: `, 'g')) ?? []
    assert.ok(hits.length >= 2, `${key} 需要中文与英文两份，实际 ${hits.length} 份`)
  }
  assert.match(client, /默认沿用上次扫描结果，点开其中一个才刷新那一个/, '中文没写清「继承上次扫描结果」')
  assert.match(client, /They keep the last scan result until you expand one/, '英文没写清「继承上次扫描结果」')
})
