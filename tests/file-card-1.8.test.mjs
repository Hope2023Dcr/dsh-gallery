/**
 * v1.8.0 文件卡契约（2026-12-04，老板第三轮四条反馈）。
 *
 * ① PPT / Excel / Word 也要像 md / txt 一样，卡片上先看到一段文字；
 * ② 「打开文件所在位置」不能跳到「此电脑 → 文档」（含空格路径 + explorer 引号）；
 * ③ 左键统一进放大预览（CAD 走插件高清浮层），右键加「用本机程序打开」；
 * ④ 不同类型的名称配色要一眼分得开。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { extractOfficeText } from '../host/office-text.js'
import { renderOfficePreview } from '../host/preview.js'
import { parseSharedStrings } from '../host/ole-text.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const CLIENT = fs.readFileSync(path.join(ROOT, 'client.js'), 'utf8')
const HTTP = fs.readFileSync(path.join(ROOT, 'host', 'http.js'), 'utf8')

/** 最小 ZIP 写入器（stored，不压缩）：只为造 docx/xlsx/pptx 夹具。 */
function makeZip(entries) {
  const locals = []
  const centrals = []
  let offset = 0
  for (const [name, content] of Object.entries(entries)) {
    const nameBuf = Buffer.from(name, 'utf8')
    const data = Buffer.from(content, 'utf8')
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0x0800, 6) // UTF-8 文件名
    local.writeUInt16LE(0, 8) // stored
    local.writeUInt32LE(0, 14) // crc（解析器不校验）
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(nameBuf.length, 26)
    local.writeUInt16LE(0, 28)
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(0x0800, 8)
    central.writeUInt16LE(0, 10)
    central.writeUInt32LE(0, 16)
    central.writeUInt32LE(data.length, 20)
    central.writeUInt32LE(data.length, 24)
    central.writeUInt16LE(nameBuf.length, 28)
    central.writeUInt32LE(offset, 42)
    centrals.push(Buffer.concat([central, nameBuf]))
    const chunk = Buffer.concat([local, nameBuf, data])
    locals.push(chunk)
    offset += chunk.length
  }
  const body = Buffer.concat(locals)
  const cd = Buffer.concat(centrals)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(cd.length === 0 ? 0 : centrals.length, 8)
  eocd.writeUInt16LE(centrals.length, 10)
  eocd.writeUInt32LE(cd.length, 12)
  eocd.writeUInt32LE(body.length, 16)
  return Buffer.concat([body, cd, eocd])
}

function writeFixture(ext, entries) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dg-office-'))
  const file = path.join(dir, 'sample' + ext)
  fs.writeFileSync(file, makeZip(entries))
  return file
}

const NS_W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'

test('F1 docx 抽取正文段落（含实体与换行）', async () => {
  const file = writeFixture('.docx', {
    'word/document.xml': `<w:document ${NS_W}><w:body>
      <w:p><w:r><w:t>餐饮区布局说明</w:t></w:r></w:p>
      <w:p><w:r><w:t>面积 120 m² &amp; 通道 900</w:t></w:r></w:p>
    </w:body></w:document>`,
  })
  const r = await extractOfficeText(file)
  assert.equal(r.ok, true)
  assert.ok(r.text.includes('餐饮区布局说明'))
  assert.ok(r.text.includes('面积 120 m² & 通道 900'), 'XML 实体要解码')
  assert.ok(r.text.includes('\n'), '段落之间必须换行')
})

test('F2 xlsx 抽共享字符串 + 行列数值（制表符对齐）', async () => {
  const file = writeFixture('.xlsx', {
    'xl/sharedStrings.xml': '<sst><si><t>项目</t></si><si><t>面积</t></si><si><t>餐饮区</t></si></sst>',
    'xl/worksheets/sheet1.xml': '<worksheet><sheetData>'
      + '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>'
      + '<row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"><v>120</v></c></row>'
      + '</sheetData></worksheet>',
  })
  const r = await extractOfficeText(file)
  assert.equal(r.ok, true)
  assert.equal(r.text, '项目\t面积\n餐饮区\t120')
})

test('F3 pptx 按页序抽文字，页间空行', async () => {
  const file = writeFixture('.pptx', {
    'ppt/slides/slide2.xml': '<p:sld><a:p><a:t>第二页</a:t></a:p></p:sld>',
    'ppt/slides/slide1.xml': '<p:sld><a:p><a:t>第一页标题</a:t></a:p></p:sld>',
  })
  const r = await extractOfficeText(file)
  assert.equal(r.ok, true)
  assert.ok(r.text.startsWith('第一页标题'), '必须按 slide 数字排序，不能按字典序')
  assert.ok(r.text.includes('\n\n第二页'), '页与页之间留空行')
})

test('F4 老二进制 Office 按魔数分派到 OLE 解析，坏文件不抛异常', async () => {
  // .doc/.xls/.ppt 是 OLE 复合文档，走 host/ole-text.js；
  // 分派看魔数不看扩展名 —— 老板常有「另存为 .ppt」的 pptx。
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dg-office-'))
  const file = path.join(dir, 'legacy.doc')
  fs.writeFileSync(file, Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0, 0, 0, 0]))
  const r = await extractOfficeText(file)
  assert.equal(r.ok, false, '只有 8 字节的 CFB 头解不出任何东西')
  assert.notEqual(r.reason, 'legacy-binary', '不再「一律拒绝」老格式')
  assert.equal(r.reason, 'unsupported-format')
})

test('F4b xls 共享字符串表：格式段/扩展段长度排在文字之前', () => {
  // BIFF8 XLUnicodeRichExtendedString = cch → grbit → [cRun] → [cbExtRst]
  //   → 字符 → [rgRun] → [ExtRst]。这两项放错位置，第一个串之后整张表错位
  //   （实测老板那张 18 条材质的 xls 只读出 1 条）。
  const parts = []
  const push16 = (v) => { const b = Buffer.alloc(2); b.writeUInt16LE(v, 0); parts.push(b) }
  const push32 = (v) => { const b = Buffer.alloc(4); b.writeUInt32LE(v, 0); parts.push(b) }
  push32(2) // total
  push32(2) // unique
  // 串1：2 个字，UTF-16 且带扩展段（cbExtRst=6）
  push16(2); parts.push(Buffer.from([0x05])); push32(6)
  parts.push(Buffer.from('材质', 'utf16le'))
  parts.push(Buffer.alloc(6, 0xaa)) // ExtRst
  // 串2：3 个字，普通 UTF-16
  push16(3); parts.push(Buffer.from([0x01]))
  parts.push(Buffer.from('对比表', 'utf16le'))
  const out = parseSharedStrings([Buffer.concat(parts)])
  assert.deepEqual(out, ['材质', '对比表'])
})

test('F5 伪装扩展名的文件不抛异常，按魔数判定后拒绝', async () => {
  // 分派看魔数：内容是纯文本的 .docx 既不是 ZIP 也不是 CFB，
  // 结果是 unsupported-format（不是崩掉、也不是瞎读一段乱码）。
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dg-office-'))
  const file = path.join(dir, 'broken.docx')
  fs.writeFileSync(file, 'this is not a zip at all')
  const r = await extractOfficeText(file)
  assert.equal(r.ok, false)
  assert.equal(r.reason, 'unsupported-format')
})

test('F6 renderOfficePreview 第二次命中磁盘缓存', async () => {
  const file = writeFixture('.docx', {
    'word/document.xml': `<w:document ${NS_W}><w:body><w:p><w:r><w:t>缓存命中校验</w:t></w:r></w:p></w:body></w:document>`,
  })
  const first = await renderOfficePreview(file)
  assert.equal(first.ok, true)
  assert.equal(first.kind, 'text')
  const second = await renderOfficePreview(file)
  assert.equal(second.cached, true, '同一文件第二次必须命中 .office.txt 缓存')
  assert.equal(second.text, first.text)
})

test('F7 前端：Office 走 preview 的 kind=text，渲染成文本缩略', () => {
  assert.ok(CLIENT.includes("if (r.kind === 'text')"), '卡片必须识别 kind=text')
  assert.ok(CLIENT.includes("setState({ status: 'textready', snippet: text.slice(0, 420) })"),
    'Office 文本要落到 textready，与 md / txt 同一套缩略渲染')
  assert.ok(HTTP.includes("if (OFFICE_TEXT_EXTS.has(previewExt))"), 'host 侧 Office 分支必须先于图纸渲染')
})

test('F8 前端：图纸左键先进高清浮层，渲不出才外开 CAD', () => {
  const start = CLIENT.indexOf('if (DRAWING_EXTS.has(ext)) {')
  assert.ok(start > 0)
  const block = CLIENT.slice(start, start + 300)
  assert.ok(block.includes('if (openDrawingPreview(abs, target)) return'),
    '必须优先插件浮层（高清预览图）')
  assert.ok(block.includes('doOpenExternal(target)'), '浮层失败才退回本机 CAD')
  assert.ok(block.indexOf('openDrawingPreview') < block.indexOf('doOpenExternal'),
    '顺序不能反：先预览，后外开')
})

test('F9 右键「用本机程序打开」覆盖所有文件，图纸沿用 AutoCAD 文案', () => {
  assert.ok(CLIENT.includes("onOpenExternal: () => { void doOpenExternal(ctxMenu.item, ctxMenu.absPath) }"))
  assert.ok(CLIENT.includes("openExternalLabel: isDrawingItem(ctxMenu.item) ? t('ctxOpenInCad') : t('ctxOpenWithApp')"))
  assert.ok(CLIENT.includes("actions.openExternalLabel ?? t('ctxOpenInCad')"))
  assert.ok(CLIENT.includes("ctxOpenWithApp: '用本机程序打开'"))
  assert.ok(!CLIENT.includes("...(isDrawingItem(ctxMenu.item)\n                ? { onOpenExternal"),
    '旧限制（只有图纸才给外开）必须撤掉')
})

test('F10 explorer /select 自己控制引号位置（含空格路径不再跳「文档」）', () => {
  assert.ok(HTTP.includes('windowsVerbatimArguments: true'),
    '必须关掉 Node 的自动 quoting，否则带空格的路径整体被引号包住')
  assert.ok(HTTP.includes('explorer.exe /select,${quoted}'), '引号只能包路径')
  assert.ok(HTTP.includes('const quoted = `"${absolute}"`'))
  assert.ok(!HTTP.includes("spawn('explorer.exe', [`/select,${absolute}`]"),
    '旧的「裸参数 + Node 自动 quoting」写法必须消失')
})

test('F11 定位与预览都走统一路径解析（绝对路径也在限权内）', () => {
  assert.ok(HTTP.includes('async function resolveAssetPath'))
  const helperStart = HTTP.indexOf('async function resolveAssetPath')
  const helper = HTTP.slice(helperStart, helperStart + 1800)
  assert.ok(helper.includes('/^[a-zA-Z]:[\\\\/]/'), '要认盘符绝对路径')
  assert.ok(helper.includes('isInside(root, absolute)'), '根外绝对路径必须拒')
  assert.ok(helper.includes('resolveDeliveryAbsolute(absolute, byteCap)'), '交付白名单仍然有效')
})

test('F12 类型配色：PPT 单独一色，徽标实色底', () => {
  assert.ok(CLIENT.includes("['.ppt', 'ppt'], ['.pptx', 'ppt']"), 'PPT 不能继续归在 Word 蓝色里')
  assert.ok(CLIENT.includes('[data-gallery-ftype="ppt"]'), 'ppt 必须有独立配色')
  assert.ok(CLIENT.includes('border-left: 3px solid var(--dg-ftype'), '名称行要有左侧实色竖条')
  const badge = CLIENT.slice(CLIENT.indexOf('.dg-ftBadge {'), CLIENT.indexOf('.dg-ftBadge {') + 700)
  assert.ok(badge.includes('color: #fff'), '徽标文字用白色')
  assert.ok(badge.includes('background: var(--dg-ftype'), '徽标底色用纯格式色（不是淡混色）')
})

test('F13 老二进制 Office 不进宿主，由插件出文字（.ppt 实测全黑）', () => {
  // 宿主那条链路是 LibreOffice 转 PDF 再渲染，老板实测 .ppt 点开是全黑。
  // 老格式（OLE 容器）一律走插件浮层，先给文字，再给「用本机程序打开」的出口。
  // 只兜 .ppt / .pps —— .doc / .xls 留在宿主原生（老板要的实时刷新在这里）。
  assert.ok(CLIENT.includes("const LEGACY_OFFICE_EXTS = new Set(['ppt', 'pps'])"),
    '只有老版 PowerPoint 走插件的文字兜底')
  const start = CLIENT.indexOf('const LEGACY_OFFICE_EXTS')
  assert.ok(start > 0)
  const block = CLIENT.slice(start, start + 220)
  assert.ok(block.includes('if (openDrawingPreview(abs, target)) return'),
    '命中老格式必须先试图件浮层，不能再往宿主送')
  // 新的 OOXML 仍走宿主原生（直指源文件、改动实时刷新），别一起劫走。
  assert.ok(CLIENT.includes("const OFFICE_EXTS = new Set(['doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'pps', 'ppsx'])"),
    '大小兜底分支还在')
})

test('F14 卡片预览监听 mtime / size，文件改了要重新抽文字', () => {
  // 老板报「列表里抽出来的文字不跟随文件内容变动」：effect 依赖里只有 relPath，
  // 文件被覆盖后 item 换了新 mtime 但 relPath 没变，effect 不重跑，卡片一直显示旧文字。
  const dep = CLIENT.match(/\}, \[node, item\.relPath[^\]]*\]\)/)
  assert.ok(dep !== null, '文档 / 文本卡的预览 effect 必须存在')
  assert.ok(dep[0].includes('item.mtime'), '依赖数组必须带 mtime')
  assert.ok(dep[0].includes('item.size'), '依赖数组必须带 size')
})

test('F15 文本浮层白纸黑字，不再深字压深底', () => {
  // 浮层正文容器底色是硬编码的 #101319，而文字颜色原本跟随主题；
  // 浅色主题下就是深字压深底 —— 整页「全黑」，连错误提示都看不见。
  assert.ok(CLIENT.includes(".dg-drawingBody--text {"), '文本模式要有白底变体')
  const css = CLIENT.slice(CLIENT.indexOf('.dg-drawingBody--text {'),
    CLIENT.indexOf('.dg-drawingBody--text {') + 260)
  assert.ok(css.includes('background: #ffffff'), '文本模式底色固定白')
  assert.ok(CLIENT.includes('.dg-drawingBody--text .dg-drawingText { color: #1b1f26; }'),
    '文本模式文字固定深色')
  assert.ok(CLIENT.includes("drawingPreview.status === 'ready' && drawingPreview.mode === 'text'"),
    '只在 ready + text 时启用，错误态仍留在深底上')
  const hint = CLIENT.slice(CLIENT.indexOf('.dg-drawingHint {'), CLIENT.indexOf('.dg-drawingHint {') + 420)
  assert.ok(hint.includes('color: #cfd6e2'), '深底上的提示文字必须固定浅色')
})
