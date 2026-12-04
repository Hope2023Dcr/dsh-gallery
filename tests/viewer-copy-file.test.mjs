/**
 * v0.16.3：放大页 Ctrl+C 复制当前文件。
 *
 * 静态断言只能证明「代码里写了 ctrlKey」，证明不了「按下去真的会调 onCopyFile」。
 * 所以这里在 vm 沙箱里真跑一遍 Viewer：让 useEffect 立即执行，把 window 上的
 * keydown 监听器捕获出来，然后按真实的 KeyboardEvent 形状逐个触发。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const src = readFileSync(path.join(here, '..', 'client.js'), 'utf8')

const item = {
  relPath: 'session/copy/图_20261113-190000.png',
  name: '图_20261113-190000.png',
  extension: '.png',
  width: 800,
  height: 600,
}

// ---------------------------------------------------------------------------
// 1. 静态契约：入口、让位规则、按钮与接线都在
// ---------------------------------------------------------------------------
test('放大页 Ctrl+C 复制文件：静态契约', () => {
  assert.match(src, /function Viewer\(\{[^}]*onCopyFile[^}]*\}\)/, 'Viewer 必须接收 onCopyFile')
  assert.match(src, /\(event\.ctrlKey \|\| event\.metaKey\) && \(key === 'c' \|\| key === 'C'\)/,
    'keydown 必须识别 Ctrl+C / Cmd+C')
  assert.match(src, /String\(sel\)\.trim\(\) !== ''\) return/,
    '有选中文本时必须让位给浏览器默认复制')
  assert.match(src, /onCopyFile\(item\.relPath\)/, '快捷键必须复制当前这一份文件')
  assert.match(src, /'data-gallery-copy-file': item\.relPath/, '顶部必须有「复制文件」按钮（远程控制入口）')
  assert.match(src, /onCopyFile: \(relPath\) => \{ void doCopyAssets\(\[relPath\]\) \}/,
    '接线必须复用 copyAssets（Host 解析绝对路径写剪贴板）')
  assert.match(src, /viewerCopyFile: '复制'/, '缺中文文案（按钮显示「复制」，标题栏空间紧）')
  assert.match(src, /viewerCopyFileHint: 'Ctrl\+C 复制当前文件/, '缺中文提示')
  assert.match(src, /viewerCopyFile: 'Copy'/, '缺英文文案')
})

// ---------------------------------------------------------------------------
// 2. 真跑：捕获 keydown 监听器并触发
// ---------------------------------------------------------------------------
const anchorRe = /(    return \{\r?\n)([ \t]*\/\/[^\r\n]*不要声明 conversation\.input)/
assert.ok(anchorRe.test(src), '注入锚点失效：client.js 结构可能已变化')
const injected = src.replace(
  anchorRe,
  (_m, opening, comment) =>
    `    globalThis.__DG_TEST_COMPONENTS__ = { GalleryBody, GalleryTitle, Viewer, MediaPlayer, Card, ImageCropper, ContextMenu }\n${opening}${comment}`,
)

test('放大页 Ctrl+C 复制文件：真跑 keydown', () => {
  /** @type {((e: any) => void)[]} */
  const keyHandlers = []
  let selectionText = ''
  const noopElement = () => ({
    dataset: {}, style: {}, textContent: '',
    appendChild() {}, remove() {}, setAttribute() {}, getAttribute() { return null },
    querySelector() { return null }, querySelectorAll() { return [] },
    addEventListener() {}, removeEventListener() {},
    classList: { add() {}, remove() {}, toggle() {} },
    getBoundingClientRect() { return { top: 0, left: 0, width: 0, height: 0 } },
  })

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
    // 关键差异：effect 立即执行，这样 keydown 才会真注册到 window
    useEffect: (fn) => { try { const c = fn(); void c } catch { /* stub 局限 */ } },
    useLayoutEffect: () => {},
    useMemo: (fn) => { try { return fn() } catch { return undefined } },
    useRef: (init) => ({ current: init }),
    useContext: () => ({}),
    useReducer: (reducer, init) => [init, () => {}],
    useId: () => 'test-id',
  }

  const sandbox = {
    console: { log() {}, warn() {}, error() {}, info() {}, debug() {} },
    window: {
      __ModuleLoader__: { load() {} },
      addEventListener(type, fn) { if (type === 'keydown') keyHandlers.push(fn) },
      removeEventListener() {},
      getSelection: () => ({ toString: () => selectionText }),
    },
    document: {
      head: noopElement(), body: noopElement(),
      createElement: noopElement,
      addEventListener() {}, removeEventListener() {},
      querySelector() { return null }, querySelectorAll() { return [] },
      activeElement: null,
    },
    navigator: { clipboard: undefined },
    setTimeout, clearTimeout,
    // 定时器桩掉：Viewer 的轮询/自动刷新会吊住事件循环，让测试白等十几秒
    setInterval: () => 0, clearInterval: () => {},
    URL: { createObjectURL: () => 'blob:test', revokeObjectURL() {} },
    File: class File {}, Blob: class Blob {}, Element: class Element {},
    // 用桩代 AbortController：真实实现在 vm 上下文里会吊住事件循环
    AbortController: class {
      constructor() { this.signal = { aborted: false, addEventListener() {}, removeEventListener() {} } }
      abort() { this.signal.aborted = true }
    },
    // 直接拒绝：图片加载 effect 内部有 catch，不会留下悬挂的 pending promise
    fetch: async () => { throw new Error('stub: no network') },
    Math, Date, JSON, Promise, Number, String, Object, Array, Symbol, Error, RegExp, Map, Set,
  }
  sandbox.globalThis = sandbox

  let factory = null
  sandbox.window.__ModuleLoader__.load = (cfg) => { factory = cfg.factory }
  vm.runInNewContext(injected, sandbox)
  assert.equal(typeof factory, 'function', '未拿到 factory')
  factory((name) => (name === 'react' ? React : {}))
  const comps = sandbox.__DG_TEST_COMPONENTS__
  assert.equal(typeof comps?.Viewer, 'function', '未拿到 Viewer')

  const calls = []
  const noop = () => {}
  comps.Viewer({
    items: [item], index: 0, onClose: noop, onStep: noop,
    t: (key) => String(key), initialOriginal: false,
    annotations: () => [], onAddAnnotation: noop, onRemoveAnnotation: noop,
    onExportMask: noop, onCrop: noop,
    onCopyFile: (relPath) => { calls.push(relPath) },
  })
  assert.ok(keyHandlers.length > 0, 'Viewer 没有注册 keydown 监听')

  /** 造一个最小 KeyboardEvent 形状并触发所有 keydown 监听。 */
  const press = (init) => {
    let prevented = false
    const event = {
      key: init.key, ctrlKey: init.ctrlKey === true, metaKey: init.metaKey === true,
      target: null, preventDefault() { prevented = true }, stopPropagation() {},
    }
    for (const fn of keyHandlers) fn(event)
    return prevented
  }

  // ① Ctrl+C → 复制当前文件，并拦掉浏览器默认行为
  assert.equal(press({ key: 'c', ctrlKey: true }), true, 'Ctrl+C 必须 preventDefault')
  assert.deepEqual(calls, [item.relPath], 'Ctrl+C 必须把当前文件交给 onCopyFile')

  // ② Cmd+C（macOS）同样生效
  calls.length = 0
  assert.equal(press({ key: 'c', metaKey: true }), true, 'Cmd+C 必须 preventDefault')
  assert.deepEqual(calls, [item.relPath], 'Cmd+C 必须复制当前文件')

  // ③ 没有修饰键的 c 不能触发（否则没法输入文字）
  calls.length = 0
  press({ key: 'c' })
  assert.deepEqual(calls, [], '裸按 c 不能复制文件')

  // ④ 页面里有选中文本时让位给浏览器默认复制
  calls.length = 0
  selectionText = '批注文字'
  const preventedWithSel = press({ key: 'c', ctrlKey: true })
  assert.deepEqual(calls, [], '有选中文本时不能抢 Ctrl+C')
  assert.equal(preventedWithSel, false, '有选中文本时不能 preventDefault')
})
