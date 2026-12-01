/**
 * v1.6.3 同名文件提示 —— 行为测试 + 静态契约。
 *
 * 老板 2026-11-25 截图：全局「DSH辅助漫剧制作流程」组里并排两张
 * `老人手部_GPT25_0.png`，看着像重复展示。实测是两份真文件：
 *   · 漫剧手册分析/老人手部_GPT25_0.png          （09:43）
 *   · 退订漫剧/图卡/GPT25备用/老人手部_GPT25_0.png（22:50，他自己拷的备用件）
 * 卡片原先只显示文件名，并排就分不出来 —— 所以给重名卡片加「同名 N 份 · 目录」。
 *
 * 这里做两件事：
 *   1. 真跑一次 Card（vm 沙箱 + React stub），断言重名时渲染出 `dg-dir` 且带目录；
 *      不重名时**不出**这一行（不能给所有卡片加高度）。
 *   2. 静态契约：两处调用（分组 / 扁平）都传了 nameCounts —— 否则某一个视图会漏标。
 */
import vm from 'node:vm'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import assert from 'node:assert/strict'

const here = path.dirname(fileURLToPath(import.meta.url))
const clientPath = path.join(here, '..', 'client.js')
const src = readFileSync(clientPath, 'utf8')

// ---------------------------------------------------------------------------
// 1. 与 client-render-smoke 同一套沙箱引导（最小 React stub，组件真跑）
// ---------------------------------------------------------------------------
const anchorRe = /(    return \{\r?\n)([ \t]*\/\/[^\r\n]*不要声明 conversation\.input)/
assert.ok(anchorRe.test(src), '注入锚点失效：client.js 结构可能已变化')
const injected = src.replace(
  anchorRe,
  (_m, opening, comment) =>
    `    globalThis.__DG_TEST__ = { Card, countNamesOf, dirLabelOf }\n${opening}${comment}`,
)

const React = {
  createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
  cloneElement: (el) => el,
  Fragment: Symbol.for('react.fragment'),
  createContext: () => ({ Provider: 'provider', Consumer: 'consumer' }),
  createRef: () => ({ current: null }),
  forwardRef: (fn) => fn,
  memo: (fn) => fn,
  useState: (init) => {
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

const noopElement = () => ({
  dataset: {}, style: {}, textContent: '',
  appendChild() {}, remove() {}, setAttribute() {}, getAttribute() { return null },
  querySelector() { return null }, querySelectorAll() { return [] },
  addEventListener() {}, removeEventListener() {},
  classList: { add() {}, remove() {}, toggle() {} },
})

let loadArg = null
const sandbox = {
  console: { log() {}, warn() {}, error() {}, info() {}, debug() {} },
  window: {
    __ModuleLoader__: { load: (cfg) => { loadArg = cfg } },
    addEventListener() {}, removeEventListener() {},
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
  Intl,
}
sandbox.globalThis = sandbox

vm.runInNewContext(injected, sandbox)
assert.ok(loadArg?.factory, '__ModuleLoader__.load 未拿到 factory')
loadArg.factory((name) => (name === 'react' ? React : {}))
const api = sandbox.__DG_TEST__
assert.ok(api?.Card, '未拿到 Card，注入失败')
assert.equal(typeof api.countNamesOf, 'function', 'countNamesOf 未定义')
assert.equal(typeof api.dirLabelOf, 'function', 'dirLabelOf 未定义')

// ---------------------------------------------------------------------------
// 2. 纯函数：同名统计与目录截取
// ---------------------------------------------------------------------------
/** 沙箱内的 Map 与本 realm 的 Map 不同类，instanceof 会失败 —— 用沙箱的构造器造。 */
const makeCounts = (pairs) => new (sandbox.Map)(pairs)

const list = [
  { relPath: '漫剧手册分析/老人手部_GPT25_0.png', name: '老人手部_GPT25_0.png' },
  { relPath: '退订漫剧/图卡/GPT25备用/老人手部_GPT25_0.png', name: '老人手部_GPT25_0.png' },
  { relPath: '退订漫剧/图卡/P2_道具_叫号牌.png', name: 'P2_道具_叫号牌.png' },
]
const counts = api.countNamesOf(list)
assert.equal(counts.get('老人手部_GPT25_0.png'), 2, '同名两份应统计为 2')
assert.equal(counts.get('P2_道具_叫号牌.png'), 1, '不重名的应统计为 1')

assert.equal(api.dirLabelOf('a/b/c/x.png'), 'b/c', '目录应取尾两段')
assert.equal(api.dirLabelOf('x.png'), '', '根目录文件应返回空串')
assert.equal(api.dirLabelOf('退订漫剧\\图卡\\x.png'), '退订漫剧/图卡', '反斜杠路径也要能切')

// ---------------------------------------------------------------------------
// 3. 真跑 Card：重名出提示、不重名不出
// ---------------------------------------------------------------------------
const T = {
  sameNameIn: '同名 {n} 份 · {dir}',
  rootDir: '根目录',
  dims: '{w} × {h}',
  dimsUnknown: '尺寸未知',
  catInput: '素材',
  catFinal: '成稿',
  loading: '载入中',
  thumbFailed: '无法加载',
}
const t = (key) => (T[key] === undefined ? String(key) : T[key])

/** 递归找 className 命中片段的首个节点（children 可能是嵌套数组，需展平）。 */
function findByClass(node, needle) {
  if (node === null || typeof node !== 'object') return null
  if (Array.isArray(node)) {
    for (const child of node) {
      const hit = findByClass(child, needle)
      if (hit !== null) return hit
    }
    return null
  }
  const cls = node?.props?.className
  if (typeof cls === 'string' && cls.includes(needle)) return node
  for (const child of node?.children ?? []) {
    const hit = findByClass(child, needle)
    if (hit !== null) return hit
  }
  return null
}

function textOf(node) {
  if (node === null || node === undefined) return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  return (node.children ?? []).map(textOf).join('')
}

const item = {
  relPath: '退订漫剧/图卡/GPT25备用/老人手部_GPT25_0.png',
  name: '老人手部_GPT25_0.png',
  extension: '.png',
  width: 2048,
  height: 1153,
  size: 1024,
  mtime: 1795000000000,
  category: 'final',
  kind: 'image',
}

const dupTree = api.Card({
  item, t, onOpen: () => {}, limiter: (fn) => fn(), onContextMenu: () => {},
  nameCounts: makeCounts([['老人手部_GPT25_0.png', 2]]),
})
const dupNode = findByClass(dupTree, 'dg-dir')
assert.ok(dupNode !== null, '重名时卡片必须渲染 dg-dir 行')
assert.equal(textOf(dupNode), '同名 2 份 · 图卡/GPT25备用', '目录应取尾两段并拼上份数')
assert.equal(dupNode.props['data-gallery-same-name'], '2', '份数要挂到 data 属性，便于测试与排查')

const soloTree = api.Card({
  item, t, onOpen: () => {}, limiter: (fn) => fn(), onContextMenu: () => {},
  nameCounts: makeCounts([['老人手部_GPT25_0.png', 1]]),
})
assert.equal(findByClass(soloTree, 'dg-dir'), null, '不重名的卡片不能多出目录行（会改变整体高度）')

// 没传 nameCounts（老调用方）也不能崩
const bareTree = api.Card({ item, t, onOpen: () => {}, limiter: (fn) => fn(), onContextMenu: () => {} })
assert.equal(findByClass(bareTree, 'dg-dir'), null, '未传 nameCounts 时应静默不出提示')

// ---------------------------------------------------------------------------
// 4. 静态契约：两处调用都接线了（分组视图 / 扁平视图）
//    分组视图必须**每组算一次**传进 cardFor —— 逐卡重算在「再显示」堆到上千张时会卡。
// ---------------------------------------------------------------------------
assert.match(src, /const groupNameCounts = countNamesOf\(visibleFiles\)/, '分组视图未每组统计同名')
assert.match(
  src,
  /cardFor = \(item, groupKey, listForViewer, groupMeta, nameCounts\)/,
  'cardFor 未接收同名表（会退回逐卡重算）',
)
assert.match(src, /cardFor\(f, headKey, visibleFiles, group, groupNameCounts\)/, '分组视图未把同名表传下去')
assert.match(src, /nameCounts: sameNames,/, '分组视图 Card 未传 nameCounts')
assert.match(src, /const flatNameCounts = countNamesOf\(visibleItems\)/, '扁平视图未统计同名')
assert.match(src, /nameCounts: flatNameCounts,/, '扁平视图 Card 未传 nameCounts')
assert.match(src, /\.dg-dir \{/, '缺少 .dg-dir 样式')

console.log('ok - 同名统计与目录截取正确')
console.log('ok - 重名卡片渲染「同名 2 份 · 图卡/GPT25备用」，不重名不加行')
console.log('ok - 分组视图与扁平视图均接线 nameCounts')
