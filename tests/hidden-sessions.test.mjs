/**
 * v1.6.5：隐藏对话合集 + 卡片级共用标注。
 *
 * 为什么要有这一版（老板 2026-11-25）：
 *   ① 全局资产的对话列表太长（本机 56 组），要把不关心的收起来；
 *   ② 组头只有一个「共用 N」看不出是哪几张，得在卡片上标出来。
 *
 * 三条硬口径，这里全部钉住：
 *   · 隐藏只写 settings.hiddenSessions，**不移动、不删除任何文件**；
 *   · 隐藏清单必须走 add / remove 增量，不能整表覆盖（两处界面同时点会互相抹）；
 *   · 卡片的 `sharedWith` 必须由后端按**全量**打标 —— 前端每组只拿 60 条，
 *     自己数会把大组全部显示成 60（1.6.4 刚踩过：Chief 143 张显示成「共用 60」）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { readFileSync } from 'node:fs'

import { buildGroups } from '../host/groups.js'
import { readHiddenSessions, writeHiddenSessions } from '../host/settings.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const client = readFileSync(path.join(ROOT, 'client.js'), 'utf8')
const httpSrc = readFileSync(path.join(ROOT, 'host', 'http.js'), 'utf8')
const scanSrc = readFileSync(path.join(ROOT, 'host', 'scan.js'), 'utf8')

function item(relPath, refs) {
  return {
    absPath: `C:/assets/${relPath}`,
    relPath,
    category: 'final',
    mtime: 1_700_000_000_000,
    width: 100,
    height: 100,
    size: 1024,
    name: relPath.split('/').pop(),
    extension: '.png',
    sessionId: refs[0]?.sessionId ?? null,
    sessionTitle: refs[0]?.title ?? '',
    sessionCreatedAt: refs[0]?.createdAt ?? 0,
    ...(refs.length > 1 ? { sessionRefs: refs } : {}),
  }
}

const A = { sessionId: 'session-a', title: '对话 A', createdAt: 2 }
const B = { sessionId: 'session-b', title: '对话 B', createdAt: 1 }
const C = { sessionId: 'session-c', title: '对话 C', createdAt: 0 }

test('隐藏对话：增量增删、去重、空值忽略，且不动其它设置字段', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'dg-hidden-'))
  const file = path.join(dir, 'settings.json')
  try {
    // 预置一份别的设置，确认写隐藏清单不会把它们冲掉
    await writeHiddenSessions(file, { add: [] })
    const seeded = { root: 'G:\\DSH产出', windowHours: 24, hidden: ['a/b.png'] }
    await rm(file, { force: true })
    const { writeFile } = await import('node:fs/promises')
    await writeFile(file, JSON.stringify(seeded), 'utf8')

    assert.deepEqual(await readHiddenSessions(file), [], '没有该字段时返回空数组')

    // 重复项、空串、非字符串都要被吃掉
    const afterAdd = await writeHiddenSessions(file, {
      add: ['session-a', 'session-a', ' session-b ', '', null, 42],
    })
    assert.deepEqual(afterAdd, ['session-a', 'session-b'], '去重 + 去空格 + 丢掉非法项')

    // 增量删：只删指定的，别的不受影响
    const afterRemove = await writeHiddenSessions(file, { remove: ['session-a', 'session-不存在'] })
    assert.deepEqual(afterRemove, ['session-b'])

    const stored = JSON.parse(await readFile(file, 'utf8'))
    assert.deepEqual(stored.hiddenSessions, ['session-b'])
    assert.equal(stored.root, 'G:\\DSH产出', '其它设置字段必须原样保留')
    assert.equal(stored.windowHours, 24)
    assert.deepEqual(stored.hidden, ['a/b.png'], '隐藏文件列表与隐藏对话互不干扰')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('卡片级共用：sharedWith 按全量打标，明细被截断也不影响', () => {
  // 三张图都被 3 个对话记着；maxPerGroup=1 只回 1 条明细
  const groups = buildGroups([
    item('s/1.png', [A, B, C]),
    item('s/2.png', [A, B, C]),
    item('s/3.png', [A, B, C]),
    item('s/solo.png', [A]),
  ], 1)

  const ga = groups.find((g) => g.sessionId === 'session-a')
  assert.equal(ga.files.length, 1, '明细按 maxPerGroup 截断')
  assert.equal(ga.files[0].sharedWith, 3, '共用数必须是「几个对话」，不能是截断后的条数')
  assert.equal(ga.sharedCount, 3)

  const solo = ga.files.find((f) => f.relPath === 's/solo.png')
  assert.equal(solo, undefined, '只回 1 条时当然看不到独有件')
})

test('卡片级共用：只属于自己的图不带 sharedWith 字段', () => {
  const groups = buildGroups([item('only/a.png', [A])], Number.MAX_SAFE_INTEGER)
  const ga = groups[0]
  assert.equal(
    Object.prototype.hasOwnProperty.call(ga.files[0], 'sharedWith'),
    false,
    '独占文件不该带 sharedWith，前端也就不会多渲染一行',
  )
})

test('历史资产池里的条目不算共用', () => {
  const groups = buildGroups([
    item('s/1.png', [A, B]),
    item('loose/x.png', []),
  ], Number.MAX_SAFE_INTEGER)
  const hist = groups.find((g) => g.isHistory === true)
  assert.ok(hist)
  for (const f of hist.files) {
    assert.equal(f.sharedWith, undefined, '历史池没有真实归属，不能被标成共用')
  }
})

test('后端契约：op setHiddenSessions 走增量写，scan 下发隐藏清单', () => {
  assert.match(httpSrc, /if \(op === 'setHiddenSessions'\)/, '缺少 setHiddenSessions op')
  assert.match(httpSrc, /writeHiddenSessions\(opts\.settingsFile, \{ add, remove \}\)/, '入口没走增量写入')
  assert.match(httpSrc, /body\?\.hidden === true/, '缺少单条隐藏的入参兼容')
  assert.match(scanSrc, /const hiddenSessions = isSession \? \[\] : await readHiddenSessions/, '全局模式没读隐藏清单')
  assert.match(scanSrc, /^ {4}hiddenSessions,$/m, '返回体没带 hiddenSessions')
})

test('前端契约：分区渲染、合集折叠、组行右键、卡片共用角标', () => {
  // 分区：隐藏的组不占列表位置，进合集（v1.6.5 后改成 realGroup 三分区）
  assert.match(client, /const realGroup = g\?\.isHistory !== true/, '缺少真实对话组判定')
  assert.match(client, /const isHiddenGroup = realGroup && hiddenSessionIds\.has\(sid\)/, '分区没查隐藏集合')
  assert.match(client, /const visibleGroupNodes = visibleGroups\.map/, '可见组没单独成段')
  assert.match(client, /const hiddenGroupNodes = hiddenGroups\.map/, '隐藏组没单独成段')
  // 合集头：可点、带计数、默认收起
  assert.match(client, /'data-gallery-hidden-toggle': '1'/, '合集头没有可点标记')
  assert.match(client, /setHiddenOpen\(\(v\) => !v\)/, '合集头点了不展开')
  assert.match(client, /const \[hiddenOpen, setHiddenOpen\] = React\.useState\(false\)/, '合集默认必须是收起')
  // 组行右键
  assert.match(client, /onContextMenu: group\.isHistory === true \|\| !group\.sessionId/, '组行没接右键')
  assert.match(client, /setGroupMenu\(\{/, '右键没记菜单位置')
  assert.match(client, /'data-gallery-ctx': hidden \? 'show-session' : 'hide-session'/, '右键菜单项没按隐藏状态分岔')
  // 卡片角标
  assert.match(client, /const sharedWith = Number\(item\.sharedWith\) >= 2/, '卡片没读 sharedWith')
  assert.match(client, /'data-gallery-card-shared': String\(sharedWith\)/, '卡片没输出共用标记')
  assert.match(client, /className: 'dg-sharedWith'/, '缺少共用小字样式类')
})

test('中英文案齐全（隐藏对话 / 共用标注各两份）', () => {
  for (const key of [
    'cardSharedWith', 'cardSharedWithHint', 'hiddenGroupTitle', 'hiddenGroupHint',
    'ctxHideSession', 'ctxShowSession', 'hideSessionDone', 'showSessionDone', 'hideSessionFailed',
  ]) {
    const hits = client.match(new RegExp(`\\n\\s+${key}: `, 'g')) ?? []
    assert.ok(hits.length >= 2, `${key} 需要中文与英文两份，实际 ${hits.length} 份`)
  }
})
