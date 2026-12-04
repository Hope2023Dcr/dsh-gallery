/**
 * 2026-12-04（v1.7.10）：Office 预览「渲染太大」的分级取景。
 *
 * 老板原话：
 *   「Excel/Word 预览界面渲染太大了，内容如果很少，就只用渲染内容区域即可；
 *     内容如果很多，Excel 只用渲染文件左上角包含标头的几行几列，能看清文字；
 *     Word 如果内容多，只用渲染左上角 1/8 页面范围即可，这样能看清字，
 *     点击查看时 Exce 按内容渲染全，Word 按页面渲染」
 *
 * 这里锁四件事：
 *   ① host 的 preview 接口支持取景档位（fit / full），并把裁剪元数据带回前端；
 *   ② Python 渲染层按墨迹多少分流：稀疏裁内容区、密集裁左上角一小块；
 *   ③ full 档分流：Excel 按内容渲染全、Word 按页面渲染（整页不裁）；
 *   ④ 前端批注坐标按整页存储、按裁剪框换算 —— 切档位不跑偏。
 *
 * 真 PDF 不参与这套（整页渲染才符合阅读习惯），单独锁住「不被 fit 影响」。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('../', import.meta.url))
const CLIENT = fs.readFileSync(path.join(ROOT, 'client.js'), 'utf8')
const HTTP = fs.readFileSync(path.join(ROOT, 'host', 'http.js'), 'utf8')
const PREVIEW = fs.readFileSync(path.join(ROOT, 'host', 'preview.js'), 'utf8')
const RENDER_PY = fs.readFileSync(path.join(ROOT, 'host', 'preview_render.py'), 'utf8')

test('O1 host 支持 fit / full 两档取景，且档位能传进渲染器', () => {
  assert.ok(PREVIEW.includes('PREVIEW_MODES'), '要有取景档位白名单')
  assert.ok(PREVIEW.includes("PREVIEW_MODES.has(mode) ? mode : 'fit'"), '未指定档位时默认 fit（重点视图）')
  assert.ok(RENDER_PY.includes("--office"), '渲染脚本要能区分 excel / word')
  assert.ok(RENDER_PY.includes("--mode"), '渲染脚本要能区分 fit / full')
})

test('O2 Excel 与 Word 的 full 档渲染策略不同', () => {
  // Excel full → 按内容渲染全；Word full → 按页面渲染（整页不裁）
  assert.ok(RENDER_PY.includes("if office == \"word\""), 'Word 的 full 档必须单独处理（按页面渲染）')
  assert.ok(RENDER_PY.includes('_content_crop'), 'Excel 的 full 档要裁到内容区（按内容渲染全）')
  assert.ok(PREVIEW.includes('OFFICE_TABLE_EXTS'), '表格类与文档类要分开')
  assert.ok(PREVIEW.includes('OFFICE_DOC_EXTS'), '文档类（doc/docx）单独归类')
})

test('O3 fit 档按墨迹多少分流：稀疏裁内容区、密集裁左上角', () => {
  assert.ok(RENDER_PY.includes('_ink_bbox'), '要有墨迹检测')
  assert.ok(RENDER_PY.includes('DENSE_FRACTION'), '要有稀疏/密集的判定阈值')
  assert.ok(RENDER_PY.includes('dense = page_area > 0'), '要按墨迹面积占比判定密集')
  assert.ok(RENDER_PY.includes('_content_crop'), '稀疏时裁内容区')
  assert.ok(RENDER_PY.includes('DENSE_W') && RENDER_PY.includes('DENSE_H'), '密集时裁左上角一小块')
  // 起点贴内容左上角，不是页面左上角 —— 否则页边距那一大片空白还在，
  // 看着还是「渲染太大」，字反而被挤到右下角。
  assert.ok(RENDER_PY.includes('cx = max(0.0, min(bbox[0], page_w - w))'),
    '密集裁剪的起点要贴内容左上角，不能从页面角开始')
})

test('O4 裁剪用 pypdfium2 的 crop 参数（切掉量，不是保留矩形）', () => {
  // crop 语义是「从四边各切掉多少」，PDF 画布单位，左下原点。
  // 传成保留矩形会直接抛 "Crop exceeds page dimensions"。
  assert.ok(RENDER_PY.includes('cut_left'), '要把裁剪矩形换算成四边切掉量')
  assert.ok(RENDER_PY.includes('cut_bottom'), '下边切掉量也要算（画布原点在左下）')
  assert.ok(RENDER_PY.includes('crop=(cut_left, cut_bottom, cut_right, cut_top)'), 'crop 参数顺序要正确')
})

test('O5 裁剪元数据（相对整页的归一化框）要带回前端', () => {
  assert.ok(RENDER_PY.includes('"crops"'), '渲染脚本要输出每页的裁剪框')
  assert.ok(PREVIEW.includes('crops'), 'host 要把裁剪框传出去')
  assert.ok(HTTP.includes('crops:'), 'HTTP 响应要带 crops')
  assert.ok(CLIENT.includes('crops'), '前端要接收裁剪框')
})

test('O6 批注坐标按整页存储、按裁剪框换算（切档位不跑偏）', () => {
  assert.ok(CLIENT.includes('function docCropOf('), '要有取裁剪框的辅助函数')
  assert.ok(CLIENT.includes('function docPageToView('), '整页坐标 → 显示坐标')
  assert.ok(CLIENT.includes('function docViewToPage('), '显示坐标 → 整页坐标（画框时用）')
  // 画框入口：显示坐标先换算成整页坐标再存
  assert.ok(CLIENT.includes('docViewToPage(crop,'), '框选时要换算成整页坐标再存')
  // 渲染入口：整页坐标换算回显示坐标
  assert.ok(CLIENT.includes('docPageToView(pageCrop, a.x, a.y)'), '已存的批注要换算回显示坐标')
})

test('O7 真 PDF 不受 fit 影响：整页渲染', () => {
  assert.ok(PREVIEW.includes("if (ext === '.pdf') return renderPdf(absPath, key, config)"),
    '真 PDF 走自己的整页渲染，不带 office 参数')
  assert.ok(CLIENT.includes("const wantMode = isOfficeFile ? 'fit' : ''"),
    '只有 Office 才用 fit 档；真 PDF 不传档位')
})

test('O8 浮层有「查看完整内容 / 回到重点」的切换入口', () => {
  assert.ok(CLIENT.includes('docViewFull'), '要有中英文案')
  assert.ok(CLIENT.includes('docViewFit'), '要有中英文案')
  assert.ok(CLIENT.includes('data-gallery-doc-view'), '切换按钮要带可测标记')
  assert.ok(CLIENT.includes('showFullDoc'), '要有切到完整视图的动作')
  assert.ok(CLIENT.includes('showFitDoc'), '要有切回重点视图的动作')
  // 只有 Office 文档才出现这个按钮（真 PDF 本来就是整页）
  assert.ok(CLIENT.includes("String(drawingPreview.office ?? '') !== ''"), '切换按钮只对 Office 文档出')
})

test('O9 fit 档只渲第一页，完整档才出全部页', () => {
  // 首屏给一张就够，全量渲染会拖慢打开速度
  assert.ok(RENDER_PY.includes('limit = 1'), 'fit 档只渲第一页')
  assert.ok(RENDER_PY.includes('MAX_PDF_PAGES'), '完整档仍受最大页数保护')
})

test('O10 Office 转换的 PDF 缓存与真 PDF 缓存不串', () => {
  // Office 的 PDF 是中间产物，缓存名要带 office 类型与取景档位
  assert.ok(PREVIEW.includes("key + '.office.pdf.' + PDF_SCALE_TAG + '.' + office + '.' + mode + '.json'"),
    'Office 页面缓存要带类型与档位')
  assert.ok(PREVIEW.includes('key + \'.office-pdf.\' + mode'), 'inflight key 也要带档位，避免 fit / full 互相等待')
})
