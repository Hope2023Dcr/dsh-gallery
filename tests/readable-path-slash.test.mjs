/**
 * 2026-12-03 文件卡「有的有预览、有的没预览」回归。
 *
 * 老板实测：同一屏里 md/dxf 有预览，txt/dwg/scr 只有占位；全局资产的文件视图
 * 更是一片占位。根因不是预览链路，而是 `isInside()` 的分隔符比较：
 * 配置里的根写成 `G:/DSH产出`（正斜杠），`path.resolve()` 产出 `G:\DSH产出\...`
 * （反斜杠），旧实现拿两种形态直接做前缀比较，恒判「不在根内」，
 * raw / preview 于是全部 404。
 *
 * 这里只锁两件不能回退的事：
 *   1. isInside 必须对「两种分隔符混用」一致判真，且不能让 G: 吞掉 G:\其他目录；
 *   2. resolveReadable 在 `G:/...` 形态的根下，用相对路径必须能真的读到文件。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { isInside } from '../host/fsutil.js'
import { resolveReadable } from '../host/media.js'

test('S1 混合分隔符必须判真（本次真因）', () => {
  assert.equal(isInside('G:/DSH产出', 'G:\\DSH产出\\a\\b.md'), true)
  assert.equal(isInside('G:\\DSH产出', 'G:/DSH产出/a/b.md'), true)
  assert.equal(isInside('G:/DSH产出/', 'G:\\DSH产出\\a.md'), true)
  assert.equal(isInside('g:/dsh产出', 'G:\\DSH产出\\A.MD'), true)
})

test('S2 盘符与目录边界不能被放宽', () => {
  // 同为 G 盘但不同目录 —— 绝不能被判在根内
  assert.equal(isInside('G:/DSH产出', 'G:/DSH产出X/a.md'), false)
  assert.equal(isInside('G:/DSH产出', 'G:/DSH任务文件/a.md'), false)
  // 盘根只能匹配本盘
  assert.equal(isInside('G:/', 'G:/a.md'), true)
  assert.equal(isInside('G:/', 'H:/a.md'), false)
  assert.equal(isInside('G:', 'G:/a.md'), true)
})

test('S3 正斜杠根 + 相对路径必须真的读到文件', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dg-slash-'))
  try {
    const sub = path.join(dir, 'out')
    fs.mkdirSync(sub)
    const file = path.join(sub, 'note.txt')
    fs.writeFileSync(file, 'hello')
    // 根用正斜杠书写（老板配置里的真实形态），Windows 下 path.resolve 会产出反斜杠
    const slashRoot = dir.replace(/\\/g, '/')
    const found = await resolveReadable([slashRoot], 'out/note.txt', { maxImageBytes: 1e6 }, 1e6)
    assert.ok(found !== null, '正斜杠根下必须能解析相对路径')
    assert.equal(path.resolve(found.absolute), path.resolve(file))
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('S4 越界相对路径仍被拒绝', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dg-slash-'))
  try {
    const found = await resolveReadable([dir.replace(/\\/g, '/')], '../escape.txt', { maxImageBytes: 1e6 }, 1e6)
    assert.equal(found, null)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
