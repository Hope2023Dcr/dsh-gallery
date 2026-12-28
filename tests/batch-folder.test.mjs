/* v1.7.14 · 批量下载图库：目录卡 + 资源管理器打开（2026-12-09）
 *
 * 老板原话：「通过技能抓取的图片，并没有实时在资产台出现……全部按产出图片收录会很多很卡，
 * 也导致图片资产太多不好查找真正需要的产出，它们不应该归类为产出图片。
 * 能否在任务批量抓取下载图片一开始，生成存放图片的文件夹时候，资产台展示这个文件夹，
 * 并提供打开链接按钮，引导用本机资源管理器查看」
 *
 * 所以这一版**一张图都不收**，只把「下载目录」做成一张卡：
 *   目录来自命令证据（$var="D:\…" / --out / cd + 下载关键词），
 *   真伪由「递归图片数 ≥ batchFolderMin」把关，命中后前端只渲染目录卡。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { extractBatchOutDirs, isBatchFolderUsable, measureBatchFolder } from '../host/scan.js'
import { isBatchFolderAllowed, rememberBatchFolders } from '../host/media.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const CLIENT = fs.readFileSync(path.join(ROOT, 'client.js'), 'utf8')
const HTTP = fs.readFileSync(path.join(ROOT, 'host', 'http.js'), 'utf8')
const SCAN = fs.readFileSync(path.join(ROOT, 'host', 'scan.js'), 'utf8')

/** 造一行 tool/call 日志（arguments 是字符串，所以转换两次）。 */
function callLine(cmd, at = 1_800_000_000_000, name = 'pwsh') {
  return JSON.stringify({
    type: 'tool/call',
    seq: 1,
    time: at,
    data: { name, arguments: JSON.stringify({ command: cmd }) },
  })
}

test('B1 命令证据：变量赋值 + --out 解析出真实目录', () => {
  const log = [
    callLine('$out="D:\\work\\dsh\\gallery-batch" & $py collect.py --depth B --download-images --out $out'),
  ].join('\n')
  const dirs = extractBatchOutDirs(log)
  assert.equal(dirs.size, 1, '应当只识别出一个输出目录')
  const only = [...dirs.values()][0]
  assert.equal(only.dir.toLowerCase(), path.resolve('D:/work/dsh/gallery-batch').toLowerCase())
})

test('B2 命令证据：--out 直写路径 / cd 兜底 / 非下载命令不认', () => {
  const direct = extractBatchOutDirs(
    callLine('& $py collect.py --download-images --out "D:\\work\\dsh\\direct-lib"'),
  )
  assert.equal(direct.size, 1, '--out 后直接写路径也要认')

  const viaCd = extractBatchOutDirs(
    callLine('cd "D:\\work\\dsh\\cd-lib" ; python scrape.py --images 20'),
  )
  assert.equal(viaCd.size, 1, '没有 --out 时退回 cd 的工作目录')

  // 只是普通脚本输出（没有下载 / 图片关键词）→ 不算图库
  const plain = extractBatchOutDirs(callLine('& $py build.py --out "D:\\work\\dsh\\report"'))
  assert.equal(plain.size, 0, '普通 --out 不能被当成批量图库')

  // 非绝对路径 / 非法目录一律丢掉
  const relative = extractBatchOutDirs(callLine('$out="images" & $py collect.py --download-images --out $out'))
  assert.equal(relative.size, 0, '相对路径无法代表图库位置')
})

test('B3 目录准入：临时目录 / 系统目录拒绝，工作目录放行', () => {
  assert.equal(isBatchFolderUsable('D:/work/dsh/case-lib'), true, '工作图库应放行')
  assert.equal(isBatchFolderUsable('C:\\Windows\\System32'), false, '系统目录拒绝')
  assert.equal(isBatchFolderUsable('C:\\Users\\2025\\AppData\\Local\\Temp\\x'), false, 'AppData 拒绝')
  assert.equal(isBatchFolderUsable('D:\\tmp\\batch'), false, '临时目录拒绝（技能自测产物）')
  assert.equal(isBatchFolderUsable('D:\\Downloads\\imgs'), false, '下载目录拒绝')
  assert.equal(isBatchFolderUsable('D:\\'), false, '盘根拒绝')
})

test('B4 目录统计：递归数图片、按装着图片的目录数计文件夹', async () => {
  const base = await fsp.mkdtemp(path.join(os.tmpdir(), 'dg-batch-'))
  try {
    const lib = path.join(base, 'gallery-lib')
    for (const caseName of ['case-a', 'case-b']) {
      const dir = path.join(lib, 'images', caseName)
      await fsp.mkdir(dir, { recursive: true })
      for (let i = 0; i < 6; i += 1) {
        await fsp.writeFile(path.join(dir, `${i}.jpg`), Buffer.alloc(1024))
      }
      await fsp.writeFile(path.join(dir, 'note.txt'), 'x')
    }
    const m = await measureBatchFolder(lib)
    assert.equal(m.imageCount, 12, '递归应数到 12 张图')
    assert.equal(m.imageDirs, 2, '含图片的目录是 2 个案例文件夹')
    assert.equal(m.bytes, 12 * 1024, '体积应累加')
    assert.ok(m.newestMtime > 0, '应记下最新 mtime')
  } finally {
    await fsp.rm(base, { recursive: true, force: true })
  }
})

test('B9 目录卡目录整棵不进图片列表：虚拟根 / 真实根 / 深层补录三道都挡', () => {
  // 昨天 DSH-网图 1191 张既出卡又逐张进列表（计数一模一样），面板被塞满。
  assert.match(SCAN, /const batchFolderSkipSet = new Set\(\)/, '要有图库目录排除集')
  assert.match(SCAN, /if \(batchFolderSkipSet\.has\(abs\)\) continue/, '虚拟根跳过图库目录')
  assert.match(SCAN, /if \(batchFolderSkipSet\.has\(path\.resolve\(fullPath\)\.toLowerCase\(\)\)\) continue/,
    'BFS 遍历真实根时也跳过图库目录')
  assert.match(SCAN, /if \(inBatch\) continue/, '深层交付补录通道同样跳过')
})

test('B10 命令识别收紧：处理图片的脚本不算抓图，不能把 cd 工作目录误收成图库卡', () => {
  // 昨天 `cd default-workspace && python -c "from PIL import Image …"` 里的
  // Image 命中 images?、打印语句有「图片」，19 张测试图被误收成图库卡。
  assert.ok(/const BATCH_CD_DOWNLOAD_RE = \/[^\n]*\/i/.test(SCAN), 'cd 兜底要有独立的下载动作正则')
  assert.ok(!/\bimages\?\b/.test(SCAN.match(/const BATCH_CD_DOWNLOAD_RE = \/[^\n]*/)?.[0] ?? ''),
    'cd 兜底正则不能含 images? / 图片这类"处理图片也会出现"的字样')
  assert.match(SCAN, /if \(targets\.length === 0 && BATCH_CD_DOWNLOAD_RE\.test\(cmd\)\) \{/,
    'cd 兜底必须先过下载动作判定')
  assert.ok(/\\bcollect\\b/.test(SCAN), 'collect 要加词边界，import collections 不再误命中')

  // 行为断言：从 PIL import Image 的普通处理命令不再产出候选；真抓图命令仍产出
  const processing = callLine('cd "D:\\work\\dsh\\workspace" && python -c "from PIL import Image; print(\'图片 19 张\')"')
  assert.equal(extractBatchOutDirs(processing).size, 0, '处理图片的脚本不能当成图库')
  const scraping = callLine('cd "D:\\work\\dsh\\workspace" && python collect.py --download-images')
  assert.equal(extractBatchOutDirs(scraping).size, 1, '真抓图命令仍然要认')
})

test('B5 host 下发：当前对话与全局都要带 batchFolders，且扫描会登记目录白名单', () => {
  // 2026-12-09 老板截图：全局资产里 1191 张抓图还在，当前对话却是 0 条。
  // 根因是全局分支没继承当前会话的 batchFolders，排除集为空。
  assert.match(SCAN, /globalCurrentBatchFolders = Array\.isArray\(current\.batchFolders\)/)
  assert.match(SCAN, /: globalCurrentBatchFolders/)
  // 全局当前对话组被清空后不能整个消失：补空组并把卡挂上去
  assert.match(SCAN, /groups\.unshift\(currentGroup\)/)
  assert.match(SCAN, /currentGroup\.batchFolders = batchFolders/)
  assert.ok(!/const batchFolders = isSession && Array\.isArray\(scopeInfo\.batchFolders\)/.test(SCAN),
    '全局不能再拿空数组当 batchFolders')
  assert.match(SCAN, /rememberBatchFolders\(batchFolders\.map\(\(f\) => f\.absPath\)\)/)
  assert.match(SCAN, /scan: \{ directories, entries, capped, batchFolders \}/)
  assert.match(SCAN, /collectBatchFolders\(logText, \{ min: opts\?\.batchFolderMin \}\)/)
  // 阈值来自设置，0 = 关闭折叠
  assert.match(SCAN, /if \(floor <= 0\) return \[\]/)
})

test('B6 打开目录：只认登记过的目录（不设白名单就是任意目录口子）', () => {
  const dir = path.resolve('D:/work/dsh/allowed-lib')
  assert.equal(isBatchFolderAllowed(dir), false, '未登记的目录不能打开')
  rememberBatchFolders([dir])
  assert.equal(isBatchFolderAllowed(dir), true, '本次扫描下发过才允许打开')
  assert.equal(isBatchFolderAllowed('D:/work/dsh/other-lib'), false, '别的目录仍拒绝')

  assert.match(HTTP, /if \(op === 'openDir'\)/, 'host 要有 openDir')
  assert.match(HTTP, /!isBatchFolderAllowed\(absolute\)/, 'openDir 必须过白名单')
  assert.match(HTTP, /'not-allowed'/, '未登记的目录要明确拒绝')
  // 目录不能走 reveal（reveal 只认文件）
  assert.ok(!/resolveAssetPath\(rawDir/.test(HTTP), 'openDir 不能复用文件解析')
})

test('B8 一开始就有卡：刚发起的命令给宽限期，空目录也能先露面', async () => {
  // 逻辑断言：宽限期内（30 分钟）图片数不足阈值也出卡；过期的空目录不出。
  assert.match(SCAN, /const BATCH_FOLDER_FRESH_MS = 30 \* 60 \* 1000/)
  assert.match(SCAN, /if \(measured\.imageCount === 0\) \{/, '空目录要单独判定')
  assert.match(SCAN, /fresh && BATCH_LIB_NAME_RE\.test\(path\.basename\(c\.dir\)\)/,
    '空的非图库目录（如 _交付 打包目录）不能出卡')
  assert.match(SCAN, /if \(measured\.exists !== true\) continue/, '目录不存在（被 Remove-Item 删了）不能出卡')

  // 行为断言：目录不存在时 exists=false，前端据此不出卡
  const missing = await measureBatchFolder(path.join(os.tmpdir(), '__dg_no_such_lib__'))
  assert.equal(missing.exists, false)
  assert.equal(missing.imageCount, 0)
  assert.match(CLIENT, /batchFolderPending/, '图片还没落盘时卡片要说明「等待图片写入」')
})

test('B8 全局当前对话组：引用资料并入分组，与当前对话口径一致（2026-12-28）', () => {
  // 2026-12-28 口径统一：当前对话视图已把引用资料并入主列表并计入素材数，
  // 全局当前对话组也要补进引用（带 origin='reference' 挂引用角标），两边张数对齐。
  assert.match(SCAN, /let globalCurrentReferenced = \[\]/)
  assert.match(SCAN, /globalCurrentReferenced = Array\.isArray\(current\.referencedDeliveries\)/)
  assert.match(SCAN, /for \(const d of \[\.\.\.globalCurrentDeliveries, \.\.\.globalCurrentReferenced\]\)/, '引用资料与根外产出一起补进全局组')
  assert.match(SCAN, /d\.origin === 'reference' \? \{ origin: 'reference' \} : \{\}/, '引用项带来源标记供卡片挂角标')
})

test('B7 前端：目录卡渲染 + 打开按钮 + 不逐张进列表', () => {
  assert.match(CLIENT, /data\?\.scan\?\.batchFolders/, '前端读 scan.batchFolders')
  // 全局分组视图有独立渲染分支，目录卡必须在组内也画一份
  assert.match(CLIENT, /const renderBatchFolders = \(folders\) =>/, '两条分支共用同一个卡片渲染器')
  // v1.7.18 回归：定义曾被误放进 `if (useGroups)` 块，切到当前对话走 else 分支时
  // 块级 const 不可见 → ReferenceError，整个面板崩掉。必须定义在分支之外且只有一份。
  const defAt = CLIENT.indexOf('const renderBatchFolders = (folders) =>')
  const groupsAt = CLIENT.indexOf('if (useGroups) {')
  assert.ok(defAt >= 0 && groupsAt > defAt, '目录卡渲染器必须定义在分组分支之外')
  assert.equal(CLIENT.split('const renderBatchFolders = (folders) =>').length - 1, 1, '目录卡渲染器只能定义一次')
  assert.match(CLIENT, /renderBatchFolders\(group\.batchFolders\)/, '全局分组内渲染目录卡')
  assert.match(CLIENT, /'data-gallery-batch-folder': '1'/, '目录卡要有稳定标记')
  assert.match(CLIENT, /callHost\('openDir', \{ path: abs \}\)/, '按钮走 openDir')
  assert.match(CLIENT, /batchFolderOpen: '打开文件夹'/, '中文按钮文案')
  assert.match(CLIENT, /batchFolderOpen: 'Open folder'/, '英文按钮文案')
  assert.match(CLIENT, /dg-batchFolderCard/, '要有独立样式类')
  // 只在图片视图出现：目录卡不是文件 / 音视频视图的东西
  assert.match(CLIENT, /const list = kind === 'image' && Array\.isArray\(folders\)/)
  assert.match(CLIENT, /renderBatchFolders\(data\?\.scan\?\.batchFolders\)/)
  // v1.7.19 回归：当前对话 0 条时走空态分支提前返回，卡必须在这里也画一份，
  // 否则面板显示「未记录本对话产出」而抓图目录彻底找不到。
  assert.match(
    CLIENT,
    /h\('p', \{ className: 'dg-status', key: 'empty' \}, emptyText\),[\s\S]{0,400}?renderBatchFolders\(data\?\.scan\?\.batchFolders\)/,
    '0 条空态分支也要画目录卡',
  )
  // v1.7.20：全局里的当前对话组要和「当前对话」视图内容一致（同一句空态说明 + 同一张卡）
  assert.match(
    CLIENT,
    /group\.isCurrent === true && allFiles\.length === 0[\s\S]{0,200}?t\('scopeUnknown'\)[\s\S]{0,200}?renderBatchFolders\(group\.batchFolders\)/,
    '全局当前对话组空态说明与目录卡顺序要和当前对话视图一致',
  )
})
