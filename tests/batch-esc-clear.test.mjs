import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const here = path.dirname(fileURLToPath(import.meta.url))
const client = readFileSync(path.join(here, '..', 'client.js'), 'utf8')

/**
 * 把「Esc 退出批量」那个 effect 里的 onKey 原码扒出来，注入假环境真跑。
 * 不手抄逻辑，改的是真代码。
 */
function loadEscHandler() {
  const anchor = client.indexOf('if (!selectMode) return undefined')
  assert.notEqual(anchor, -1, '找不到 Esc 退出批量的 effect，功能被删了？')
  const kStart = client.indexOf('const onKey = (event) => {', anchor)
  assert.notEqual(kStart, -1, 'effect 里找不到 onKey')
  const bodyStart = client.indexOf('{', kStart) + 1
  const bodyEnd = client.indexOf('\r\n        }\r\n', bodyStart)
  assert.notEqual(bodyEnd, -1, 'onKey 结构变了，请更新测试的结束锚点')
  const body = client.slice(bodyStart, bodyEnd)
  // eslint-disable-next-line no-new-func
  return new Function(
    'event', 'document', 'isTypingTarget', 'setSelected', 'setBatchMode',
    body,
  )
}

/** 记录一次 Esc 的实际后果。 */
function pressEsc(opts = {}) {
  const calls = { selected: 0, batch: [], prevented: 0 }
  const run = loadEscHandler()
  run(
    {
      key: opts.key ?? 'Escape',
      ctrlKey: opts.ctrlKey ?? false,
      metaKey: opts.metaKey ?? false,
      altKey: opts.altKey ?? false,
      target: opts.target ?? { tagName: 'DIV' },
      preventDefault: () => { calls.prevented += 1 },
    },
    { querySelector: () => (opts.layerOpen ? {} : null) },
    (target) => (opts.typing ? true : false),
    (next) => { calls.selected += 1; assert.ok(next instanceof Set && next.size === 0, '必须清成空集合') },
    (v) => { calls.batch.push(v) },
  )
  return calls
}

test('E1 Esc 退出批量并清空已选（和「清空」按钮同一语义）', () => {
  const calls = pressEsc()
  assert.equal(calls.selected, 1, '应清一次选择')
  assert.deepEqual(calls.batch, [false], '应退出批量模式')
  assert.equal(calls.prevented, 1, '应吞掉默认行为')
})

test('E2 非 Esc / 带修饰键 一律不动', () => {
  for (const c of [
    { key: 'Enter' },
    { key: 'a' },
    { key: 'Escape', ctrlKey: true },
    { key: 'Escape', metaKey: true },
    { key: 'Escape', altKey: true },
  ]) {
    const calls = pressEsc(c)
    assert.equal(calls.selected, 0, `不该清选择：${JSON.stringify(c)}`)
    assert.equal(calls.batch.length, 0, `不该退出批量：${JSON.stringify(c)}`)
  }
})

test('E3 输入框里按 Esc 让位：那是取消输入，不是退出批量', () => {
  const calls = pressEsc({ typing: true })
  assert.equal(calls.selected, 0)
  assert.equal(calls.batch.length, 0)
})

test('E4 大图 / 弹窗 / 右键菜单开着时让位，不能顺带清掉选择', () => {
  const calls = pressEsc({ layerOpen: true })
  assert.equal(calls.selected, 0, '弹层开着时 Esc 归弹层')
  assert.equal(calls.batch.length, 0)
})

test('E5 源码硬约束：条件用 selectMode、优先级判断含三类弹层、清空按钮有 Esc 提示', () => {
  assert.match(
    client,
    /if \(!selectMode\) return undefined/,
    '没有选择也没进批量时不该挂监听',
  )
  assert.match(
    client,
    /\}, \[selectMode\]\)/,
    '依赖必须是 selectMode（退出批量但选择还在时也要能清）',
  )
  assert.match(
    client,
    /document\.querySelector\('\[role="dialog"\],\[role="alertdialog"\],\.dg-ctxMenu'\)/,
    '必须给大图 / 弹窗 / 右键菜单让位',
  )
  assert.match(
    client,
    /data-gallery-batch-clearsel': true,\r?\n\s+title: t\('batchEscHint'\)/,
    '「清空选择」按钮要提示可以按 Esc',
  )
  for (const key of ['batchEscHint']) {
    assert.ok(
      (client.match(new RegExp(`${key}:`, 'g')) ?? []).length >= 2,
      `${key} 中英文案都要有`,
    )
  }
})

test('E6 框选闭包要认「已退出批量」：不再画框、不再自动滚', () => {
  assert.equal(
    (client.match(/if \(!batchModeRef\.current\)/g) ?? []).length, 2,
    'paint 与 step 都要先看 batchModeRef，否则 Esc 后选框还在画、还在滚',
  )
  assert.match(client, /const batchModeRef = React\.useRef\(false\)/, 'batchModeRef 要存在')
  assert.match(client, /batchModeRef\.current = batchMode/, '每帧回写最新 batchMode')
})
