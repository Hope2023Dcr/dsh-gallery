/**
 * 2026-11-24 回归：卡片缩略图不能因为「取图那一刻文件还没写完」就永久显示「无法加载」。
 *
 * 老板实测：分叉会话刚生成的 1312×736 RGBA PNG，卡片显示「无法加载」，
 * 点开查看器却能看大图——图本身没坏，是缩略图那次 fetch/decode 撞上了写入窗口。
 * 修法两层：失败重试两次 + 解码失败退回原图 Blob（查看器同款 <img> 路径）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// 2026-12-03 换机：原先硬编码旧机源码目录 G:/DSH产出/...，换机后必然 ENOENT。
// 改为按本文件位置推算仓库根，任何机器、任何盘符都能跑。
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const client = fs.readFileSync(path.join(ROOT, 'client.js'), 'utf8')

test('① 取图失败先重试两次，不是一次失败就永久占位', () => {
  assert.match(client, /const run = \(attempt = 0\) => \{/, '入口要带重试计数')
  assert.match(client, /if \(attempt < 2\) \{[\s\S]{0,180}started = false/, '重试前要解开 started 闸门')
  assert.match(client, /retryTimer = setTimeout\(\(\) => run\(attempt \+ 1\), 1500 \* \(attempt \+ 1\)\)/,
    '重试要递增退避，避免同一瞬间再撞一次')
  assert.doesNotMatch(client,
    /\.catch\(\(error\) => \{\s*if \(cancelled \|\| controller\.signal\.aborted\) return\s*setState\(\{ status: 'failed'/,
    '旧的「一次失败直接 failed」不能回来')
})

test('② 解码失败退回原图 Blob，不直接显示「无法加载」', () => {
  assert.match(client, /try \{\s*const thumb = await makeScaled\(blob, THUMB_SIZE, true\)/,
    '缩略图生成要单独包 try，别和取图失败混在一起')
  assert.match(client, /catch \(decodeError\) \{[\s\S]{0,320}URL\.createObjectURL\(blob\)/,
    '解码失败要拿原图 blob 造 URL')
  assert.match(client, /setState\(\{ status: 'ready', url, thumbFallback: true \}\)/,
    '兜底后仍走 ready 分支显示图片')
  assert.match(client, /'data-gallery-thumb-raw': state\.thumbFallback \? '1' : undefined/,
    '兜底路径要留可测的 DOM 标记')
})

test('③ 清理要覆盖重试定时器与兜底 URL，防止卸载后 setState / 泄漏', () => {
  assert.match(client, /if \(retryTimer !== null\) clearTimeout\(retryTimer\)/, '卸载要清重试定时器')
  assert.match(client, /if \(sourceUrl !== null\) URL\.revokeObjectURL\(sourceUrl\)/, '兜底 URL 也要回收')
  assert.match(client, /if \(cancelled\) \{ URL\.revokeObjectURL\(url\); return \}/,
    '兜底 URL 建好后发现已卸载要立刻回收')
})
