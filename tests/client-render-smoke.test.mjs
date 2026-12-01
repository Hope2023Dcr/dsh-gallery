/**
 * v0.16.0 白屏事故回归测试 —— 真实渲染冒烟。
 *
 * 静态 TDZ 扫描（hooks-tdz.test.mjs）只能查依赖数组顺序；这里更进一步：
 * 在 vm 沙箱里执行 client.js 的 factory（用最小 React stub），把内部组件
 * 暴露出来，然后**真正调用一次 GalleryBody**。React 的 useCallback/useEffect
 * 依赖数组、useState 初值、渲染分支里的表达式都会真实求值，
 * 任何 ReferenceError（TDZ / 引用了不存在的变量）都会被抓到 —— 这正是
 * 「node --check 通过但面板白屏」的那类错误。
 *
 * 只对 ReferenceError 判失败：stub 不含 DOM/网络，TypeError 多来自 mock 不全，
 * 不是白屏根因，记录但不判错。
 */
import vm from 'node:vm'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import assert from 'node:assert/strict'

const here = path.dirname(fileURLToPath(import.meta.url))
const clientPath = path.join(here, '..', 'client.js')
const src = readFileSync(clientPath, 'utf8')

// 把 factory 内部的组件暴露给测试。注入点必须在 factory 作用域内，
// 选 factory 最外层返回插件定义的那一处（全文件唯一）。
// client.js 是 CRLF 文件，锚点必须兼容 \r\n / \n
const anchorRe = /(    return \{\r?\n)([ \t]*\/\/[^\r\n]*不要声明 conversation\.input)/
assert.ok(anchorRe.test(src), '注入锚点失效：client.js 结构可能已变化')
const injected = src.replace(
  anchorRe,
  (_m, opening, comment) =>
    `    globalThis.__DG_TEST_COMPONENTS__ = { GalleryBody, GalleryTitle, Viewer, MediaPlayer, Card, ImageCropper, ContextMenu }\n${opening}${comment}`,
)

/** 最小 React stub：不递归渲染子组件，但让所有 hook 的参数真实求值。 */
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

const requireStub = (name) => (name === 'react' ? React : {})

let loadArg = null
const noopElement = () => ({
  dataset: {}, style: {}, textContent: '',
  appendChild() {}, remove() {}, setAttribute() {}, getAttribute() { return null },
  querySelector() { return null }, querySelectorAll() { return [] },
  addEventListener() {}, removeEventListener() {},
  classList: { add() {}, remove() {}, toggle() {} },
})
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
}
sandbox.globalThis = sandbox

// 1. 检测机制自检：vm 确实能捕获 TDZ 型 ReferenceError
const tdProbe = vm.runInNewContext(`
  (() => { try { return [a, 1]; } catch (e) { return e.name } finally {} const a = 1 })()
`, {})
// 上面写法在严格解析下不一定触发，改用显式函数
const tdName = vm.runInNewContext(`
  (function () {
    try { const deps = [later]; return 'no-error' } catch (e) { return e.name }
    const later = 1
  })()
`, {})
assert.equal(tdName, 'ReferenceError', '沙箱未能捕获 TDZ ReferenceError，冒烟测试会漏报')
void tdProbe

// 2. 执行 factory（顶层声明 + 组件函数定义），不触发 apply 里的 DOM 副作用
vm.runInNewContext(injected, sandbox)
assert.ok(loadArg?.factory, '__ModuleLoader__.load 未拿到 factory')
loadArg.factory(requireStub)
const comps = sandbox.__DG_TEST_COMPONENTS__
assert.ok(comps?.GalleryBody, '未拿到 GalleryBody，注入失败')
assert.equal(typeof comps.ImageCropper, 'function', '未拿到 ImageCropper')
assert.equal(typeof comps.MediaPlayer, 'function', '未拿到 MediaPlayer')

// 3. 真正调用一次组件：TDZ / 未定义变量会在这里抛 ReferenceError
const props = { t: (key) => String(key), sessionId: 'smoke-test-session' }
let thrown = null
try {
  comps.GalleryBody(props)
} catch (error) {
  thrown = error
}
if (thrown !== null && thrown.name === 'ReferenceError') {
  assert.fail(`GalleryBody 渲染抛 ${thrown.name}: ${thrown.message}\n${String(thrown.stack ?? '').split('\n').slice(0, 6).join('\n')}`)
}
// 其它异常来自 stub 缺少 DOM/网络，记录但不判错
console.log('ok 1 - 沙箱能捕获 TDZ ReferenceError')
console.log('ok 2 - client.js factory 执行成功，6 个组件可取出')
console.log(
  thrown === null
    ? 'ok 3 - GalleryBody 完整渲染一遍，无 ReferenceError（不会白屏）'
    : `ok 3 - GalleryBody 渲染仅抛 stub 局限型 ${thrown.name}（非白屏根因）：${String(thrown.message).slice(0, 100)}`,
)

// ---------------------------------------------------------------------------
// 4. 点开大图 / 裁剪 / 媒体播放器 / 卡片 也各渲染一遍
//    GalleryBody 正常 ≠ Viewer 正常：v0.16.0 第二次崩溃就出在「点图片」这条路径，
//    所以这些子组件必须单独真跑，不能只测父组件。
// ---------------------------------------------------------------------------
const pastedItem = {
  relPath: 'session/smoke/粘贴_20261113-113000.png',
  absPath: 'G:/DSH产出/session/smoke/粘贴_20261113-113000.png',
  name: '粘贴_20261113-113000.png',
  extension: '.png',
  width: 800,
  height: 600,
  size: 12345,
  mtime: Date.now(),
  category: 'input',
  kind: 'image',
  externalAsset: true,
  maskOf: null,
  sessionId: 'smoke-test-session',
  sessionTitle: '冒烟',
}
const noop = () => {}
const t = (key) => String(key)
const cases = [
  ['Viewer(加载中)', () => comps.Viewer({
    items: [pastedItem], index: 0, onClose: noop, onStep: noop, t,
    initialOriginal: false, annotations: () => [], onAddAnnotation: noop,
    onRemoveAnnotation: noop, onExportMask: noop, onCrop: noop,
  })],
  // 图片加载完成后的分支才是老板点开大图后实际停留的状态：
  // 这里会渲染裁剪层条件、原图状态条、批注层等更多 item 用法，必须单独覆盖。
  ['Viewer(加载完成)', () => {
    const originalUseState = React.useState
    React.useState = (init) => {
      if (init && typeof init === 'object' && init.status === 'pending') {
        return [{ status: 'ready', url: 'blob:smoke', w: 800, h: 600 }, () => {}]
      }
      return originalUseState(init)
    }
    try {
      comps.Viewer({
        items: [pastedItem], index: 0, onClose: noop, onStep: noop, t,
        initialOriginal: false, annotations: () => [], onAddAnnotation: noop,
        onRemoveAnnotation: noop, onExportMask: noop, onCrop: noop,
      })
    } finally {
      React.useState = originalUseState
    }
  }],
  ['ImageCropper', () => comps.ImageCropper({
    t, item: pastedItem, imgRef: { current: null }, onCrop: noop, onCancel: noop,
  })],
  ['MediaPlayer', () => comps.MediaPlayer({
    item: pastedItem, t, onClose: noop, sessionId: 'smoke-test-session',
    sessionTitle: '冒烟', sessionCreatedAt: 0, onSaved: noop,
  })],
  // v1.6.5：全局分组真渲染 —— 分组体、卡片共用角标、已归档 / 已隐藏两个合集都要真跑。
  // 只渲染 loading 空状态的话，renderGroupNode 里两百多行一次都不会执行，
  // 而那正是本版改动最大的一块（map 改成具名函数 + 三分区）。
  ['GalleryBody(全局分组+归档/隐藏合集)', () => {
    const originalUseState = React.useState
    const now = Date.now()
    const file = (rel, sharedWith) => ({
      relPath: rel, absPath: `G:/DSH产出/${rel}`, name: rel.split('/').pop(),
      extension: '.png', width: 800, height: 600, size: 4096, mtime: now,
      category: 'final', categoryManual: false, sessionId: 'session-a', sessionTitle: '对话 A',
      ...(sharedWith !== undefined ? { sharedWith } : {}),
    })
    const data = {
      kind: 'image', scope: 'global', root: 'G:/DSH产出', rootSource: 'settings',
      roots: ['G:/DSH产出'], rootMissing: false, windowHours: 8760,
      maxItems: 60, maxDepth: 3, generatedAt: now,
      items: [], total: 3, page: 1, pageCount: 1, pageSize: 60, hidden: 0,
      scan: { directories: 1, entries: 3, capped: false },
      scopeInfo: { ok: true, reason: 'global', taskDirs: 0, paths: 0, relPaths: 0, subSessions: 0 },
      hiddenSessions: ['session-b'],
      groups: [
        {
          sessionId: 'session-a', isHistory: false, isCurrent: true, sessionState: 'active',
          title: '对话 A', createdAt: now, latestMtime: now,
          fileCount: 2, returnedCount: 2, truncated: false,
          counts: { final: 1, input: 1, intermediate: 0, unknown: 0 },
          sharedCount: 2, sharedPeers: ['对话 B'],
          files: [file('a/one.png', 2), { ...file('a/two.png'), category: 'input' }],
        },
        {
          sessionId: 'session-b', isHistory: false, isCurrent: false, sessionState: 'active',
          title: '对话 B', createdAt: now - 1000, latestMtime: now - 1000,
          fileCount: 1, returnedCount: 1, truncated: false,
          counts: { final: 1, input: 0, intermediate: 0, unknown: 0 },
          sharedCount: 1, sharedPeers: ['对话 A'],
          files: [file('a/one.png', 2)],
        },
        {
          sessionId: 'session-c', isHistory: false, isCurrent: false, sessionState: 'archived',
          title: '已归档的对话 C', createdAt: now - 1500, latestMtime: now - 1500,
          fileCount: 1, returnedCount: 1, truncated: false,
          counts: { final: 1, input: 0, intermediate: 0, unknown: 0 },
          sharedCount: 0, sharedPeers: [],
          files: [{ ...file('c/archived.png') }],
        },
        {
          sessionId: null, isHistory: true, isCurrent: false, sessionState: 'unassigned',
          title: '', createdAt: now - 2000, latestMtime: now - 2000,
          fileCount: 1, returnedCount: 1, truncated: false,
          counts: { final: 0, input: 0, intermediate: 0, unknown: 1 },
          sharedCount: 0,
          files: [{ ...file('loose/x.png'), category: 'unknown' }],
        },
      ],
    }
    React.useState = (init) => {
      if (init !== null && typeof init === 'object' && init.status === 'loading') {
        return [{ status: 'ready', data }, () => {}]
      }
      return originalUseState(init)
    }
    try {
      comps.GalleryBody({ t, sessionId: 'smoke-test-session' })
    } finally {
      React.useState = originalUseState
    }
  }],
  ['Card', () => comps.Card({
    item: pastedItem, t, onOpen: noop, limiter: (fn) => fn(), onContextMenu: noop,
  })],
]

/** @type {{ label: string, name: string, message: string, stack: string }[]} */
const failures = []
for (const [label, run] of cases) {
  try {
    run()
    console.log(`ok   - ${label} 渲染通过`)
  } catch (error) {
    const name = String(error?.name ?? 'Error')
    const message = String(error?.message ?? error)
    const stack = String(error?.stack ?? '')
    failures.push({ label, name, message, stack })
    console.log(`FAIL - ${label}: ${name}: ${message}`)
    console.log(stack.split('\n').slice(0, 5).join('\n'))
  }
}

// ReferenceError 是真白屏根因（TDZ / 引用不存在的变量），必须零容忍
const refErrors = failures.filter((f) => f.name === 'ReferenceError')
assert.equal(
  refErrors.length,
  0,
  `子组件渲染抛 ReferenceError：\n${refErrors.map((f) => `${f.label}: ${f.message}\n${f.stack.split('\n').slice(0, 5).join('\n')}`).join('\n---\n')}`,
)
console.log(`ok 4 - ${cases.length} 个子组件渲染完毕，ReferenceError ${refErrors.length} 个`)
