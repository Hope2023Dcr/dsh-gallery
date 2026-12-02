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
  for (const p of [generated, delivered, reference]) fs.writeFileSync(p, Buffer.alloc(2048, 7))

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
      type: 'tool/call', time: start + 4000,
      data: { name: 'present', arguments: JSON.stringify({ files: [{ path: delivered }] }) },
    },
  ]
  return { base, roots, start, generated, delivered, reference, logText: rows.map((r) => JSON.stringify(r)).join('\n') }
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
