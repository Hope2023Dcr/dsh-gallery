/**
 * 阶段 2 · 搜图增强回归。
 *
 * 覆盖：关键词扩匹配面、按相关性排序、分组明细补齐信息、
 * 「只看已确认的」这个假筛法已从代码里彻底移除。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import os from 'node:os'
import { promises as fsp } from 'node:fs'

import { applyAssetFilter, relevanceScore, sortByRelevance } from '../host/http.js'
import { buildGroups } from '../host/groups.js'

// 不存在的配置文件：applyAssetFilter 读 marks 时会兜底成空对象，测试零落盘。
const NO_SUCH_SETTINGS = path.join(os.tmpdir(), 'dsh-gallery-stage2-no-such-settings.json')

const baseOpts = {
  filterLabel: '', filterCategory: '', filterAction: '', filterExt: '',
  filterQuery: '', filterLimit: 100, settingsFile: NO_SUCH_SETTINGS,
}

function makeValue(files) {
  return {
    ok: true,
    total: files.length,
    items: files,
    groups: [{ sessionId: 's1', title: '会话一', files }],
  }
}

test('阶段 2：关键词能命中对话标题', async () => {
  const files = [
    { relPath: 'a/1.png', name: '1.png', category: 'final', extension: '.png', sessionTitle: '校园西餐厅', mtime: 3 },
    { relPath: 'a/2.png', name: '2.png', category: 'final', extension: '.png', sessionTitle: '门头改造', mtime: 2 },
  ]
  const res = await applyAssetFilter(makeValue(files), { ...baseOpts, filterQuery: '西餐厅' })
  assert.deepEqual(res.items.map((f) => f.relPath), ['a/1.png'])
  assert.deepEqual(res.groups[0].files.map((f) => f.relPath), ['a/1.png'], '分组里也要能搜到')
})

test('阶段 2：关键词能命中遮罩关联名与来源路径', async () => {
  const files = [
    {
      relPath: 'a/mask.png', name: 'mask.png', category: 'final', extension: '.png', mtime: 2,
      maskOf: { relPath: 'a/mask.png', sourceName: '郑改杭整图', sourceRelPath: 'a/source.png' },
    },
    { relPath: 'b/other.png', name: 'other.png', category: 'final', extension: '.png', mtime: 1 },
  ]
  const byName = await applyAssetFilter(makeValue(files), { ...baseOpts, filterQuery: '郑改杭' })
  assert.deepEqual(byName.items.map((f) => f.relPath), ['a/mask.png'])
  const bySource = await applyAssetFilter(makeValue(files), { ...baseOpts, filterQuery: 'source.png' })
  assert.deepEqual(bySource.items.map((f) => f.relPath), ['a/mask.png'])
})

test('阶段 2：扩展名也能搜', async () => {
  const files = [
    { relPath: 'a/1.png', name: '1.png', category: 'final', extension: '.png', mtime: 2 },
    { relPath: 'a/2.jpg', name: '2.jpg', category: 'final', extension: '.jpg', mtime: 1 },
  ]
  const res = await applyAssetFilter(makeValue(files), { ...baseOpts, filterQuery: '.jpg' })
  assert.deepEqual(res.items.map((f) => f.relPath), ['a/2.jpg'])
})

test('阶段 2：文件名命中比只在路径里命中排得前', async () => {
  const files = [
    { relPath: '门头/内部.png', name: '内部.png', category: 'final', extension: '.png', mtime: 100 },
    { relPath: 'a/门头.png', name: '门头.png', category: 'final', extension: '.png', mtime: 1 },
    { relPath: 'a/无关.png', name: '无关.png', category: 'final', extension: '.png', sessionTitle: '门头会议', mtime: 200 },
  ]
  const res = await applyAssetFilter(makeValue(files), { ...baseOpts, filterQuery: '门头' })
  assert.equal(res.items[0].relPath, 'a/门头.png', '文件名命中权重最高')
  assert.equal(relevanceScore(files[1], '门头') > relevanceScore(files[0], '门头'), true)
  assert.equal(res.groups[0].files[0].relPath, 'a/门头.png', '分组里也要按相关性排')
})

test('阶段 2：没有关键词时不重排', async () => {
  const files = [
    { relPath: 'a/1.png', name: '1.png', category: 'final', extension: '.png', mtime: 1 },
    { relPath: 'a/2.png', name: '2.png', category: 'final', extension: '.png', mtime: 3 },
    { relPath: 'a/3.png', name: '3.png', category: 'final', extension: '.png', mtime: 2 },
  ]
  const res = await applyAssetFilter(makeValue(files), baseOpts)
  assert.deepEqual(res.items.map((f) => f.mtime), [1, 3, 2], '没关键词时保持调用方给的顺序')
  const empty = sortByRelevance(files, '')
  assert.deepEqual(empty.map((f) => f.mtime), [1, 3, 2])
})

test('阶段 2：分组明细补齐遮罩、手动标签与对话信息', () => {
  const summary = [{
    absPath: 'G:\\root\\a\\1.png',
    relPath: 'a/1.png',
    sessionId: 's1',
    sessionTitle: '校园西餐厅',
    sessionCreatedAt: 1,
    category: 'final',
    mtime: 5,
    size: 10,
    name: '1.png',
    extension: '.png',
    categoryManual: true,
    maskOf: { relPath: 'a/1_mask.png', sourceName: '正立面' },
  }]
  const groups = buildGroups(summary, 120, 's1', null)
  assert.equal(groups.length, 1)
  const f = groups[0].files[0]
  assert.equal(f.maskOf.sourceName, '正立面')
  assert.equal(f.categoryManual, true)
  assert.equal(f.sessionId, 's1')
  assert.equal(f.sessionTitle, '校园西餐厅')
})

test('阶段 2：假筛法已从代码里彻底移除', async () => {
  const http = await fsp.readFile(new URL('../host/http.js', import.meta.url), 'utf8')
  const client = await fsp.readFile(new URL('../client.js', import.meta.url), 'utf8')
  const tools = await fsp.readFile(new URL('../host/tools.js', import.meta.url), 'utf8')
  for (const [name, src] of [['http.js', http], ['client.js', client], ['tools.js', tools]]) {
    assert.doesNotMatch(src, /filterConfirmed|confirmed\s*:/, `${name} 里还留着假筛法`)
  }
  const files = [{ relPath: 'a/1.png', name: '1.png', category: 'final', extension: '.png' }]
  const res = await applyAssetFilter(makeValue(files), baseOpts)
  assert.equal(res.items.length, 1)
  assert.equal(Object.hasOwn(res.items[0], 'confirmed'), false)
})

test('阶段 2：助手的说明与返回文案都写清「一次只给 20 条」', async () => {
  const { buildToolDefinition, renderRows } = await import('../host/tools.js')
  const def = buildToolDefinition({})
  assert.match(def.description, /一次默认最多返回 20 条/)
  const text = renderRows({}, {
    total: 98,
    items: [{ relPath: 'a/1.png', absPath: 'G:\\a\\1.png', category: 'final' }],
  })[0].text
  assert.match(text, /共 98 个资产符合条件/)
  assert.match(text, /一次默认最多 20 条/)
  assert.doesNotMatch(text, /全部文件路径/, '不许再把 20 条说成全部')
})
