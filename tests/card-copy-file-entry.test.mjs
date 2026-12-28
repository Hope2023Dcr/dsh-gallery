/**
 * 卡面「复制文件」入口（2026-11-19 老板要求）
 *
 * 老板原话：
 *   ① 文件卡片的「带路径复制」按钮，换成右键菜单那条「复制文件」；
 *   ② 图片卡片右上角也加一个小图标，别再逼人右键。
 *
 * 为什么要钉死：
 *   · 「复制文件」走的是 Host 的 copyAssets（写系统剪贴板 CF_HDROP），
 *     与「复制文件名+路径」那段长文本完全是两条路，串了就等于没改；
 *   · 图片卡片的图标必须只在 kind === 'image' 时出现，否则文件卡片会出现两个复制入口；
 *   · 右键菜单那条必须原样保留 —— 老板明确说这里只是加/换入口，不是删能力。
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const client = fs.readFileSync(path.join(ROOT, 'client.js'), 'utf8')

test('C1 文件卡片：按钮改成真正的「复制文件」，不再复制长文本', () => {
  const sig = client.slice(client.indexOf('function FileCard({'), client.indexOf('function FileCard({') + 220)
  assert.ok(sig.includes('onCopyFile'), 'FileCard 必须接收 onCopyFile')
  assert.ok(sig.includes('onWriteDraft'), 'FileCard 必须接收 onWriteDraft')
  const btn = client.slice(
    client.indexOf("'data-gallery-copy': item.relPath"),
    client.indexOf('h(\'button\', {\n            type: \'button\', key: \'folder\''),
  )
  assert.ok(btn.includes("title: t('copyFileHint')"), '按钮提示要说明「复制文件到剪贴板」')
  assert.ok(btn.includes("copied ? t('copied') : t('copyFile')"), '按钮文字必须是「复制文件」')
  assert.ok(!btn.includes("t('copyPath')"), '不能再挂「复制文件名+路径+遮罩」那条提示')
})

test('C2 文件卡片：优先走 onCopyFile，老调用方仍能退化成文本', () => {
  const fn = client.slice(
    client.indexOf('const onCopy = async (event) => {'),
    client.indexOf('const onEye = (event) => {'),
  )
  assert.ok(fn.includes('typeof onCopyFile === \'function\''), '没传 onCopyFile 时要有判断')
  assert.ok(fn.includes('setCopied(await onCopyFile(item.relPath))'), '主路径必须走复制文件')
  assert.ok(fn.indexOf('onCopyFile(item.relPath)') < fn.indexOf('copyText(name)'),
    '复制文件必须在兜底文本之前')
})

test('C3 文件卡片渲染统一经 fileCardExtras 接上复制文件（分组 / 扁平 / 交付区共用一份）', () => {
  // 2026-12-26 按钮统一：四个调用点共用 fileCardExtras，不再两处各写一遍
  const helperStart = client.indexOf('const fileCardExtras = (item) => ({')
  assert.ok(helperStart > 0, '要有共用文件卡交互函数')
  const helper = client.slice(helperStart, helperStart + 1600)
  assert.ok(helper.includes('onCopyFile: (relPath) => doCopyAssets([relPath]),'), '共用函数要接上复制文件')
  assert.ok(!client.includes('onCopy: (abs) => { void copyText(dragNameOf(item, abs)) }'),
    '旧的「复制结构化信息」传参必须撤掉')
})

test('C4 右上角「复制文件 / 改标签」：图片 / 文件 / 音视频 + 本批产出统一共用', () => {
  // 2026-12-26 老板要求：复制图标不再只给图片，三类资产预览列表与本批产出都要有
  const helperStart = client.indexOf('const cardActionButtons = (item) => {')
  assert.ok(helperStart > 0, '要有共用按钮函数')
  const helper = client.slice(helperStart, client.indexOf('const wrapCard = (node, item, key) => {'))
  assert.ok(helper.includes("'data-gallery-card-copy-file': item.relPath"), '要有复制图标按钮')
  assert.ok(helper.includes("'data-gallery-label-edit': item.relPath"), '要有改标签按钮')
  assert.ok(helper.includes('doCopyAssets([item.relPath])'), '图标点下去必须走同一条复制文件通道')
  assert.ok(helper.includes('openLabelDialog(item)'), '改标签必须走同一条弹窗')
  assert.ok(helper.includes('dg-labelBtnCopy'), '要有独立 class 才能和 ✎ 并排')
  assert.ok(!helper.includes("kind === 'image'"), '按钮不再按卡片类型区别对待')
  // 资产预览列表（wrapCard）与本批产出分区都调用了同一份
  const wrap = client.slice(client.indexOf('const wrapCard = (node, item, key) => {'),
    client.indexOf('const cardFor = (item, groupKey'))
  assert.ok(wrap.includes('...cardActionButtons(item)'), '资产预览列表要挂共用按钮')
  const delivered = client.slice(client.indexOf('const deliveredSectionNode ='),
    client.indexOf('const referencedSectionNode ='))
  assert.ok(delivered.includes('...cardActionButtons(item)'), '本批产出分区要挂共用按钮')
})

test('C5 两个图标不能叠在一起（✎ 占 right:4，复制按钮往左让一档）', () => {
  assert.ok(client.includes('.dg-labelBtnCopy { right: 30px; }'), '复制按钮必须错开位置')
  const base = client.slice(
    client.indexOf('.dg-labelBtn {'),
    client.indexOf('.dg-labelLayer {'),
  )
  assert.ok(base.includes('right: 4px'), '基准按钮仍在 right:4')
  assert.ok(!base.includes('.dg-labelBtnCopy { right: 4px'), '两个按钮不能同位置')
})

test('C6 批量模式下点图标不能被当成「选中卡片」', () => {
  assert.ok(
    client.includes('[data-gallery-label-edit],[data-gallery-card-check],[data-gallery-card-copy-file]'),
    '批量模式的放行名单要带上复制图标',
  )
})

test('C7 doCopyAssets 必须回报成败（图标要据此打勾，失败别装成功）', () => {
  const fn = client.slice(
    client.indexOf('const doCopyAssets = React.useCallback('),
    client.indexOf('React.useEffect(() => {\n        let alive = true'),
  )
  assert.ok(fn.includes('if (paths.length === 0) return false'), '空入参返回失败')
  assert.ok(fn.includes('return true'), '成功返回 true')
  assert.ok(fn.includes('return false'), '失败返回 false')
})

test('C8 红线未破：只写剪贴板，不自动发送 / 不取消 / 不写草稿', () => {
  for (const bad of ['submit(', 'writeDraftToComposer(', 'ackFeedback(', 'cancel(']) {
    const seg = client.slice(
      client.indexOf("'data-gallery-card-copy-file': item.relPath") - 400,
      client.indexOf("'data-gallery-card-copy-file': item.relPath") + 400,
    )
    assert.ok(!seg.includes(bad), `复制图标里不该出现 ${bad}`)
  }
  // 右键菜单那条「复制文件」必须还在（老板说只加/换入口，没让删）
  assert.ok(client.includes("entry('copyFile', actions.copyFileLabel ?? t('ctxCopyFile'), '📄'"),
    '右键菜单的「复制文件」必须保留')
})

test('W1 文件卡片：第一个按钮从「预览」换成「写进输入框」', () => {
  assert.ok(client.includes("'data-gallery-write-draft': item.relPath"), '按钮要带可识别的标记')
  const btn = client.slice(
    client.indexOf("'data-gallery-write-draft': item.relPath") - 320,
    client.indexOf("'data-gallery-write-draft': item.relPath") + 320,
  )
  assert.ok(btn.includes('t(\'writeDraft\')'), '按钮文字必须是「写进输入框」')
  assert.ok(btn.includes('t(\'writeDraftHint\')'), '提示要说明只写不发')
  assert.ok(btn.includes('onWriteDraftBtn'), '点击要走新的处理器')
  // 这两个都不能再出现在文件卡片上
  assert.ok(!client.includes("'data-gallery-preview': item.relPath"), '「预览」按钮必须撤掉')
  assert.ok(!client.includes("t('preview')]),"), '不能残留「预览」按钮文案')
})

test('W2 写进输入框必须拦冒泡，否则会顺带打开查看器', () => {
  const fn = client.slice(
    client.indexOf('const onWriteDraftBtn = (event) => {'),
    client.indexOf('const onFolder = (event) => {'),
  )
  assert.ok(fn.includes('event.stopPropagation()'), '必须拦住冒泡（整卡点击是开预览）')
  assert.ok(fn.includes('event.preventDefault()'), '必须 preventDefault')
  assert.ok(fn.includes('onWriteDraft(item, event)'), '必须把 item 交给上游')
})

test('W3 文件卡片统一经 fileCardExtras 接上，且复用双击那条链路（不另造写草稿通道）', () => {
  // 2026-12-26 按钮统一：四个调用点共用 fileCardExtras，不再两处各写一遍
  const helperStart = client.indexOf('const fileCardExtras = (item) => ({')
  assert.ok(helperStart > 0, '要有共用文件卡交互函数')
  const helper = client.slice(helperStart, helperStart + 1600)
  assert.ok(helper.includes('onWriteDraft: (target, event) => { handleCardDoubleClick(target, event) },'),
    '共用函数要复用双击链路写草稿')
  assert.ok(!client.includes('onWriteDraft: (target, event) => { void writeDraftToComposer'),
    '不能绕过 writeAssetToComposer 直接写草稿（附图与 toast 都在那条链路里）')
})

test('W4 红线：写进输入框绝不自动发送', () => {
  const seg = client.slice(
    client.indexOf("'data-gallery-write-draft': item.relPath") - 500,
    client.indexOf("'data-gallery-write-draft': item.relPath") + 500,
  )
  for (const bad of ['submit(', 'sendMessage(', 'ackFeedback(', 'cancel(']) {
    assert.ok(!seg.includes(bad), `按钮里不该出现 ${bad}`)
  }
})

