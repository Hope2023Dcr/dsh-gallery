/**
 * 2026-12-03「对话即根」回归
 *   node --test tests/conversation-as-root.test.mjs
 *
 * 老板 2026-12-03 19:15 实测反馈：往 `I:\DSH\餐饮店布局方案\08_产出` 放了两张图，
 * 资产台既不识别也不标素材。
 *
 * 根因不是分类逻辑，而是**范围**：收录只有两条路 —— 落在配置的扫描根内，
 * 或者落在根外但日志里有 present/write 证据。手拷进去的图两条都不占。
 *
 * 老板要的模型是「不预设固定路径，资产跟着对话走」：一个对话在哪干活，
 * 哪里就是它的根。于是 `resolveSessionScope` 现在会把「本对话在根外真正
 * 干过活的目录」交出来，scanGallery 把它们当**虚拟根**扫一遍：
 *   - 只收会话开始之后新出现的文件（沿用同目录放宽的时间门槛）
 *   - 一律标「素材」(input)，并打 virtualRoot 标记
 *   - 已经作为「本次产出 / 引用」单列的根外文件不再重复进主列表
 *   - 全局视图同样扫这批目录，归到当前对话组（两个视图必须对得上账）
 *
 * 防回退要点（静态契约）：虚拟根条目的 relPath 必须是 @@delivery@@ 前缀形态，
 * 不能改成「相对虚拟根」的路径 —— 那样前端既取不到图（media 路由按根拼），
 * 隐藏 / 标签的键也会和真实根撞车。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { SCAN_SRC } from './_scan-src.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8')
const scanJs = SCAN_SRC

const scan = await import(pathToFileURL(path.join(ROOT, 'host/scan.js')).href)
const { isScannableOutsideDir, scanGallery } = scan
const { ASSET_CATEGORY } = await import(pathToFileURL(path.join(ROOT, 'host/classify.js')).href)

const DSH_HOME = process.env.USERPROFILE ?? os.homedir()
const SETTINGS = path.join(DSH_HOME, '.dsh', 'dsh-gallery.json')

function loadConfig() {
  try {
    return JSON.parse(fs.readFileSync(SETTINGS, 'utf8'))
  } catch {
    return null
  }
}

const ROOTS = ['G:/DSH产出', 'G:/DSH任务文件']

// ---------------------------------------------------------------- 白名单判定

test('C1 盘根与浅层目录不当虚拟根（那是整个盘，不是一个工作目录）', () => {
  assert.equal(isScannableOutsideDir('I:/', ROOTS), false)
  assert.equal(isScannableOutsideDir('C:/', ROOTS), false)
  assert.equal(isScannableOutsideDir('C:/Users', ROOTS), false)
})

test('C2 系统目录 / 依赖目录 / DSH 运行数据一律拒绝', () => {
  assert.equal(isScannableOutsideDir('C:/Windows/System32', ROOTS), false)
  assert.equal(isScannableOutsideDir('C:/Program Files/ffmpeg/bin', ROOTS), false)
  assert.equal(isScannableOutsideDir(path.join(DSH_HOME, '.dsh', 'sessions'), ROOTS), false)
  assert.equal(isScannableOutsideDir('G:/work/node_modules/pkg', ROOTS), false)
  assert.equal(isScannableOutsideDir('G:/work/.git/objects', ROOTS), false)
})

test('C3 临时目录不扫（否则夹具目录会被吸进真实资产台）', () => {
  assert.equal(isScannableOutsideDir(os.tmpdir(), ROOTS), false)
  assert.equal(isScannableOutsideDir(path.join(os.tmpdir(), 'dsh-probe'), ROOTS), false)
})

test('C4 已经在扫描根内的目录不再当虚拟根（否则同一文件进两次）', () => {
  assert.equal(isScannableOutsideDir('G:/DSH产出/某个项目', ROOTS), false)
  assert.equal(isScannableOutsideDir('G:/DSH任务文件', ROOTS), false)
})

test('C5 普通工作目录放行', () => {
  const probe = 'I:/DSH/餐饮店布局方案'
  if (!fs.existsSync(probe)) {
    // 换机器没有这个盘：只验证判定函数不会因为「目录不存在」而误放行
    assert.equal(isScannableOutsideDir(probe, ROOTS), false)
    return
  }
  assert.equal(isScannableOutsideDir(probe, ROOTS), true)
})

// ---------------------------------------------------------------- 静态契约

test('C6 虚拟根上限常量存在（日志里目录再多也不能无限扫）', () => {
  assert.match(scanJs, /MAX_OUTSIDE_DIRS\s*=\s*\d+/)
  assert.match(scanJs, /MAX_VIRTUAL_ENTRIES\s*=\s*\d+/)
})

test('C7 虚拟根条目的 relPath 必须是 @@delivery@@ 形态', () => {
  // 前端 media / raw / preview 三个路由都靠这个前缀取根外文件；
  // 隐藏与手动标签也靠它做键，不会和真实根的相对路径串味。
  assert.match(scanJs, /relPath:\s*isVirtual\s*\?\s*'@@delivery@@'\s*\+\s*encodeURIComponent\(fullPath\)/)
})

test('C8 根外文件不再靠 relPath 拼绝对路径（必须走 absPath）', () => {
  assert.match(scanJs, /const abs = item\.absPath !== undefined/)
  assert.match(scanJs, /item\.absPath !== undefined\s*\n\s*\?\s*String\(item\.absPath\)/)
})

test('C9 已单列的交付不再重复进主列表', () => {
  assert.match(scanJs, /deliveredAbsSet/)
  assert.match(scanJs, /isVirtual && deliveredAbsSet\.has\(path\.resolve\(fullPath\)\.toLowerCase\(\)\)\)\s*continue/)
})

test('C10 全局视图中虚拟根归当前对话组、标素材', () => {
  assert.match(scanJs, /item\.virtualRoot === true/)
  assert.match(scanJs, /item\.category = ASSET_CATEGORY\.INPUT/)
})

// ---------------------------------------------------------------- 真实会话集成

const FIXTURE_SID = 'session-1d3ec680-efd6-4b26-903f-4190263e0bae'

test('C11 真实会话：根外工作目录里新出现的图被收录并标素材', async (t) => {
  const cfg = loadConfig()
  if (cfg === null) return t.skip('没有 dsh-gallery.json，跳过本机集成')
  const s = await scanGallery(cfg, 'image', 'session', FIXTURE_SID, 1, { maxItems: 5000 })
  if (!s || s.total === 0) return t.skip('本机没有这个会话，跳过')
  const virtual = s.items.filter((i) => i.virtualRoot === true)
  if (virtual.length === 0) return t.skip('该会话没有根外工作目录，跳过')
  for (const item of virtual) {
    assert.equal(item.category, ASSET_CATEGORY.INPUT, `${item.name} 应标素材`)
    assert.equal(item.externalAsset, true, `${item.name} 应标外部素材`)
    assert.ok(String(item.relPath).startsWith('@@delivery@@'), `${item.name} 的 relPath 必须是交付前缀形态`)
    // absPath 要真实存在，否则前端取图必 404
    assert.ok(typeof item.absPath === 'string' && fs.existsSync(item.absPath), `${item.name} 的 absPath 不存在`)
  }
})

test('C12 真实会话：同一文件不会既在交付分区又在主列表', async (t) => {
  const cfg = loadConfig()
  if (cfg === null) return t.skip('没有 dsh-gallery.json，跳过本机集成')
  const s = await scanGallery(cfg, 'image', 'session', FIXTURE_SID, 1, { maxItems: 5000 })
  if (!s || s.total === 0) return t.skip('本机没有这个会话，跳过')
  const deliveredAbs = new Set(
    [...s.delivered, ...s.referenced]
      .map((d) => (typeof d?.absPath === 'string' ? path.resolve(d.absPath).toLowerCase() : ''))
      .filter((x) => x !== ''),
  )
  for (const item of s.items) {
    if (item.virtualRoot !== true) continue
    assert.equal(deliveredAbs.has(path.resolve(item.absPath).toLowerCase()), false,
      `${item.name} 已经在交付分区里单列，不该再进主列表`)
  }
})
