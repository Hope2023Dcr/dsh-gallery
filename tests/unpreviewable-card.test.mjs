/* v1.7.2 · 不可预览文件卡片：提示文案 + 大号扩展名占位 + 本机程序打开按钮
 *
 * 老板反馈（截图：zip 卡片一片空白，只有破图图标 + 文件名）：
 *   1. 点击不能预览的文件时，提示改为「此文件暂不支持预览，可右键用对应软件打开」
 *   2. 预览列表空着不好看 —— 显示大大的文件扩展名，例如「ZIP 压缩文件」，
 *      或者并列一个按钮「点击用本机对应程序打开」
 *
 * 根因：Card 的第二个 effect 对非图片/非文档/非文本的文件仍走 fetchRaw →
 * makeScaled，二进制流解不出图，兜底 <img> blob URL 渲染成破图。
 *
 * 这几条断言锁死修复后的契约，防止以后又把 zip 卡片改回破图。
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const CLIENT = fs.readFileSync(path.join(ROOT, 'client.js'), 'utf8')

test('U1 新提示文案（中英都改）', () => {
  assert.ok(CLIENT.includes("noPreviewCopied: '此文件暂不支持预览，可右键用对应软件打开'"),
    '中文提示必须按老板原话改')
  assert.ok(CLIENT.includes("noPreviewCopied: 'Preview unavailable for this file; right-click to open it with an app'"),
    '英文提示同步改')
  assert.ok(!CLIENT.includes('这个格式没有可预览的内容，已把路径写进输入框'), '旧文案不能残留')
})

test('U2 非图片/非文档/非文本的文件不走 fetchRaw（破图根因）', () => {
  // v1.7.8：SVG 归文件卡但要显示矢量缩略图，guard 放宽为「非图片且非 SVG」。
  const GUARD = 'if (!isImageCard && !isSvgCard) return undefined'
  assert.ok(CLIENT.includes(GUARD),
    '第二个 effect 必须在文档/文本分支后止步，否则 zip 会被当图片解码成破图（SVG 例外）')
  // 这条 guard 必须出现在 fetchRaw 之前
  const guard = CLIENT.indexOf(GUARD)
  const fetchRaw = CLIENT.indexOf('const blob = await fetchRaw(item.relPath', guard)
  assert.ok(guard > 0 && fetchRaw > guard, 'guard 必须在 fetchRaw 之前')
})

test('U3 大号扩展名占位：不可预览文件走专门分支', () => {
  assert.ok(CLIENT.includes("const unpreviewable = !isImageCard && !isDocCard && !isTextCard"),
    '必须能区分「不可预览文件」与「预览失败的文档卡」')
  assert.ok(CLIENT.includes("'data-gallery-unpreviewable': item.relPath"),
    '占位节点要带可测标记')
  assert.ok(CLIENT.includes('dg-docExt dg-docExt--big'), '大号扩展名样式类要挂上')
  assert.ok(/.dg-docExt--big\s*\{[^}]*font-size:\s*40px/.test(CLIENT), 'CSS 里字号要放大到 40px')
})

test('U4 类型中文名映射覆盖常见格式', () => {
  assert.ok(CLIENT.includes("['zip', '压缩文件']"), 'zip → 压缩文件')
  assert.ok(CLIENT.includes("['exe', '可执行程序']"), 'exe → 可执行程序')
  assert.ok(CLIENT.includes("['psd', 'Photoshop 文件']"), 'psd → Photoshop 文件')
  assert.ok(CLIENT.includes('function fileKindName(ext, lang)'), '双语映射函数存在')
})

test('U5 「用本机程序打开」按钮复用 doOpenExternal，且接到每张文件卡', () => {
  assert.ok(CLIENT.includes("onOpenWithApp: (target) => { void doOpenExternal(target) }"),
    '按钮回调必须复用右键同一条 doOpenExternal（宿主 reveal mode=play）')
  assert.ok(CLIENT.includes("'data-gallery-open-with-app': item.relPath"), '按钮要有可测标记')
  // Card 签名要接收这个 prop
  const sig = CLIENT.slice(CLIENT.indexOf('function Card({'), CLIENT.indexOf('function Card({') + 260)
  assert.ok(sig.includes('onOpenWithApp'), 'Card 组件要声明 onOpenWithApp prop')
  // fileCardExtras 的 4 处调用全部自动带上该 prop（分组/扁平/交付/引用）
  const extrasCalls = (CLIENT.match(/fileCardExtras\((item|enriched)\)/g) || []).length
  assert.ok(extrasCalls >= 4, `fileCardExtras 至少 4 处文件卡调用，实际 ${extrasCalls}`)
})
