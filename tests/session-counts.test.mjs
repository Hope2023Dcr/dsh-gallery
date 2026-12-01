/**
 * 2026-11-15 19:18 老板实测报的两处，加静态守卫防回归：
 *   A. 问「最后三张定稿图」思考很久 —— 工具说明必须写清「按时间倒序、不必重查」。
 *   B. 全局「当前对话」组与「当前对话」视图数字不一致 —— 后台必须给全量分类数，
 *      前端必须优先读它，不能只数第一页 60 张。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8')

test('当前对话视图的分类数按全量算，不按第一页', () => {
  const scan = read('host/scan.js')
  const client = read('client.js')
  assert.match(scan, /counts: \(\(\) => \{/, 'scan.js 应返回全量 counts')
  assert.match(scan, /for \(const m of matches\)/, 'counts 必须遍历全量 matches')
  assert.match(client, /data\?\.counts !== null/, '前端必须优先读后台的 counts')
  assert.match(client, /items 只是第一页 60 张/, '保留口径说明，别再退回数 items')
})

test('查图工具说明写清时间倒序与不必重查', () => {
  const tools = read('host/tools.js')
  assert.match(tools, /按文件修改时间从新到旧排列/)
  assert.match(tools, /也不要为了确认排序再次调用本工具/)
  assert.match(tools, /禁止再运行命令行 \/ 脚本 \/ 读取源码去重复扫描或核对/)
  assert.match(tools, /本清单即最终依据，直接据此作答/)
  assert.match(tools, /问「最后几张 \/ 最近几张」直接取上面的前几条即可，不必重查/)
  // 旧版那两句会诱导模型反复重查 / 调大条数，不能再出现
  assert.doesNotMatch(tools, /若还有资产没列全，请把 limit 调大后再查一次/)
  assert.doesNotMatch(tools, /需要更多请提高 limit/)
})

test('这次改的三个文件行尾仍是 CRLF 且无双 CR', () => {
  for (const f of ['host/scan.js', 'host/tools.js', 'client.js']) {
    const s = fs.readFileSync(path.join(root, f), 'latin1')
    assert.equal((s.match(/(?<!\r)\n/g) || []).length, 0, f + ' 有裸 LF')
    assert.equal((s.match(/\r\r\n/g) || []).length, 0, f + ' 有双 CR')
  }
})
