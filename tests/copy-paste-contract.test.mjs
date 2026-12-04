/**
 * v0.16.0 复制 / 粘贴链路的源码契约 + 前端纯函数回归。
 *
 * 钉死三条会真出事的规则：
 *   ① 系统剪贴板读写必须走 PowerShell 的 FileDropList，且中文路径走 UTF-8 临时文件；
 *   ② paste 事件没给 File 时也要**同步** preventDefault，异步读剪贴板才有机会跑；
 *   ③ 非图片且拿不到磁盘路径的 Blob 不能塞进 images，否则短路、永远粘不了音视频。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const client = fs.readFileSync(path.join(ROOT, 'client.js'), 'utf8')
const http = fs.readFileSync(path.join(ROOT, 'host/http.js'), 'utf8')
const clip = fs.readFileSync(path.join(ROOT, 'host/clipboard.js'), 'utf8')

/** 按大括号配平切出 client.js 里的真函数（不是复制品）。 */
function sliceFn(src, name) {
  const start = src.indexOf(`function ${name}(`)
  assert.ok(start >= 0, `找不到函数：${name}`)
  let i = src.indexOf('{', start)
  let depth = 0
  for (; i < src.length; i += 1) {
    if (src[i] === '{') depth += 1
    else if (src[i] === '}') {
      depth -= 1
      if (depth === 0) { i += 1; break }
    }
  }
  return src.slice(start, i)
}

const filePathOf = new Function(`${sliceFn(client, 'filePathOf')}\nreturn filePathOf`)()
const extractFromPasteEvent = new Function(
  'filePathOf',
  `${sliceFn(client, 'extractFromPasteEvent')}\nreturn extractFromPasteEvent`,
)(filePathOf)
const isPlainTextPaste = new Function(`${sliceFn(client, 'isPlainTextPaste')}\nreturn isPlainTextPaste`)()

test('Host：三个新 op 全部就位且各司其职', () => {
  assert.match(http, /op === 'copyAssets'/, '缺少 copyAssets')
  assert.match(http, /op === 'clipboardFiles'/, '缺少 clipboardFiles')
  assert.match(http, /op === 'pasteFiles'/, '缺少 pasteFiles')
  assert.match(http, /resolveSourceUnderRoots\(opts, rel\)/, 'copyAssets 必须由 Host 解析 roots 内相对路径')
  assert.match(http, /internalClipboardPaths\(\)/, 'clipboardFiles 必须有内部剪贴板兜底')
  assert.match(http, /pasteFilesIntoDir\(srcs, dir, root\)/, 'pasteFiles 必须走可测模块')
  assert.match(http, /listCache\.clear\(\)/, '落盘后必须清列表缓存')
})

test('Host：剪贴板桥接的编码与多文件防合并', () => {
  assert.match(clip, /Get-Clipboard -Format FileDropList/, '读走 FileDropList')
  assert.match(clip, /Set-Clipboard -LiteralPath/, '写走 LiteralPath（不用通配符展开）')
  assert.match(clip, /-EncodedCommand/, '命令必须 UTF-16LE base64，避免中文/引号被拆')
  assert.match(clip, /UTF8Encoding\(\$false\)/, '路径列表必须走 UTF-8 无 BOM 临时文件')
  assert.match(clip, /foreach \(\$x in \$raw\)/, '必须逐项展开集合，不能用 ForEach-Object 把多路径拼成一行')
  assert.match(clip, /2 \* 1024 \* 1024 \* 1024/, '保留 2GB 上限')
  assert.match(clip, /INTERNAL_TTL_MS/, '内部兜底必须有时效，防幽灵粘贴')
})

test('前端：同步拦截 + 纯文本放行 + 系统剪贴板兜底', () => {
  const docStart = client.indexOf('const onDocPaste = (event) => {')
  const docEnd = client.indexOf('document.addEventListener(\'paste\'', docStart)
  assert.ok(docStart > 0 && docEnd > docStart, '找不到 document 级 paste 监听')
  const block = client.slice(docStart, docEnd)
  assert.match(block, /hoveringRef\.current !== true/, '保留 hover 门控')
  assert.match(block, /tag === 'input'/, '保留焦点门控，不抢对话输入框')
  assert.match(block, /isPlainTextPaste\(event\.clipboardData\)/, '纯文本必须放行')
  const preventAt = block.indexOf('event.preventDefault()')
  const asyncAt = block.indexOf('void doPasteEvent')
  assert.ok(preventAt > 0 && preventAt < asyncAt, 'preventDefault 必须在异步调用之前同步执行')
  assert.match(block, /defaultPrevented/, '避免 body / document 两层重复粘贴')

  assert.ok(
    client.indexOf('const pasteFromClipboard =') > 0 &&
    client.indexOf('const pasteFromClipboard =') < client.indexOf('const doPasteEvent ='),
    'pasteFromClipboard 必须定义在 doPasteEvent 前，否则依赖数组 TDZ 白屏',
  )
  assert.match(client, /callHost\('clipboardFiles'\)/, 'Ctrl+V 兜底要读系统剪贴板文件列表')
  assert.match(client, /callHost\('pasteFiles', \{/, '批量落盘走 pasteFiles')
})

test('前端：单文件 / 批量复制入口与中英文案', () => {
  assert.match(client, /onCopyFile !== undefined/, '右键菜单要有复制文件入口')
  // 2026-11-25 起：批量选中时复制整批，否则单张；断言覆盖两个分支
  assert.match(client, /onCopyFile: \(\) => \{/, '右键复制文件入口不能丢')
  assert.match(client, /doCopyAssets\(selected\.size > 1 && selected\.has\(curRel\) \? \[\.\.\.selected\] : \[curRel\]\)/,
    '单张 / 整批两个分支都要在')
  assert.match(client, /data-gallery-batch-copy/, '批量条要有复制所选按钮')
  assert.match(client, /doCopyAssets\(\[\.\.\.selected\]\)/, '批量复制把整个选中集合交出去')
  assert.match(client, /callHost\('copyAssets', \{ paths \}\)/, '复制只交相对路径，不拼绝对路径')
  const zh = ['ctxCopyFile', 'batchCopyFiles', 'copyOk', 'copyOkInternal', 'copyFailed', 'pasteFilesOk']
  for (const k of zh) {
    const hits = client.split(new RegExp(`^      ${k}:`, 'm')).length - 1
    assert.equal(hits, 2, `文案 ${k} 必须中英各一份（实际 ${hits}）`)
  }
})

test('isPlainTextPaste：只有真·纯文本才放行', () => {
  assert.equal(isPlainTextPaste({ types: ['text/plain'], getData: () => 'hello' }), true)
  assert.equal(isPlainTextPaste({ types: ['text/plain', 'Files'], getData: () => 'x' }), false)
  assert.equal(isPlainTextPaste({ types: ['Files'], getData: () => '' }), false)
  assert.equal(isPlainTextPaste({ types: [], getData: () => '' }), false)
  assert.equal(isPlainTextPaste(null), false)
})

test('extractFromPasteEvent：非图片无路径不再误入 images', () => {
  const prev = globalThis.require
  delete globalThis.require // 让 filePathOf 三条路都拿不到路径
  try {
    const items = [
      { kind: 'file', getAsFile: () => ({ name: '片.mp4', type: 'video/mp4' }) },
      { kind: 'file', getAsFile: () => ({ name: '图.dwg', type: 'application/acad' }) },
      { kind: 'file', getAsFile: () => ({ name: 'shot.png', type: 'image/png' }) },
      { kind: 'file', getAsFile: () => ({ name: 'no-mime.png', type: '' }) },
    ]
    const out = extractFromPasteEvent({ items })
    assert.equal(out.files.length, 0)
    assert.equal(out.images.length, 2, '只有图片 / 无 MIME 的 Blob 进 images')
    assert.deepEqual(out.images.map((f) => f.name), ['shot.png', 'no-mime.png'])
  } finally {
    if (prev !== undefined) globalThis.require = prev
  }
})
