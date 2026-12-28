/**
 * 2026-12-01：「对话交付」前端分区的结构性回归测试。
 *
 * 重点守住只读语义：卡片不进批量框选、不挂标签/删除入口，不写 marks。
 * 真渲染由 client-render-smoke / hooks-tdz 覆盖，这里只锁结构和接线。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const CLIENT = fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8')
const SCAN = fs.readFileSync(new URL('../host/scan.js', import.meta.url), 'utf8')
const HTTP = fs.readFileSync(new URL('../host/http.js', import.meta.url), 'utf8')

test('U1 前端有「本批产出 / 引用资料」两块分区与各自角标（2026-12-26 方案 B 改名）', () => {
  assert.ok(CLIENT.includes("deliveredSection: '本批产出'"))
  assert.equal(CLIENT.includes("deliveredSection: '本次产出'"), false, '旧名「本次产出」不该再出现')
  assert.equal(CLIENT.includes("deliveredSection: '今日产出'"), false, '旧名「今日产出」不该再出现')
  assert.equal(CLIENT.includes("deliveredSection: '本次交付'"), false, '旧名「本次交付」不该再出现')
  assert.ok(CLIENT.includes("referencedSection: '引用资料'"))
  assert.ok(CLIENT.includes("referencedBadge: '引用'"))
  assert.ok(CLIENT.includes('dg-deliveredBadge'))
})

test('U2 两块分区都只在当前对话视图渲染，且按图片/音视频/文件分流', () => {
  assert.ok(CLIENT.includes("scope === 'session' && Array.isArray(data?.delivered)"))
  assert.ok(CLIENT.includes("scope === 'session' && Array.isArray(data?.referenced)"))
  assert.ok(CLIENT.includes('const outsideKindMatch = (it) => {'))
})

test('U3 交付卡片不进批量框选（不写 data-gallery-card-wrap）', () => {
  const start = CLIENT.indexOf('const deliveredSectionNode =')
  assert.ok(start > 0)
  const section = CLIENT.slice(start, start + 2600)
  assert.ok(section.includes("'data-gallery-delivered': '1'"))
  assert.equal(section.includes('data-gallery-card-wrap'), false)
  assert.ok(section.includes('draggable: false'))
})

test('U4 交付卡片可查看/引用/标记，但不挂删除/移动/改标签回调', () => {
  const start = CLIENT.indexOf('const deliveredSectionNode =')
  const section = CLIENT.slice(start, start + 3000)
  // 2026-12-01 修正：接回面板内查看器、双击引用、右键菜单
  assert.ok(section.includes('onOpen: (opened, anchorEl) => openViewerByItem(opened, false)'))
  assert.ok(section.includes('onDoubleClick: (target, ev) => { handleCardDoubleClick(target, ev) }'))
  assert.ok(section.includes('onContextMenu: openContextMenu'))
  assert.equal(section.includes('window.open('), false)
  // 2026-12-26：本批产出右上角补齐「复制文件 / 改标签」，与资产预览列表共用
  assert.ok(section.includes('...cardActionButtons(item)'))
  // 危险操作仍不在卡片层挂；由 ctxMenu.isDelivery 在菜单层统一屏蔽
  assert.equal(section.includes('onWriteDraft'), false)
  assert.equal(section.includes('onDelete'), false)
  assert.equal(section.includes('onHide'), false)
})

test('U7 交付项右键菜单放开复制文件/打开所在位置，继续屏蔽删除/隐藏/改标签', () => {
  assert.ok(CLIENT.includes("isDelivery: String(item?.relPath ?? '').startsWith('@@delivery@@')"))
  const start = CLIENT.indexOf('...(ctxMenu.isDelivery === true')
  assert.ok(start > 0)
  const block = CLIENT.slice(start, start + 800)
  assert.ok(CLIENT.includes("String(item?.relPath ?? '').startsWith('@@delivery@@') && item?.origin !== 'produced'"),
    '只有引用资料才走只读菜单；本次产出不能误伤')
  // v1.7.5：引用资料「删除」= 取消展示（走 doHide 带撤销），其余危险操作仍屏蔽
  for (const key of ['onHide', 'onEditLabel', 'onResetLabel']) {
    assert.ok(block.includes(key + ': undefined'), '应屏蔽 ' + key)
  }
  assert.ok(block.includes('onDelete: () => {') && block.includes('void doHide('),
    '删除应走取消展示、不删原文件')
  for (const key of ['onReveal', 'onCopyFile']) {
    assert.ok(!block.includes(key + ': undefined'), '不应屏蔽 ' + key)
  }
  // 保留：查看原图、写进输入框、粘贴、复制文件、打开所在位置
  assert.ok(CLIENT.includes('onOpenOriginal: isImageItem(ctxMenu.item)'))
  assert.ok(CLIENT.includes('onCopy: () => { writeAssetToComposer(ctxMenu.item, ctxMenu.absPath) }'))
})

test('U8 尺寸占位符：无效宽高显示「尺寸未知」而非 (w) × (h)', () => {
  const start = CLIENT.indexOf('const cardW = Number(item.width)')
  assert.ok(start > 0)
  const block = CLIENT.slice(start, start + 260)
  assert.ok(block.includes('cardW > 0 && cardH > 0'))
  assert.ok(block.includes("t('dimsUnknown')"))
  // 宿主给交付项补真实宽高（只读文件头）
  assert.ok(SCAN.includes('if (VIEW_IMAGE_EXTS.has(ext))'))
  assert.ok(SCAN.includes('const measured = measureImage(head, ext)'))
  assert.ok(/width,\s*\r?\n\s*height,/.test(SCAN))
})

test('U5 宿主把交付数据只在当前对话视图下发', () => {
  assert.ok(SCAN.includes('extractPresentedDeliveries(logText, roots, DELIVERY_MEDIA_EXTS, sessionStartMs)'))
  // 2026-12-28：根外产出与引用并入 items 主列表，旧交付分区字段保留为空
  assert.ok(SCAN.includes('delivered: [],'))
})

test('U6 媒体路由与 raw 操作都识别交付前缀', () => {
  assert.ok(HTTP.includes("const DELIVERY_PREFIX = '@@delivery@@'"))
  assert.ok(HTTP.includes("await resolveDeliveryAbsolute(deliveryAbs, resolved.maxMediaBytes)"))
  assert.ok(HTTP.includes("rawPath.startsWith('@@delivery@@')"))
})

test('U9 后端把根外产出与引用资料合并进主列表，引用保留 origin 与角标', () => {
  assert.ok(SCAN.includes('export async function collectSessionOutsideAssets'))
  assert.ok(SCAN.includes('presentedDeliveries: outsideAssets.produced'))
  assert.ok(SCAN.includes('referencedDeliveries: outsideAssets.references'))
  assert.ok(SCAN.includes("origin: meta.origin === 'reference' ? 'reference' : 'produced'"))
  // 2026-12-28：不再单独渲染两个置顶分区，引用项按 origin 在主列表挂角标
  assert.equal(CLIENT.includes('referencedSectionNode,'), false)
  assert.ok(CLIENT.includes("item.origin === 'reference'"))
  assert.ok(CLIENT.includes('dg-refInlineBadge'))
})
