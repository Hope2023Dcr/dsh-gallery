/**
 * 老版 Office（.doc / .xls / .ppt）纯文本抽取。
 *
 * 为什么不走 ZIP：这三类是 90 年代的 OLE 复合文档（CFB），
 * 整个文件是一个「小文件系统」，文字散在几条命名的流里，跟 docx 完全不是一回事。
 *
 * 各格式的取法：
 *   · .ppt  —— PowerPoint Document 流是一串记录，TextCharsAtom(0x0FA0) 就是正文；
 *   · .xls  —— Workbook 流里的 BIFF 记录，SST(0x00FC) 是共享字符串表（含 CONTINUE 续接）；
 *   · .doc  —— WordDocument 流 + Table 流的 piece table，比前两个麻烦但最准。
 *
 * 只读需要的那几条流：195 MB 的 PPT 不会整份进内存，
 * FAT 表 + 目标流按需读，扫到时间上限就收手。
 */
import { promises as fsp } from 'node:fs'
import path from 'node:path'

const CFB_SIGNATURE = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])
const END_OF_CHAIN = 0xfffffffe

/** 顺序扫描流时的字节上限：PPT 只读前面一段，后面基本是图片。 */
const MAX_SEQ_SCAN_BYTES = 24 * 1024 * 1024
/** 扫描时间上限：到了就停下，返回已经捞到的文字，绝不让卡片一直转。 */
const SCAN_BUDGET_MS = 1500

export { CFB_SIGNATURE }

async function readRange(fh, offset, length) {
  if (!(length > 0)) return Buffer.alloc(0)
  const buf = Buffer.allocUnsafe(length)
  let done = 0
  while (done < length) {
    const { bytesRead } = await fh.read(buf, done, length - done, offset + done)
    if (!(bytesRead > 0)) break
    done += bytesRead
  }
  return done === length ? buf : buf.subarray(0, done)
}

// ---------- CFB（OLE 复合文档）最小读取器 ----------

class CompoundFile {
  constructor(fh, header) {
    this.fh = fh
    this.header = header
    this.sectorSize = 1 << header.readUInt16LE(0x1e)
    this.miniSectorSize = 1 << header.readUInt16LE(0x20)
    this.miniCutoff = header.readUInt32LE(0x38)
    this.fat = []
    this.miniFat = null
    this.miniStream = null
    this.entries = new Map()
  }

  readSector(sid) {
    return readRange(this.fh, (sid + 1) * this.sectorSize, this.sectorSize)
  }

  async load() {
    await this.loadFat()
    await this.loadDirectory()
  }

  /** FAT = DIFAT 里那 109 项 + DIFAT 链；每个 FAT 扇区都是 u32 数组。 */
  async loadFat() {
    const { header, sectorSize } = this
    const ids = []
    for (let i = 0; i < 109; i += 1) {
      const sid = header.readUInt32LE(0x4c + i * 4)
      if (sid < END_OF_CHAIN) ids.push(sid)
    }
    const perDifat = sectorSize / 4 - 1
    let difat = header.readUInt32LE(0x44)
    let guard = 0
    while (difat < END_OF_CHAIN && guard < 4096) {
      guard += 1
      const sec = await this.readSector(difat)
      if (sec.length < sectorSize) break
      for (let i = 0; i < perDifat; i += 1) {
        const sid = sec.readUInt32LE(i * 4)
        if (sid < END_OF_CHAIN) ids.push(sid)
      }
      difat = sec.readUInt32LE(perDifat * 4)
    }
    const fat = []
    for (const sid of ids) {
      const sec = await this.readSector(sid)
      for (let i = 0; i + 4 <= sec.length; i += 4) fat.push(sec.readUInt32LE(i))
    }
    this.fat = fat
  }

  async loadDirectory() {
    const buf = await this.readChain(this.header.readUInt32LE(0x30), 4 * 1024 * 1024)
    for (let p = 0; p + 128 <= buf.length; p += 128) {
      const type = buf.readUInt8(p + 0x42)
      if (type !== 1 && type !== 2 && type !== 5) continue
      const nameBytes = Math.max(0, Math.min(64, buf.readUInt16LE(p + 0x40) - 2))
      const name = buf.toString('utf16le', p, p + nameBytes)
      const start = buf.readUInt32LE(p + 0x74)
      const low = buf.readUInt32LE(p + 0x78)
      const high = buf.readUInt32LE(p + 0x7c)
      this.entries.set(name, { type, start, size: high > 0 ? high * 0x100000000 + low : low })
    }
  }

  /** 顺着 FAT 链收集扇区号（只算号，不发 IO，后面才能把连续的合并成一次读）。 */
  collectChain(startSid, maxBytes) {
    const out = []
    let sid = startSid
    let total = 0
    let guard = 0
    const limit = this.fat.length
    while (sid < END_OF_CHAIN && sid < limit && total < maxBytes && guard <= limit) {
      out.push(sid)
      total += this.sectorSize
      sid = this.fat[sid]
      guard += 1
    }
    return out
  }

  /** 连续扇区合并成单次 read —— 24 MB 的流从 47000 次 IO 降到十几次。 */
  async readSectors(ids) {
    if (ids.length === 0) return Buffer.alloc(0)
    const chunks = []
    let runStart = ids[0]
    let runLen = 1
    for (let i = 1; i <= ids.length; i += 1) {
      if (i < ids.length && ids[i] === ids[i - 1] + 1) {
        runLen += 1
        continue
      }
      chunks.push(await readRange(this.fh, (runStart + 1) * this.sectorSize, runLen * this.sectorSize))
      if (i < ids.length) {
        runStart = ids[i]
        runLen = 1
      }
    }
    return Buffer.concat(chunks)
  }

  readChain(startSid, maxBytes) {
    return this.readSectors(this.collectChain(startSid, maxBytes))
  }

  /** 小于 4096 字节的流不在 FAT 里，存在 root 的 mini stream 中（.xls 的 Workbook 常见）。 */
  async ensureMiniStream() {
    if (this.miniStream !== null) return
    const root = [...this.entries.values()].find((e) => e.type === 5)
    this.miniFat = await this.readChain(this.header.readUInt32LE(0x3c), 4 * 1024 * 1024)
    this.miniStream = root === undefined || root.size === 0
      ? Buffer.alloc(0)
      : await this.readChain(root.start, Math.min(root.size, 32 * 1024 * 1024))
  }

  async readMiniChain(startSid, byteLength) {
    await this.ensureMiniStream()
    const chunks = []
    let sid = startSid
    let total = 0
    let guard = 0
    while (sid < END_OF_CHAIN && total < byteLength && guard < 1e6) {
      const off = sid * this.miniSectorSize
      if (off + this.miniSectorSize > this.miniStream.length) break
      chunks.push(this.miniStream.subarray(off, off + this.miniSectorSize))
      total += this.miniSectorSize
      const fatAt = sid * 4
      if (fatAt + 4 > this.miniFat.length) break
      sid = this.miniFat.readUInt32LE(fatAt)
      guard += 1
    }
    const buf = Buffer.concat(chunks)
    return buf.length > byteLength ? buf.subarray(0, byteLength) : buf
  }

  async readStream(name, maxBytes = Infinity) {
    const entry = this.entries.get(name)
    if (entry === undefined || entry.type !== 2) return null
    const want = Math.min(entry.size, maxBytes)
    if (!(want > 0)) return Buffer.alloc(0)
    if (entry.size < this.miniCutoff) return this.readMiniChain(entry.start, want)
    const buf = await this.readChain(entry.start, want)
    return buf.length > want ? buf.subarray(0, want) : buf
  }

  async close() {
    await this.fh.close()
  }
}

export async function openCompoundFile(absPath) {
  const fh = await fsp.open(absPath, 'r')
  try {
    const header = await readRange(fh, 0, 512)
    if (header.length < 512 || !header.subarray(0, 8).equals(CFB_SIGNATURE)) {
      await fh.close()
      return null
    }
    const cf = new CompoundFile(fh, header)
    await cf.load()
    return cf
  } catch (error) {
    await fh.close()
    throw error
  }
}

// ---------- 公共收尾 ----------

/**
 * 三种格式抽出来的都是「\r 分段 + 夹着单元格控制符」的原始串。
 * 统一：\r 转换行、剔掉不可打印控制符（保留 \t）、压缩多余空行。
 */
function tidyOleText(raw) {
  return raw
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .replace(/[ \u00a0]+/g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

// ---------- .ppt ----------

const PPT_TEXT_CHARS = 0x0fa0
const PPT_TEXT_BYTES = 0x0fa8

/**
 * PowerPoint Document 流是一棵树：容器记录（recVer=0xF）套具体记录。
 * 只认 TextCharsAtom / TextBytesAtom，别的类型直接跳过（二进制数据不解析）。
 */
function walkPptRecords(buf, start, end, out, deadline, depth = 0) {
  let p = start
  while (p + 8 <= end) {
    if (depth < 4 && Date.now() > deadline) return
    const verInst = buf.readUInt16LE(p)
    const type = buf.readUInt16LE(p + 2)
    const len = buf.readUInt32LE(p + 4)
    const bodyStart = p + 8
    const bodyEnd = bodyStart + len
    // 截断的记录（扫描预算卡在中间）：直接放弃这段，别把长度当有效值
    if (bodyEnd > end || bodyEnd < bodyStart) return
    if ((verInst & 0x0f) === 0x0f) {
      if (depth < 8) walkPptRecords(buf, bodyStart, bodyEnd, out, deadline, depth + 1)
    } else if (type === PPT_TEXT_CHARS) {
      const text = buf.toString('utf16le', bodyStart, bodyEnd)
      if (text.trim() !== '') out.push(text)
    } else if (type === PPT_TEXT_BYTES) {
      const text = buf.toString('latin1', bodyStart, bodyEnd)
      if (text.trim() !== '') out.push(text)
    }
    p = bodyEnd
  }
}

async function pptText(cf) {
  const stream = await cf.readStream('PowerPoint Document', MAX_SEQ_SCAN_BYTES)
  if (stream === null || stream.length === 0) return ''
  const parts = []
  walkPptRecords(stream, 0, stream.length, parts, Date.now() + SCAN_BUDGET_MS)
  return parts.join('\n')
}

// ---------- .xls ----------

const BIFF_SST = 0x00fc
const BIFF_CONTINUE = 0x003c
const MAX_SHEET_STRINGS = 400

function biffRecords(stream) {
  const out = []
  let p = 0
  while (p + 4 <= stream.length) {
    const type = stream.readUInt16LE(p)
    const len = stream.readUInt16LE(p + 2)
    const start = p + 4
    const stop = start + len
    if (stop > stream.length) break
    out.push({ type, data: stream.subarray(start, stop) })
    p = stop
  }
  return out
}

/**
 * SST 里的字符串会跨记录：一条记录最大 8224 字节，长表格的共享字符串池必然
 * 被拆成 SST + 若干 CONTINUE。跨过去时新块开头会重新给一次 grbit（决定单双字节），
 * 这是 BIFF 规范里最容易漏的一条。
 */
export function parseSharedStrings(blocks) {
  let bi = 0
  let off = 0
  const atEnd = () => bi >= blocks.length
  const avail = () => (atEnd() ? 0 : blocks[bi].length - off)
  const nextBlock = () => { bi += 1; off = 0 }

  const readByte = () => {
    if (atEnd()) return -1
    if (avail() === 0) nextBlock()
    if (atEnd()) return -1
    const b = blocks[bi][off]
    off += 1
    return b
  }
  const readUInt16 = () => {
    const lo = readByte()
    if (lo < 0) return -1
    const hi = readByte()
    if (hi < 0) return -1
    return lo | (hi << 8)
  }
  const readUInt32 = () => {
    const low = readUInt16()
    if (low < 0) return -1
    const high = readUInt16()
    if (high < 0) return -1
    return (low | (high << 16)) >>> 0
  }
  const skip = (count) => {
    let left = count
    while (left > 0 && !atEnd()) {
      if (avail() === 0) nextBlock()
      if (atEnd()) return
      const take = Math.min(left, avail())
      off += take
      left -= take
    }
  }

  const total = readUInt32()
  const unique = total < 0 ? -1 : readUInt32()
  if (unique <= 0) return []

  const out = []
  for (let i = 0; i < unique && out.length < MAX_SHEET_STRINGS; i += 1) {
    const cch = readUInt16()
    if (cch < 0 || cch > 32767) break
    let grbit = readByte()
    if (grbit < 0) break
    let wide = (grbit & 0x01) !== 0
    // BIFF8 的 XLUnicodeRichExtendedString 里，格式段数和扩展段长度都排在
    // 文字**之前**：cch → grbit → [cRun] → [cbExtRst] → 字符 → [rgRun] → [ExtRst]。
    // 之前把这两项放在字符后面读，第一个字符串之后整体错位，整张表只剩一条。
    const cRun = (grbit & 0x08) !== 0 ? Math.max(readUInt16(), 0) : 0
    const cbExtRst = (grbit & 0x04) !== 0 ? Math.max(readUInt32(), 0) : 0
    let text = ''
    let left = cch
    while (left > 0) {
      if (avail() === 0) {
        nextBlock()
        if (atEnd()) break
        // 跨界后新块首字节是新的 grbit（不带 cch）
        wide = (blocks[bi][off] & 0x01) !== 0
        off += 1
        continue
      }
      const bytesPerChar = wide ? 2 : 1
      const canTake = Math.floor(avail() / bytesPerChar)
      if (canTake <= 0) {
        off = blocks[bi].length
        continue
      }
      const take = Math.min(left, canTake)
      const stop = off + take * bytesPerChar
      text += wide
        ? blocks[bi].toString('utf16le', off, stop)
        : blocks[bi].toString('latin1', off, stop)
      off = stop
      left -= take
    }
    if (text !== '') out.push(text)
    if (cRun > 0) skip(cRun * 4)
    if (cbExtRst > 0) skip(cbExtRst)
  }
  return out
}
async function xlsText(cf) {
  let stream = await cf.readStream('Workbook', 64 * 1024 * 1024)
  if (stream === null) stream = await cf.readStream('Book', 64 * 1024 * 1024)
  if (stream === null || stream.length === 0) return ''
  const records = biffRecords(stream)
  const blocks = []
  let collecting = false
  for (const record of records) {
    if (record.type === BIFF_SST) {
      blocks.push(record.data)
      collecting = true
      continue
    }
    if (collecting && record.type === BIFF_CONTINUE) {
      blocks.push(record.data)
      continue
    }
    // 只处理第一张工作表之前的那段（SST 通常在文件前部，越往后越可能是图表）
    if (collecting) break
  }
  if (blocks.length === 0) return ''
  return parseSharedStrings(blocks).join('\n')
}

// ---------- .doc ----------

const FIB_FLAGS_AT = 0x0a
const FIB_WHICH_TABLE = 0x0200
const FIB_FC_CLX_AT = 0x01a2
const FIB_LCB_CLX_AT = 0x01a6

async function docText(cf) {
  const word = await cf.readStream('WordDocument', 64 * 1024 * 1024)
  if (word === null || word.length < 0x200) return ''
  const flags = word.readUInt16LE(FIB_FLAGS_AT)
  const tableName = (flags & FIB_WHICH_TABLE) !== 0 ? '1Table' : '0Table'
  const table = await cf.readStream(tableName, 128 * 1024 * 1024)
  if (table === null) return ''

  const fcClx = word.readUInt32LE(FIB_FC_CLX_AT)
  const lcbClx = word.readUInt32LE(FIB_LCB_CLX_AT)
  if (!(lcbClx > 0) || fcClx + lcbClx > table.length) return ''

  // CLX = [Prc...] + Pcdt(0x02, lcb, PlcPcd)。跳过 Prc，找到 Pcdt。
  const clx = table.subarray(fcClx, fcClx + lcbClx)
  let pos = 0
  let plc = null
  while (pos < clx.length) {
    const kind = clx[pos]
    if (kind === 0x01) {
      if (pos + 3 > clx.length) break
      pos += 3 + Math.max(0, clx.readInt16LE(pos + 1))
      continue
    }
    if (kind === 0x02) {
      if (pos + 5 > clx.length) break
      const lcb = clx.readUInt32LE(pos + 1)
      plc = clx.subarray(pos + 5, pos + 5 + lcb)
      break
    }
    break
  }
  if (plc === null || plc.length < 16) return ''

  // PlcPcd: (n+1) 个 CP（u32）+ n 个 PCD（8 字节），所以 (lcb - 4) / 12 = n
  const pieces = Math.floor((plc.length - 4) / 12)
  const parts = []
  for (let i = 0; i < pieces; i += 1) {
    const cpStart = plc.readUInt32LE(i * 4)
    const cpEnd = plc.readUInt32LE((i + 1) * 4)
    const count = cpEnd - cpStart
    if (!(count > 0)) continue
    const pcdAt = 4 * (pieces + 1) + i * 8
    if (pcdAt + 8 > plc.length) break
    const fcRaw = plc.readUInt32LE(pcdAt + 2)
    const compressed = (fcRaw & 0x40000000) !== 0
    const fc = fcRaw & 0x3fffffff
    if (compressed) {
      const start = fc / 2
      const stop = start + count
      if (stop > word.length) continue
      parts.push(word.toString('latin1', start, stop))
    } else {
      const stop = fc + count * 2
      if (stop > word.length) continue
      parts.push(word.toString('utf16le', fc, stop))
    }
  }
  return parts.join('')
}

// ---------- 入口 ----------

/**
 * 抽一份老版 Office 文档的纯文本。
 * @returns {Promise<{ ok: boolean, text?: string, reason?: string }>}
 */
export async function extractOleText(absPath) {
  const ext = path.extname(String(absPath ?? '')).toLowerCase()
  let cf = null
  try {
    cf = await openCompoundFile(absPath)
    if (cf === null) return { ok: false, reason: 'not-ole' }
    let text = ''
    if (ext === '.ppt' || ext === '.pps') text = await pptText(cf)
    else if (ext === '.xls') text = await xlsText(cf)
    else if (ext === '.doc') text = await docText(cf)
    else return { ok: false, reason: 'unsupported-ext' }
    const tidy = tidyOleText(text)
    if (tidy === '') return { ok: false, reason: 'no-text' }
    return { ok: true, text: tidy }
  } catch {
    return { ok: false, reason: 'parse-failed' }
  } finally {
    if (cf !== null) {
      try { await cf.close() } catch { /* 关不掉也不影响结果 */ }
    }
  }
}
