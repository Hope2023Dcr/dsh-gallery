/**
 * 「按标签圈选」+ 批量入口一致化的回归（2026-11-25 第二轮）。
 *
 * 老板的原话：「批量操作还有很多要完善的，按标签选择归档是不是也可以融合在这里」。
 * 圈选走宿主新接口 categoryPaths（纯读、只回 relPath），不靠前端已加载的 60 条。
 * 这里用静态契约挡住三类回退：只选当前页、右键又退回单条、圈选写盘。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const httpJs = fs.readFileSync(path.join(ROOT, 'host/http.js'), 'utf8')
const clientJs = fs.readFileSync(path.join(ROOT, 'client.js'), 'utf8')

/** 取某个 if 块的源码切片（按下一个同级锚点截断），用于「这一块里不许写盘」这类断言。 */
function sliceBlock(src, startMarker, endMarker) {
  const a = src.indexOf(startMarker)
  assert.ok(a >= 0, `找不到锚点：${startMarker}`)
  const b = src.indexOf(endMarker, a + startMarker.length)
  assert.ok(b > a, `找不到结束锚点：${endMarker}`)
  return src.slice(a, b)
}

test('Host 新增 categoryPaths：纯读、只回 relPath 数组', () => {
  // 结束标记必须是下一个 op，不能用 groupMore —— 中间还插了 exportManifest / clearState，
  // 后者带 fsp.rm（删浏览记录），切进来就会误判 categoryPaths 有写操作。
  const block = sliceBlock(httpJs, "if (op === 'categoryPaths') {",
    "if (op === 'exportManifest') {")
  assert.ok(block.includes("return json({ ok: true, category: wanted, count: paths.length, truncated, paths })"),
    'categoryPaths 没有按约定回 paths 数组')
  for (const bad of ['writeFile(', 'unlink(', 'fsp.rm(', 'rename(']) {
    assert.ok(!block.includes(bad), `categoryPaths 里出现了写操作：${bad}`)
  }
})

test('categoryPaths 与 exportManifest 共用 collectAllEntries（圈中多少就导多少）', () => {
  const fn = sliceBlock(httpJs, 'async function collectAllEntries(', 'function slimGroups(')
  // global：优先吃 groupsFullCache，别再扫一次 7 秒的盘
  assert.ok(fn.includes('groupsFullCache.get(gKey)'), '全局视图没有复用全量分组缓存')
  assert.ok(fn.includes('GROUPS_FULL_CACHE_MS'), '缓存有效期没判')
  assert.ok(fn.includes('groupsCacheKey(kind, scope, sessionId, optsResolved, settingsStamp, derived)'),
    '缓存键口径与 list 不一致，永远命不中')
  // session：把 maxItems 抬到 5000 一次拿全，不再逐页重扫
  assert.ok(fn.includes('scanGallery(config, kind, scope, sessionId, 1, { maxItems: 5000 })'),
    '当前对话视图没有一次取全')
  assert.ok(fn.includes('truncated'), '截断没有如实回报')
  assert.ok(!fn.includes('for (let p = 2;'), '还在按页重扫，会把面板拖慢')

  // 一致性契约（v1.5.0）：两个入口都必须调同一个函数。
  // 谁另写一份，就会重演「圈中 300 张、导出只有 60 张」那种对不上的事。
  const pickBlock = sliceBlock(httpJs, "if (op === 'categoryPaths') {", "if (op === 'exportManifest') {")
  assert.ok(pickBlock.includes('await collectAllEntries('), 'categoryPaths 没走共用收集函数')
  const exportBlock = sliceBlock(httpJs, "if (op === 'exportManifest') {", "if (op === 'groupMore') {")
  assert.ok(exportBlock.includes('await collectAllEntries('), 'exportManifest 没走共用收集函数')
  assert.ok(exportBlock.includes('buildManifest({'), 'exportManifest 没走清单内核')
})

test('categoryPaths 的未知分类口径与列表一致（空 → unknown）', () => {
  const block = sliceBlock(httpJs, "if (op === 'categoryPaths') {",
    "if (op === 'exportManifest') {")
  assert.ok(block.includes("typeof f?.category === 'string' && f.category !== '' ? f.category : 'unknown'"),
    '空分类没有归到 unknown，会与台面显示不一致')
  assert.ok(block.includes("['final', 'input', 'intermediate', 'unknown'].includes(wanted)"),
    '没有拦非法分类')
})

test('前端圈选先问宿主，旧宿主缺 op 时退回已加载条目', () => {
  assert.ok(clientJs.includes('const selectByCategory = React.useCallback'), '缺少 selectByCategory')
  assert.ok(clientJs.includes("callHost('categoryPaths', { kind, scope, sessionId, category: cat })"),
    '没有走宿主全量接口')
  assert.ok(clientJs.includes('const poolFrom = () => {'), '缺少本地兜底池')
  assert.ok(clientJs.includes('if (rels.length === 0) rels = poolFrom()'), '旧宿主没有降级路径')
})

test('圈选是切换语义：整类已选时再点一次取消', () => {
  const block = sliceBlock(clientJs, 'const selectByCategory = React.useCallback',
    'const pickedCategories = React.useMemo')
  assert.ok(block.includes('const allIn = rels.every((rp) => next.has(rp))'), '没有判断「整类已选」')
  assert.ok(block.includes('if (allIn) next.delete(rp)'), '整类已选时没有取消')
  assert.ok(block.includes('setBatchMode(true)'), '圈选后没进批量模式')
  assert.ok(block.includes("if (categoryFilter[cat] === false) toggleCategory(cat)"),
    '圈选时没有把关着的分类打开，圈中了也看不见')
})

test('圈选有忙碌门：手快点两下不会被当成「选了又取消」', () => {
  assert.ok(clientJs.includes("if (pickBusyRef.current !== '') return"), '缺防重入门')
  assert.ok(clientJs.includes("'data-busy': pickBusy === key ? '1' : '0'"), '按钮没有忙碌态')
  assert.ok(clientJs.includes('disabled: pickBusy !== \'\''), '忙碌时没有禁用按钮')
})

test('图例每个分类带「选」按钮，整类选中时点亮', () => {
  assert.ok(clientJs.includes("'data-gallery-legend-pick': key"), '图例缺少按标签圈选入口')
  assert.ok(clientJs.includes('void selectByCategory(key)'), '按钮没接到圈选函数')
  assert.ok(clientJs.includes("'data-on': pickedCategories.has(key) ? '1' : '0'"), '缺少整类选中的视觉反馈')
  assert.ok(clientJs.includes('dg-legendPick:hover'), '缺少「选」按钮样式')
  // 图例项整体从 button 改成 span 包裹，否则按钮里套按钮（非法 DOM）
  assert.ok(clientJs.includes("className: 'dg-legendCell',"), '图例项没有改成容器包裹')
})

test('批量条有「全选当前 / 反选」，只作用于当前列表', () => {
  assert.ok(clientJs.includes("'data-gallery-batch-selall': true"), '缺全选当前入口')
  assert.ok(clientJs.includes("'data-gallery-batch-invert': true"), '缺反选入口')
  const block = sliceBlock(clientJs, "key: 'selAll',", "key: 'clearmark',")
  assert.ok(block.includes('visibleItems.map((it) => String(it?.relPath ?? \'\'))'), '全选没有走可见列表')
})

test('右键「复制文件」在批量选中时复制整批', () => {
  const block = sliceBlock(clientJs, 'onCopyFile: () => {', 'onDelete: () => {')
  assert.ok(block.includes("selected.size > 1 && selected.has(curRel) ? [...selected] : [curRel]"),
    '右键复制仍只复制单张')
  assert.ok(clientJs.includes("format(t('ctxCopyFileSelected'), { n: selected.size })"),
    '菜单文案没提示复制几个')
  assert.ok(clientJs.includes('actions.copyFileLabel ?? t(\'ctxCopyFile\')'), '菜单没有用动态文案')
})

test('右键「改标签」在批量选中时改整批', () => {
  const block = sliceBlock(clientJs, 'onEditLabel: () => {', '...(manualLabelOf(ctxMenu.item.relPath) !== null')
  assert.ok(block.includes('openBatchLabelDialog()'), '批量改标签没接到整批弹窗')
  assert.ok(block.includes('openLabelDialog(target)'), '单张改标签入口被弄丢了')
  assert.ok(clientJs.includes("format(t('labelEditSelected'), { n: selected.size })"), '缺整批改标签的文案')
})
