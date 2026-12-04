import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const here = path.dirname(fileURLToPath(import.meta.url))
const client = readFileSync(path.join(here, '..', 'client.js'), 'utf8')

const BEGIN_MARK = 'const beginMarquee = React.useCallback('
const END_MARK = '}, [batchMode])'

/**
 * 把 client.js 里的 beginMarquee 原生扒出来，注入假 DOM 直接跑。
 * 只剥掉 React.useCallback 的包裹，函数体一字不改 —— 所以测的是真代码。
 */
function loadBeginMarquee() {
  const start = client.indexOf(BEGIN_MARK)
  assert.notEqual(start, -1, '找不到 beginMarquee，批量框选被删了？')
  const bodyStart = client.indexOf('{', start)
  const bodyEnd = client.indexOf(END_MARK, bodyStart)
  assert.notEqual(bodyEnd, -1, 'beginMarquee 结构变了，请更新测试的结束锚点')
  const fnSrc = client.slice(bodyStart, bodyEnd) + '}'
  // eslint-disable-next-line no-new-func
  const factory = new Function(
    'batchMode', 'bodyScrollRef', 'selectedRef', 'marqueeBoxRef',
    'marqueeClickGuardRef', 'setSelected', 'document', 'performance',
    'requestAnimationFrame', 'cancelAnimationFrame', 'batchModeRef',
    `return (function (event) ${fnSrc})`,
  )
  return (opts) => {
    const raf = opts.raf ?? makeRaf()
    return factory(
      opts.batchMode,
      { current: opts.body },
      { current: opts.selected ?? new Set() },
      { current: opts.box ?? null },
      opts.guard ?? { current: 0 },
      opts.setSelected,
      opts.doc,
      { now: () => opts.now ?? 1000 },
      raf.request,
      raf.cancel,
      // Esc 退出批量时它会被设成 false；测试里默认跟着 batchMode 走
      opts.batchModeRef ?? { current: opts.liveBatch ?? opts.batchMode },
    )
  }
}

/**
 * 假帧调度：默认不自动执行（避免测试里无限滚动），
 * 需要推进自动滚动时手动 drain() 一帧一帧走。
 */
function makeRaf() {
  const queue = new Map()
  let next = 1
  return {
    request: (cb) => { const id = next; next += 1; queue.set(id, cb); return id },
    cancel: (id) => { queue.delete(id) },
    pending: () => queue.size,
    drain: () => {
      const cbs = [...queue.values()]
      queue.clear()
      for (const cb of cbs) cb()
      return cbs.length
    },
  }
}

function makeCard(rp, left, top, right, bottom) {
  return {
    getAttribute: (name) => (name === 'data-gallery-card-wrap' ? rp : null),
    getBoundingClientRect: () => ({ left, top, right, bottom }),
  }
}

function makeBody(cards, opts = {}) {
  const max = opts.maxScrollTop ?? Infinity
  let top = 0
  const body = {
    scrollLeft: 0,
    clientWidth: opts.clientWidth ?? 800,
    clientHeight: opts.clientHeight ?? 600,
    getBoundingClientRect: () => ({ left: 0, top: 0, right: opts.rectWidth ?? 800, bottom: 600 }),
    querySelectorAll: () => cards,
  }
  // 真实容器滚到底就停；这里用 setter 模拟，否则自动滚动会无限加
  Object.defineProperty(body, 'scrollTop', {
    get: () => top,
    set: (v) => { top = Math.max(0, Math.min(max, v)) },
  })
  return body
}

function makeDoc() {
  const listeners = new Map()
  return {
    listeners,
    addEventListener: (type, fn) => { listeners.set(type, fn) },
    removeEventListener: (type, fn) => { if (listeners.get(type) === fn) listeners.delete(type) },
    fire: (type, ev) => {
      const fn = listeners.get(type)
      assert.ok(typeof fn === 'function', `没注册 ${type} 监听`)
      fn(ev)
    },
  }
}

function dragOnce(opts) {
  const calls = []
  const run = loadBeginMarquee()
  const fn = run({
    batchMode: opts.batchMode ?? true,
    body: opts.body,
    selected: opts.selected,
    box: opts.box,
    doc: opts.doc,
    now: opts.now,
    setSelected: (next) => calls.push(next),
  })
  fn(opts.down)
  for (const ev of opts.moves ?? []) {
    // 没接管时监听不存在，说明手势确实没被抢，直接跳过
    if (typeof opts.doc.listeners.get('pointermove') === 'function') opts.doc.fire('pointermove', ev)
  }
  if (opts.up !== false) opts.doc.fire('pointerup', {})
  return calls
}

const DOWN = { button: 0, pointerType: 'mouse', clientX: 100, clientY: 100, target: null }

test('M1 批量模式下按住左键拖：框碰到的卡片全部选中（起点已选的保持）', () => {
  const body = makeBody([
    makeCard('a.png', 90, 90, 150, 150),
    makeCard('b.png', 200, 200, 260, 260),
    makeCard('c.png', 400, 400, 460, 460),
  ])
  const doc = makeDoc()
  const box = { style: { display: 'none' } }
  const calls = dragOnce({
    body,
    doc,
    box,
    selected: new Set(['a.png']),
    down: DOWN,
    moves: [{ clientX: 280, clientY: 280 }],
  })
  assert.equal(calls.length, 1, '拖出一个框应只 setSelected 一次')
  assert.deepEqual([...calls[0]].sort(), ['a.png', 'b.png'])
  assert.equal(box.style.display, 'none', '松手后选框要收起来')
})

test('M2 拖回起点会撤销本次框到的卡片，不会越拖越多', () => {
  const body = makeBody([
    makeCard('a.png', 90, 90, 150, 150),
    makeCard('b.png', 200, 200, 260, 260),
  ])
  const doc = makeDoc()
  const calls = dragOnce({
    body,
    doc,
    box: { style: {} },
    selected: new Set(['a.png']),
    down: DOWN,
    moves: [{ clientX: 280, clientY: 280 }, { clientX: 105, clientY: 105 }],
  })
  assert.equal(calls.length, 2)
  assert.deepEqual([...calls[0]].sort(), ['a.png', 'b.png'], '第一帧应框住 a+b')
  assert.deepEqual([...calls[1]].sort(), ['a.png'], '缩回只碰 a 时应回到起点选择')
})

test('M3 小于 4px 的抖动不算框选：不出框、不改选择、不吞 click', () => {
  const body = makeBody([makeCard('a.png', 90, 90, 150, 150)])
  const doc = makeDoc()
  const box = { style: { display: 'none' } }
  const guard = { current: 0 }
  const run = loadBeginMarquee()
  const fn = run({
    batchMode: true,
    body,
    selected: new Set(),
    box,
    doc,
    now: 1000,
    setSelected: () => { throw new Error('抖动不该改选择') },
    guard,
  })
  fn(DOWN)
  doc.fire('pointermove', { clientX: 102, clientY: 102 })
  doc.fire('pointerup', {})
  assert.equal(box.style.display, 'none', '没超过阈值不该显示选框')
  assert.equal(guard.current, 0)
})

test('M4 非批量模式 / 非左键 / 触屏 一律不接管手势', () => {
  const body = makeBody([makeCard('a.png', 90, 90, 150, 150)])
  const cases = [
    { batchMode: false, down: { ...DOWN } },
    { batchMode: true, down: { ...DOWN, button: 2 } },
    { batchMode: true, down: { ...DOWN, pointerType: 'touch' } },
  ]
  for (const c of cases) {
    const doc = makeDoc()
    const calls = dragOnce({
      batchMode: c.batchMode,
      body,
      doc,
      down: c.down,
      moves: [{ clientX: 280, clientY: 280 }],
      up: false,
    })
    assert.equal(calls.length, 0)
    assert.equal(doc.listeners.has('pointermove'), false, '不该注册 pointermove')
  }
})

test('M5 点在卡片按钮上不抢：改标签/勾选/复制仍走自己的点击', () => {
  const body = makeBody([makeCard('a.png', 90, 90, 150, 150)])
  const doc = makeDoc()
  const run = loadBeginMarquee()
  const fn = run({
    batchMode: true,
    body,
    selected: new Set(),
    box: null,
    doc,
    now: 1000,
    setSelected: () => { throw new Error('按钮上起拖不该框选') },
  })
  fn({
    ...DOWN,
    target: { closest: (sel) => (sel.includes('[data-gallery-label-edit]') ? {} : null) },
  })
  assert.equal(doc.listeners.size, 0)
})

test('M6 落在滚动条上不框选（clientWidth 之外）', () => {
  const body = makeBody([makeCard('a.png', 90, 90, 150, 150)])
  const doc = makeDoc()
  const run = loadBeginMarquee()
  const fn = run({
    batchMode: true,
    body,
    selected: new Set(),
    box: null,
    doc,
    now: 1000,
    setSelected: () => { throw new Error('滚动条上不该框选') },
  })
  // 真实浏览器里 rect.width 含滚动条宽度（约 18px），clientWidth 不含
  const barBody = makeBody([makeCard('a.png', 90, 90, 150, 150)], { clientWidth: 800, rectWidth: 818 })
  const barDoc = makeDoc()
  const barRun = loadBeginMarquee()
  const barFn = barRun({
    batchMode: true,
    body: barBody,
    selected: new Set(),
    box: null,
    doc: barDoc,
    now: 1000,
    setSelected: () => { throw new Error('滚动条上不该框选') },
  })
  barFn({ ...DOWN, clientX: 810 })
  assert.equal(barDoc.listeners.has('pointermove'), false)
})

test('M7 真拖过之后，随后那一下 click 被标记吞掉（避免起点卡片被反选）', () => {
  const body = makeBody([makeCard('a.png', 90, 90, 150, 150)])
  const doc = makeDoc()
  const guard = { current: 0 }
  const run = loadBeginMarquee()
  const fn = run({
    batchMode: true,
    body,
    selected: new Set(['a.png']),
    box: { style: {} },
    doc,
    now: 5000,
    setSelected: () => {},
    guard,
  })
  fn(DOWN)
  doc.fire('pointermove', { clientX: 300, clientY: 300 })
  doc.fire('pointerup', {})
  assert.equal(guard.current, 5600, '应写入 now + 600ms 的 click 拦截窗')
})

test('M8 源码硬约束：两套 body 都挂框选、卡片可拖随批量模式关闭', () => {
  assert.equal(
    (client.match(/onPointerDown: beginMarquee,/g) ?? []).length, 2,
    '分组视图与当前对话视图两套 dg-body 都要挂框选',
  )
  assert.equal(
    (client.match(/onClickCapture: onBodyClickCaptureForMarquee,/g) ?? []).length, 2,
    '两套 body 都要吞掉框选后那一下 click',
  )
  assert.equal(
    (client.match(/marqueeNode,/g) ?? []).length, 2,
    '两套 body 的 children 都要带选框节点',
  )
  assert.match(client, /draggable: !batchMode,/, '批量模式下卡片必须不可拖')
  assert.match(client, /\.dg-marquee \{[\s\S]{0,400}position: absolute;/, '选框要绝对定位叠在网格上')
  assert.match(client, /\.dg-body \{ position: relative;/, 'dg-body 必须是选框的定位祖先')
  assert.match(
    client,
    /event\.target\.closest\('\[data-gallery-batch="1"\]'\)/,
    'dragstart 兜底必须拦住批量模式下的原生拖拽',
  )
})

test('M9 起点落在卡片本体（根 button）上也能起框，不再只有缝隙能拖', () => {
  const body = makeBody([makeCard('a.png', 90, 90, 150, 150)])
  const doc = makeDoc()
  const run = loadBeginMarquee()
  // 三类卡片的根节点都是 <button class="dg-card">，起手落在这里必须放行
  const card = {
    classList: { contains: (c) => c === 'dg-card' },
    closest: (sel) => (sel === 'button,a,input,textarea,select' ? card : null),
  }
  const fn = run({
    batchMode: true,
    body,
    selected: new Set(),
    box: null,
    doc,
    now: 1000,
    setSelected: () => {},
  })
  fn({ ...DOWN, target: card })
  assert.equal(
    typeof doc.listeners.get('pointermove'), 'function',
    '起点落在卡片本身上也必须接管框选（老板反馈的「只有空白处才生效」）',
  )
})

test('M10 拖到容器下边缘自动滚动：屏外卡片能框到，滚到底会停', () => {
  const body = makeBody([
    makeCard('a.png', 90, 90, 150, 150),
    makeCard('z.png', 90, 700, 150, 760),
  ], { maxScrollTop: 200 })
  const doc = makeDoc()
  const raf = makeRaf()
  const seen = []
  const run = loadBeginMarquee()
  const fn = run({
    batchMode: true,
    body,
    selected: new Set(),
    box: { style: {} },
    doc,
    now: 1000,
    raf,
    setSelected: (next) => seen.push([...next].sort()),
  })
  fn({ ...DOWN, clientX: 100, clientY: 500 })
  // 停在下边缘（bottom-44 以内）且不再移动鼠标
  doc.fire('pointermove', { clientX: 110, clientY: 590 })
  let frames = 0
  while (frames < 40 && raf.pending() > 0) {
    raf.drain()
    frames += 1
  }
  assert.ok(body.scrollTop > 0, '停在下边缘应持续自动滚动')
  assert.equal(body.scrollTop, 200, '滚到底必须停住，不能无限滚')
  assert.ok(
    seen.some((s) => s.includes('z.png')),
    '滚下去后屏外卡片要进入选区（自动滚动的意义就在这）',
  )
  doc.fire('pointerup', {})
  assert.equal(raf.pending(), 0, '松手要取消未执行的帧，不能继续滚')
})

test('M11 拖动途中按 Esc：框选立即收摊，不再画框、不再滚、不再改选择', () => {
  const body = makeBody([
    makeCard('a.png', 90, 90, 150, 150),
    makeCard('z.png', 90, 700, 150, 760),
  ], { maxScrollTop: 200 })
  const doc = makeDoc()
  const raf = makeRaf()
  const box = { style: { display: 'none' } }
  const calls = []
  const batchRef = { current: true }
  const run = loadBeginMarquee()
  const fn = run({
    batchMode: true,
    batchModeRef: batchRef,
    body,
    selected: new Set(),
    box,
    doc,
    now: 1000,
    raf,
    setSelected: (next) => calls.push(next),
  })
  fn({ ...DOWN, clientX: 100, clientY: 500 })
  doc.fire('pointermove', { clientX: 400, clientY: 520 })
  assert.equal(box.style.display, 'block', '拖动时框应可见')
  const painted = calls.length
  // 此刻按了 Esc：batchMode 变 false（ref 由渲染体回写）
  batchRef.current = false
  doc.fire('pointermove', { clientX: 400, clientY: 590 })
  let frames = 0
  while (frames < 40 && raf.pending() > 0) {
    raf.drain()
    frames += 1
  }
  assert.equal(box.style.display, 'none', 'Esc 后要把框收起来')
  assert.equal(calls.length, painted, 'Esc 后不该再改选择')
  assert.equal(body.scrollTop, 0, 'Esc 后不该继续自动滚')
})
