/**
 * 扫描模块源码合并文本（2027-01-01 起）。
 *
 * host/scan.js 拆成 scan.js + scan/walk.js + scan/classify.js + scan/index-cache.js 后，
 * 那些按源码文本做契约断言的测试（常量存在、接线未丢、反面写法不出现）仍按
 * 「整份扫描源码」来读，不再只读 scan.js 一个文件。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const FILES = [
  'host/scan.js',
  'host/scan/walk.js',
  'host/scan/classify.js',
  'host/scan/index-cache.js',
]

export const SCAN_SRC = FILES.map((f) => fs.readFileSync(path.join(ROOT, f), 'utf8')).join('\n')
