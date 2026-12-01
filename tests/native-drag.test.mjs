/**
 * 原生拖出真文件到外部应用回归（纯函数真身 + 静态契约 + mock 桥仿真）
 *   node --test tests/native-drag.test.mjs
 *
 * 事实底座（2026-11-19，宿主 app.asar 源码实证）：
 *   · preload 暴露 window.dshDesktop.fileDrag = { prepare, cancel, start, release }；
 *   · prepare({kind:'bytes',bytes,name,mediaType,outputExtension}, requestId) → handle；
 *   · start(handle) 内部 webContents.startDrag → 拖出【磁盘真文件】给外部应用；
 *   · WorkBuddy 自带文件卡片拖出用的就是这条桥。
 *
 * 红线：桥缺失/失败一律降级到旧 PNG+路径通道；不写 composer、零自动发送、不 cancel 对话。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const client = fs.readFileSync(path.join(ROOT, 'client.js'), 'utf8')

function loadFn(marker, deps = {}) {
  const start = client.indexOf(marker)
  assert.ok(start >= 0, '找不到函数：' + marker)
  const end = client.indexOf('\n}', start)
  assert.ok(end > start, '函数边界异常：' + marker)
  const name = marker.match(/function (\w+)/)[1]
  const keys = Object.keys(deps)
  return new Function(...keys, `${client.slice(start, end + 2)}\nreturn ${name}`)(
    ...keys.map((k) => deps[k]))
}

const baseName = loadFn('function baseName(relPath) {', {})
const nativeDragBridge = loadFn('function nativeDragBridge() {', {})
const nativeDragExt = loadFn('function nativeDragExt(name) {', {})
const nativeDragMime = loadFn('function nativeDragMime(ext) {', {})

// ---------- N1-N3 纯函数 ----------
test('N1 nativeDragBridge：缺桥/低版本/方法不全 → null；完整 → 返回桥', () => {
  const saved = globalThis.window
  try {
    globalThis.window = {}
    assert.equal(nativeDragBridge(), null, '无 dshDesktop')
    globalThis.window = { dshDesktop: { protocolVersion: 2, fileDrag: {} } }
    assert.equal(nativeDragBridge(), null, '协议版本不对')
    globalThis.window = { dshDesktop: { protocolVersion: 1 } }
    assert.equal(nativeDragBridge(), null, '无 fileDrag')
    globalThis.window = { dshDesktop: { protocolVersion: 1, fileDrag: { prepare() {} } } }
    assert.equal(nativeDragBridge(), null, '方法不全')
    const full = { protocolVersion: 1, fileDrag: { prepare() {}, start() {}, release() {}, cancel() {} } }
    globalThis.window = { dshDesktop: full }
    assert.equal(nativeDragBridge(), full.fileDrag, '完整桥应原样返回')
  } finally {
    if (saved === undefined) delete globalThis.window
    else globalThis.window = saved
  }
})

test('N2 nativeDragExt / nativeDragMime：后缀与 MIME 映射', () => {
  assert.equal(nativeDragExt('交接文档.给WorkBuddy.MD'), 'md')
  assert.equal(nativeDragExt('noext'), '')
  assert.equal(nativeDragExt(''), '')
  assert.equal(nativeDragMime('png'), 'image/png')
  assert.equal(nativeDragMime('MD'), 'text/markdown')
  assert.equal(nativeDragMime('jpg'), 'image/jpeg')
  assert.equal(nativeDragMime('xyz'), 'application/octet-stream')
})

test('N3 mock 桥 prepare→start→release 顺序正确，start 幂等', async () => {
  // 用真身源码在受控作用域里跑 prepareNativeDrag，mock 掉 fetch 与桥。
  const start = client.indexOf('async function prepareNativeDrag(relPath, item) {')
  assert.ok(start >= 0)
  const end = client.indexOf('\n}', start)
  const calls = []
  const fakeBridge = {
    protocolVersion: 1,
    fileDrag: {
      prepare: async (source, requestId) => {
        calls.push('prepare:' + requestId.slice(0, 8))
        assert.equal(source.kind, 'bytes')
        assert.ok(source.bytes instanceof Uint8Array)
        assert.equal(source.name, 'a.md')
        return 'handle-1'
      },
      start: async (h) => { calls.push('start:' + h); return true },
      release: async (h) => { calls.push('release:' + h) },
      cancel: async () => { calls.push('cancel') },
    },
  }
  const fakeFetch = async () => ({
    ok: true,
    blob: async () => ({ size: 4, arrayBuffer: async () => new Uint8Array([1, 2, 3, 4]).buffer }),
  })
  const fn = new Function('nativeDragBridge', 'baseName', 'nativeDragExt', 'nativeDragMime', 'MEDIA_ROUTE', 'fetch', 'Date', 'Math',
    `${client.slice(start, end + 2)}\nreturn prepareNativeDrag`)(
    () => fakeBridge.fileDrag, baseName, nativeDragExt, nativeDragMime, '/api/dsh-gallery/media', fakeFetch, Date, Math)
  const prep = await fn('dir/a.md', { name: 'a.md' })
  assert.ok(prep !== null, '应准备成功')
  assert.equal(prep.relPath, 'dir/a.md')
  assert.match(calls[0], /^prepare:/)
  assert.equal(prep.start(), true)
  await Promise.resolve(); await Promise.resolve()
  assert.equal(prep.start(), false, 'start 幂等，第二次返回 false')
  prep.release()
  assert.ok(calls.includes('start:handle-1'))
  assert.ok(calls.includes('release:handle-1'))
})

test('N4 prepareNativeDrag：桥缺失 / fetch 失败 → null 降级', async () => {
  const start = client.indexOf('async function prepareNativeDrag(relPath, item) {')
  const end = client.indexOf('\n}', start)
  const body = client.slice(start, end + 2)
  const mk = (bridge, fetcher) => new Function('nativeDragBridge', 'baseName', 'nativeDragExt', 'nativeDragMime', 'MEDIA_ROUTE', 'fetch', 'Date', 'Math',
    `${body}\nreturn prepareNativeDrag`)(bridge, baseName, nativeDragExt, nativeDragMime, '/api/dsh-gallery/media', fetcher, Date, Math)
  // 无桥
  assert.equal(await mk(() => null, async () => {})('a.png', { name: 'a.png' }), null)
  // fetch 非 ok
  assert.equal(await mk(() => ({ prepare() {}, start() {}, release() {} }), async () => ({ ok: false }))('a.png', {}), null)
  // prepare 返回空 handle
  const bridge = { prepare: async () => '', start() {}, release() {} }
  assert.equal(await mk(() => bridge, async () => ({
    ok: true, blob: async () => ({ size: 2, arrayBuffer: async () => new Uint8Array([1, 2]).buffer }),
  }))('a.png', { name: 'a.png' }), null)
})

// ---------- N5 静态契约：effect 结构与红线 ----------
test('N5 静态契约：pointerdown 准备 / dragstart 起拖 / dragend+drop 清理齐备', () => {
  assert.match(client, /document\.addEventListener\('pointerdown', onPointerDown, true\)/)
  assert.match(client, /document\.addEventListener\('pointerup', abandonPrep, true\)/, '单击未拖要释放预准备')
  assert.match(client, /document\.addEventListener\('pointercancel', abandonPrep, true\)/)
  assert.match(client, /document\.addEventListener\('dragstart', onDragStart, true\)/)
  assert.match(client, /document\.addEventListener\('dragend', releaseNative, true\)/)
  assert.match(client, /window\.addEventListener\('drop', releaseNative, true\)/)
  assert.match(client, /nativeActive\.start\(\)/, 'dragstart 必须同步起原生拖')
  assert.match(client, /releasePrep\(nativeActive\)/, '结束必须清理')
  assert.match(client, /releasePrep\(nativePrep\)/, '单击未拖必须清理预准备')
  assert.match(client, /prepToken \+= 1/, '放弃预准备要让在途 prepare 回调失效')
  assert.match(client, /nativeDragBridge\(\)/, 'pointerdown 先探测桥')
  assert.match(client, /prepareNativeDrag\(relPath, entry\.item\)/, 'pointerdown 异步准备')
  assert.match(client, /nativePrep\.relPath === relPath/, '起拖前核对卡片，防串图')
})

test('N6 红线：新增拖拽代码不写 composer、不发送、不 cancel 对话', () => {
  const s = client.indexOf('// 拖卡片：① 原生桥可用时')
  const e = client.indexOf("'dsh-gallery: drag asset metadata')", s)
  assert.ok(s >= 0 && e > s, '找不到 drag effect')
  const chunk = client.slice(s, e)
  assert.doesNotMatch(chunk, /submit\(/, '不得自动发送')
  assert.doesNotMatch(chunk, /writeDraftToComposer/, '不得写 composer')
  assert.doesNotMatch(chunk, /ackFeedback|clearFeedback/, '不得动反馈')
  // 唯一的 cancel 是原生桥的 cancel(requestId)，仅取消"文件准备"，不是对话；且只在异常路径
  assert.doesNotMatch(chunk, /cancel\(/, '拖 effect 内不得调用任何 cancel')
})

test('N7 三类卡片统一可拖，但批量模式下关掉（让位给框选）', () => {
  // 2026-11-27：批量选择改成「按住左键拉框选中」，卡片若还是 draggable，
  // 一拖就被原生拖放接管，选框出不来。所以 draggable 必须跟 batchMode 走。
  assert.match(client, /draggable: !batchMode,/,
    'wrapCard 应给三类卡片统一加 draggable，且批量模式下关闭')
  assert.doesNotMatch(client, /draggable: true,[\s\S]{0,60}'data-gallery-card-wrap'/,
    '不得写死 draggable: true —— 批量模式下会把框选手势抢走')
})
