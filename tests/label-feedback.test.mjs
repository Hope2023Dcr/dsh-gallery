/**
 * v0.14.2 本地定版回归测试（离线，可重复运行）
 *   node --test tests/label-feedback.test.mjs
 *
 * 钉死四件事：
 *   ① 表态层交互入口真的下线了，不再有「已定稿 / 要重做 / 留档」
 *   ② 手动标签覆写是独立的持久文件，且反馈篮与标签互不影响
 *   ③ 改标签的两条反馈语义（终止枚举定稿 / 交付不合格 + 调整方向）
 *   ④ 会话状态标注不再按注册表瞎推断「已删除」，左侧列表能打开的就不标
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { HTTP_SRC } from './_http-src.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8')
const client = read('client.js')
const feedbackSrc = read('host/feedback-text.js')
const marksSrc = read('host/marks.js')
const httpSrc = HTTP_SRC
const scanSrc = read('host/scan.js')
const indexSrc = read('host/session-index.js')

test('L1 表态层交互入口全部下线', () => {
  for (const gone of [
    'data-gallery-verdict-set', 'dg-verdictOps\'', 'setVerdictOne', 'batchMark',
    'doMark(', 'verdictOf(', 'isConfirmed', 'finalConfirmed',
  ]) {
    assert.ok(!client.includes(gone), `仍残留表态层代码：${gone}`)
  }
  // i18n / CSS 里的旧键允许留着（不引用即无害），但渲染层不得再引用
  assert.ok(!/filterToggle\('(revise|archive|finalConfirmed|finalPending)'/.test(client),
    '顶部筛选仍挂着表态层开关')
  assert.ok(client.includes('dg-labelBtn'), '缺少手动标签入口')
  assert.ok(client.includes('data-gallery-label-dialog'), '缺少改标签弹窗')
  assert.ok(client.includes('data-gallery-label-add-basket'), '缺少「加入反馈篮」可取消勾选')
  assert.ok(client.includes('data-gallery-label-direction'), '缺少调整方向输入')
  // 对比度回归：弹窗按钮曾糊进背景里看不清，必须显式写死色值
  assert.ok(client.includes('.dg-labelActions .dg-primaryBtn,'), '弹窗主按钮缺少显式配色')
  assert.ok(client.includes('background: #2f8f57'), '主按钮底色丢失')
  assert.ok(client.includes('.dg-labelDialog .dg-input'), '深色输入框覆盖丢失')
})

test('L2 两条反馈语义：动作契约双端一致，文案如实落地', async () => {
  const pickActions = (src) => {
    const m = src.match(/(?:export )?const ACTIONS = \[([\s\S]*?)\]/)
    assert.ok(m, '找不到 ACTIONS')
    return [...m[1].matchAll(/'([a-z-]+)'/g)].map((x) => x[1])
  }
  const a = pickActions(client)
  const b = pickActions(feedbackSrc)
  assert.deepEqual(a, b, 'client.js 内嵌契约与 host/feedback-text.js 漂移')
  for (const k of ['finalize-asset', 'reject-delivery', 'set-label']) {
    assert.ok(a.includes(k) && marksSrc.includes(`'${k}'`), `${k} 未写进 MARK_ACTIONS`)
  }
  assert.ok(client.includes("'finalize-asset': '终止枚举，以此图为定稿'"))
  assert.ok(client.includes("'reject-delivery': '交付不合格'"))

  const { makeFeedback, renderFeedbackText } = await import(
    pathToFileURL(path.join(ROOT, 'host/feedback-text.js')).href
  )
  const text = renderFeedbackText(makeFeedback({
    sessionId: 'session-test',
    items: [
      { relPath: 'a/门窗详图.png', category: 'final', action: 'finalize-asset' },
      { relPath: 'b/门头-03.png', category: 'intermediate', action: 'reject-delivery', reason: '门头往左挪，配色偏冷' },
    ],
  }), { locale: 'zh' })
  assert.ok(text.includes('Annotation 1：终止枚举，以此图为定稿'), text)
  assert.ok(text.includes('Annotation 2：交付不合格'), text)
  assert.ok(text.includes('理由：门头往左挪，配色偏冷'), '调整方向没进反馈正文')
})

test('L3 手动标签覆写独立落盘：设 / 批量 / 恢复自动 / 删除清理', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-labels-'))
  const settingsFile = path.join(dir, 'dsh-gallery.json')
  try {
    const { readLabels, setLabel, setLabelsBatch, deleteLabels } = await import(
      pathToFileURL(path.join(ROOT, 'host/labels.js')).href
    )
    assert.deepEqual((await readLabels(settingsFile)).labels, {}, '首次读应为空')
    const r1 = await setLabel(settingsFile, 'a/one.png', { category: 'final', from: 'intermediate' })
    assert.equal(r1['a/one.png'].category, 'final')
    assert.ok(fs.existsSync(path.join(dir, 'dsh-gallery-labels.json')), '独立文件未创建')
    assert.ok(!fs.existsSync(path.join(dir, 'dsh-gallery-marks.json')), '不得写进反馈篮文件')

    await setLabelsBatch(settingsFile, [
      { path: 'b/two.png', label: { category: 'input', from: 'unknown' } },
      { path: 'a/one.png', label: { category: 'intermediate', from: 'final' } },
    ])
    const afterBatch = (await readLabels(settingsFile)).labels
    assert.equal(afterBatch['a/one.png'].category, 'intermediate')
    assert.equal(afterBatch['b/two.png'].category, 'input')

    await setLabel(settingsFile, 'a/one.png', null)
    assert.equal((await readLabels(settingsFile)).labels['a/one.png'], undefined, '恢复自动判定失败')
    await deleteLabels(settingsFile, ['b/two.png'])
    assert.deepEqual((await readLabels(settingsFile)).labels, {})
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('L4 Host：扫描阶段覆写标签、路由清缓存、删除时清理覆写', () => {
  assert.ok(scanSrc.includes('readLabels(opts.settingsFile)'), '扫描没读手动标签')
  assert.ok(scanSrc.includes('item.category = manual.category'), '扫描没应用覆写')
  assert.ok(scanSrc.includes('item.categoryManual = true'), '未标记手动状态')
  assert.ok(httpSrc.includes("op === 'getLabels'") && httpSrc.includes("op === 'setLabel'"))
  assert.ok(httpSrc.includes("op === 'setLabelsBatch'"))
  assert.ok(httpSrc.includes('listCache.clear()'), '改标签后没清列表缓存')
  assert.ok(httpSrc.includes('deleteLabels(settingsFile, deleted)'), '删文件没清标签覆写')
})

test('L5 会话状态标注修复：不再按注册表推断删除，左侧可打开就不标', async () => {
  const { stateOfSession } = await import(
    pathToFileURL(path.join(ROOT, 'host/session-index.js')).href
  )
  const states = {
    ok: true,
    archived: new Set(['session-archived']),
    known: new Set(['session-only-one']),
  }
  assert.equal(stateOfSession('session-archived', states), 'archived')
  assert.equal(stateOfSession('session-not-in-registry', states), 'active',
    '注册表缺项绝不能判成已删除')
  assert.equal(stateOfSession(null, states), 'unassigned')
  assert.ok(!/return 'deleted'/.test(indexSrc), 'Host 仍会产出 deleted 状态')

  assert.ok(client.includes('function readSidebarSessions()'), '缺少左侧列表快照裁决')
  assert.ok(client.includes('function sessionVisibleInSidebar(group, sidebar)'),
    '缺少「左侧列表里还在就不标」的判定')
  assert.ok(client.includes('if (sessionVisibleInSidebar(group, sidebar)) return null'),
    '左侧列表能打开的会话必须跳过状态标注')
  assert.ok(client.includes("if (openResult === 'ok') return null"), '实测打开成功必须撤掉标注')
  assert.ok(!/deleted: \['groupStateDeleted'/.test(client), '客户端仍保留 deleted 标签映射')
  assert.ok(client.includes("wanted = 'session:' + id"), '打开对话的 DOM 路线被改动')
  assert.ok(client.includes('reportOpenResult'), '点击实测失败的运行时标注被改动')
  assert.ok(!/aria-description'\)\)\s*return\s*\{\s*ok:\s*false/.test(client),
    '不得再因 aria-description 预判「禁止打开」')
})

test('L6 三点老功能仍在，决策包方向已放弃', () => {
  assert.ok(client.includes('data-gallery-open-session'), '01 打开对话丢失')
  assert.ok(client.includes('groupStateArchived'), '02 归档标注丢失')
  assert.ok(client.includes('HOST_TIMEOUT_MS = 12000') && /AUTO_REFRESH_MS = \d+/.test(client),
    '03 提速要素丢失（自动刷新间隔后调为 60s 降频）')
  assert.ok(!client.includes('dsh-gallery-decision'), '客户端不得再引用已放弃的决策包')
  assert.ok(!/递便条|note-delivered|pre-step/.test(client), '不得残留自动递便条逻辑')
})
