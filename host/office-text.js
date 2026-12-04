/**
 * Office 文档纯文本提取（v1.8.0）。
 *
 * 老板需求：PPT / Excel / Word 也要像 md / txt 一样，卡片上先看到一段文字，
 * 而不是一个「PPTX 点击预览」的空占位。
 *
 * 为什么不用现成的 npm 包（mammoth / xlsx / node-stream-zip）：
 *   · 只需要「一段能读的文字」，不需要样式、图表、公式；
 *   · 这三个包加起来几百 KB 到几 MB，还要跟着宿主 runtime 一起维护；
 *   · docx/xlsx/pptx 都是标准 ZIP + XML，Node 自带 zlib 就能解，
 *     抽取逻辑不到两百行，零新增依赖、零安装风险。
 *
 * 只支持 OOXML（docx / xlsx / pptx）的解析在这里；
 * 老的二进制 Office（doc / xls / ppt）是 OLE 复合文档，交给 ole-text.js。
 * 入口按文件头魔数分派 —— 扩展名不可信（「另存为 .ppt」的 pptx 很常见）。
 */
import { promises as fsp } from 'node:fs'
import zlib from 'node:zlib'
/** 老版 Office（doc / xls / ppt）是 OLE 复合文档，跟 ZIP 完全是两套读法。 */
import { extractOleText, CFB_SIGNATURE } from './ole-text.js'

/** 单份文档最多抽这么多字符：卡片只看前几行，浮层也不该把几万字塞进响应体。 */
const MAX_TEXT_CHARS = 6000
/** 表格最多抽这么多行、每格最多这么多字符。 */
const MAX_SHEET_ROWS = 60
const MAX_CELL_CHARS = 80

export const OFFICE_TEXT_EXTS = new Set([
  '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx',
])

/**
 * 按 ZIP 内部目录判断真实格式，而不是看扩展名。
 * 老板手上「另存为 .ppt」的 pptx 很常见，按扩展名分派会抽不出字。
 */
function detectZipKind(zip) {
  if (zip.names.some((name) => name.startsWith('word/'))) return 'docx'
  if (zip.names.some((name) => name.startsWith('xl/'))) return 'xlsx'
  if (zip.names.some((name) => name.startsWith('ppt/'))) return 'pptx'
  return ''
}

/** XML 实体就地解码：`&amp;` 必须最后处理，否则 `&amp;lt;` 会被解成 `<`。 */
function decodeEntities(text) {
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => {
      try { return String.fromCodePoint(parseInt(hex, 16)) } catch { return '' }
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      try { return String.fromCodePoint(Number(dec)) } catch { return '' }
    })
    .replace(/&amp;/g, '&')
}

/** 段落 / 换行 / 制表符先转成控制字符，再统一剥标签。 */
function xmlToText(xml, tagPrefix) {
  const p = tagPrefix
  const withBreaks = xml
    .replace(new RegExp(`<${p}:tab\\b[^>]*/>`, 'g'), '\t')
    .replace(new RegExp(`<${p}:br\\b[^>]*/>`, 'g'), '\n')
    .replace(new RegExp(`</${p}:p>`, 'g'), '\n')
  return decodeEntities(withBreaks.replace(/<[^>]*>/g, ''))
}

/** 压缩行内空白，但保留换行与制表（表格排版靠它们）。 */
function tidy(text) {
  return text
    .replace(/\r\n/g, '\n')
    .replace(/[ \u00a0]+/g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

// ---------- ZIP 读取（只实现「中央目录 + deflate/stored」这一条最小路径） ----------

function findEocd(buf) {
  // EOCD 固定 22 字节，注释最长 65535，所以只需在尾部 66KB 内倒查。
  const floor = Math.max(0, buf.length - 66000)
  for (let i = buf.length - 22; i >= floor; i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) return i
  }
  return -1
}

/**
 * 把 zip 读成 Map<entryName, () => Buffer>。
 * 只解需要的那几个 XML，其余条目连读都不读 —— docx 里图片能占几十 MB。
 * 导出给 office-thumb.js 复用（找 docProps/thumbnail.jpeg）。
 */
export function readZipEntries(buf) {
  const eocd = findEocd(buf)
  if (eocd < 0) return null
  const count = buf.readUInt16LE(eocd + 10)
  const cdOffset = buf.readUInt32LE(eocd + 16)
  if (cdOffset <= 0 || cdOffset >= buf.length) return null

  const entries = new Map()
  let p = cdOffset
  for (let i = 0; i < count; i += 1) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) break
    const method = buf.readUInt16LE(p + 10)
    const compSize = buf.readUInt32LE(p + 20)
    const nameLen = buf.readUInt16LE(p + 28)
    const extraLen = buf.readUInt16LE(p + 30)
    const commentLen = buf.readUInt16LE(p + 32)
    const localOffset = buf.readUInt32LE(p + 42)
    if (p + 46 + nameLen > buf.length) break
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen)
    entries.set(name, { method, compSize, localOffset })
    p += 46 + nameLen + extraLen + commentLen
  }
  if (entries.size === 0) return null

  return {
    names: [...entries.keys()],
    read(name) {
      const entry = entries.get(name)
      if (entry === undefined) return null
      const lo = entry.localOffset
      if (lo + 30 > buf.length || buf.readUInt32LE(lo) !== 0x04034b50) return null
      const nameLen = buf.readUInt16LE(lo + 26)
      const extraLen = buf.readUInt16LE(lo + 28)
      const start = lo + 30 + nameLen + extraLen
      const end = start + entry.compSize
      if (end > buf.length) return null
      const raw = buf.subarray(start, end)
      if (entry.method === 0) return Buffer.from(raw)
      if (entry.method !== 8) return null
      try { return zlib.inflateRawSync(raw) } catch { return null }
    },
  }
}

function readPart(zip, name) {
  const buf = zip.read(name)
  return buf === null ? '' : buf.toString('utf8')
}

// ---------- 各格式的抽取 ----------

function docxText(zip) {
  const body = readPart(zip, 'word/document.xml')
  if (body === '') return ''
  return tidy(xmlToText(body, 'w'))
}

function sharedStringsOf(zip) {
  const xml = readPart(zip, 'xl/sharedStrings.xml')
  if (xml === '') return []
  const out = []
  for (const m of xml.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)) {
    // 富文本一个 <si> 里可能有多段 <t>，拼起来才是完整字符串
    const runs = [...m[1].matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)]
    out.push(decodeEntities(runs.map((r) => r[1]).join('')))
  }
  return out
}

function sheetXmlName(zip) {
  const sheets = zip.names
    .filter((n) => /^xl\/worksheets\/sheet\d+\.xml$/.test(n))
    .sort((a, b) => {
      const na = Number(a.match(/(\d+)\.xml$/)[1])
      const nb = Number(b.match(/(\d+)\.xml$/)[1])
      return na - nb
    })
  return sheets[0] ?? ''
}

function xlsxText(zip) {
  const shared = sharedStringsOf(zip)
  const sheetName = sheetXmlName(zip)
  const xml = sheetName === '' ? '' : readPart(zip, sheetName)
  if (xml === '') {
    // 没有工作表数据时，至少把共享字符串按行给出来（Excel 里它们就是所有文本）
    return tidy(shared.slice(0, MAX_SHEET_ROWS * 6).join('\n'))
  }
  const lines = []
  for (const rowMatch of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
    if (lines.length >= MAX_SHEET_ROWS) break
    const cells = []
    for (const cellMatch of rowMatch[1].matchAll(/<c\b([^>]*)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = cellMatch[1] ?? ''
      const inner = cellMatch[2] ?? ''
      const type = (attrs.match(/\bt="([^"]+)"/)?.[1] ?? '')
      let value = ''
      if (type === 's') {
        const idx = Number((inner.match(/<v>([\s\S]*?)<\/v>/)?.[1] ?? '').trim())
        value = Number.isInteger(idx) ? (shared[idx] ?? '') : ''
      } else if (type === 'inlineStr') {
        value = decodeEntities(
          [...inner.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((m) => m[1]).join(''),
        )
      } else {
        value = decodeEntities((inner.match(/<v>([\s\S]*?)<\/v>/)?.[1] ?? '').trim())
      }
      cells.push(value.replace(/\s+/g, ' ').slice(0, MAX_CELL_CHARS))
    }
    const line = cells.join('\t').replace(/\t+$/, '')
    if (line.trim() !== '') lines.push(line)
  }
  return tidy(lines.join('\n'))
}

function pptxText(zip) {
  const slides = zip.names
    .filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n))
    .sort((a, b) => {
      const na = Number(a.match(/(\d+)\.xml$/)[1])
      const nb = Number(b.match(/(\d+)\.xml$/)[1])
      return na - nb
    })
  const pages = []
  for (const name of slides) {
    const page = tidy(xmlToText(readPart(zip, name), 'a'))
    if (page !== '') pages.push(page)
  }
  // 页与页之间空一行：老板要的是「看一眼每页讲什么」
  return pages.join('\n\n')
}

/**
 * 抽取一份 Office 文档的纯文本。
 * @returns {{ ok: boolean, text?: string, kind?: string, reason?: string }}
 */
export async function extractOfficeText(absPath) {
  const ext = (String(absPath).match(/\.[^.\\/]+$/)?.[0] ?? '').toLowerCase()
  if (!OFFICE_TEXT_EXTS.has(ext)) return { ok: false, reason: 'unsupported-ext' }

  let stat
  try {
    stat = await fsp.stat(absPath)
  } catch {
    return { ok: false, reason: 'missing' }
  }
  if (stat.size === 0) return { ok: false, reason: 'empty-file' }

  // 先看魔数再分派 —— 扩展名不可信：老板手上常有「另存为 .ppt」的 pptx，
  // 也有 .doc 存成 .docx 的老实话（反之亦然）。
  let head = Buffer.alloc(8)
  try {
    const fh = await fsp.open(absPath, 'r')
    try {
      await fh.read(head, 0, 8, 0)
    } finally {
      await fh.close()
    }
  } catch {
    return { ok: false, reason: 'missing' }
  }

  // OLE 复合文档：doc / xls / ppt 的老格式，走另一套按需读流的解析器
  if (head.subarray(0, 8).equals(CFB_SIGNATURE)) {
    const ole = await extractOleText(absPath)
    if (ole.ok !== true) return ole
    return { ok: true, kind: 'text', text: String(ole.text).slice(0, MAX_TEXT_CHARS) }
  }

  // OOXML：ZIP 容器
  if (head[0] === 0x50 && head[1] === 0x4b) {
    if (stat.size > 120 * 1024 * 1024) return { ok: false, reason: 'too-large' }
    let buf
    try {
      buf = await fsp.readFile(absPath)
    } catch {
      return { ok: false, reason: 'missing' }
    }
    const zip = readZipEntries(buf)
    if (zip === null) return { ok: false, reason: 'not-a-zip' }
    const kind = detectZipKind(zip)
    let text = ''
    try {
      if (kind === 'docx') text = docxText(zip)
      else if (kind === 'xlsx') text = xlsxText(zip)
      else if (kind === 'pptx') text = pptxText(zip)
      else return { ok: false, reason: 'unsupported-format' }
    } catch {
      return { ok: false, reason: 'parse-failed' }
    }
    if (text === '') return { ok: false, reason: 'no-text' }
    return { ok: true, kind: 'text', text: text.slice(0, MAX_TEXT_CHARS) }
  }

  return { ok: false, reason: 'unsupported-format' }
}
