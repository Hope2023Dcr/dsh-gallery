/**
 * 2026-12-01：「对话交付」分区的数据源测试。
 *
 * 背景：助手用 present 交付的文件若落在产出根之外，产出台一律丢弃
 * （scan.js 的 ownerRoot === null 判断），老板在对话里看到的图反而找不到。
 *
 * 新口径：直接读宿主日志里的 deliverables/presented 结构化记录，
 * 只收「媒体扩展名 + 文件真实存在 + 本会话内交付 + 产出根之外」的文件，
 * 只读展示，不进全局资产。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { extractPresentedDeliveries } from '../host/scan.js'

const EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.mp4', '.mp3', '.wav'])

function fixture() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-delivered-'))
  const root = path.join(base, '产出根')
  const outside = path.join(base, '技能目录')
  fs.mkdirSync(root, { recursive: true })
  fs.mkdirSync(outside, { recursive: true })
  const inRoot = path.join(root, 'cover.png')
  const outImg = path.join(outside, 'nine-styles.jpg')
  const outNote = path.join(outside, 'note.md')
  for (const p of [inRoot, outImg, outNote]) fs.writeFileSync(p, Buffer.alloc(2048, 1))
  return { base, root, outside, inRoot, outImg, outNote }
}

function logText(fx, at) {
  return [
    JSON.stringify({ type: 'session', version: 4, id: 'session-x', createdAt: at - 60_000 }),
    JSON.stringify({
      type: 'deliverables/presented', time: at,
      data: {
        turn: 1, callId: 'c1', files: [
          { path: fx.inRoot, description: 'inside-root' },
          { path: fx.outImg, description: 'nine styles' },
          { path: fx.outNote, description: 'a note' },
          { path: path.join(fx.base, 'missing.png'), description: 'gone' },
        ],
      },
    }),
    JSON.stringify({
      type: 'deliverables/presented', time: at + 1000,
      data: {
        turn: 2, callId: 'c2', files: [
          { path: fx.outImg, description: 'presented again' },
        ],
      },
    }),
  ].join('\n')
}

test('D1 产出根外的图片进交付分区，带说明与绝对路径', () => {
  const fx = fixture()
  const at = Date.now() - 5000
  const out = extractPresentedDeliveries(logText(fx, at), [fx.root], EXTS, 0)
  assert.equal(out.length, 1)
  assert.equal(out[0].name, 'nine-styles.jpg')
  assert.equal(out[0].absPath, fx.outImg)
  assert.equal(out[0].description, 'presented again')
  assert.equal(out[0].extension, '.jpg')
  assert.equal(out[0].mediaType, 'image')
  assert.equal(out[0].size, 2048)
})

test('D2 产出根内的文件不重复进交付分区', () => {
  const fx = fixture()
  const out = extractPresentedDeliveries(logText(fx, Date.now()), [fx.root], EXTS, 0)
  assert.equal(out.some((x) => x.absPath === fx.inRoot), false)
})

test('D3 非媒体扩展名（md）不收', () => {
  const fx = fixture()
  const out = extractPresentedDeliveries(logText(fx, Date.now()), [fx.root], EXTS, 0)
  assert.equal(out.some((x) => x.absPath === fx.outNote), false)
})

test('D4 文件已不存在不收', () => {
  const fx = fixture()
  const out = extractPresentedDeliveries(logText(fx, Date.now()), [fx.root], EXTS, 0)
  assert.equal(out.some((x) => x.absPath.endsWith('missing.png')), false)
})

test('D5 同一文件 present 两次只留一条', () => {
  const fx = fixture()
  const out = extractPresentedDeliveries(logText(fx, Date.now()), [fx.root], EXTS, 0)
  assert.equal(out.filter((x) => x.absPath === fx.outImg).length, 1)
})

test('D6 会话开始之后的交付才认，早于开始的不认', () => {
  const fx = fixture()
  const at = Date.now() - 5000
  const text = logText(fx, at)
  assert.equal(extractPresentedDeliveries(text, [fx.root], EXTS, at - 1000).length, 1)
  assert.equal(extractPresentedDeliveries(text, [fx.root], EXTS, at + 5000).length, 0)
})

test('D7 relPath 是稳定唯一键，绝不拿产出根去拼它', () => {
  const fx = fixture()
  const out = extractPresentedDeliveries(logText(fx, Date.now()), [fx.root], EXTS, 0)
  assert.ok(out[0].relPath.startsWith('@@delivery@@'))
  assert.equal(decodeURIComponent(out[0].relPath.slice('@@delivery@@'.length)), fx.outImg)
  assert.equal(out[0].deliveryAbs, fx.outImg)
})
