/**
 * v0.14.7 外部素材纳入「当前对话」回归（纯函数 + 静态契约 + 本机可选集成）
 *   node --test tests/external-assets.test.mjs
 *
 * 老板 2026-11-12 实测反馈：文件夹里 50+ 张图，产出台「当前对话」只显示 3 张。
 * 根因：scope=session 用「会话日志引用过的精确相对路径」白名单过滤，
 * 外部拷进目录、没被日志 / frames.json 引用过的图一律被挡掉。
 *
 * 修法：把「本对话引用 / 登记过的精确目录」记成 sessionDirs，
 * 同目录下的其它图片也放行，并自动标 input（素材）。
 * 手动标签覆写仍然优先，刷新 / 重扫 / 重启都不回退。
 *
 * v0.14.8 追加：全局资产视图原先只把「日志 / frames.json 精确引用过」的文件
 * 挂到当前对话组，同目录外部图掉进「历史资产」标未归类；现在两种视图同口径，
 * 详见 global-current-assets.test.mjs。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8')
const scanJs = read('host/scan.js')

const scan = await import(pathToFileURL(path.join(ROOT, 'host/scan.js')).href)
const { ASSET_CATEGORY } = await import(pathToFileURL(path.join(ROOT, 'host/classify.js')).href)

test('E1 parentDirOf：相对路径 → 精确父目录（小写、正反斜杠都认）', () => {
  assert.equal(scan.parentDirOf('2026-11-12-Qwen遮罩局部重绘验证/a.png'),
    '2026-11-12-qwen遮罩局部重绘验证')
  assert.equal(scan.parentDirOf('设计参考库/siyuan-workspace/conf/b.png'),
    '设计参考库/siyuan-workspace/conf')
  assert.equal(scan.parentDirOf('ROOT-ONLY.png'), '')
  assert.equal(scan.parentDirOf('设计参考库\\assets\\c.PNG'), '设计参考库/assets')
  assert.equal(scan.parentDirOf(null), '')
})

test('E2 categoryForSessionAsset：日志分类优先，外部素材自动标「素材」', () => {
  assert.equal(scan.categoryForSessionAsset(ASSET_CATEGORY.FINAL, true), ASSET_CATEGORY.FINAL)
  assert.equal(scan.categoryForSessionAsset(ASSET_CATEGORY.INTERMEDIATE, false), ASSET_CATEGORY.INTERMEDIATE)
  assert.equal(scan.categoryForSessionAsset(undefined, true), ASSET_CATEGORY.INPUT)
  assert.equal(scan.categoryForSessionAsset(null, true), ASSET_CATEGORY.INPUT)
  assert.equal(scan.categoryForSessionAsset(undefined, false), null)
  assert.equal(ASSET_CATEGORY.INPUT, 'input')
})

test('E3 扫描代码：精确路径白名单仍第一优先，同目录才放行外部图', () => {
  assert.match(scanJs, /sessionDirSet = new Set/)
  assert.match(scanJs, /sessionDirs\.add\(parentDirOf\(relPath\)\)/)
  assert.match(scanJs, /sessionDirSet\.add\(parentDirOf\(rel\)\)/)
  assert.ok(scanJs.includes('!sessionDirSet.has(parentDirOf(relPath))) continue'))
  assert.match(scanJs, /externalAsset = true/)
  // 未被引用的外部图不会冒充「过程稿」：分类必须走纯函数，且手动标签仍最后覆写
  assert.match(scanJs, /categoryForSessionAsset\(autoCategory, item\.externalAsset\)/)
  assert.match(scanJs, /if \(manual !== undefined && LABEL_CATEGORIES\.includes\(manual\?\.category\)\)/)
  // 2026-12-03 需求对齐：产出根内无归属的原有文件以「素材」展示，仍兜底在历史组
  assert.match(scanJs, /item\.category = ASSET_CATEGORY\.INPUT/)
  assert.match(scanJs, /item\.sessionId = null/)
})

test('E4 诊断信息透传：scopeInfo 带 externalDirs / globalExternalDirs / externalAssets', () => {
  assert.match(scanJs, /externalDirs: sessionDirSet\?\.size \?\? 0/)
  assert.match(scanJs, /globalExternalDirs: globalCurrentDirs\?\.size \?\? 0/)
  assert.match(scanJs, /externalAssets: matches\.reduce/)
})

// 本机集成：只在真实资产目录存在时跑，保证测试文件搬走也能全绿
test('E5 本机集成：当前对话能把同目录外部图纳入并标素材', async (t) => {
  const root = 'G:/DSH产出'
  const dir = path.join(root, '2026-11-12-Qwen遮罩局部重绘验证')
  const settings = 'C:/Users/Administrator/.dsh/dsh-gallery.json'
  if (!fs.existsSync(dir) || !fs.existsSync(settings)) {
    t.skip('本机资产目录不存在，跳过集成断言')
    return
  }
  const config = JSON.parse(fs.readFileSync(settings, 'utf8'))
  const sid = 'session-db919a93-a3e7-4a68-909e-9f62907273b7'
  const r = await scan.scanGallery(config, 'image', 'session', sid, 1)
  const cats = {}
  for (const item of r.items) cats[String(item.category)] = (cats[String(item.category)] || 0) + 1
  assert.ok(r.total > 3, '外部图片应被纳入，不能只剩 3 张登记遮罩')
  assert.ok((cats.input ?? 0) > 0, '外部图片应自动标为素材(input)')
  assert.ok(r.scopeInfo.externalDirs >= 1)
  assert.ok(r.scopeInfo.externalAssets > 0, '应统计出自动纳入的外部素材数')
  // v0.14.8：全局资产下「当前对话」组也必须与当前对话视图同口径
  const g = await scan.scanGallery(config, 'image', 'global', sid, 1)
  const cur = g.groups?.find((x) => x.isCurrent)
  assert.ok(g.total > 0)
  // 2026-12-02：组里现在还含「本次产出」交付（产出根外），
  // 否则只在根外产出的对话在全局列表里根本不成组。
  assert.equal(cur?.fileCount, r.total + Number(r.deliveredTotal ?? 0),
    '全局当前对话组 = 根内条目 + 本次产出交付')
  // v0.14.8 遗留（2026-11-12 18:58 实测）：全局视图把「同目录但会话索引无归属」
  // 的老验证图一律标 input，session 视图按精确白名单把它们标成过程稿，
  // 两视图 category 口径尚未统一（本机实测差 16 张），归属数量则完全一致。
  // 集成断言只钉「归属 / 数量 / 素材非空」结构契约，避免本机资产目录增删就假红；
  // 分类口径统一另案处理，不在这里假装相等。
  assert.ok((cur?.counts.input ?? 0) >= (cats.input ?? 0),
    '全局视图至少要覆盖当前对话的全部外部素材')
  assert.ok((cur?.counts.input ?? 0) > 0, '全局视图里外部素材必须标「素材」')
  assert.ok(g.scopeInfo.globalExternalDirs >= 1, '全局模式也要取到同目录集合')
  assert.ok(!String(cur?.title ?? '').startsWith('session-'), '组名不能退化成 sessionId 前缀')
  const summed = (g.groups ?? []).reduce((n, x) => n + x.fileCount, 0)
  // 2026-11-25：一张图可以同时属于多个「用过它」的对话（多归属），
  // 所以组内条目之和 >= 总数；判据改成「去重后必须覆盖全部」，既不丢也不重。
  assert.ok(summed >= g.total, '组内条目之和不可能小于总条目')
  const covered = new Set()
  for (const grp of (g.groups ?? [])) {
    for (const f of (grp.files ?? [])) covered.add(f.relPath)
  }
  // 2026-12-28 口径统一：引用资料也并入全局分组，covered 会比
  // 「根内 total + 交付 deliveredTotal」多出引用条数（均为 @@delivery@@ 虚拟路径）。
  // 核心契约仍是「重新归属只搬文件，不能丢」：覆盖集不小于二者之和。
  assert.ok(covered.size >= g.total + Number(g.deliveredTotal ?? 0),
    '重新归属只搬文件，不能丢文件（本次产出交付与引用同样在组里）')
  const hist = g.groups?.find((x) => x.isHistory)
  assert.ok(hist?.fileCount > 0, '历史资产组仍要保留其它未归属文件')
})

test('E6 静态契约：全局「当前对话」组优先于历史会话索引，两种视图同口径', () => {
  assert.match(scanJs, /if \(!isSession && sessionId !== ''\)/)
  assert.match(scanJs, /globalCurrentDirs = dirs/)
  assert.match(scanJs, /globalCurrentExactRels = exactRels/)
  assert.match(scanJs, /globalCurrentCategory = categoryByRel/)
  assert.match(scanJs, /globalCurrentExactRels !== null/)
  assert.match(scanJs, /globalCurrentExactRels\.has\(item\.relPath\.toLowerCase\(\)\)/)
  assert.match(scanJs, /globalCurrentDirs !== null && globalCurrentDirs\.has\(parentDirOf\(item\.relPath\)\)/)
  // 2026-11-15 老板实测「全局 2 张 / 当前对话视图 4 张」：
  // 本对话的图被更早引用过它的老对话抢走，所以当前对话判定必须排在 owner 之前。
  const currentAt = scanJs.indexOf('} else if (globalCurrentExactRels !== null')
  // 2026-11-25：owner 分支改名 indexedOwner（一张图可多归属），顺序契约不变
  const ownerAt = scanJs.indexOf('} else if (indexedOwner !== undefined) {')
  assert.ok(currentAt >= 0 && ownerAt > currentAt, '当前对话判定必须排在精确归属之前')
  // 分类与 session 视图同口径；手动标签覆写仍在最后，刷新 / 重扫 / 重启都不回退
  assert.match(scanJs, /item\.category = categoryForSessionAsset\(globalCurrentCategory\?\.get\(relKey\), !exact\)/)
  assert.ok(scanJs.indexOf('manualLabels[item.relPath]') > ownerAt)
  // 组名回退：会话索引没该会话时，用 frames.json 登记的标题补
  assert.match(scanJs, /if \(title === ''\) title = String\(f\.sessionTitle \?\? ''\)/)
})

// 2026-11-15 真实缺陷回归：用 G 盘真实资产与真实会话日志，逐张比对两种视图。
// 日志被清理 / 换机器时自动跳过，绝不假红。
test('E7 本机集成：全局「当前对话」组与当前对话视图逐张一致', async (t) => {
  const home = 'C:/Users/Administrator/.dsh'
  const settings = path.join(home, 'dsh-gallery.json')
  const sessions = path.join(home, 'sessions')
  if (!fs.existsSync(settings) || !fs.existsSync(sessions)) {
    t.skip('本机会话日志不存在，跳过集成断言')
    return
  }
  const { DEFAULT_SESSIONS_DIR } = await import(pathToFileURL(path.join(ROOT, 'host/constants.js')).href)
  const { resolveOptions } = await import(pathToFileURL(path.join(ROOT, 'host/settings.js')).href)
  const { readSessionLogText } = await import(pathToFileURL(path.join(ROOT, 'host/session.js')).href)
  const { buildSessionIndex } = await import(pathToFileURL(path.join(ROOT, 'host/session-index.js')).href)
  const opts = resolveOptions({})
  const idx = await buildSessionIndex(DEFAULT_SESSIONS_DIR, opts, {
    readSessionLogText, extractAssetInfo: scan.extractAssetInfo,
  })
  const hit = [...idx.entries()].find(([, e]) => String(e.title ?? '').includes('查找产出目录定稿图路径'))
  if (hit === undefined) {
    t.skip('该会话日志已不在，跳过集成断言')
    return
  }
  const sid = hit[0]
  const g = await scan.scanGallery({}, 'image', 'global', sid, 1)
  const s = await scan.scanGallery({}, 'image', 'session', sid, 1)
  const cur = g.groups?.find((x) => x.sessionId === sid)
  const inSession = new Set((s.items ?? []).map((i) => i.relPath))
  // 2026-12-02：本次产出（产出根外）也进全局「当前对话」组，比对时一并算上
  for (const d of (s.delivered ?? [])) {
    if (/^\.(png|jpe?g|webp|gif|bmp|avif|tiff?)$/i.test(String(d.extension ?? ''))) inSession.add(d.relPath)
  }
  const inGroup = new Set((cur?.files ?? []).map((f) => f.relPath))
  assert.equal(inGroup.size, inSession.size, '两种视图的张数必须一致（含本次产出交付）')
  for (const rel of inSession) assert.ok(inGroup.has(rel), `全局当前对话组少了 ${rel}`)
  const summed = (g.groups ?? []).reduce((n, x) => n + x.fileCount, 0)
  // 2026-11-25：一张图可以同时属于多个「用过它」的对话（多归属），
  // 所以组内条目之和 >= 总数；判据改成「去重后必须覆盖全部」，既不丢也不重。
  assert.ok(summed >= g.total, '组内条目之和不可能小于总条目')
  const covered = new Set()
  for (const grp of (g.groups ?? [])) {
    for (const f of (grp.files ?? [])) covered.add(f.relPath)
  }
  // 2026-12-28 口径统一：引用资料也并入全局分组，covered 会比
  // 「根内 total + 交付 deliveredTotal」多出引用条数（均为 @@delivery@@ 虚拟路径）。
  // 核心契约仍是「重新归属只搬文件，不能丢」：覆盖集不小于二者之和。
  assert.ok(covered.size >= g.total + Number(g.deliveredTotal ?? 0),
    '重新归属只搬文件，不能丢文件（本次产出交付与引用同样在组里）')
})
