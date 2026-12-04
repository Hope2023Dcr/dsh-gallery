import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { makeDerivedName, bumpName, pngBufferFrom, imageBufferFrom } from '../host/derive.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

test('makeDerivedName：前缀净化 + 时间戳 + 扩展名小写', () => {
  const n = makeDerivedName('粘贴', 'png')
  // 形如 粘贴_YYYYMMDD-HHMMSS.png，且无非法字符
  assert.match(n, /^粘贴_\d{8}-\d{6}\.png$/)
  const n2 = makeDerivedName('裁剪-对照/T2', 'PNG', '-2')
  assert.match(n2, /^裁剪-对照_T2_\d{8}-\d{6}-2\.png$/)
  // 超长前缀被截断到 60，空前缀兜底为 asset；时间戳 15 位，扩展名 ≤6 位，总长有界
  assert.equal(makeDerivedName('', 'png').startsWith('asset_'), true)
  const long = makeDerivedName('a'.repeat(200), 'png')
  assert.equal(long.startsWith('a'.repeat(60) + '_'), true)
  assert.equal(long.length <= 60 + 1 + 15 + 1 + 6, true)
})

test('makeDerivedName：扩展名只保留字母数字', () => {
  assert.equal(makeDerivedName('x', 'JPEG').endsWith('.jpeg'), true)
  assert.equal(makeDerivedName('x', '../exe').endsWith('.exe'), true)
})

test('bumpName：保留扩展名自增', () => {
  assert.equal(bumpName('a.png', 2), 'a-2.png')
  assert.equal(bumpName('noext', 3), 'noext-3')
  assert.equal(bumpName('a.b.c', 4), 'a.b-4.c')
})

test('pngBufferFrom：合法 PNG 解码', () => {
  // 1x1 透明 PNG 的 base64
  const b64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='
  const buf = pngBufferFrom(b64)
  assert.ok(buf instanceof Uint8Array)
  assert.equal(buf[0], 0x89)
})

test('pngBufferFrom：空串 / 非 PNG / 超大 返回 null', () => {
  assert.equal(pngBufferFrom(''), null)
  assert.equal(pngBufferFrom('Zm9vYmFy'), null) // base64 "foobar"，非 PNG 魔数
  // 伪造一个超 24MB 的 base64（25MB 的 0x00）
  const big = Buffer.alloc(25 * 1024 * 1024).toString('base64')
  assert.equal(pngBufferFrom(big), null)
})

test('pngBufferFrom：截断的 PNG（前 4 字节正确但长度不足 8）', () => {
  // 仅 4 字节的 base64 解码后 < 8 字节 → null
  const tiny = Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString('base64')
  assert.equal(pngBufferFrom(tiny), null)
})

test('imageBufferFrom：PNG / JPEG / WebP / GIF / BMP 都能识别，扩展名按真实魔数', () => {
  // 2026-11-15 老板实测：只认 PNG 时，粘 JPG 图片报「非 PNG」，素材根本进不来。
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c6360000002000100' + '05fe02fd0000000049454e44ae426082', 'hex')
  const jpg = Buffer.concat([Buffer.from('ffd8ffe0', 'hex'), Buffer.alloc(16, 1), Buffer.from('ffd9', 'hex')])
  const webp = Buffer.concat([Buffer.from('RIFF', 'latin1'), Buffer.from('1a000000', 'hex'), Buffer.from('WEBPVP8 ', 'latin1'), Buffer.alloc(14, 0)])
  const gif = Buffer.from('47494638396101000100800000000000ffffff21f90401000000002c00000000010001000002024401003b', 'hex')
  const bmp = Buffer.concat([Buffer.from('BM', 'latin1'), Buffer.alloc(40, 0)])
  const cases = [['png', png], ['jpg', jpg], ['webp', webp], ['gif', gif], ['bmp', bmp]]
  for (const [ext, buf] of cases) {
    const r = imageBufferFrom(buf.toString('base64'))
    assert.ok(r !== null, ext + ' 应被识别')
    assert.equal(r.ext, ext, ext + ' 扩展名应按真实魔数')
    assert.ok(r.buf.equals(buf), ext + ' 字节必须原样保留（不转码、不损失）')
  }
})

test('imageBufferFrom：空串 / 非图片 / 超大 / 过短 返回 null', () => {
  assert.equal(imageBufferFrom(''), null)
  assert.equal(imageBufferFrom('Zm9vYmFy'), null) // "foobar"，不是任何图片魔数
  assert.equal(imageBufferFrom(Buffer.alloc(25 * 1024 * 1024).toString('base64')), null)
  assert.equal(imageBufferFrom(Buffer.from([0xff, 0xd8]).toString('base64')), null) // 只有 2 字节 JPEG 头
})

test('粘贴走 imageBufferFrom，裁剪仍走 pngBufferFrom（canvas 必然产出 PNG）', () => {
  const http = fs.readFileSync(path.join(ROOT, 'host/http.js'), 'utf8')
  const pasteAt = http.indexOf("if (op === 'pasteImage')")
  const cropAt = http.indexOf("if (op === 'cropImage')")
  assert.ok(pasteAt > 0 && cropAt > pasteAt, '找不到两个 op 段落')
  const pasteSeg = http.slice(pasteAt, cropAt)
  assert.match(pasteSeg, /imageBufferFrom\(data\)/, '粘贴必须用放宽版校验')
  assert.doesNotMatch(pasteSeg, /pngBufferFrom\(data\)/, '粘贴不能再只认 PNG')
  assert.match(pasteSeg, /const ext = img\.ext/, '扩展名必须取真实魔数，不信前端 ext')
  const cropSeg = http.slice(cropAt, cropAt + 1200)
  assert.match(cropSeg, /pngBufferFrom\(data\)/, '裁剪保持 PNG 校验')
})

test('前端粘贴按真实 MIME 上报扩展名，不再写死 png', () => {
  const client = fs.readFileSync(path.join(ROOT, 'client.js'), 'utf8')
  assert.match(client, /function imageExtOf\(mime, dataUrl\)/, '必须有扩展名推断函数')
  assert.doesNotMatch(client, /callHost\('pasteImage', \{ sessionId: pasteTargetSid\(\), data: base64, ext: 'png' \}\)/,
    '不能再把 ext 写死成 png')
  assert.match(client, /ext: imageExtOf\(mime, dataUrl\)/, '必须按真实类型上报')
  // 空壳兜底：只有名字没内容时改走系统剪贴板，不能硬发空 base64
  assert.match(client, /base64 === '' \|\| Number\(file\?\.size \?\? 0\) === 0/, '必须有空壳检测')
  assert.match(client, /if \(needClipboardFallback\) \{[\s\S]{0,200}pasteFromClipboard\(\)/, '空壳必须退回系统剪贴板')
})
