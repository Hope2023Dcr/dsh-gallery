/**
 * v0.16.4 · 双向资产台（A + B 档）行为测试。
 *
 * 这一版加的是「Agent 能主动拉」的能力，最容易出问题的不是 UI，
 * 而是**生命周期**：什么时候该记、什么时候该清、Agent 拉走算不算处理完。
 * 所以这里重点测状态机，而不是渲染。
 *
 * 覆盖（对应设计规范第九节）：
 *   1. list 的筛选维度按 AND 组合生效（label / category / action / ext / q）
 *   2. listCache 的键必须带全部筛选维度（否则不同条件互相串味）
 *   3. 待处理反馈落盘 → 重读仍在（等价于重启后仍在）
 *   4. getPendingFeedback 纯读（连续两次结果一致、不改文件）
 *   5. 人处理完（ack / clear）后从待处理移除
 *   6. Agent 拉取**不**移除反馈
 *   7. 零自动发送红线：seam 里没有发送方法，client 不向会话注入
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { promises as fsp } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { applyAssetFilter, registerOpsRoute } from '../host/http.js'
import { HTTP_SRC } from './_http-src.mjs'
import {
  readFeedback, setFeedback, setFeedbackBatch, ackFeedback, clearFeedback, feedbackFilePath,
} from '../host/feedback.js'

const ROOT = new URL('..', import.meta.url)
const readSrc = (rel) => fsp.readFile(new URL(rel, ROOT), 'utf8')

/** 造一个临时目录当 settings 所在目录（marks / feedback 都落在这里）。 */
async function tempSettings() {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'dsh-gallery-0164-'))
  return {
    dir,
    settingsFile: path.join(dir, 'dsh-gallery-settings.json'),
    marksFile: path.join(dir, 'dsh-gallery-marks.json'),
    async cleanup() { await fsp.rm(dir, { recursive: true, force: true }) },
  }
}

/** 写一份 marks 文件（applyAssetFilter 从这里读 action）。 */
async function writeMarks(file, marks) {
  await fsp.writeFile(file, JSON.stringify({ schema: 1, marks }, null, 2), 'utf8')
}

/** 造一个最小画廊返回体。 */
function makeValue(files) {
  return {
    ok: true,
    total: files.length,
    items: files,
    groups: [{ sessionId: 's1', title: '会话一', files }],
  }
}

const baseOpts = {
  filterLabel: '', filterCategory: '', filterAction: '', filterExt: '',
  filterQuery: '', filterLimit: 100,
}

test('list 筛选：label/category 取生效分类（手动标签已覆写进 category）', async () => {
  const t = await tempSettings()
  try {
    await writeMarks(t.marksFile, {})
    const files = [
      { relPath: 'a/1.png', name: '1.png', category: 'final', extension: '.png' },
      { relPath: 'a/2.png', name: '2.png', category: 'intermediate', extension: '.png' },
      { relPath: 'a/3.jpg', name: '3.jpg', category: 'input', extension: '.jpg' },
    ]
    const res = await applyAssetFilter(makeValue(files), { ...baseOpts, filterLabel: 'final', settingsFile: t.settingsFile })
    assert.equal(res.items.length, 1, 'label=final 只应留下 1 条')
    assert.equal(res.items[0].relPath, 'a/1.png')
    assert.equal(res.groups.length, 1)
    assert.equal(res.groups[0].files.length, 1, 'groups 也要跟着过滤')
    assert.equal(res.total, 1)
  } finally { await t.cleanup() }
})

test('list 筛选：action 仍生效；已确认这个假筛法彻底移除', async () => {
  const t = await tempSettings()
  try {
    // 老 marks 数据里可能还留着 confirmed 字段 —— 它不该再有任何作用
    await writeMarks(t.marksFile, {
      'a/1.png': { action: 'finalize', confirmed: true },
      'a/2.png': { action: 'reject', confirmed: false },
    })
    const files = [
      { relPath: 'a/1.png', name: '1.png', category: 'final', extension: '.png' },
      { relPath: 'a/2.png', name: '2.png', category: 'final', extension: '.png' },
      { relPath: 'a/3.png', name: '3.png', category: 'final', extension: '.png' },
    ]
    const onlyAction = await applyAssetFilter(makeValue(files), { ...baseOpts, filterAction: 'finalize', settingsFile: t.settingsFile })
    assert.deepEqual(onlyAction.items.map((f) => f.relPath), ['a/1.png'])

    const all = await applyAssetFilter(makeValue(files), { ...baseOpts, settingsFile: t.settingsFile })
    assert.equal(all.items.length, 3, '旧数据里的 confirmed 不该影响任何过滤')
    assert.equal(Object.hasOwn(all.items[0], 'confirmed'), false, '返回项里不该再带 confirmed')
    assert.equal(all.items[0].markAction, 'finalize', '判定动作照常带出')
  } finally { await t.cleanup() }
})

test('list 筛选：ext / q 大小写不敏感，limit 生效', async () => {
  const t = await tempSettings()
  try {
    await writeMarks(t.marksFile, {})
    const files = [
      { relPath: 'shop/门头.png', name: '门头.png', category: 'final', extension: '.PNG' },
      { relPath: 'shop/内部.jpg', name: '内部.jpg', category: 'final', extension: '.jpg' },
      { relPath: 'other/门头2.png', name: '门头2.png', category: 'final', extension: '.png' },
    ]
    const byExt = await applyAssetFilter(makeValue(files), { ...baseOpts, filterExt: '.png', settingsFile: t.settingsFile })
    assert.equal(byExt.items.length, 2, 'ext 要大小写不敏感')

    const byQuery = await applyAssetFilter(makeValue(files), { ...baseOpts, filterQuery: '门头', settingsFile: t.settingsFile })
    assert.equal(byQuery.items.length, 2, 'q 走路径/文件名模糊匹配')

    const limited = await applyAssetFilter(makeValue(files), { ...baseOpts, filterLimit: 1, settingsFile: t.settingsFile })
    assert.equal(limited.items.length, 1, 'limit 作用于 items')
    assert.equal(limited.total, 3, 'total 仍是过滤后的全量数')
  } finally { await t.cleanup() }
})

test('listCache 不串味：缓存键必须带全部筛选维度', async () => {
  const src = HTTP_SRC
  const start = src.indexOf('const cacheKey = JSON.stringify([')
  assert.ok(start > 0, '找不到 list 的 cacheKey 构造')
  const end = src.indexOf('])', start)
  assert.ok(end > start, 'cacheKey 未闭合')
  const keyBody = src.slice(start, end)
  for (const dim of ['filterLabel', 'filterCategory', 'filterAction', 'filterExt', 'filterQuery', 'filterLimit']) {
    assert.ok(keyBody.includes(dim), `cacheKey 漏了筛选维度 ${dim} —— 不同条件会共用同一份缓存`)
  }
  // hasFilter 决定走不走过滤；漏了它就会出现「先不带筛选缓存了一份全量，随后带筛选直接命中」
  assert.match(src, /if \(!hasFilter\) \{/, '缺 hasFilter 分支：无筛选时才可直存缓存')
})

test('待处理反馈：落盘后重读仍在（等价重启不丢）', async () => {
  const t = await tempSettings()
  try {
    assert.deepEqual((await readFeedback(t.settingsFile)).feedback, {}, '没有文件时返回空对象，不抛错')

    await setFeedback(t.settingsFile, 'a/1.png', { action: 'finalize', category: 'final', reason: '这版可以' })
    // 直接读文件：证明真的落到了磁盘，而不是内存
    const raw = JSON.parse(await fsp.readFile(feedbackFilePath(t.settingsFile), 'utf8'))
    assert.equal(raw.schema, 1)
    assert.equal(raw.feedback['a/1.png'].action, 'finalize')
    assert.ok(raw.feedback['a/1.png'].markedAt > 0, 'markedAt 应自动补上')

    // 「重启」= 丢掉任何内存态，重新从文件读
    const again = await readFeedback(t.settingsFile)
    assert.equal(Object.keys(again.feedback).length, 1)
    assert.equal(again.feedback['a/1.png'].reason, '这版可以')
  } finally { await t.cleanup() }
})

test('待处理反馈：同一路径再次判定覆盖，不攒出多条矛盾记录', async () => {
  const t = await tempSettings()
  try {
    await setFeedback(t.settingsFile, 'a/1.png', { action: 'approve' })
    await setFeedback(t.settingsFile, 'a/1.png', { action: 'reject', reason: '不行' })
    const fb = (await readFeedback(t.settingsFile)).feedback
    assert.equal(Object.keys(fb).length, 1, '同一资产只保留一条有效意见')
    assert.equal(fb['a/1.png'].action, 'reject')
  } finally { await t.cleanup() }
})

test('待处理反馈：批量写 / 批量摘除一次落盘', async () => {
  const t = await tempSettings()
  try {
    await setFeedbackBatch(t.settingsFile, [
      { path: 'a/1.png', item: { action: 'approve' } },
      { path: 'a/2.png', item: { action: 'finalize' } },
      { path: '', item: { action: 'approve' } },
    ])
    let fb = (await readFeedback(t.settingsFile)).feedback
    assert.deepEqual(Object.keys(fb).sort(), ['a/1.png', 'a/2.png'], '空 path 被忽略')

    await setFeedbackBatch(t.settingsFile, [{ path: 'a/1.png', item: null }])
    fb = (await readFeedback(t.settingsFile)).feedback
    assert.deepEqual(Object.keys(fb), ['a/2.png'], 'item=null 表示摘掉该条')
  } finally { await t.cleanup() }
})

test('getPendingFeedback 纯读：连续两次结果一致，文件不变', async () => {
  const t = await tempSettings()
  try {
    // 用「最近时间」而不是 1000/2000：反馈有 7 天 TTL，
    // 1970 年的时间戳会被当成过期项过滤掉（本测试只验纯读，不验过期）。
    const NOW = Date.now()
    await setFeedbackBatch(t.settingsFile, [
      { path: 'a/1.png', item: { action: 'approve', markedAt: NOW - 2000 } },
      { path: 'a/2.png', item: { action: 'reject', markedAt: NOW - 1000 } },
    ])
    const file = feedbackFilePath(t.settingsFile)
    const before = await fsp.readFile(file, 'utf8')

    // Host 的 getPendingFeedback 只调 readFeedback（纯读），这里直接连读两次验证
    const first = await readFeedback(t.settingsFile)
    const second = await readFeedback(t.settingsFile)
    assert.deepEqual(first, second, '连续两次读必须完全一致')
    assert.deepEqual(Object.keys(first.feedback).sort(), ['a/1.png', 'a/2.png'], 'Agent 拉取不移除任何条目')

    const after = await fsp.readFile(file, 'utf8')
    assert.equal(after, before, '读操作不得改动落盘文件')

    // 静态兜底：op 里 getPendingFeedback 分支不能出现写调用
    const src = HTTP_SRC
    const s = src.indexOf("if (op === 'getPendingFeedback')")
    const e = src.indexOf("if (op === 'ackFeedback')", s)
    assert.ok(s > 0 && e > s, '找不到 getPendingFeedback 分支')
    const branch = src.slice(s, e)
    // 先剥注释再断言：注释里写着「走 ackFeedback」不等于真的调了它
    const code = branch
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/^\s*\/\/.*$/gm, '')
    assert.doesNotMatch(code, /setFeedback|ackFeedback|clearFeedback|writeFile|fsp\.rename/, 'getPendingFeedback 必须是纯读')
  } finally { await t.cleanup() }
})

test('人处理完：ack 摘掉指定条目，clear 清空全部', async () => {
  const t = await tempSettings()
  try {
    await setFeedbackBatch(t.settingsFile, [
      { path: 'a/1.png', item: { action: 'approve' } },
      { path: 'a/2.png', item: { action: 'reject' } },
    ])
    await ackFeedback(t.settingsFile, ['a/1.png'])
    let fb = (await readFeedback(t.settingsFile)).feedback
    assert.deepEqual(Object.keys(fb), ['a/2.png'], 'ack 只摘指定的那条')

    await clearFeedback(t.settingsFile)
    fb = (await readFeedback(t.settingsFile)).feedback
    assert.deepEqual(fb, {}, 'clear 清空全部')
  } finally { await t.cleanup() }
})

test('反馈文件与 marks / labels 分离：不存在同一个文件里', async () => {
  const src = await readSrc('host/feedback.js')
  assert.match(src, /dsh-gallery-feedback\.json/)
  assert.doesNotMatch(src, /dsh-gallery-(marks|labels)\.json/, '反馈不能写进 marks / labels 文件')
  // 生命周期不同的两份数据放一起，就会重演「删反馈把定好的标签也撤了」
  assert.match(src, /一次性消息/)
  assert.match(src, /持久状态/)
})

test('前端：A/B 档接线都在，且 ack 只由人的动作触发', async () => {
  const src = await readSrc('client.js')

  // A 档两个 seam 方法
  assert.match(src, /async listAssets\(filter\)/, '缺 seam.listAssets')
  assert.match(src, /async getPendingFeedback\(\)/, '缺 seam.getPendingFeedback')

  // 落盘：判定动作里必须调 recordPendingFeedback
  assert.match(src, /const recordPendingFeedback = React\.useCallback/)
  const recAt = src.indexOf('const recordPendingFeedback = React.useCallback')
  const recBody = src.slice(recAt, src.indexOf('const ackPending', recAt))
  assert.match(recBody, /callHost\('setFeedbackBatch'/, 'recordPendingFeedback 必须走 setFeedbackBatch')

  // 判定落盘点：改标签 / 编辑标记 / 框选批注
  // v0.16.5：批注改成「整组写」，落盘动作收口到 writePendingAnnotations，
  //           所以这里接受 recordPendingFeedback 或 writePendingAnnotations 两种写法，
  //           但 writePendingAnnotations 本身必须真的调用落盘（下面单独断言）。
  for (const anchor of ['applyLabelChange', 'updateMark', 'addAnnotation']) {
    const s = src.indexOf(`const ${anchor} = React.useCallback`)
    assert.ok(s > 0, `找不到 ${anchor}`)
    const body = src.slice(s, src.indexOf('}, [', s) + 200)
    assert.match(body, /recordPendingFeedback|writePendingAnnotations/, `${anchor} 判定后必须落盘到待处理`)
  }
  const wpaAt = src.indexOf('const writePendingAnnotations = React.useCallback')
  assert.ok(wpaAt > 0, '找不到 writePendingAnnotations')
  const wpaBody = src.slice(wpaAt, src.indexOf('}, [toStoredAnnot])', wpaAt))
  assert.match(wpaBody, /recordPendingFeedbackRef\.current/, 'writePendingAnnotations 必须拿到落盘函数')
  assert.match(wpaBody, /void fire\(/, 'writePendingAnnotations 必须真的调用落盘')

  // ack 只能出现在 ackPending 与 clearMarks 里（人处理完）
  const ackCalls = [...src.matchAll(/callHost\('ackFeedback'/g)].length
  assert.equal(ackCalls, 2, `ackFeedback 只允许 2 处调用（ackPending / clearMarks），实际 ${ackCalls}`)
})

test('零自动发送红线：seam 无发送方法，client 不向会话注入', async () => {
  const src = await readSrc('client.js')
  const seamAt = src.indexOf('const seam = {')
  assert.ok(seamAt > 0, '找不到 seam 定义')
  const seamBody = src.slice(seamAt, src.indexOf('window.dshGallerySeam = seam', seamAt))
  // seam 里不许出现发送 / 提交 / 注入
  assert.doesNotMatch(seamBody, /\bsubmit\s*\(|sendMessage|injectDraft|autoSend/, 'seam 里出现了发送类方法')

  // writeDraftToComposer 只写草稿，绝不 submit
  const wAt = src.indexOf('async function writeDraftToComposer')
  const wBody = src.slice(wAt, src.indexOf('return { ok:', wAt))
  assert.doesNotMatch(wBody, /\.submit\s*\(/, 'writeDraftToComposer 不许调用 submit')

  // 新增的两个 seam 方法都必须是只读（只用 callHost 的 list / getPendingFeedback）
  assert.match(seamBody, /callHost\('list', f\)/, 'listAssets 应走 list op')
  assert.match(seamBody, /callHost\('getPendingFeedback', \{\}\)/, 'getPendingFeedback 应走同名 op')
})

test('待处理数字角标已下线：按钮与标题不带条数，反馈篮能力保留', async () => {
  const src = await readSrc('client.js')
  assert.match(src, /const pendingBadge = null/, '角标必须恒为 null（不再渲染）')
  assert.doesNotMatch(src, /'data-gallery-pending-count'/, '角标计数属性应已移除')
  assert.doesNotMatch(src, /format\(t\('feedbackBasketToggleN'\)/, '反馈篮按钮不再显示条数')
  assert.doesNotMatch(src, /format\(t\('feedbackBasketTitleN'\)/, '反馈篮面板标题不再显示条数')
  assert.match(src, /'data-gallery-open-basket': true/, '反馈篮按钮必须还在')
  assert.match(src, /data-gallery-feedback-generate/, '生成决策草稿按钮必须还在')
  assert.match(src, /data-gallery-feedback-clear/, '清空按钮必须还在')
  assert.match(src, /ackPending/, '人处理完仍要清待处理（一次性消息语义不动）')
})

/**
 * 行尾守卫（v0.16.4 踩过的坑）。
 *
 * 老的校验只数「`\r\n` 数量 == `\n` 数量」—— 但 `\r\r\n` 里也含一个 `\r\n`，
 * 所以 2009 行全是双 CR 时它照样报「通过」。双 CR 会让 diff 全红、
 * 也可能让某些工具把 `\r` 当正文。这里直接查 `\r\r\n` 必须为 0。
 */
test('行尾守卫：关键文件不许出现双 CR（\\r\\r\\n）', async () => {
  const targets = [
    'client.js', 'index.js', 'host/http.js', 'host/feedback.js', 'host/scan.js',
    'host/session-index.js', 'host/feedback-text.js', 'README.md', 'CHANGELOG.md',
  ]
  const bad = []
  for (const rel of targets) {
    const raw = await readSrc(rel)
    const dbl = raw.split('\r\r\n').length - 1
    if (dbl > 0) bad.push(`${rel}: ${dbl} 处 \\r\\r\\n`)
  }
  assert.deepEqual(bad, [], `发现双 CR 行尾：\n${bad.join('\n')}`)
})


test('查看器快照必须透传 category：批注落盘的分类来源', async () => {
  const src = await readSrc('client.js')
  // openViewer 用白名单裁剪卡片字段；白名单里没有的字段，Viewer 里永远是 undefined。
  // v0.16.4 踩过：快照只留 relPath/name/extension/width/height，批注落盘的
  // category 一路兜底成 unknown（登记里明明是 input）。
  const start = src.indexOf('const snapshot = list.map(')
  assert.ok(start > 0, '缺 openViewer 的 list 快照')
  const body = src.slice(start, src.indexOf('}))', start))
  assert.match(body, /category: it\.category/, '快照必须透传 category，否则批注落盘全变 unknown')
  assert.match(body, /categoryManual: it\.categoryManual/, '快照必须透传 categoryManual')

  // 落盘端不许硬编码分类，必须取卡片上的真实值
  const aStart = src.indexOf('const addAnnotation = React.useCallback')
  assert.ok(aStart > 0, '缺 addAnnotation')
  const aBody = src.slice(aStart, src.indexOf('}, [recordPendingFeedback, sessionIdOfPath])', aStart))
  assert.match(aBody, /category: item\.category \?\? 'unknown'/, '批注落盘必须取卡片分类')
})

/**
 * v0.16.5 · 同一张图多条批注不能互相覆盖。
 *
 * 根因：feedback.json 的键是 relPath，一条记录只能放一处 region。
 * 前端原来每框一处就写一条记录，后写的覆盖先写的 ——
 * 一张图框三处，Agent 只拿到最后一条。
 *
 * 现在落盘按「整组 annotations」存，读取时展开成多条 item。
 */
function makeOpCaller(config) {
  let handler = null
  registerOpsRoute({
    effect: (fn) => fn(),
    connection: {
      fetch: {
        register: (s) => {
          if (s.path === '/api/dsh-gallery') handler = s.fetch
          return () => {}
        },
      },
    },
    logger: { info() {}, warn() {}, error() {} },
  }, config)
  assert.ok(handler, 'op 路由没注册上')
  return async (op, body) => {
    const res = await handler(new Request('http://127.0.0.1/api/dsh-gallery', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ op, ...(body ?? {}) }),
    }))
    return { status: res.status, payload: JSON.parse(await res.text()) }
  }
}

test('v0.16.5 同图多条批注：落盘整组存，读取展开成多条', async () => {
  const t = await tempSettings()
  try {
    const call = makeOpCaller({ roots: [t.dir], settingsFile: t.settingsFile })
    // 同上：markedAt 必须是近期时间，否则会被 7 天 TTL 当过期项过滤。
    const NOW = Date.now()
    const annots = [
      { id: 'a1', note: '吊灯换藤编', region: { x: 0.1, y: 0.2, w: 0.3, h: 0.2 }, markedAt: NOW - 1200 },
      { id: 'a2', note: '绿植减三分之一', region: { x: 0.5, y: 0.4, w: 0.2, h: 0.2 }, markedAt: NOW - 1100 },
      { id: 'a3', note: '地面换水磨石', region: { x: 0.2, y: 0.7, w: 0.4, h: 0.2 }, markedAt: NOW - 1000 },
    ]
    await setFeedbackBatch(t.settingsFile, [
      {
        path: 'proj/x.png',
        item: {
          action: 'annotate', region: annots[2].region, annotations: annots,
          category: 'final', sessionId: 's1', markedAt: NOW - 1200,
        },
      },
      {
        path: 'proj/y.png',
        item: { action: 'reject-delivery', reason: '过曝', category: 'final', sessionId: 's1', markedAt: NOW - 1000 },
      },
    ])

    const r = await call('getPendingFeedback')
    assert.equal(r.status, 200)
    assert.equal(r.payload.count, 4, '3 条批注 + 1 条判定 = 4 条，不是 2 条')

    const x = r.payload.items.filter((i) => i.relPath === 'proj/x.png')
    assert.equal(x.length, 3, '同一张图的 3 处批注必须都在')
    assert.deepEqual(x.map((i) => i.reason), ['吊灯换藤编', '绿植减三分之一', '地面换水磨石'])
    assert.ok(x.every((i) => i.action === 'annotate'), '批注的 action 应是 annotate')
    assert.ok(x.every((i) => i.region && Number.isFinite(i.region.w)), '每条都要带自己的区域')
    // 区域不能串：第 2 条不能拿到第 3 条的坐标
    assert.equal(x[1].region.x, 0.5)
    assert.equal(x[2].region.x, 0.2)

    // 同一张图必须连续，不能被另一张图插在中间
    const seq = r.payload.items.map((i) => i.relPath)
    assert.equal(seq.indexOf('proj/x.png'), 0)
    assert.equal(seq.lastIndexOf('proj/x.png'), 2, 'x 的三条应连在一起')

    // 落到草稿里也是 4 条 Annotation（编号与界面一致）。
    // 🔴 只数行首的：开头那句说明里本身含 `Annotation 1：`、`Annotation 2：` 两个示例，
    //    直接全文 match 会多出 2 条（这里踩过一次）。
    assert.equal((r.payload.draft.match(/^Annotation \d+：/gm) ?? []).length, 4)
  } finally { await t.cleanup() }
})

test('v0.16.5 判定 + 批注共存：两条都留住，不互相冲掉', async () => {
  const t = await tempSettings()
  try {
    const call = makeOpCaller({ roots: [t.dir], settingsFile: t.settingsFile })
    const NOW = Date.now()
    await setFeedbackBatch(t.settingsFile, [{
      path: 'proj/z.png',
      item: {
        action: 'reject-delivery',
        reason: '吊顶压得太低',
        annotations: [{ id: 'b1', note: '灯带去掉', region: { x: 0.3, y: 0.1, w: 0.2, h: 0.1 }, markedAt: NOW - 500 }],
        category: 'final', sessionId: 's1', markedAt: NOW - 500,
      },
    }])
    const r = await call('getPendingFeedback')
    assert.equal(r.payload.count, 2, '一条判定 + 一条批注 = 2 条')
    assert.equal(r.payload.items[0].action, 'reject-delivery', '判定行在前')
    assert.equal(r.payload.items[0].region, null, '判定行不带区域')
    assert.equal(r.payload.items[1].action, 'annotate', '批注行在后')
    assert.equal(r.payload.items[1].reason, '灯带去掉')
  } finally { await t.cleanup() }
})

test('v0.16.5 前端不许再一条一条写批注（防回归）', async () => {
  const src = await readSrc('client.js')
  const s = src.indexOf('const addAnnotation = React.useCallback')
  assert.ok(s > 0, '找不到 addAnnotation')
  const body = src.slice(s, src.indexOf('}, [marks', s))
  // 旧写法：一条批注就写一条 item（带单条 region），同图多批注会被 relPath 键覆盖
  assert.doesNotMatch(body, /region:\s*\{\s*x:\s*annot\?\.x/, '又回到一条一批注的旧写法了')
  assert.match(body, /writePendingAnnotations\(/, 'addAnnotation 必须整组写')
  // 写入函数必须带上 annotations 数组
  const w = src.indexOf('const writePendingAnnotations = React.useCallback')
  const wBody = src.slice(w, src.indexOf('}, [toStoredAnnot])', w))
  assert.match(wBody, /annotations:\s*annots/, '落盘必须带完整 annotations 数组')
})

/**
 * v0.16.5 · 分类显隐开关必须按看板类型分开记。
 *
 * 老板原话：文件一般只看终稿，关掉过程稿 / 素材之后，
 * 切回图片发现图片的过程稿也被关了，得来回点。
 * 三类资产看法不同，开关不能共用一份。
 */
test('v0.16.5 分类筛选按 kind 分桶：图片 / 文件 / 音视频各记各的', async () => {
  const src = await readSrc('client.js')

  // 1) 三份桶都在
  const mapAt = src.indexOf('const [categoryFilterMap')
  assert.ok(mapAt > 0, '缺 categoryFilterMap')
  const mapBody = src.slice(mapAt, src.indexOf('})', mapAt))
  for (const k of ['image:', 'file:', 'media:']) {
    assert.ok(mapBody.includes(k), `缺 ${k} 的筛选桶`)
  }

  // 2) 取当前 kind 的那一份
  assert.match(src, /const categoryFilter = categoryFilterMap\[kind\]/, '没按 kind 取桶')

  // 3) 切换只改当前 kind
  const tAt = src.indexOf('const toggleCategory = React.useCallback')
  const tBody = src.slice(tAt, src.indexOf('}, [kind])', tAt))
  assert.match(tBody, /\[kind\]:\s*\{/, 'toggleCategory 必须只写当前 kind 的桶')
  assert.doesNotMatch(tBody, /setCategoryFilter\(/, '不许再写全局那一份')

  // 4) 仍不持久化（重开面板回全显示）
  assert.doesNotMatch(src, /localStorage[\s\S]{0,200}categoryFilter/, '筛选状态不该持久化')

  // 5) 三个使用点都读同一份派生值（避免某处还读旧 state）
  // 2026-12-02：交付分区新增 deliveredVisibleItems，同样是派生值而非旧 state
  assert.equal([...src.matchAll(/categoryFilter\[bucketOf/g)].length, 3,
    'items / 交付 / 组内过滤都应读派生值')
})
