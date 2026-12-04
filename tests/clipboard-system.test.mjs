/**
 * v0.16.0 系统剪贴板文件列表 + 批量落盘（真机 / 真文件）。
 *
 * 为什么必须有这个测试：Chromium 的 paste 事件拿不到「资源管理器复制的文件」，
 * 只能靠 PowerShell 的 CF_HDROP。之前的实现只测过纯函数，没测过真链路，
 * 结果 `Get-Clipboard | ForEach-Object` 把多个路径空格拼成一行都没发现。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

import {
  readClipboardFilePaths, writeClipboardFilePaths,
  internalClipboardPaths, pasteFilesIntoDir,
} from '../host/clipboard.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const IS_WIN = process.platform === 'win32'

function clearClipboard() {
  if (!IS_WIN) return
  spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', 'Set-Clipboard -Value ""'], { windowsHide: true })
}

test('系统剪贴板：多文件写入 → 跨进程逐项读回（中文路径不乱码）', async () => {
  const saved = IS_WIN ? await readClipboardFilePaths() : []
  const probes = [
    path.join(ROOT, 'package.json'),
    path.join(ROOT, 'CHANGELOG.md'),
    path.join(ROOT, 'host', 'clipboard.js'),
  ]
  try {
    const w = await writeClipboardFilePaths(probes)
    assert.equal(w.ok, true)
    assert.equal(w.count, 3)
    if (IS_WIN) assert.equal(w.mode, 'system', 'Windows 本机应能写系统剪贴板；internal 说明 PowerShell 失败了')

    const back = await readClipboardFilePaths()
    assert.equal(back.length, 3, '必须逐项读回 3 个路径，不能被空格拼成一行')
    for (let i = 0; i < probes.length; i += 1) {
      const got = path.resolve(back[i])
      assert.equal(got.toLowerCase(), path.resolve(probes[i]).toLowerCase(), `第 ${i} 项路径不一致`)
      await assert.doesNotReject(fs.access(got), '读回的路径必须真实存在')
    }
    assert.equal(internalClipboardPaths().length, 3, '内部兜底也要同步写入')

    const one = await writeClipboardFilePaths([probes[0]])
    assert.equal(one.count, 1)
    assert.equal((await readClipboardFilePaths()).length, 1)

    const empty = await writeClipboardFilePaths([])
    assert.equal(empty.ok, false)
    assert.equal(empty.mode, 'none')
  } finally {
    // 不污染老板的剪贴板
    if (saved.length > 0) await writeClipboardFilePaths(saved)
    else clearClipboard()
  }
})

test('pasteFilesIntoDir：任意类型批量落盘、重名不覆盖、坏路径单独报错', async () => {
  const base = path.join(os.tmpdir(), 'dsh-gallery-paste-' + process.pid + '-' + Date.now().toString(36))
  const src = path.join(base, 'src')
  const dst = path.join(base, 'dst')
  await fs.mkdir(src, { recursive: true })
  await fs.mkdir(dst, { recursive: true })

  const names = ['宣传片.mp4', '口播.MP3', '平面布置.dwg', '封面.png']
  const bodies = ['VIDEO-BYTES', 'AUDIO-BYTES', 'CAD-BYTES', 'PNG-BYTES']
  for (let i = 0; i < names.length; i += 1) {
    await fs.writeFile(path.join(src, names[i]), bodies[i], 'utf8')
  }
  // 目标目录已存在同名文件：粘贴必须产生 -2 副本，绝不能覆盖原件
  await fs.writeFile(path.join(dst, '封面.png'), 'ORIGINAL-DO-NOT-TOUCH', 'utf8')
  // 源文件故意设成很旧的 mtime（2020-01-01）：验证粘贴后时间戳被刷新。
  // 不刷新的话 Windows 的 CopyFile 会保留旧 mtime，画廊 global 视图按时间窗
  // 过滤，刚粘进来的旧素材会「看不到」——这是 2026-11-13 自检发现的真 bug。
  const ancient = new Date('2020-01-01T00:00:00Z')
  for (const n of names) await fs.utimes(path.join(src, n), ancient, ancient)

  try {
    const srcPaths = names.map((n) => path.join(src, n))
    srcPaths.push(path.join(src, '不存在.mp4')) // 缺失文件
    srcPaths.push(src)                          // 目录（应被拒）

    const out = await pasteFilesIntoDir(srcPaths, dst, base)
    assert.deepEqual(out.files.map((f) => f.name).sort(), ['口播.MP3', '宣传片.mp4', '平面布置.dwg', '封面-2.png'].sort())
    assert.equal(out.failed.length, 2, '缺失文件 + 目录应各记一条失败，不影响其余文件')
    assert.equal(await fs.readFile(path.join(dst, '封面.png'), 'utf8'), 'ORIGINAL-DO-NOT-TOUCH', '不得覆盖已有文件')
    assert.equal(await fs.readFile(path.join(dst, '封面-2.png'), 'utf8'), 'PNG-BYTES')
    assert.equal(await fs.readFile(path.join(dst, '宣传片.mp4'), 'utf8'), 'VIDEO-BYTES', '音视频必须原样复制')
    assert.equal(await fs.readFile(path.join(dst, '口播.MP3'), 'utf8'), 'AUDIO-BYTES', '大写扩展名要保持')
    for (const f of out.files) {
      assert.equal(f.relPath.startsWith('dst'), true, 'relPath 应相对传入的 root，且落在 dst 下')
      assert.equal(path.resolve(f.absPath).startsWith(path.resolve(dst)), true)
      const st = await fs.stat(f.absPath)
      assert.ok(
        Math.abs(Date.now() - st.mtimeMs) < 120000,
        `${f.name} 的 mtime 未刷新（${st.mtime.toISOString()}）：粘贴后应是「现在」`,
      )
    }

    // 再粘一次：继续自增到 -3，幂等且不覆盖
    const again = await pasteFilesIntoDir([path.join(src, '封面.png')], dst, base)
    assert.equal(again.files[0].name, '封面-3.png')
  } finally {
    await fs.rm(base, { recursive: true, force: true })
  }
})
