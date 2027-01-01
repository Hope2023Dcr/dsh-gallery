/**
 * HTTP 模块源码合并文本（2027-01-01 起）。
 *
 * host/http.js 按 op 域拆出 host/http/*.js 后，那些按源码文本做契约断言的测试
 * （op 分支存在、红线不出现、接线未丢）仍按「整份 HTTP 源码」来读，
 * 不再只读 http.js 一个文件。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const DIR = path.join(ROOT, 'host', 'http')
const FILES = [
  'host/http.js',
  ...fs.readdirSync(DIR).filter((n) => n.endsWith('.js')).sort().map((n) => `host/http/${n}`),
]

export const HTTP_SRC = FILES.map((f) => fs.readFileSync(path.join(ROOT, f), 'utf8')).join('\n')
