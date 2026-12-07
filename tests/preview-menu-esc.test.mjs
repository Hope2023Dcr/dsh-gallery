/* v1.7.10 · 预览浮层：Esc 退出 + 右键菜单
 *
 * 老板 2026-12-07 反馈：文件进入放大预览后，也要能右键，并且按 Esc 能退出。
 *
 * 两个容易踩回去的点，一并锁住：
 * ① 浮层原本没有任何键盘处理 —— 打开后只能点 ✕ 或点遮罩，全屏看图时手感很差。
 * ② 右键菜单和 Esc 会互相打架：ContextMenu 自己也监听 window 的 Esc（只
 *    preventDefault、不 stopPropagation），浮层若不先看一眼菜单在不在，
 *    按一次 Esc 会把菜单和整张预览一起关掉。
 * ③ 点菜单外面那一下会继续冒泡到浮层遮罩上，不挡就成「关菜单顺手关了预览」。
 *
 * 这里只做静态断言 —— 行为验证在宿主里手点（Electron 事件链没法在 node 里造）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const CLIENT = fs.readFileSync(path.join(ROOT, 'client.js'), 'utf8')

test('E1 浮层挂了 Esc 监听，并让正在框选的草稿先撤掉', () => {
  const key = CLIENT.indexOf("if (event.key !== 'Escape') return")
  assert.ok(key > 0, '浮层要有 Esc 处理')

  const block = CLIENT.slice(key, key + 700)
  assert.ok(block.includes('isTypingTarget(event.target)'),
    '批注输入框里的 Esc 只取消编辑，不能把预览关掉')
  assert.ok(block.includes("document.querySelector('.dg-ctxMenu') !== null"),
    '右键菜单开着时，Esc 交给菜单关，别连预览一起关')
  assert.ok(block.includes('docAnnotDraftRef.current !== null'),
    '正在画框时 Esc 先撤框，而不是关掉整张图')
  assert.ok(block.includes('closeDrawingPreview()'), '最后才是关浮层')
})

test('E2 浮层是 role=dialog：全局「Esc 清空批量选择」会认出这一层并跳过', () => {
  const layer = CLIENT.indexOf("className: 'dg-drawingLayer'")
  assert.ok(layer > 0, '要有浮层根节点')
  const block = CLIENT.slice(layer, layer + 900)
  assert.ok(block.includes("role: 'dialog'"),
    '不加 role=dialog，选中模式下按 Esc 会顺手把选择一起清掉')
  assert.ok(block.includes("'aria-modal': 'true'"))
})

test('E3 浮层右键：拦掉系统菜单，转由插件菜单接管', () => {
  const layer = CLIENT.indexOf("className: 'dg-drawingLayer'")
  const block = CLIENT.slice(layer, layer + 1200)
  assert.ok(block.includes('onContextMenu: (event) => {'), '浮层要接右键')
  assert.ok(block.includes('event.preventDefault()'), '必须拦掉宿主/系统默认右键菜单')
  assert.ok(block.includes('event.stopPropagation()'), '别让右键冒到卡片层去开列表菜单')
  assert.ok(block.includes('setPreviewMenu({ x: event.clientX, y: event.clientY })'),
    '菜单要开在鼠标位置')
})

test('E4 预览菜单复用 ContextMenu，但只挂文件相关的几项', () => {
  const idx = CLIENT.indexOf("key: 'previewMenu'")
  assert.ok(idx > 0, '要渲染预览专属菜单')
  const block = CLIENT.slice(idx, idx + 1600)

  for (const action of ['onOpenExternal', 'onHide', 'onReveal', 'onCopy', 'onDelete']) {
    assert.ok(block.includes(`actions.${action}`) || block.includes(`${action}: () =>`),
      `预览菜单要有 ${action}`)
  }
  // 列表语境的项不该出现在预览里
  assert.ok(!block.includes('onPaste'), '预览里没有「粘贴到列表」的语境')
  assert.ok(!block.includes('onEditLabel'), '预览里不做改标签')
  assert.ok(!block.includes('onCopyFile'), '复制文件本体留给列表右键，避免两处重复')
})

test('E5 外开文案随类型切换（CAD 说 AutoCAD，其余说本机程序）', () => {
  const idx = CLIENT.indexOf("key: 'previewMenu'")
  const block = CLIENT.slice(idx, idx + 1600)
  assert.ok(block.includes("isDrawingItem(previewItem) ? t('ctxOpenInCad') : t('ctxOpenWithApp')"),
    'dxf/dwg 走「用 AutoCAD 打开」，STL/PDF 走「用本机程序打开」')
})

test('E6 隐藏 / 删除前先收掉浮层，别让人盯着已删的图', () => {
  const idx = CLIENT.indexOf("key: 'previewMenu'")
  const block = CLIENT.slice(idx, idx + 1600)
  const hide = block.indexOf('onHide: () => {')
  const del = block.indexOf('onDelete: () => {')
  assert.ok(hide > 0 && del > 0)
  assert.ok(block.slice(hide, hide + 200).includes('closeDrawingPreview()'), '隐藏前关浮层')
  assert.ok(block.slice(del, del + 200).includes('closeDrawingPreview()'), '删除前关浮层')
})

test('E7 关浮层时连菜单一起收掉，不留悬空菜单', () => {
  const start = CLIENT.indexOf('const closeDrawingPreview = React.useCallback')
  assert.ok(start > 0)
  const block = CLIENT.slice(start, start + 400)
  assert.ok(block.includes('setPreviewMenu(null)'), '浮层没了，菜单不能还挂在那儿')
})

test('E8 点菜单外面只关菜单，不连带关预览（250ms 时间窗）', () => {
  assert.ok(CLIENT.includes('previewMenuClosedAt.current = Date.now()'),
    '菜单关闭时要记时刻')
  assert.ok(CLIENT.includes('Date.now() - previewMenuClosedAt.current < 250'),
    '同一击落到遮罩上时要把「关预览」吃掉')

  const layer = CLIENT.indexOf("className: 'dg-drawingLayer'")
  const block = CLIENT.slice(layer, layer + 1200)
  assert.ok(block.includes('if (event.target !== event.currentTarget) return'),
    '只有点遮罩本身才关，点图/标题栏不关')
})

test('E9 提示条告诉人可以按 Esc（中英都要）', () => {
  assert.ok(CLIENT.includes("drawingZoomTip: '滚轮缩放 · 拖动平移 · 双击复位 · Esc 关闭'"))
  assert.ok(CLIENT.includes('Esc to close'))
})
