/**
 * 2026-12-02 回归：present 交付图不落在产出根内 → items 恒为 0。
 * 前端若只按 items.length === 0 判空，会直接显示「未记录本对话产出」，
 * 把宿主已经返回的 delivered 整段吞掉（1.6.8 起的老 bug）。
 *
 * 本文件锁契约：空状态分支必须同时满足 items 与 delivered 都为空；
 * 正常分支在有交付图、无 items 时不再渲染「筛选为空」提示。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('../', import.meta.url))
const CLIENT = fs.readFileSync(path.join(ROOT, 'client.js'), 'utf8')

test('空状态分支：items / delivered / referenced 都为空才进入', () => {
  assert.ok(
    CLIENT.includes('} else if (items.length === 0 && deliveredItems.length === 0 && referencedItems.length === 0) {'),
    '空状态判断必须把产出与引用都算进去，否则 items=0 时分区被吞')
  assert.ok(
    !CLIENT.includes('} else if (items.length === 0) {'),
    '不能再退回只看 items.length 的旧判断')
})

test('正常分支：有合并进主列表的产出或引用时不显示筛选为空提示', () => {
  // 2026-12-28：根外产出与引用已并入 items，visibleItems.length > 0 即走主列表，
  // 不再有「无 items 但有分区卡片」的第三态。
  assert.ok(CLIENT.includes('? flatGridNode'), '主列表有内容时走网格')
  assert.ok(CLIENT.includes("key: 'filterEmpty'"), '主列表为空才显示 filterEmptyHint')
  assert.equal(CLIENT.includes(': (deliveredItems.length > 0 || referencedItems.length > 0) ? null'), false,
    '旧的两分区空态回退已移除')
})

test('交付分区仍只在当前对话视图渲染', () => {
  assert.ok(
    CLIENT.includes("const deliveredItems = scope === 'session' && Array.isArray(data?.delivered)"),
    '交付分区仍限定 scope=session，不能漏进全局资产')
})
