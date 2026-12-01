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

test('U1 前端有交付分区、角标与只读提示的文案', () => {
  assert.ok(CLIENT.includes("deliveredSection: '对话交付'"))
  assert.ok(CLIENT.includes("deliveredBadge: '引用'"))
  assert.ok(CLIENT.includes('dg-deliveredBadge'))
})

test('U2 只有当前对话视图、只有媒体画廊才渲染交付分区', () => {
  assert.ok(CLIENT.includes("scope === 'session' && Array.isArray(data?.delivered)"))
  assert.ok(CLIENT.includes("if (kind === 'image') return it?.mediaType !== 'video'"))
})

test('U3 交付卡片不进批量框选（不写 data-gallery-card-wrap）', () => {
  const start = CLIENT.indexOf('const deliveredSectionNode =')
  assert.ok(start > 0)
  const section = CLIENT.slice(start, start + 2600)
  assert.ok(section.includes("'data-gallery-delivered': '1'"))
  assert.equal(section.includes('data-gallery-card-wrap'), false)
  assert.ok(section.includes('draggable: false'))
})

test('U4 交付卡片只读：没有标签/删除/复制文件入口', () => {
  const start = CLIENT.indexOf('const deliveredSectionNode =')
  const section = CLIENT.slice(start, start + 2600)
  assert.equal(section.includes('onWriteDraft'), false)
  assert.equal(section.includes('data-gallery-label-edit'), false)
  assert.equal(section.includes('doCopyAssets'), false)
})

test('U5 宿主把交付数据只在当前对话视图下发', () => {
  assert.ok(SCAN.includes('extractPresentedDeliveries(logText, roots, DELIVERY_MEDIA_EXTS, sessionStartMs)'))
  assert.ok(SCAN.includes('delivered: isSession ? delivered : []'))
})

test('U6 媒体路由与 raw 操作都识别交付前缀', () => {
  assert.ok(HTTP.includes("const DELIVERY_PREFIX = '@@delivery@@'"))
  assert.ok(HTTP.includes("await resolveDeliveryAbsolute(deliveryAbs, resolved.maxMediaBytes)"))
  assert.ok(HTTP.includes("rawPath.startsWith('@@delivery@@')"))
})
