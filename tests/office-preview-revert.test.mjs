/* v1.7.11 · 回退契约：Word/Excel 走宿主原生，只有 PDF 走插件浮层
 *
 * 背景（老板原话）：
 *   「原有的预览直接指向源文件，修改变动可以实时预览，现在只为了预览，
 *     把原先更重要的实时互动给该没了」
 *   「就是只给 pdf 添加拖动放大那一版，word 和 excel 不加」
 *
 * 宿主原生右侧栏的 openResource(address) 直接指向源文件，宿主带 revision/reload
 * 机制盯着文件，源文件一改预览就跟着刷新 —— 这是「实时互动」。
 * 插件浮层是「源文件 → PDF → PNG 静态快照」，源文件改了画面是死的。
 *
 * 所以这几条断言锁死「Office 不许再被插件接管」，防止以后有人为了
 * 加个小功能又把实时互动换掉。
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const CLIENT = fs.readFileSync(path.join(ROOT, 'client.js'), 'utf8')
const PREVIEW_JS = fs.readFileSync(path.join(ROOT, 'host', 'preview.js'), 'utf8')

test('R1 Office 不再被 onPreviewDoc 劫持到插件浮层', () => {
  // 浮层分支的判据里不能出现 Office 扩展名
  const block = CLIENT.slice(CLIENT.indexOf('onPreviewDoc: (target, absHint)'))
  const branch = block.slice(0, block.indexOf('const UNVIEWABLE_EXTS'))
  assert.ok(branch.includes("if (ext === 'pdf')"),
    '浮层分支必须只判 pdf')
  assert.ok(!/DG_OFFICE_EXTS\.has\('\.' \+ ext\)/.test(branch),
    'Office 不许再进插件浮层分支 —— 那会把「实时互动」换成静态快照')
})

test('R2 openDrawingPreview 不再接受 Office 扩展名', () => {
  const def = CLIENT.slice(CLIENT.indexOf('const openDrawingPreview = React.useCallback'))
  const head = def.slice(0, def.indexOf('const title'))
  assert.ok(!/isOfficeFile/.test(head),
    '浮层入口不该再有 Office 判定')
  assert.ok(/ext !== '\.pdf'/.test(head),
    '浮层只接 pdf / dxf / dwg / 文本')
})

test('R3 host 侧 PREVIEW_EXTS 不含 Office，renderOffice 已移除', () => {
  // v1.7.9 起白名单陆续加了 stl / obj / dae，不能再锁死整串字面量 ——
  // 仍按「Office 一个都不许进」断言，这才是 R3 真正要守的契约。
  const at = PREVIEW_JS.indexOf('export const PREVIEW_EXTS = new Set([')
  assert.ok(at >= 0, '预览白名单要集中声明')
  const previewSet = PREVIEW_JS.slice(at, PREVIEW_JS.indexOf(')', at) + 1)
  for (const ext of ['doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx']) {
    assert.ok(!previewSet.includes(`'.${ext}'`), `PREVIEW_EXTS 不能收 Office（${ext}）`)
  }
  // v1.7.11 删掉的是「Office → PDF → PNG」那条 renderOffice；
  // v1.7.1 的 renderOfficePreview（纯 Node 抽文字，卡片缩略用）仍在服役，
  // 所以必须按函数调用精确匹配，不能笼统地 grep "renderOffice"。
  assert.ok(!/\brenderOffice\s*\(/.test(PREVIEW_JS),
    'renderOffice 死代码必须删干净')
  assert.ok(!/office\.js/.test(PREVIEW_JS),
    '不能再 import office.js')
  assert.ok(!fs.existsSync(path.join(ROOT, 'host', 'office.js')),
    'host/office.js 整个文件应已删除（LibreOffice Kit 转换器无调用方）')
})

test('R4 PDF 仍保留插件浮层的拖动放大与框选批注', () => {
  assert.ok(CLIENT.includes("if (ext === 'pdf')"),
    'PDF 必须继续走插件浮层')
  // 滚轮缩放免 Ctrl + 拖动平移 + 标记模式，三件套都在
  assert.ok(/DRAWING_MAX_ZOOM/.test(CLIENT), '浮层要有缩放上限')
  assert.ok(CLIENT.includes('data-gallery-doc-view') || CLIENT.includes('标记'),
    '浮层要保留标记能力')
})

test('R5 v1.7.8 的 UNVIEWABLE 修正必须保留（否则原生预览一片空白）', () => {
  // doc/docx/ppt/pptx 与 xls/xlsx 由宿主 office / excel 渲染器认领，
  // 误列进 unviewable 会让判定把它们踢回插件兜底（复制路径）→ 预览空白。
  const block = CLIENT.slice(CLIENT.indexOf('const UNVIEWABLE_EXTS'))
  const list = block.slice(0, block.indexOf('])'))
  for (const ext of ["'doc'", "'docx'", "'xls'", "'xlsx'", "'ppt'", "'pptx'"]) {
    assert.ok(!list.includes(ext + ','),
      `${ext} 不能算 unviewable —— 宿主原生认领它`)
  }
  // odt/ods/odp 宿主确实没有渲染器，仍要留着
  assert.ok(list.includes("'odt'"), 'odt 仍算 unviewable')
})
