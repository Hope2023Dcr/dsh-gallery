/**
 * 2026-12-02：会话日志证据 → 本次产出 / 引用资料 的分类契约。
 *
 * 重点锁住三件事：
 *   ① 脚本 content 里写出的路径算产出，即使同一张图随后被 read_image 自检；
 *   ② 只被 read_image 读过、没有写出证据的图算引用；
 *   ③ present 过的文件算产出（最终成稿），不是引用。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { collectSessionOutsideAssets } from '../host/scan.js'

function fixture() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-outside-'))
  const roots = path.join(base, 'roots')
  fs.mkdirSync(roots, { recursive: true })
  const start = Date.now() - 60_000
  const generated = path.join(base, 'generated.png')
  const delivered = path.join(base, 'delivered.png')
  const reference = path.join(base, 'case-ref.png')
  // 脚本按输入名拼出来的文件：日志里只有 read_image 一条证据，没有任何字面写出路径。
  const nameDerived = path.join(base, 'shop-test_标准中餐_通道900.png')
  for (const p of [generated, delivered, reference, nameDerived]) fs.writeFileSync(p, Buffer.alloc(2048, 7))
  // 真引用是「会话开始前就存在」的老文件，mtime 必须落在会话起点之前。
  const old = new Date(start - 3_600_000)
  fs.utimesSync(reference, old, old)

  const rows = [
    { type: 'session', cwd: base, createdAt: start },
    {
      type: 'tool/call', time: start + 1000,
      data: { name: 'write', arguments: JSON.stringify({ content: `out = r"${generated}"\nimg.save(out)\n` }) },
    },
    {
      type: 'tool/call', time: start + 2000,
      data: { name: 'read_image', arguments: JSON.stringify({ file_path: generated }) },
    },
    {
      type: 'tool/call', time: start + 3000,
      data: { name: 'read_image', arguments: JSON.stringify({ file_path: reference }) },
    },
    {
      type: 'tool/call', time: start + 3500,
      data: { name: 'read_image', arguments: JSON.stringify({ file_path: nameDerived }) },
    },
    {
      type: 'tool/call', time: start + 4000,
      data: { name: 'present', arguments: JSON.stringify({ files: [{ path: delivered }] }) },
    },
  ]
  return {
    base, roots, start, generated, delivered, reference, nameDerived,
    logText: rows.map((r) => JSON.stringify(r)).join('\n'),
  }
}

test('脚本写出 + 自检图算产出，不算引用', async () => {
  const fx = fixture()
  const { produced, references } = await collectSessionOutsideAssets(fx.logText, [fx.roots], fx.start, [])
  const names = produced.map((x) => x.name)
  assert.ok(names.includes('generated.png'), '脚本 content 里的输出路径必须算产出')
  assert.ok(!references.some((x) => x.name === 'generated.png'), '自检读过的产出不能算引用')
})

test('只读过的外部图算引用，present 过的算产出', async () => {
  const fx = fixture()
  const { produced, references } = await collectSessionOutsideAssets(fx.logText, [fx.roots], fx.start, [])
  assert.ok(references.some((x) => x.name === 'case-ref.png' && x.origin === 'reference'), '纯读图要进引用资料')
  const d = produced.find((x) => x.name === 'delivered.png')
  assert.ok(d !== undefined, 'present 过的文件要进本次产出')
  assert.equal(d.category, 'final')
  assert.equal(d.origin, 'produced')
})

test('会话期间新出现、只被读过的图算本次产出，不算引用', async () => {
  const fx = fixture()
  const { produced, references } = await collectSessionOutsideAssets(fx.logText, [fx.roots], fx.start, [])
  const p = produced.find((x) => x.name === 'shop-test_标准中餐_通道900.png')
  assert.ok(p !== undefined, '脚本按输入名拼出来的文件是本次新产出，必须进产出区')
  assert.equal(p.origin, 'produced')
  assert.ok(
    !references.some((x) => x.name === 'shop-test_标准中餐_通道900.png'),
    '同一文件不能既算产出自又算引用')
  assert.ok(
    references.some((x) => x.name === 'case-ref.png'),
    '会话开始前就存在的老参考图仍必须留在引用区')
})

test('2026-12-03 收紧：会话期间新出现、日志零提及的文件不算产出（老板的 WeightMap 场景）', async () => {
  const fx = fixture()
  const bossFile = path.join(fx.base, 'WeightMap_03.png')
  fs.writeFileSync(bossFile, Buffer.alloc(2048, 9))
  const { produced, references } = await collectSessionOutsideAssets(fx.logText, [fx.roots], fx.start, [])
  assert.ok(!produced.some((x) => x.name === 'WeightMap_03.png'),
    'agent 干活期间老板自己放进工作目录的文件不是 agent 产出')
  assert.ok(!references.some((x) => x.name === 'WeightMap_03.png'),
    '日志零提及的文件也不该进引用资料')
})

