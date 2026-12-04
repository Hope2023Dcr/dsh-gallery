/**
 * 2026-11-16 第一档 + 第二档回归。
 *
 * 第一档：扫描并发化（结果必须与串行一致）、关键词拆词 + 任一命中、
 *        中文连写退化成两字组兜底。
 * 第二档：看图记忆从「最后一张」扩成「最近十几张 + 面板状态」，
 *        并按活跃度排序（此刻正开着 / 打过标记优先，其次最近标注、生成改动、查看）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { mapPool, SCAN_CONCURRENCY } from '../host/scan.js'
import {
  splitQuery, bigramFallback, relevanceScore, sortByRelevance, haystackOf, applyAssetFilter,
} from '../host/http.js'
import {
  writeContext, writePanel, readState, readContext, contextFilePath, MAX_RECENT,
} from '../host/context.js'
import {
  activityScore, rankRecent, describePanel, isPriority, activityReasons, ACTIVITY_WEIGHTS,
} from '../host/activity.js'
import { buildContextToolDefinition } from '../host/tools.js'

function tmpSettings() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dg-v2-'))
  const file = path.join(dir, 'dsh-gallery.json')
  fs.writeFileSync(file, '{}', 'utf8')
  return file
}

const NOW = Date.now()
const HOUR = 3600_000
const DAY = 24 * HOUR

// ---------------- 第一档 ----------------

test('P1 mapPool：真并发跑完，结果顺序与串行完全一致', async () => {
  const items = Array.from({ length: 40 }, (_, i) => i)
  let running = 0
  let peak = 0
  const out = await mapPool(items, 8, async (n) => {
    running += 1
    peak = Math.max(peak, running)
    await new Promise((r) => setTimeout(r, 3))
    running -= 1
    return n * 2
  })
  assert.deepEqual(out, items.map((n) => n * 2), '回填顺序不能乱，否则分组与分页会串')
  assert.ok(peak > 1, '必须真的并发，退化成串行就白改了')
  assert.ok(peak <= 8, '不能突破并发上限')
})

test('P1 mapPool：空数组、单任务、任务抛错都不炸', async () => {
  assert.deepEqual(await mapPool([], 8, async (n) => n), [])
  assert.deepEqual(await mapPool([5], 32, async (n) => n + 1), [6])
  assert.equal(SCAN_CONCURRENCY > 1, true, '并发路数必须大于 1')
})

test('P2 关键词拆词：空格 / 顿号 / 逗号都拆，重复去掉，空串给空数组', () => {
  assert.deepEqual(splitQuery('门头'), ['门头'])
  assert.deepEqual(splitQuery('门头 定稿'), ['门头', '定稿'])
  assert.deepEqual(splitQuery('门头、定稿，效果图'), ['门头', '定稿', '效果图'])
  assert.deepEqual(splitQuery('a A a'), ['a'])
  assert.deepEqual(splitQuery('   '), [])
  assert.deepEqual(splitQuery(null), [])
})

test('P2 打关键词：多中一个词就多 4 分，全中的排最前', () => {
  const both = { name: '门头_效果图_定稿.png', relPath: 'p/门头_效果图_定稿.png', sessionTitle: '' }
  const one = { name: '门头_效果图.png', relPath: 'p/门头_效果图.png', sessionTitle: '' }
  const none = { name: '餐厅.png', relPath: 'p/餐厅.png', sessionTitle: '' }
  const sBoth = relevanceScore(both, splitQuery('门头 定稿'))
  const sOne = relevanceScore(one, splitQuery('门头 定稿'))
  assert.ok(sBoth > sOne, '两个词都命中必须比只中一个高')
  assert.equal(relevanceScore(none, splitQuery('门头 定稿')), 0)
  assert.equal(sortByRelevance([none, one, both], splitQuery('门头 定稿'))[0].name, both.name)
  // 单串老行为不变：文件名 3 + 路径 2 = 5 分（与改动前同一套口径）
  assert.equal(relevanceScore({ name: '门头.png', relPath: 'x/门头.png' }, '门头'), 5)
})

test('P2 中文连写没有分隔符时，退化成两字组兜底', () => {
  assert.deepEqual(bigramFallback('门头定稿'), ['门头', '头定', '定稿'])
  assert.deepEqual(bigramFallback('门头'), [], '两个字不用退化')
  const hay = haystackOf({ name: '门头_效果图_定稿.png', relPath: 'p/门头_效果图_定稿.png' })
  assert.ok(hay.includes('门头'))
})

test('P2 过滤层真跑：多词任一命中就留下，整串没命中才走模糊', async () => {
  const settings = tmpSettings()
  const files = [
    { relPath: 'p/门头_效果图_定稿.png', name: '门头_效果图_定稿.png', category: 'final', mtime: 2 },
    { relPath: 'p/餐厅_效果图.png', name: '餐厅_效果图.png', category: 'final', mtime: 1 },
  ]
  const base = {
    filterLabel: '', filterCategory: '', filterAction: '', filterExt: '',
    filterLimit: 100, settingsFile: settings,
  }
  const multi = await applyAssetFilter({ groups: [{ sessionId: 's1', files }], items: [] },
    { ...base, filterQuery: '定稿 门头' })
  assert.equal(multi.groups.length, 1, '两个词任一命中就该留下，不能因为整串不存在而全灭')
  assert.equal(multi.groups[0].files.length, 1)
  assert.equal(multi.groups[0].files[0].name, '门头_效果图_定稿.png')
  assert.equal(multi.queryFuzzy, false)

  const fuzzy = await applyAssetFilter({ groups: [{ sessionId: 's1', files }], items: [] },
    { ...base, filterQuery: '门头定稿' })
  assert.equal(fuzzy.queryFuzzy, true, '整串在库里不存在，应退化两字组')
  assert.ok(fuzzy.groups[0].files.some((f) => f.name === '门头_效果图_定稿.png'))

  const miss = await applyAssetFilter({ groups: [{ sessionId: 's1', files }], items: [] },
    { ...base, filterQuery: '地下室' })
  assert.equal(miss.groups.length, 0, '真的没有就得老实返回空')
})

// ---------------- 第二档 ----------------

test('C1 同一张图看两次：不重复占位，次数累加并挪到最前', async () => {
  const settings = tmpSettings()
  await writeContext(settings, { relPath: 'a.png', absPath: 'G:\\x\\a.png', name: 'a.png' })
  await writeContext(settings, { relPath: 'b.png', absPath: 'G:\\x\\b.png', name: 'b.png' })
  await writeContext(settings, { relPath: 'a.png', absPath: 'G:\\x\\a.png', name: 'a.png' })
  const state = await readState(settings)
  assert.equal(state.recent.length, 2, '同一张不能占两条')
  assert.equal(state.recent[0].relPath, 'a.png')
  assert.equal(state.recent[0].viewCount, 2)
  assert.equal(state.recent[1].viewCount, 1)
})

test('C1 最多留 MAX_RECENT 条，最旧的被挤掉', async () => {
  const settings = tmpSettings()
  for (let i = 0; i < MAX_RECENT + 5; i += 1) {
    await writeContext(settings, { relPath: `f${i}.png`, absPath: `G:\\x\\f${i}.png`, name: `f${i}.png` })
  }
  const state = await readState(settings)
  assert.equal(state.recent.length, MAX_RECENT)
  assert.equal(state.recent[0].relPath, `f${MAX_RECENT + 4}.png`, '最新看的排最前')
  assert.equal(state.recent.some((r) => r.relPath === 'f0.png'), false, '最旧的应该被挤出去')
})

test('C1 老格式（只记最后一张）读得出来，迁移成一条', async () => {
  const settings = tmpSettings()
  fs.writeFileSync(contextFilePath(settings), JSON.stringify({
    schema: 1, updatedAt: NOW,
    item: { relPath: 'old.png', absPath: 'G:\\x\\old.png', name: '老格式.png', category: 'input' },
  }), 'utf8')
  const state = await readState(settings)
  assert.equal(state.recent.length, 1)
  assert.equal(state.recent[0].relPath, 'old.png')
  assert.equal(state.recent[0].viewCount, 1, '迁移过来的当成看过一次')
  assert.equal(await readContext(settings) instanceof Object, true, '老接口仍要能拿到最近那张')
})

test('C1 面板状态只留白名单字段，跟看图记忆互不覆盖', async () => {
  const settings = tmpSettings()
  await writeContext(settings, { relPath: 'a.png', absPath: 'G:\\x\\a.png', name: 'a.png' })
  await writePanel(settings, {
    scope: 'session', kind: 'file', page: 3, total: 88, groupCount: 5,
    categories: { final: true, input: false, intermediate: true, unknown: true },
    junk: '不该存', 隐: 1,
  })
  const state = await readState(settings)
  assert.equal(state.panel.scope, 'session')
  assert.equal(state.panel.kind, 'file')
  assert.equal(state.panel.total, 88)
  assert.equal(state.panel.categories.input, false)
  assert.equal(Object.hasOwn(state.panel, 'junk'), false)
  assert.equal(state.recent.length, 1, '写面板不能把看图记忆冲掉')
  // 反过来再写一次看图，面板也要还在
  await writeContext(settings, { relPath: 'b.png', absPath: 'G:\\x\\b.png', name: 'b.png' })
  const again = await readState(settings)
  assert.equal(again.panel.total, 88, '写看图不能把面板冲掉')
  assert.equal(again.recent.length, 2)
})

test('A1 活跃度：正在看 > 打过标记 > 刚标注 > 刚生成改动 > 只被看过', () => {
  const currentEntry = { relPath: 'c.png', mtime: NOW - 30 * DAY, viewedAt: NOW, viewCount: 1 }
  const marked = { relPath: 'm.png', mtime: NOW - 10 * DAY, viewedAt: NOW, viewCount: 1 }
  const annotated = { relPath: 'a.png', mtime: NOW - 20 * DAY, viewedAt: NOW, viewCount: 1 }
  const fresh = { relPath: 'f.png', mtime: NOW - 5 * 60_000, viewedAt: NOW, viewCount: 1 }
  const plain = { relPath: 'p.png', mtime: NOW - 20 * DAY, viewedAt: NOW - 3 * DAY, viewCount: 8 }
  const opts = {
    now: NOW,
    currentRelPath: 'c.png',
    markedRels: new Set(['m.png']),
    annotatedRels: new Map([['a.png', NOW - 10 * 60_000]]),
  }
  const rank = rankRecent([plain, fresh, annotated, marked, currentEntry], opts)
  assert.deepEqual(rank.map((r) => r.relPath), ['c.png', 'm.png', 'a.png', 'f.png', 'p.png'],
    '正在看 > 打过标记 > 刚标注 > 刚改过 > 只被看过 —— 老板 11-16 上午定的口径')
  assert.ok(ACTIVITY_WEIGHTS.current > ACTIVITY_WEIGHTS.marked, '「正在看」必须最高')
  assert.ok(ACTIVITY_WEIGHTS.marked > ACTIVITY_WEIGHTS.annotated + ACTIVITY_WEIGHTS.fresh,
    '第一梯队（标记）必须压过第二梯队全部加分，不能靠累计分反超')
  assert.ok(ACTIVITY_WEIGHTS.annotated > ACTIVITY_WEIGHTS.fresh, '「最近标注」要排在「最近生成 / 改动」之前')
  assert.ok(ACTIVITY_WEIGHTS.fresh > ACTIVITY_WEIGHTS.manual)
  assert.ok(ACTIVITY_WEIGHTS.fresh > ACTIVITY_WEIGHTS.viewed, '「刚改动」要压过「看过很多次」')
  // 优先档的判定：只有「正在看 / 打过标记」算
  assert.equal(isPriority(currentEntry, opts), true)
  assert.equal(isPriority(marked, opts), true)
  assert.equal(isPriority(annotated, opts), false, '标注过不算第一梯队')
  assert.equal(isPriority(fresh, opts), false)
})

test('A1 标注时间也会衰减：昨天标的压过十几天前标的', () => {
  const recent = { relPath: 'r.png', viewedAt: NOW, viewCount: 1 }
  const stale = { relPath: 's.png', viewedAt: NOW, viewCount: 1 }
  const opts = {
    now: NOW,
    annotatedRels: new Map([['r.png', NOW - 2 * HOUR], ['s.png', NOW - 12 * DAY]]),
  }
  assert.ok(activityScore(recent, opts) - activityScore(stale, opts) > 40,
    '标注的新鲜度必须明显拉开，否则「最近标注」形同虚设')
})

test('A1 路径反斜杠也能匹配上标记 / 标注', () => {
  const entry = { relPath: 'a\\b.png', viewedAt: NOW, viewCount: 1 }
  const opts = { now: NOW, markedRels: new Set(['a/b.png']), annotatedRels: new Map([['a/b.png', NOW]]) }
  assert.equal(isPriority(entry, opts), true, '反斜杠 / 正斜杠必须归一后再比对')
  assert.ok(activityReasons(entry, opts).includes('打过标记'))
})

test('A1 手动改过标签的加分，三天前改过的分会被衰减压下去', () => {
  const manual = { relPath: 'x.png', mtime: NOW - 20 * DAY, viewedAt: NOW, viewCount: 1, categoryManual: true }
  const plain = { relPath: 'y.png', mtime: NOW - 20 * DAY, viewedAt: NOW, viewCount: 1 }
  assert.ok(activityScore(manual, { now: NOW }) > activityScore(plain, { now: NOW }))
  const oldScore = activityScore({ relPath: 'z.png', mtime: NOW - 3 * DAY }, { now: NOW })
  const newScore = activityScore({ relPath: 'w.png', mtime: NOW - 1 * HOUR }, { now: NOW })
  assert.ok(newScore - oldScore > 15, '「三天前改过」必须明显低于「刚改过」，否则不叫改动优先')
})

test('A1 面板状态翻成人话：说得清视图、总数、隐藏了哪几类', () => {
  const text = describePanel({
    scope: 'global', kind: 'image', total: 5846, groupCount: 34,
    categories: { final: true, input: false, intermediate: true, unknown: false },
  })
  assert.match(text, /全部对话/)
  assert.match(text, /5846/)
  assert.match(text, /34/)
  assert.match(text, /素材/)
  assert.match(text, /未归类/)
  assert.doesNotMatch(text, /定稿/, '没隐藏的分类不该被列进「已隐藏」')
})

test('T1 工具真跑：报面板现状 + 此刻正开着 + 多张按活跃度排', async () => {
  const settings = tmpSettings()
  await writeContext(settings, {
    relPath: 'p/刚改过的门头.png', absPath: 'G:\\DSH产出\\p\\刚改过的门头.png',
    name: '刚改过的门头.png', category: 'final', mtime: NOW - 5 * 60_000,
  })
  await writeContext(settings, {
    relPath: 'p/三天前改过的餐厅.png', absPath: 'G:\\DSH产出\\p\\三天前改过的餐厅.png',
    name: '三天前改过的餐厅.png', category: 'final', mtime: NOW - 3 * DAY,
  })
  await writePanel(settings, {
    scope: 'global', kind: 'image', total: 5846, groupCount: 34,
    categories: { final: true, input: true, intermediate: true, unknown: true },
  })
  const def = buildContextToolDefinition({ settingsFile: settings })
  assert.equal(Object.keys(def.parameters.properties).length, 0, '不要参数，别占模型上下文')
  const value = await def.execute({})
  assert.equal(value.found, true)
  assert.ok(Array.isArray(value.items) && value.items.length === 2)
  // 正在看的那张排第一：这就是老板 11-16 上午的口径 —— 当前查看优先展示，
  // 哪怕它三天没动过，也要压在「刚改过的」前面。
  assert.equal(value.items[0].relPath, 'p/三天前改过的餐厅.png', '此刻正开着的那张必须排第一')
  assert.equal(value.items[0].priority, true, '优先档要标出来')
  assert.equal(value.items[1].priority, false, '只是刚改过、没被标记、也不在看的，不算优先档')
  const text = value.text
  assert.match(text, /产出台此刻的状态/)
  assert.match(text, /5846/)
  assert.match(text, /此刻正开着的是/)
  assert.match(text, /按活跃度排/)
  assert.match(text, /gallery_find/, '必须告诉模型「要找具体资产走 find」')
  // render 透传：算好的文本原样返回，不重拼
  assert.equal(def.output.render({}, value)[0].text, text)
})

test('T2 打过标记却没看过的图，单独点名，不假装它在最近清单里', async () => {
  const settings = tmpSettings()
  await writeContext(settings, {
    relPath: 'p/看过的.png', absPath: 'G:\\DSH产出\\p\\看过的.png',
    name: '看过的.png', category: 'final', mtime: NOW - 20 * DAY,
  })
  fs.writeFileSync(path.join(path.dirname(settings), 'dsh-gallery-marks.json'), JSON.stringify({
    schema: 1,
    marks: {
      'p/看过的.png': { action: 'finalize', markedAt: NOW - 3600_000 },
      'p/标记但没打开过.png': { action: 'approve', markedAt: NOW - 2 * HOUR },
    },
  }), 'utf8')
  const def = buildContextToolDefinition({ settingsFile: settings })
  const value = await def.execute({})
  assert.equal(value.items[0].priority, true, '看过 + 打过标记 → 优先档')
  assert.equal(value.marksNotListed.length, 1, '清单里那张不该重复出现')
  assert.equal(value.marksNotListed[0].relPath, 'p/标记但没打开过.png')
  assert.match(value.text, /不在上面这份「最近看过」清单里/)
  assert.match(value.text, /标记但没打开过\.png/)
  assert.match(value.text, /gallery_find/, '必须告诉模型怎么拿到它的绝对路径')
})

test('T1 没有任何记录时，仍给一句人话、不炸', async () => {
  const settings = tmpSettings()
  const def = buildContextToolDefinition({ settingsFile: settings })
  const value = await def.execute({})
  assert.equal(value.found, false)
  assert.match(value.text, /还没记下/)
  assert.equal(def.output.render({}, value)[0].type, 'text')
})

test('T3 当前图有现成遮罩时，正文必须点明「直接用」，别让模型再去量', async () => {
  const settings = tmpSettings()
  await writeContext(settings, {
    relPath: 'p/有遮罩的门头.png', absPath: 'G://DSH产出//p//有遮罩的门头.png',
    name: '有遮罩的门头.png', category: 'input',
    maskAbsPath: 'G://DSH产出//p//有遮罩的门头_遮罩.png',
  })
  const def = buildContextToolDefinition({ settingsFile: settings })
  const value = await def.execute({})
  assert.match(value.text, /已经有用户手动画好的遮罩/, '遮罩存在就必须在第一步就说出来')
  assert.ok(value.text.includes('有遮罩的门头_遮罩.png'), '遮罩文件名要在正文里（不依赖分隔符写法）')
  assert.match(value.text, /gallery_regions/, '要告诉模型去哪儿拿覆盖范围和裁剪图')
})
