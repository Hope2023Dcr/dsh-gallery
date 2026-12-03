/**
 * 2026-12-03：图纸 / PDF 预览与临时文件过滤。
 *
 * 老板实测三处问题：
 *   ① 「本次产出」第一张是 18cf6cb5-….tmp —— 工具写文件的临时页，不是产出；
 *   ② 点 dwg / dxf 卡片进的是图片查看器，一片空白（交付分区漏了文档预览分支）；
 *   ③ pdf 完全没接（宿主 contentTypeFor 没有 pdf，前端也没走 raw）。
 *
 * 这里锁住：临时后缀不进产出、三个格式都由文档预览接管、pdf 走原生阅读器。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { zstdCompressSync } from 'node:zlib'
import { scanGallery } from '../host/scan.js'
import { contentTypeFor } from '../host/media.js'

const ROOT = fileURLToPath(new URL('../', import.meta.url))
const CLIENT = fs.readFileSync(path.join(ROOT, 'client.js'), 'utf8')
const SCAN = fs.readFileSync(path.join(ROOT, 'host', 'scan.js'), 'utf8')

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')

function makeFixture() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-doc-'))
  const outRoot = path.join(base, '产出根')
  fs.mkdirSync(outRoot, { recursive: true })
  const work = path.join(base, '工作目录')
  fs.mkdirSync(work, { recursive: true })

  const png = path.join(work, '出图.png')
  const tmp = path.join(work, '18cf6cb5-ad27-419f-b98a-9d56c53a914f.tmp')
  const dwg = path.join(work, '平面图.dwg')
  const pdf = path.join(work, '方案.pdf')
  fs.writeFileSync(png, PNG)
  fs.writeFileSync(tmp, 'partial write')
  fs.writeFileSync(dwg, 'AC1032 fake dwg body')
  fs.writeFileSync(pdf, '%PDF-1.4 fake pdf body')

  const sessGroup = path.join(base, 'grp')
  const sessDir = path.join(sessGroup, 'g', 'session-doc')
  fs.mkdirSync(sessDir, { recursive: true })
  const start = Date.now() - 60_000
  const lines = [
    JSON.stringify({ type: 'session', version: 4, id: 'session-doc', cwd: work, createdAt: start }),
    JSON.stringify({
      type: 'tool/call',
      time: start + 3_000,
      data: {
        name: 'present',
        arguments: JSON.stringify({ files: [{ path: png }, { path: tmp }, { path: dwg }, { path: pdf }] }),
      },
    }),
  ].join('\n')
  fs.writeFileSync(path.join(sessDir, 'session.v4.jsonl.zstd'), zstdCompressSync(Buffer.from(lines, 'utf8')))

  const settingsFile = path.join(base, 'settings.json')
  fs.writeFileSync(settingsFile, JSON.stringify({ roots: [outRoot.replace(/\\/g, '/')] }))
  return { base, outRoot, sessGroup, settingsFile, png, tmp, dwg, pdf }
}

test('D1 临时后缀不进本次产出，正常文件照收', async () => {
  const f = makeFixture()
  try {
    const cfg = {
      roots: [f.outRoot.replace(/\\/g, '/')],
      settingsFile: f.settingsFile,
      sessionsDir: f.sessGroup,
    }
    const res = await scanGallery(cfg, 'file', 'session', 'session-doc', 1)
    const names = (res.delivered ?? []).map((d) => d.name)
    assert.ok(!names.includes('18cf6cb5-ad27-419f-b98a-9d56c53a914f.tmp'), '.tmp 是写文件中转页，不能算产出')
    assert.ok(names.includes('出图.png'), '正常产出不能被误伤')
    assert.ok(names.includes('平面图.dwg'), '图纸要留在产出里')
    assert.ok(names.includes('方案.pdf'), 'PDF 也要留在产出里')
    assert.equal(names.length, 3)
  } finally {
    fs.rmSync(f.base, { recursive: true, force: true })
  }
})

test('D2 临时后缀清单覆盖常见写文件中转', () => {
  for (const ext of ['.tmp', '.temp', '.part', '.partial', '.crdownload', '.download', '.filepart']) {
    assert.ok(SCAN.includes(`'${ext}'`), `${ext} 应该在过滤清单里`)
  }
})

test('D3 PDF 走原生阅读器：MIME 必须是 application/pdf', () => {
  assert.equal(contentTypeFor('.pdf'), 'application/pdf',
    '落到 octet-stream 时 iframe 会变成下载提示，不是预览')
  assert.equal(contentTypeFor('.dwg'), 'application/octet-stream', 'dwg 不归浏览器解析')
})

test('D4 前端：三个格式都交给文档预览接管', () => {
  assert.ok(CLIENT.includes("ext !== '.dxf' && ext !== '.dwg' && ext !== '.pdf'"),
    'dxf / dwg / pdf 都要进文档预览')
  assert.ok(CLIENT.includes("const mode = ext === '.pdf' ? 'pdf' : 'svg'"), 'PDF 不走服务端转图')
  assert.ok(CLIENT.includes('fetchRaw(item.relPath'), 'PDF 取原始字节交给浏览器')
  assert.ok(CLIENT.includes("new Blob([raw], { type: 'application/pdf' })"))
  assert.ok(CLIENT.includes("className: 'dg-drawingPdf'"), 'PDF 用 iframe 显示')
})

test('D5 图纸 / PDF 卡不再让 <img> 去 fetchRaw', () => {
  assert.ok(CLIENT.includes("const isDocCard = cardExt === '.dxf' || cardExt === '.dwg' || cardExt === '.pdf'"))
  assert.ok(CLIENT.includes("if (isDocCard) {"),
    '文档卡直接进占位态，不发起必然失败的缩略图请求')
  assert.ok(CLIENT.includes("setState({ status: 'doc' })"), '占位态要设成 doc')
  assert.ok(CLIENT.includes("data-gallery-doc"), '占位要带类型标记，便于自检')
  assert.ok(CLIENT.includes("t('docPreviewHint')"), '卡片上要提示「点击预览」')
})

test('D6 三处卡片都接了 onPreviewDoc（分组 / 本次产出 / 引用资料）', () => {
  const hits = CLIENT.match(/onPreviewDoc: \(target\) => \{ openDrawingPreview\(target\?\.absPath \?\? '', target\) \}/g) || []
  assert.equal(hits.length, 3, '少一处就会出现「某些视图点图纸没反应」')
  assert.ok(CLIENT.includes("if (isDocCard && typeof onPreviewDoc === 'function') { onPreviewDoc(item); return }"),
    '点击必须优先走文档预览')
})
