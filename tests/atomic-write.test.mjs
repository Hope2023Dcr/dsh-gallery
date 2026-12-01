/**
 * 原子写与 tmp 清扫（2026-11-19）
 *
 * 背景：五个落盘模块原先各自写「writeFile(tmp) → rename」，失败时都不清 tmp。
 * 实测 ~/.dsh 里积了 54 个残留、持续 5 天。这里钉死三条：
 *   1. 成功路径不留 tmp；
 *   2. 失败路径（rename 挂）也必须把 tmp 删掉，且原始错误要抛出来；
 *   3. 清扫只清「本模块命名格式」且超过 1 小时的，别的一律不碰。
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { promises as fsp } from 'node:fs'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { writeFileAtomic, sweepStaleTmp } from '../host/atomic.js'

function tmpDir(tag) {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-atomic-' + tag + '-'))
}

const tmpLeft = async (dir) => (await fsp.readdir(dir)).filter((n) => /\.tmp-\d+-/.test(n))

test('A1 原子写正常路径：内容写对，且不留 tmp', async () => {
  const dir = tmpDir('ok')
  const file = path.join(dir, 'sub', 'state.json')
  await writeFileAtomic(file, '{"a":1}')
  assert.equal(await fsp.readFile(file, 'utf8'), '{"a":1}')
  assert.deepEqual(await tmpLeft(dir), [], '成功路径不得留下 tmp')
  // 顺带确认 mkdir recursive 生效（sub 目录原本不存在）
  assert.ok(fs.existsSync(file))
})

test('A2 原子写失败路径：rename 挂掉时抛出原错误，且 tmp 已删干净', async () => {
  const dir = tmpDir('fail')
  const target = path.join(dir, 'boom')
  // 目标是个非空目录 → rename(file, dir) 在 Windows / POSIX 上都会失败
  await fsp.mkdir(target)
  await fsp.writeFile(path.join(target, 'keep.txt'), 'x')

  await assert.rejects(() => writeFileAtomic(target, 'hello'), '失败必须抛出，不能吞掉')
  assert.deepEqual(await tmpLeft(dir), [], '失败后必须清掉 tmp（这是本次修的核心）')
})

test('A3 sweepStaleTmp：清超龄的，留下新的，无关文件不碰', async () => {
  const dir = tmpDir('sweep')
  const oldTmp = path.join(dir, 'a.json.tmp-111-abc123-xyz789')
  const newTmp = path.join(dir, 'b.json.tmp-111-def456-uvw012')
  const other = path.join(dir, 'notes.txt')
  await fsp.writeFile(oldTmp, 'old')
  await fsp.writeFile(newTmp, 'new')
  await fsp.writeFile(other, 'keep me')

  const twoHoursAgo = new Date(Date.now() - 2 * 3600 * 1000)
  await fsp.utimes(oldTmp, twoHoursAgo, twoHoursAgo)

  const r = await sweepStaleTmp(dir)
  assert.equal(r.scanned, 2, '只统计符合命名格式的 tmp')
  assert.equal(r.removed, 1, '只清超龄的那个')
  assert.ok(!fs.existsSync(oldTmp), '2 小时前的残留应删掉')
  assert.ok(fs.existsSync(newTmp), '刚写的不能删（可能正在写）')
  assert.ok(fs.existsSync(other), '不是本模块命名的文件一律不碰')
})

test('A4 sweepStaleTmp：目录不存在时静默返回，不抛错', async () => {
  const r = await sweepStaleTmp(path.join(tmpDir('none'), 'no-such-dir'))
  assert.deepEqual(r, { scanned: 0, removed: 0 })
})
