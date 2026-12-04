/**
 * 2026-11-15 · 双击卡片「文字不重复但缩略图一直加」回归守卫。
 *
 * 老板实测：同一张图连着双击 4 次，输入框里堆了 4 张一模一样的缩略图，
 * 文字却只有一份。根因是文字写入有幂等（already-present 时不插文字），
 * 附图却只看 result.ok，每次都再合成一次粘贴事件。
 *
 * 本测试同时守住连带缺陷：幂等探针若固定取前 24 字，同一组图
 * （原图 / 主遮罩 / 蓝填充预览）文件名共享长前缀，会被当成同一份草稿。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// 2026-12-03 换机：原先硬编码旧机源码目录 G:/DSH产出/2026-11-10-v0142-label-feedback，
// 换机后必然 ENOENT。改为按本文件位置推算仓库根，任何机器、任何盘符都能跑。
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const client = fs.readFileSync(path.join(ROOT, 'client.js'), 'utf8')

/** 与 writeDraftToComposer 内实现一致的探针算法（改实现时这里要同步） */
function probeOf(text) {
  const trimmed = text.trim()
  const firstSegment = trimmed.split(/[｜|]/)[0].trim()
  return (firstSegment.startsWith('产出台·') && firstSegment.length >= 8)
    ? firstSegment.slice(0, 120)
    : trimmed.slice(0, Math.min(24, trimmed.length))
}

/** 老板截图里那一组真实文件名 */
const nameOf = (suffix) => `orig_base_遮罩_x76-y23-w20-h31-多边形${suffix}`
const draftOf = (suffix) => `产出台·${nameOf(suffix)} ｜ 路径=G:\\DSH产出\\2026-11-15-资产台验证\\${nameOf(suffix)} ｜ 工作流请用主遮罩，预览仅供目视`

test('① 附图必须跟着文字幂等走：草稿已存在时不再塞缩略图', () => {
  assert.match(client, /const alreadyPresent = result\.ok && result\.detail === 'already-present'/,
    '要能识别「文字这次并没有真的插进去」')
  assert.match(client, /if \(result\.ok && !alreadyPresent\) void attachAssetImageToComposer\(info\)/,
    '只有文字确实新写入才附图')
  assert.doesNotMatch(client, /if \(result\.ok\) void attachAssetImageToComposer\(info\)/,
    '旧的「只看 ok 就附图」绝不能回来')
  assert.match(client, /detail: 'already-present'/, '文字幂等分支仍要带这个标记')
})

test('② 连点保护：模块级登记本、处理完摘掉、有超时兜底', () => {
  assert.match(client, /^const doubleClickInFlight = new Map\(\)/m, '登记本必须模块级（0 缩进）')
  assert.match(client, /if \(busyAt !== undefined && now - busyAt < 5000\) return/, '5 秒内重复连点直接忽略')
  assert.match(client, /if \(key !== ''\) doubleClickInFlight\.set\(key, now\)/, '处理前登记')
  assert.match(client, /\.finally\(\(\) => \{/, '成功失败都要收尾')
  assert.match(client, /if \(key !== ''\) doubleClickInFlight\.delete\(key\)/, '收尾要摘掉标记')
})

test('③ 幂等探针：同一张图重复双击会命中，同一组不同图不会误判', () => {
  const preview = draftOf('_蓝填充预览.png')
  const mask = draftOf('.png')
  const source = draftOf('_原图.png')

  // 同一张图：探针必然相同，重复双击会命中 already-present
  assert.equal(probeOf(preview), probeOf(preview))
  assert.ok(preview.includes(probeOf(preview)))

  // 同一组三张图：文件名共享长前缀，但探针必须各不相同
  const probes = [preview, mask, source].map(probeOf)
  assert.equal(new Set(probes).size, 3, '三张图的草稿不能被当成同一份')
  for (const p of probes) assert.ok(p.length > 24, '探针必须比旧版 24 字更长才够唯一')

  // 旧版固定前 24 字确实会碰撞 —— 这条证明改动有必要
  const old24 = (t) => t.trim().slice(0, Math.min(24, t.trim().length))
  assert.equal(old24(preview), old24(mask), '旧算法把预览图和主遮罩判成同一份')

  // 用户在草稿后面自己加了字，幂等仍要认得出来
  assert.ok((preview + ' 请按主遮罩重绘').includes(probeOf(preview)))
})

test('③b 收窄：其它草稿（反馈篮长文）仍用原来的 24 字探针', () => {
  const basketDraft = '以下是本轮反馈：请按标注重绘 1 处，锁死构图不变 ｜ 详见 Annotation 1'.repeat(4)
  assert.equal(probeOf(basketDraft), basketDraft.trim().slice(0, 24))
  assert.equal(probeOf(basketDraft).length, 24)
})

test('④ 提示文案与红线：中英文都要有，附图绝不发送、绝不落盘', () => {
  assert.match(client, /feedbackDraftAlreadyThere: '这张图已经在输入框里了，没有重复添加。'/)
  assert.match(client, /feedbackDraftAlreadyThere: 'This image is already in the composer/)
  const body = client.slice(
    client.indexOf('async function attachAssetImageToComposer'),
    client.indexOf('const writeAssetToComposer'),
  )
  assert.doesNotMatch(body, /submit\(|\.send\(|callHost\('pasteImage'/, '附图不许发送、不许落盘新资产')
  assert.doesNotMatch(body, /setData\('text\/plain'/, '不许再插一遍文字')
  assert.match(body, /dt\.items\.add\(file\)/, '只放一个文件')
})

test('⑤ 行尾口径：前端保持 CRLF，无裸 LF、无双 CR', () => {
  const raw = fs.readFileSync(path.join(ROOT, 'client.js'), 'latin1')
  assert.ok((raw.match(/\r\n/g) || []).length > 10000)
  assert.equal((raw.match(/(?<!\r)\n/g) || []).length, 0, '裸 LF 必须为 0')
  assert.equal((raw.match(/\r\r\n/g) || []).length, 0, '双 CR 必须为 0')
})

/** 把 client.js 里那段双击处理原样拎出来真跑，注入假的写入/附图/提示。 */
function loadWriteAssetToComposer(stubs) {
  const begin = client.indexOf('        const writeAssetToComposer = (target, abs) => {')
  const finish = client.indexOf('        const handleCardDoubleClick = (target, event) => {')
  assert.ok(begin > 0 && finish > begin, '要能从源码切出双击处理段')
  const block = client.slice(begin, finish)
  const arrow = block.slice(block.indexOf('= (target, abs) => {') + 2).trim()
  assert.ok(arrow.startsWith('(target, abs) => {') && arrow.endsWith('}'), '切出来必须是完整箭头函数')
  const names = [
    'writeDraftToComposer', 'attachAssetImageToComposer', 'showToast', 't',
    'copyText', 'dragNameOf', 'dragMaskByOverlay', 'dragMaskBySource',
    'doubleClickInFlight', 'sessionId',
  ]
  const factory = new Function(...names, 'return (' + arrow + ')')
  return factory(...names.map((n) => stubs[n]))
}

function makeStubs(writeResults) {
  let writeCalls = 0
  const calls = { attach: 0, toast: 0, clipboard: 0 }
  const stubs = {
    writeDraftToComposer: () => Promise.resolve(writeResults[Math.min(writeCalls++, writeResults.length - 1)]),
    attachAssetImageToComposer: () => { calls.attach++; return Promise.resolve({ ok: true }) },
    showToast: () => { calls.toast++ },
    t: (k) => k,
    copyText: () => { calls.clipboard++; return Promise.resolve(true) },
    dragNameOf: () => '产出台·测试图.png ｜ 路径=G:\\DSH产出\\测试图.png',
    dragMaskByOverlay: new Map(),
    dragMaskBySource: new Map(),
    doubleClickInFlight: new Map(),
    sessionId: 'test-session',
  }
  return { stubs, calls, getWriteCalls: () => writeCalls }
}

const TICK = () => new Promise((r) => setTimeout(r, 12))
const TARGET = { relPath: '2026-11-15-资产台验证/同一张图.png', name: '同一张图.png' }

test('⑥ 真跑：同一张图连双击 4 次，缩略图只加 1 次', async () => {
  // 第一次真的插入了文字；后三次文字幂等命中 already-present（本次没插文字）
  const { stubs, calls, getWriteCalls } = makeStubs([
    { ok: true, detail: 'beforeinput' },
    { ok: true, detail: 'already-present' },
  ])
  const fn = loadWriteAssetToComposer(stubs)
  for (let i = 0; i < 4; i++) { fn(TARGET, 'G:\\DSH产出\\同一张图.png'); await TICK() }
  assert.equal(getWriteCalls(), 4, '四次双击都走到了文字写入')
  assert.equal(calls.attach, 1, '只有第一次附图；后三次不该再塞缩略图')
  assert.equal(calls.toast, 4, '每次都给一句看得懂的提示')
  assert.equal(calls.clipboard, 0, '文字写成功时不该退回剪贴板')
  assert.equal(stubs.doubleClickInFlight.size, 0, '处理完登记本必须清空')
})

test('⑦ 真跑：连点保护挡住「上一次还没走完又来一次」', async () => {
  const { stubs, calls, getWriteCalls } = makeStubs([{ ok: true, detail: 'beforeinput' }])
  const fn = loadWriteAssetToComposer(stubs)
  // 不等异步收尾，一口气连点 4 次：只有第一次能进，其余被登记本挡住
  for (let i = 0; i < 4; i++) fn(TARGET, 'G:\\DSH产出\\同一张图.png')
  await TICK()
  assert.equal(getWriteCalls(), 1, '连点期间只处理一次')
  assert.equal(calls.attach, 1, '缩略图也只加一次')
  assert.equal(stubs.doubleClickInFlight.size, 0, '收尾后登记本清空，之后仍能再双击')
  fn(TARGET, 'G:\\DSH产出\\同一张图.png')
  await TICK()
  assert.equal(getWriteCalls(), 2, '收尾后重新双击应当放行')
})
