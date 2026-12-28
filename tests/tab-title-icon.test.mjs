/**
 * 画廊入口「图标 + 名称」回归（离线静态 + 运行时执行真身）
 *   node --test tests/tab-title-icon.test.mjs
 *
 * 钉死三处入口统一复用同一个内联图标 GalleryGlyph，且各自排布正确：
 *   1. GalleryTitle（右侧栏 tab 标题）：单个 inline-flex 容器 [图标, 名称]，避免宿主 gap 叠加。
 *   2. OpenButton（左侧栏脚部入口）：展开态「图标 + 名称」，收窄态仅图标（56px 轨道）。
 *   3. ComposerButton（输入框右侧）：仅图标。
 * 图标为 16px 叠层工作台造型（后层露角 + 主卡片 + 对勾），跟随 currentColor；
 * 三层完整轮廓经 Edge 16px 实渲染验证会糊成一块，故减为「一张卡片 + 露角」。
 * 包内 icon.svg 同步该造型，且不再带非法的 <!DOCTYPE html>。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const src = fs.readFileSync(path.join(ROOT, 'client.js')).toString('utf8')
const iconSvg = fs.readFileSync(path.join(ROOT, 'icon.svg')).toString('utf8')
const glyphSrc = src.slice(src.indexOf('function GalleryGlyph'), src.indexOf('function GalleryTitle'))

/** 极简 React.createElement stub：函数组件会就地展开，模拟真实 React 渲染，得到可断言的 DOM 树。 */
const React = {
  Fragment: 'FRAGMENT',
  createElement(type, props, ...kids) {
    const p = props || {}
    if (typeof type === 'function') return type({ ...p, children: kids.flat() }) // 展开函数组件
    return { type, props: p, children: kids.flat() }
  },
}
const h = React.createElement

/** 从 client.js 抽出指定函数（到 4 空格缩进的闭合大括号）并在 stub 环境里执行。 */
function loadFn(marker, deps = {}) {
  const start = src.indexOf(marker)
  assert.ok(start >= 0, `找不到 ${marker}`)
  const end = src.indexOf('\n    }', start)
  assert.ok(end > start, `${marker} 函数边界异常`)
  const fnSrc = src.slice(start, end + 6) // 含结尾 "\n    }"（CRLF 下 \r 在前）
  const names = ['React', 'h', ...Object.keys(deps)]
  const vals = [React, h, ...Object.values(deps)]
  return new Function(...names, `${fnSrc}\nreturn ${marker.match(/function (\w+)/)[1]}`)(...vals)
}

const GalleryGlyph = loadFn('function GalleryGlyph({ className }) {')
const withGlyph = { GalleryGlyph }
const GalleryTitle = loadFn('function GalleryTitle({ t }) {', withGlyph)
// v1.8.0：OpenButton 接入了自更新通道 hook 与展示推导函数，测试里给未更新态 stub
const openButtonStubs = {
  ...withGlyph,
  useDgUpdateChannel: () => ({ offer: null, phase: null }),
  dgUpdatePresentation: () => null,
  dgUpdateReadPrefs: () => ({ skipped: '', snoozedVersion: '', snoozedUntil: 0 }),
  dgUpdateMarkOf: () => null,
}
const OpenButton = loadFn('function OpenButton({ t, wide }) {', openButtonStubs)
// 带更新提示的变体：侧栏入口应多一枚「更新」标签
const OpenButtonWithMark = loadFn('function OpenButton({ t, wide }) {', {
  ...openButtonStubs,
  useDgUpdateChannel: () => ({ offer: { version: '9.9.9', installed: '1.0.0' }, phase: null }),
  dgUpdatePresentation: () => ({ kind: 'offer', version: '9.9.9', from: '1.0.0' }),
  dgUpdateMarkOf: () => 'updateMarkOffer',
})
const ComposerButton = loadFn('function ComposerButton({ t }) {', withGlyph)
const t = (k) => (k === 'type.label' ? '产出台' : k)

test('G1 GalleryGlyph 是内联 16px SVG：叠层工作台 3 图元，跟随 currentColor', () => {
  const vnode = GalleryGlyph({ className: 'dg-sideIcon' })
  assert.equal(vnode.type, 'svg')
  assert.equal(vnode.props.className, 'dg-sideIcon')
  assert.equal(vnode.props.width, 16)
  assert.equal(vnode.props.height, 16)
  assert.equal(vnode.props.viewBox, '0 0 64 64')
  assert.equal(vnode.children.length, 3, '后层露角 / 主卡片 / 对勾 3 个图元')
  assert.equal(vnode.children[0].type, 'path', '第一个是后层露角')
  assert.equal(vnode.children[1].type, 'rect', '第二个是主卡片')
  assert.match(vnode.children[2].props.d, /l6 6 12-13/, '第三个是校正对勾')
  const strokes = vnode.children.map((c) => c.props.stroke).filter((v) => v && v !== 'none')
  assert.equal(strokes.length, 3, '三个图元都以描边呈现')
  assert.ok(strokes.every((s) => s === 'currentColor'), '描边跟随 currentColor')
  assert.ok(vnode.children.every((c) => c.props.fill === 'none'), '全部为描边、无实心块（16px 才不糊）')
  assert.doesNotMatch(glyphSrc, /icon\.svg|h\('img'/, '图标不得外链')
  assert.equal((glyphSrc.match(/h\('rect'/g) || []).length, 1, '只允许一张主卡片，防止回退成三层糊图')
  assert.doesNotMatch(glyphSrc, /M38 8l3 3/, '不得残留旧闪光图元')
})

test('G2 GalleryTitle = 单个 inline-flex 容器 [图标, 名称]，图标在前', () => {
  const vnode = GalleryTitle({ t })
  assert.equal(vnode.type, 'span', '外层必须是单个容器，宿主 flex gap 才插不进图标与文字之间')
  assert.equal(vnode.props.className, 'dg-titleWrap')
  const [glyph, label] = vnode.children
  assert.equal(glyph.type, 'svg', '第一个子节点是图标')
  assert.equal(glyph.props.className, 'dg-tabTitleIcon')
  assert.equal(label.type, 'span')
  assert.equal(label.props.className, 'dg-title')
  assert.equal(label.children[0], '产出台')
})

test('G3 OpenButton 展开态 = 图标 + 名称，收窄态 = 仅图标', () => {
  const wide = OpenButton({ t, wide: true })
  assert.equal(wide.type, 'button')
  assert.match(wide.props.className, /dg-openWide/, '展开态应带 dg-openWide')
  assert.equal(wide.props['aria-label'], '产出台')
  assert.equal(wide.children[0].type, 'svg', '展开态图标在前')
  assert.equal(wide.children[1].props.className, 'dg-openLabel', '展开态名称在后')
  assert.equal(wide.children[1].children[0], '产出台')
  assert.equal(wide.children[2], null, '无新版时不渲染更新标签')

  const narrow = OpenButton({ t, wide: false })
  assert.match(narrow.props.className, /dg-openNarrow/, '收窄态应带 dg-openNarrow')
  assert.equal(narrow.children[0].type, 'svg', '收窄态仅图标')
  assert.equal(narrow.children[1], null, '无新版时收窄态无小红点')

  // v1.8.0：有新版本时侧栏入口挂「更新」标签
  const withMark = OpenButtonWithMark({ t, wide: true })
  const pill = withMark.children[2]
  assert.ok(pill && pill.props['data-gallery-update-pill'] === 'offer', '有新版本时应挂更新标签')
  assert.equal(pill.children[0], 'updateMarkOffer')
})

test('G4 ComposerButton = 仅图标（无 ▦ 字符占位）', () => {
  const vnode = ComposerButton({ t })
  assert.equal(vnode.type, 'button')
  assert.equal(vnode.children[0].type, 'svg', '输入框入口用真实 svg 图标')
  assert.equal(vnode.children[0].props.className, 'dg-sideIcon')
  assert.doesNotMatch(src, /\}, '▦'\)/, '不应残留 ▦ 字符占位')
})

test('G5 三处入口共用同一个 GalleryGlyph 定义，且 tab 间距收紧、名称不裁切', () => {
  assert.equal((src.match(/function GalleryGlyph/g) || []).length, 1, 'GalleryGlyph 只定义一次')
  assert.equal((src.match(/h\(GalleryGlyph/g) || []).length, 4, '恰好被四处复用（tab 标题 / 侧栏入口 / 输入框入口 / 更新提示条）')
  // CSS 覆盖 tab / 侧栏 / 紧凑三种容器
  assert.match(src, /\.dg-tabTitleIcon\s*\{[^}]*width:\s*16px/, 'tab 图标 CSS')
  assert.match(src, /\.dg-openWide[^{]*\{[^}]*inline-flex/, '展开态并排布局 CSS')
  assert.match(src, /\.dg-sideIcon\s*\{[^}]*currentColor/, '侧栏图标 CSS')
  // 间距收紧：容器统一 4px、图标不再自带 margin、名称不再 overflow 裁切
  assert.match(src, /\.dg-titleWrap\s*\{[^}]*inline-flex[^}]*gap:\s*4px/, '标题容器内间距 4px')
  assert.match(src, /\.dg-tabTitleIcon\s*\{[^}]*margin-right:\s*0/, '图标外边距归零，避免与宿主 gap 叠加')
  assert.match(src, /\.dg-title\s*\{[^}]*overflow:\s*visible/, '名称不再被 overflow 裁切')
})

test('G6 icon.svg 已是合法 SVG，且与内联图标同为叠层工作台造型', () => {
  assert.doesNotMatch(iconSvg, /^<!DOCTYPE html>/, 'icon.svg 不得带非法 DOCTYPE')
  assert.match(iconSvg, /^<svg /, 'icon.svg 应以 svg 根元素开头')
  assert.match(iconSvg, /aria-label="产出台"/, '包内图标名与界面显示名一致')
  assert.match(iconSvg, /M15 35l6 6 12-13/, '对勾图元与内联图标一致')
  assert.doesNotMatch(iconSvg, /M38 8l3 3/, '不得残留旧闪光图元')
  assert.equal((iconSvg.match(/<rect /g) || []).length, 1, '同样只保留一张主卡片')
})

test('G7 CRLF 与发布包一致', () => {
  assert.ok(src.includes('\r\n'), 'client.js 应保持 CRLF 行尾')
  const crlf = (src.match(/\r\n/g) || []).length
  const bareLf = (src.match(/(?<!\r)\n/g) || []).length
  assert.equal(bareLf, 0, `不应有裸 LF（CRLF=${crlf}, bareLF=${bareLf}）`)
})
