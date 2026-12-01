/**
 * v0.16.0 粘贴入口的剪贴板解析回归。
 *
 * 钉死一条会真出事的契约：**Electron 32+ 已移除 `File.prototype.path`**，
 * 而 DSH 宿主是 Electron 44。只判 `file.path` 会让「从资源管理器复制的文件」
 * 全部落进「当图片读」的分支 → 非图片一律失败。必须走
 * `webUtils.getPathForFile(file)`。
 *
 * 这里把 client.js 里的真函数切出来跑（不是复制品），三条取路径的档位都覆盖。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const client = fs.readFileSync(path.join(ROOT, 'client.js'), 'utf8')

/** 按大括号配平切出函数源码（client.js 里的函数有缩进，不能只找行首 }）。 */
function sliceFn(src, name) {
  const start = src.indexOf(`function ${name}(`)
  assert.ok(start >= 0, `找不到函数：${name}`)
  let i = src.indexOf('{', start)
  assert.ok(i > start, `函数体异常：${name}`)
  let depth = 0
  for (; i < src.length; i += 1) {
    const ch = src[i]
    if (ch === '{') depth += 1
    else if (ch === '}') {
      depth -= 1
      if (depth === 0) { i += 1; break }
    }
  }
  return src.slice(start, i)
}

const filePathOf = new Function(`${sliceFn(client, 'filePathOf')}\nreturn filePathOf`)()
// extractFromPasteEvent 内部依赖 filePathOf —— 切出来的是裸函数，得把它注进去
const extractFromPasteEvent = new Function(
  'filePathOf',
  `${sliceFn(client, 'extractFromPasteEvent')}\nreturn extractFromPasteEvent`,
)(filePathOf)

test('filePathOf：老 Electron 的 file.path 优先', () => {
  assert.equal(filePathOf({ path: 'D:/a/b.png' }), 'D:/a/b.png')
})

test('filePathOf：无 file.path 时走 webUtils.getPathForFile', () => {
  const prev = globalThis.require
  globalThis.require = () => ({ webUtils: { getPathForFile: () => 'C:/Users/x/Desktop/图.png' } })
  try {
    assert.equal(filePathOf({ path: undefined, name: '图.png' }), 'C:/Users/x/Desktop/图.png')
  } finally {
    if (prev === undefined) delete globalThis.require
    else globalThis.require = prev
  }
})

test('filePathOf：两条路都不通返回空串，不抛', () => {
  const prev = globalThis.require
  delete globalThis.require
  try {
    assert.equal(filePathOf({ name: 'x.png', type: 'image/png' }), '')
    assert.equal(filePathOf(null), '')
  } finally {
    if (prev !== undefined) globalThis.require = prev
  }
})

test('extractFromPasteEvent：有路径进 files，无路径的图进 images', () => {
  const prev = globalThis.require
  globalThis.require = () => ({ webUtils: { getPathForFile: (f) => (f.name === 'a.pdf' ? 'D:/tmp/a.pdf' : '') } })
  try {
    const items = [
      { kind: 'string', getAsFile: () => null },
      { kind: 'file', getAsFile: () => ({ name: 'a.pdf', type: 'application/pdf' }) },
      { kind: 'file', getAsFile: () => ({ name: 'shot.png', type: 'image/png' }) },
    ]
    const out = extractFromPasteEvent({ items })
    assert.equal(out.files.length, 1)
    assert.equal(out.files[0].path, 'D:/tmp/a.pdf')
    assert.equal(out.files[0].name, 'a.pdf')
    assert.equal(out.images.length, 1)
    assert.equal(out.images[0].name, 'shot.png')
  } finally {
    if (prev === undefined) delete globalThis.require
    else globalThis.require = prev
  }
})

test('extractFromPasteEvent：空/异常输入不抛', () => {
  assert.deepEqual(extractFromPasteEvent(null), { images: [], files: [] })
  assert.deepEqual(extractFromPasteEvent({}), { images: [], files: [] })
  const bad = extractFromPasteEvent({ items: [{ kind: 'file', getAsFile: () => { throw new Error('boom') } }] })
  assert.equal(bad.images.length + bad.files.length, 0)
})
