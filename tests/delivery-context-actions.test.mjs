/**
 * 2026-12-02：交付卡片右键新增「复制文件 / 打开文件所在位置」契约。
 *
 * 这两项是只读操作：复制写系统剪贴板、定位开资源管理器，都不改原文件。
 * 仍必须由 Host 按本次交付白名单解析，且删除/隐藏/改标签继续屏蔽。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const CLIENT = fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8')
const HTTP = fs.readFileSync(new URL('../host/http.js', import.meta.url), 'utf8')

test('D1 交付卡片右键保留复制文件与打开所在位置', () => {
  assert.ok(CLIENT.includes("entry('reveal', t('ctxReveal'), '📂', () => actions.onReveal())"))
  assert.ok(CLIENT.includes("entry('copyFile', actions.copyFileLabel ?? t('ctxCopyFile'), '📄', () => actions.onCopyFile())"))
  assert.ok(CLIENT.includes("onReveal: () => { void doReveal(ctxMenu.item, ctxMenu.absPath) }"))
  assert.ok(CLIENT.includes("onCopyFile: () => {"))
  assert.ok(CLIENT.includes("doCopyAssets(selected.size > 1 && selected.has(curRel) ? [...selected] : [curRel])"))
  assert.ok(CLIENT.includes("ctxReveal: '打开文件所在位置'"))
})

test('D2 Host reveal 识别交付白名单路径', () => {
  // v1.7.1：reveal 用 resolveAssetPath 统一解析「相对根 / @@delivery@@ / 裸绝对路径」三种形态
  assert.ok(HTTP.includes("const DELIVERY_REL_PREFIX = '@@delivery@@'"))
  const start = HTTP.indexOf("if (op === 'reveal') {")
  assert.ok(start > 0)
  const block = HTTP.slice(start, start + 1400)
  assert.ok(block.includes('const found = await resolveAssetPath(rawPath, resolved, Number.MAX_SAFE_INTEGER)'),
    'reveal 必须走统一路径解析')
  assert.ok(block.includes('not-readable'), '解析不到必须拒绝')
})

test('D3 Host copyAssets 识别交付白名单路径', () => {
  const start = HTTP.indexOf("if (op === 'copyAssets') {")
  assert.ok(start > 0)
  const block = HTTP.slice(start, start + 1800)
  assert.ok(block.includes("const deliveryAbs = deliveryRelToAbs(rel)"))
  assert.ok(block.includes("await resolveDeliveryAbsolute(deliveryAbs, Number.MAX_SAFE_INTEGER)"))
  assert.ok(block.includes('found.abs ?? found.absolute'))
  assert.ok(!block.includes('扫描根目录内'))
})

test('D4 交付卡片危险操作继续屏蔽；删除改为取消展示（不删原文件）', () => {
  const start = CLIENT.indexOf('...(ctxMenu.isDelivery === true')
  assert.ok(start > 0)
  const block = CLIENT.slice(start, start + 800)
  // v1.7.5：引用资料「删除」= 隐藏（doHide 带撤销，只写隐藏列表、不碰磁盘原文件）
  for (const key of ['onHide', 'onEditLabel', 'onResetLabel']) {
    assert.ok(block.includes(key + ': undefined'), '应继续屏蔽 ' + key)
  }
  assert.ok(block.includes('onDelete: () => {') && block.includes('void doHide('),
    '交付项删除应走取消展示，不能真删原文件')
})

test('D5 本次产出可删除但不可改标签，删除走交付白名单', () => {
  assert.ok(CLIENT.includes("outsideRoot: String(item?.relPath ?? '').startsWith('@@delivery@@')"))
  assert.ok(CLIENT.includes('ctxMenu.outsideRoot === true && ctxMenu.isDelivery !== true'))
  assert.ok(HTTP.includes('const deliveryAbs = deliveryRelToAbs(p)'))
  assert.ok(HTTP.includes('root: isDelivery ? path.dirname(found.absolute)'))
})
