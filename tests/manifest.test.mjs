// 交付清单内核（host/manifest.js）的回归测试
// 重点守住三件容易错的事：CSV 转义、UTF-8 BOM、路径归一后能否查中 frames/labels
import test from 'node:test'
import assert from 'node:assert/strict'
import { promises as fsp } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
  buildManifest, csvCell, manifestToCsv, manifestToJson, manifestFileBase,
  normalizeRelPath, formatBytes, formatLocalTime, MANIFEST_SCHEMA,
} from '../host/manifest.js'

const entry = (relPath, extra = {}) => ({
  relPath,
  absPath: '',
  name: relPath.split('/').pop(),
  category: 'final',
  mtime: Date.UTC(2026, 10, 25, 2, 15),
  ...extra,
})

test('csvCell：逗号/引号/换行都必须整格包引号，否则 Excel 拆错列', () => {
  assert.equal(csvCell('普通'), '普通')
  assert.equal(csvCell('a,b'), '"a,b"')
  assert.equal(csvCell('说"改"'), '"说""改"""')
  assert.equal(csvCell('第一行\n第二行'), '"第一行\n第二行"')
  assert.equal(csvCell('回车\r\n换行'), '"回车\r\n换行"')
  assert.equal(csvCell(''), '')
  assert.equal(csvCell(null), '')
  assert.equal(csvCell(undefined), '')
  assert.equal(csvCell(0), '0')
})

test('normalizeRelPath：反斜杠与 ./ 前缀都要归一，否则查不中 labels', () => {
  assert.equal(normalizeRelPath('a\\b\\c.png'), 'a/b/c.png')
  assert.equal(normalizeRelPath('./a/b.png'), 'a/b.png')
  assert.equal(normalizeRelPath('  a/b.png  '), 'a/b.png')
  assert.equal(normalizeRelPath(null), '')
})

test('formatBytes / formatLocalTime：拿不到就留空，不写 0 和 1970', () => {
  assert.equal(formatBytes(0), '')
  assert.equal(formatBytes(512), '512 B')
  assert.equal(formatBytes(2048), '2.0 KB')
  assert.equal(formatBytes(5 * 1024 * 1024), '5.0 MB')
  assert.equal(formatLocalTime(0), '')
  assert.equal(formatLocalTime('abc'), '')
  assert.match(formatLocalTime(Date.UTC(2026, 10, 25, 2, 15)), /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/)
})

test('buildManifest：按分类过滤、按选中路径过滤、去重、排序稳定', async () => {
  const entries = [
    entry('b/2.png'),
    entry('a/1.png'),
    entry('a/1.png'),                       // 重复（items 与 groups 各出现一次）
    entry('c/3.png', { category: 'input' }),
    entry('d/4.png', { category: 'intermediate' }),
  ]
  const all = await buildManifest({ entries, includeSize: false })
  assert.equal(all.items.length, 4, '重复项没去掉')
  assert.deepEqual(all.items.map((x) => x.relPath), ['a/1.png', 'b/2.png', 'c/3.png', 'd/4.png'])
  assert.equal(all.items[0].index, 1)
  assert.equal(all.items[3].index, 4)

  const onlyInput = await buildManifest({ entries, categories: ['input'], includeSize: false })
  assert.deepEqual(onlyInput.items.map((x) => x.relPath), ['c/3.png'])

  const onlyPaths = await buildManifest({ entries, relPaths: ['b/2.png', 'd/4.png'], includeSize: false })
  assert.deepEqual(onlyPaths.items.map((x) => x.relPath), ['b/2.png', 'd/4.png'])

  // 传进来的是反斜杠形态也要能命中
  const backslash = await buildManifest({ entries, relPaths: ['a\\1.png'], includeSize: false })
  assert.equal(backslash.items.length, 1)
})

test('buildManifest：分叉继承的资产不进交付清单', async () => {
  const entries = [
    entry('own.png'),
    entry('inherited.png', { inherited: true }),
    entry('shared.png', { shared: true }),
  ]
  const out = await buildManifest({ entries, includeSize: false })
  assert.deepEqual(out.items.map((x) => x.relPath), ['own.png'])
  const withInherited = await buildManifest({ entries, includeSize: false, includeInherited: true })
  assert.equal(withInherited.items.length, 3)
})

test('buildManifest：summary 计数与截断如实', async () => {
  const entries = [
    entry('a.png', { category: 'final' }),
    entry('b.png', { category: 'final', maskPath: 'a_遮罩.png' }),
    entry('c.png', { category: 'input' }),
  ]
  const out = await buildManifest({ entries, includeSize: false })
  assert.equal(out.schema, MANIFEST_SCHEMA)
  assert.equal(out.summary.total, 3)
  assert.equal(out.summary.byCategory.final, 2)
  assert.equal(out.summary.byCategory.input, 1)
  assert.equal(out.summary.withMask, 1)
  assert.equal(out.truncated, false)

  const cut = await buildManifest({ entries, includeSize: false, maxItems: 2 })
  assert.equal(cut.items.length, 2)
  assert.equal(cut.truncated, true, '超上限没置 truncated')
})

test('buildManifest：frames 登记带出来源视频与时间码', async () => {
  const entries = [entry('卖炭翁/帧_00-02-17-892.png')]
  const frames = {
    '卖炭翁/帧_00-02-17-892.png': {
      relPath: '卖炭翁/帧_00-02-17-892.png',
      videoName: '卖炭翁_EP01.mp4',
      videoRelPath: '卖炭翁/卖炭翁_EP01.mp4',
      timecode: '00-02-17-892',
      frameMs: 137892,
      imageWidth: 1920,
      imageHeight: 1080,
    },
  }
  const out = await buildManifest({ entries, frames, includeSize: false })
  assert.equal(out.items[0].videoName, '卖炭翁_EP01.mp4')
  assert.equal(out.items[0].timecode, '00-02-17-892')
  assert.equal(out.items[0].frameMs, 137892)
  assert.equal(out.summary.fromVideo, 1)
})

test('manifestToCsv：必须以 UTF-8 BOM 开头（Excel 双击不认无 BOM 的 UTF-8）', () => {
  const csv = manifestToCsv({
    items: [{ index: 1, name: 'a.png', relPath: 'x/a.png', categoryText: '定稿', width: 1920, height: 1080, bytesText: '1.2 MB', mtimeText: '2026-11-25 10:43', sessionTitle: '对话', videoName: '', timecode: '', maskPath: '' }],
  })
  assert.ok(csv.startsWith('\ufeff'), '缺 BOM，Excel 打开中文会变乱码')
  const bytes = Buffer.from(csv, 'utf8')
  assert.deepEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf], 'BOM 字节不是 EF BB BF')
  assert.ok(csv.includes('1920×1080'), '尺寸没拼成 宽×高')
  assert.ok(csv.includes('定稿'))
  assert.ok(csv.includes('\r\n'), '行尾不是 CRLF')
  assert.ok(csv.endsWith('\r\n'), '末尾没有换行')
})

test('manifestToCsv：不写备注时不带备注列；写备注时要转义', () => {
  const manifest = {
    items: [{ index: 1, name: 'a,b.png', relPath: 'x/a,b.png', categoryText: '定稿', width: 0, height: 0, bytesText: '', mtimeText: '', sessionTitle: '', videoName: '', timecode: '', maskPath: '', note: '手部要改，脸"太亮"' }],
  }
  const plain = manifestToCsv(manifest)
  assert.ok(!plain.split('\r\n')[0].includes('备注'), '关掉备注开关时不该有备注列')

  const withNotes = manifestToCsv(manifest, { withNotes: true })
  const header = withNotes.split('\r\n')[0]
  assert.ok(header.includes('备注'))
  assert.ok(withNotes.includes('"a,b.png"'), '文件名里的逗号没包起来')
  assert.ok(withNotes.includes('"手部要改，脸""太亮"""'), '备注里的引号没转义')

  // 真正的判据：按 RFC 4180 解析回来，列数一致且内容往返无损。
  // （朴素数逗号会被引号里的逗号骗到，这个坑要在这里守住）
  const rows = withNotes.replace('\ufeff', '').trimEnd().split('\r\n')
  const headCells = parseCsvLine(rows[0])
  const dataCells = parseCsvLine(rows[1])
  assert.equal(headCells.length, 12, '表头列数不是 12')
  assert.equal(dataCells.length, headCells.length, '数据行列数与表头不一致')
  assert.equal(dataCells[1], 'a,b.png', '文件名里的逗号没被正确还原')
  assert.equal(dataCells[2], 'x/a,b.png', '路径里的逗号没被正确还原')
  assert.equal(dataCells[11], '手部要改，脸"太亮"', '备注里的引号没被正确还原')
})

// 极简 RFC 4180 行解析：只为测试断言，不进生产代码
function parseCsvLine(line) {
  const out = []
  let cur = ''
  let inQuote = false
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]
    if (inQuote) {
      if (ch === '"') {
        if (line[i + 1] === '"') { cur += '"'; i += 1 } else { inQuote = false }
      } else { cur += ch }
    } else if (ch === '"') {
      inQuote = true
    } else if (ch === ',') {
      out.push(cur)
      cur = ''
    } else {
      cur += ch
    }
  }
  out.push(cur)
  return out
}

test('manifestToJson：不带 BOM，且能被 JSON.parse 读回来', () => {
  const json = manifestToJson({ schema: 1, items: [], summary: { total: 0 } })
  assert.ok(!json.startsWith('\ufeff'), 'JSON 加了 BOM 会让 JSON.parse 直接失败')
  const back = JSON.parse(json)
  assert.equal(back.schema, 1)
})

test('manifestFileBase：文件名不含 Windows 非法字符，分类用中文', () => {
  const base = manifestFileBase(
    { generatedAt: Date.UTC(2026, 10, 25, 2, 43), items: [1, 2, 3] },
    { categories: ['final'] },
  )
  assert.match(base, /^交付清单_\d{8}-\d{4}_定稿_3张$/)
  assert.ok(!/[\\/:*?"<>|]/.test(base), '文件名含非法字符')
  const multi = manifestFileBase({ generatedAt: Date.now(), items: [] }, { categories: ['final', 'input'] })
  assert.ok(multi.includes('定稿+素材'))
})

test('尺寸探测：真实 PNG 文件头能读出宽高，不存在的文件留空不报错', async () => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'dsh-manifest-'))
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), // PNG 签名
    Buffer.from([0x00, 0x00, 0x00, 0x0d]),
    Buffer.from('IHDR', 'ascii'),
    (() => { const b = Buffer.alloc(8); b.writeUInt32BE(1920, 0); b.writeUInt32BE(1080, 4); return b })(),
    Buffer.alloc(32),
  ])
  const file = path.join(dir, '测试_1920x1080.png')
  await fsp.writeFile(file, png)

  const out = await buildManifest({
    entries: [{ relPath: '测试_1920x1080.png', absPath: file, name: '测试_1920x1080.png', category: 'final', mtime: Date.now() }],
  })
  assert.equal(out.items[0].width, 1920, '宽度没读出来')
  assert.equal(out.items[0].height, 1080, '高度没读出来')
  assert.ok(out.items[0].bytes > 0, '体积没读到')

  const missing = await buildManifest({
    entries: [{ relPath: '不存在.png', absPath: path.join(dir, '不存在.png'), name: '不存在.png', category: 'final' }],
  })
  assert.equal(missing.items[0].width, 0, '读不到就该留空，不能编数')
  assert.equal(missing.items[0].bytesText, '')

  await fsp.rm(dir, { recursive: true, force: true })
})

test('宽度是 null 时必须触发读盘补齐（NaN 比较恒 false 的坑）', async () => {
  // 真实踩到的：扫描条目 width=null，兜底到 frames 的 undefined 就成 NaN，
  // 而 NaN <= 0 恒为 false → 「缺尺寸才读盘」的判断静默失效，
  // 全库实测 2024 条缺宽高的条目一条都没补上，交付清单里尺寸列全空。
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'dsh-manifest-nan-'))
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.from([0x00, 0x00, 0x00, 0x0d]),
    Buffer.from('IHDR', 'ascii'),
    (() => { const b = Buffer.alloc(8); b.writeUInt32BE(800, 0); b.writeUInt32BE(600, 4); return b })(),
    Buffer.alloc(32),
  ])
  const file = path.join(dir, 'null宽高.png')
  await fsp.writeFile(file, png)

  const out = await buildManifest({
    entries: [{
      relPath: 'null宽高.png', absPath: file, name: 'null宽高.png',
      category: 'final', width: null, height: null, size: null, mtime: Date.now(),
    }],
  })
  assert.equal(out.items[0].width, 800, 'width 为 null 时没有回落到读文件头')
  assert.equal(out.items[0].height, 600)
  assert.ok(out.items[0].bytes > 0, 'size 为 null 时体积没补上')
  assert.ok(out.summary.probedCount >= 1, '没有记录「读过盘」的条数')

  await fsp.rm(dir, { recursive: true, force: true })
})

test('summary.total 是筛选后的总数，不是这次返回的条数', async () => {
  const entries = []
  for (let i = 0; i < 20; i += 1) entries.push(entry(`p/${String(i).padStart(2, '0')}.png`))
  const out = await buildManifest({ entries, includeSize: false, maxItems: 5 })
  assert.equal(out.summary.total, 20, 'total 被截断后的条数污染了')
  assert.equal(out.summary.returned, 5)
  assert.equal(out.items.length, 5)
  assert.equal(out.truncated, true)
  assert.equal(out.summary.byCategory.final, 20, '分类计数也只在返回的那几条里算了')
})

// 2026-11-25 实测踩到：面板上选了 10 张（其中 2 张带「继承 / 共享」角标），
// 导出只出 8 条，且提示写「已导出 8 条」—— 用户数一下就会发现少了两张。
// 显式指名＝用户看得见并点中了它，绝不能静默丢；只有按分类整批扫才排除。
test('显式选中的一批必须含继承/共享资产，且两个出口同口径', async () => {
  const entries = [
    entry('own.png'),
    entry('fork/inherited.png', { inherited: true }),
    entry('fork/shared.png', { shared: true }),
  ]
  const picked = await buildManifest({
    entries,
    relPaths: ['own.png', 'fork/inherited.png', 'fork/shared.png'],
    includeInherited: true,
    includeSize: false,
  })
  assert.equal(picked.items.length, 3, '显式选中的继承/共享资产被丢掉了')

  // 契约层：两个调用方在「有显式选中」时都必须把它透成 includeInherited: true。
  // 只测内核测不出这个坑 —— 内核两态都对，错的是调用方没传。
  const httpSrc = await fsp.readFile(new URL('../host/http.js', import.meta.url), 'utf8')
  assert.match(
    httpSrc,
    /includeInherited:\s*relPaths\.length\s*>\s*0/,
    'exportManifest 没把「显式选中」透成 includeInherited，导出会静默少条目',
  )
  const toolSrc = await fsp.readFile(new URL('../host/tools.js', import.meta.url), 'utf8')
  assert.match(
    toolSrc,
    /includeInherited:\s*selected\.length\s*>\s*0/,
    'gallery_manifest 没把「显式选中」透成 includeInherited，两个出口会对不上账',
  )
})
