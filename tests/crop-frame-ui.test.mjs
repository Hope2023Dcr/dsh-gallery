/**
 * 裁剪框交互回归测试（2026-11-16）。
 *
 * 老板给的参考图是「绿框 + 八向手柄 + 左上尺寸标签 + 像素放大镜 + 坐标色值卡」。
 * 这一组断言盯的就是这几样，任何一样被改回旧样子（四角手柄、圆放大镜、没有坐标）
 * 都会在这里失败 —— 而不是等到老板点开裁剪才发现。
 *
 * 走法与 client-render-smoke 一致：vm 沙箱执行 factory，取出 ImageCropper 真跑一遍，
 * 再用最小 React stub 数 useState 的调用序，把 rect/mag/full 填成「已经画好框」的状态。
 */
import vm from 'node:vm'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import assert from 'node:assert/strict'

const here = path.dirname(fileURLToPath(import.meta.url))
const src = readFileSync(path.join(here, '..', 'client.js'), 'utf8')

const anchorRe = /(    return \{\r?\n)([ \t]*\/\/[^\r\n]*不要声明 conversation\.input)/
assert.ok(anchorRe.test(src), '注入锚点失效：client.js 结构可能已变化')
const injected = src.replace(
  anchorRe,
  (_m, opening, comment) =>
    `    globalThis.__DG_TEST_COMPONENTS__ = { ImageCropper }\n${opening}${comment}`,
)

const noopElement = () => ({
  dataset: {}, style: {}, textContent: '', width: 0, height: 0,
  appendChild() {}, remove() {}, setAttribute() {}, getAttribute() { return null },
  querySelector() { return null }, querySelectorAll() { return [] },
  addEventListener() {}, removeEventListener() {},
  classList: { add() {}, remove() {}, toggle() {} },
})

/** 已画好框的状态：rect / mag / full 分别在第 1、3、4 次 useState 上注入。 */
const PRESET = {
  1: { x: 0.1, y: 0.2, w: 0.3, h: 0.4 },
  3: { cx: 400, cy: 300, nx: 0.5, ny: 0.25 },
  4: { naturalWidth: 800, naturalHeight: 600 },
}

let useStateIndex = 0
const React = {
  createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
  cloneElement: (el) => el,
  Fragment: Symbol.for('react.fragment'),
  createContext: () => ({ Provider: 'provider', Consumer: 'consumer' }),
  createRef: () => ({ current: null }),
  forwardRef: (fn) => fn,
  memo: (fn) => fn,
  useState: (init) => {
    useStateIndex += 1
    if (PRESET[useStateIndex] !== undefined) return [PRESET[useStateIndex], () => {}]
    let value
    try { value = typeof init === 'function' ? init() : init } catch { value = undefined }
    return [value, () => {}]
  },
  useCallback: (fn) => fn,
  useEffect: () => {},
  useLayoutEffect: () => {},
  useMemo: (fn) => {
    try { return fn() } catch { return undefined }
  },
  useRef: (init) => ({ current: init }),
  useContext: () => ({}),
  useReducer: (reducer, init) => [init, () => {}],
  useId: () => 'test-id',
}

let loadArg = null
const sandbox = {
  console: { log() {}, warn() {}, error() {}, info() {}, debug() {} },
  window: {
    __ModuleLoader__: { load: (cfg) => { loadArg = cfg } },
    addEventListener() {}, removeEventListener() {},
    innerWidth: 1280, innerHeight: 800,
  },
  document: {
    head: noopElement(), body: noopElement(),
    createElement: noopElement,
    addEventListener() {}, removeEventListener() {},
    querySelector() { return null }, querySelectorAll() { return [] },
    activeElement: null,
  },
  navigator: { clipboard: undefined },
  setTimeout, clearTimeout, setInterval, clearInterval,
  URL: { createObjectURL: () => 'blob:test', revokeObjectURL() {} },
  File: class File {}, Blob: class Blob {}, Element: class Element {},
  AbortController, fetch: async () => ({}),
  Math, Date, JSON, Promise, Number, String, Object, Array, Symbol, Error, RegExp, Map, Set,
}
sandbox.globalThis = sandbox
vm.runInNewContext(injected, sandbox)
assert.ok(loadArg?.factory, '__ModuleLoader__.load 未拿到 factory')
loadArg.factory(() => React)
const ImageCropper = sandbox.__DG_TEST_COMPONENTS__?.ImageCropper
assert.equal(typeof ImageCropper, 'function', '未拿到 ImageCropper')

const ZH = {
  cropCoord: '坐标',
  cropColor: '色值',
  cropCopyColor: '按 Ctrl+C 复制色值',
  cropCopied: '已复制 {hex}',
  cropEnter: '裁剪',
  cropHint: '提示',
  cropConfirm: '确认裁剪',
  cropCancel: '取消',
  cropSaving: '正在裁剪…',
}
const t = (key) => ZH[key] ?? String(key)
const format = (tpl, vars) => String(tpl).replace(/\{(\w+)\}/g, (_m, k) => String(vars?.[k] ?? ''))

/** 把 h() 树摊平成一维节点数组，方便按 data 属性找。 */
function walk(node, out) {
  if (node === null || node === undefined) return out
  if (Array.isArray(node)) {
    node.forEach((n) => walk(n, out))
    return out
  }
  if (typeof node !== 'object') return out
  out.push(node)
  if (node.children !== undefined) walk(node.children, out)
  return out
}

const imgEl = {
  getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600 }),
  naturalWidth: 800, naturalHeight: 600,
}

const tree = ImageCropper({
  t,
  format,
  item: { relPath: 'a/b.png', absPath: 'G:/a/b.png', name: 'b.png', extension: '.png' },
  imgRef: { current: imgEl },
  onCrop: () => {},
  onCancel: () => {},
})
const nodes = walk(tree, [])

const byData = (name) => nodes.filter((n) => n.props !== undefined && n.props[name] !== undefined)
const textOf = (node) => String((node?.children ?? []).join?.('') ?? '')

// ---- 1) 八向手柄：四角 + 四边中点 ----
const handles = byData('data-gallery-crop-handle').map((n) => String(n.props['data-gallery-crop-handle']))
assert.deepEqual(
  handles.sort(),
  ['e', 'n', 'ne', 'nw', 's', 'se', 'sw', 'w'],
  '手柄必须是四角 + 四边中点共八个（参考图就是这样）',
)

// ---- 2) 左上角尺寸标签：显示的是「裁下来多少像素」，不是屏幕像素 ----
const sizeNodes = byData('data-gallery-crop-size')
assert.equal(sizeNodes.length, 1, '必须有一个尺寸标签')
assert.equal(textOf(sizeNodes[0]), '240 × 240', '800×600 的图裁 30%×40% = 240×240 像素')
assert.ok(String(sizeNodes[0].props.style.left).endsWith('px'), '尺寸标签要按视口坐标定位')

// ---- 3) 放大镜 + 坐标 / 色值 / 复制提示 ----
const magWrap = byData('data-gallery-crop-mag')
assert.equal(magWrap.length, 1, '光标在图上时必须显示放大镜')
const canvasNode = walk(magWrap[0], []).find((n) => n.type === 'canvas')
assert.ok(canvasNode !== undefined, '放大镜里要有 canvas')
assert.equal(canvasNode.props.width, 148, '放大镜 148px 见方（与 CSS 一致，否则会拉伸）')

const coord = byData('data-gallery-crop-coord')
assert.equal(coord.length, 1, '必须有坐标行')
assert.equal(textOf(coord[0]), '400, 150', '坐标是原图像素坐标：0.5×800=400、0.25×600=150')

assert.equal(byData('data-gallery-crop-color').length, 1, '必须有色值行')
const hint = byData('data-gallery-crop-copyhint')
assert.equal(hint.length, 1, '必须有复制提示行')
assert.equal(textOf(hint[0]), '按 Ctrl+C 复制色值', '没复制过时要提示快捷键')

// ---- 3b) 倍率与尺寸必须互相咬死 ----
// 老板 2026-11-16：「放大 4 倍就可以，10 倍太夸张，呈现像素细动态块并不好用」。
// 倍率不是随便改的数字：size 必须是 factor 的整数倍，取样边长还得是奇数，
// 否则光标那一格会偏半格、绿十字压到格缝上，取色看着就不准了。
const magSizeSrc = Number((src.match(/CROP_MAG_SIZE = (\d+)/) || [])[1])
const magFactorSrc = Number((src.match(/CROP_MAG_FACTOR = (\d+)/) || [])[1])
assert.equal(magFactorSrc, 4, '放大镜定为 4 倍（老板定的，别擅自调回 10 倍）')
assert.equal(magSizeSrc, canvasNode.props.width, 'canvas 尺寸要与 CROP_MAG_SIZE 一致')
assert.equal(magSizeSrc % magFactorSrc, 0, 'size 必须是 factor 的整数倍，否则光标格偏半格')
assert.equal((magSizeSrc / magFactorSrc) % 2, 1, '取样边长必须是奇数，光标那格才能正中对准')

// CSS 里放大镜方框的宽高必须跟着常量走，不然 canvas 会被拉伸变形
const cssMag = src.match(/\.dg-cropMagnifier \{[^}]*width: (\d+)px; height: (\d+)px/)
assert.ok(cssMag !== null, '找不到 .dg-cropMagnifier 的宽高')
assert.equal(Number(cssMag[1]), magSizeSrc, 'CSS 宽度要与 CROP_MAG_SIZE 一致')
assert.equal(Number(cssMag[2]), magSizeSrc, 'CSS 高度要与 CROP_MAG_SIZE 一致')

// ---- 4) 源码级：绿十字与像素硬边不能丢 ----
assert.match(src, /ctx\.strokeStyle = 'rgba\(0,230,118,0\.95\)'/, '放大镜十字线必须是绿色高亮')
assert.match(src, /ctx\.imageSmoothingEnabled = false/, '放大镜必须关插值，否则看不出是哪个像素')
assert.match(src, /image-rendering: pixelated/, 'canvas 必须硬边渲染')
assert.ok(src.includes("data-gallery-crop-handle': 'n'"), '四边中点手柄不能丢')
// 旧的四角蓝框样式不该回来
assert.ok(!src.includes('box-shadow: 0 0 0 9999px rgba(0,0,0,0.5)'), '框外压暗已按参考图去掉，别改回来')

console.log('ok - 裁剪框：八个手柄 / 尺寸标签 / 像素放大镜 / 坐标色值 / 绿十字，全部符合参考图')
