/**
 * 2026-11-15 19:46 老板实测报的两处，加守卫防回归：
 *   A. 新对话只查了三张图，跑完却有 217 张图被算进这个对话列表（真实资产复现）。
 *      根因：「同目录放宽」把引用过的目录里所有历史图都当成本对话素材。
 *      修法：放宽只收「本对话开始之后新出现 / 改动」的文件。
 *   B. 问「最后三张定稿图」用了 2 分 6 秒：工具本身 6.9 秒就答对了，
 *      慢在模型被「需要更多请提高 limit」带着反复查、还自己跑脚本核对。
 *      修法：去掉诱导、给最新三张速览、明写禁止复核、12 秒短时复用扫描结果。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { SCAN_SRC } from './_scan-src.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')
const scan = await import(pathToFileURL(path.join(ROOT, 'host/scan.js')).href)

test('Q1 isFreshSince：拿不到会话开始时间一律不放宽，旧文件不放行，新文件放行', () => {
  assert.equal(scan.isFreshSince({ mtimeMs: 999, birthtimeMs: 999 }, 0), false)
  assert.equal(scan.isFreshSince(null, 1000), false)
  assert.equal(scan.isFreshSince({ mtimeMs: 500, birthtimeMs: 500 }, 1000), false)
  assert.equal(scan.isFreshSince({ mtimeMs: 1000, birthtimeMs: 500 }, 1000), true)
  assert.equal(scan.isFreshSince({ mtimeMs: 500, birthtimeMs: 1500 }, 1000), true,
    '手工拷贝的旧图 mtime 老但创建时间是新的，仍要认')
})

test('Q2 两处同目录放宽必须共用同一把尺子', () => {
  const src = SCAN_SRC
  assert.match(src, /export function isFreshSince/)
  assert.match(src, /sessionStartMs = Number\(scopeInfo\.sessionStartMs\) \|\| 0/)
  assert.match(src, /globalCurrentStartMs = Number\(current\.sessionStartMs\) \|\| 0/)
  // 2026-11-16 第一档：第二阶段的 stat 挪进并发回调，出局写成 return null（等价于原 continue）
  assert.match(src, /if \(c\.looseDirHit && !isFreshSince\(stat, freshBase\)\) return null/)
  assert.match(src, /isFreshSince\(\{ mtimeMs: item\.mtime, birthtimeMs: item\.birthtimeMs \}, globalCurrentStartMs\)/,
    '全局组必须连文件创建时间一起判，否则与当前对话视图差一张')
  assert.match(src, /birthtimeMs: stat\.birthtimeMs/)
  assert.match(src, /sessionStartMs,\r?\n\s*globalCurrentStartMs,/, '诊断信息要带两个时间')
})

test('Q3 查图工具不许再诱导反复重查，并给最新三张速览', () => {
  const src = read('host/tools.js')
  assert.match(src, /本清单即最终依据，直接据此作答/)
  assert.match(src, /最新 \$\{top\.length\} 张/)
  assert.match(src, /禁止再运行命令行 \/ 脚本 \/ 读取源码去重复扫描或核对/)
  assert.match(src, /结果已核对完毕，禁止再用命令行/)
  assert.doesNotMatch(src, /需要更多请提高 limit/)
  assert.doesNotMatch(src, /不要为了确认排序反复调大 limit 重查/)
  assert.match(src, /const SCAN_TTL_MS = 12_000/, '重复查询要能复用扫描结果')
  assert.match(src, /scanWithShortCache\(config, kind, scope, execSessionId, opts\)/)
})

test('Q4 本机集成：只查了三张图的新对话不该被塞进几百张历史图', async (t) => {
  const home = 'C:/Users/Administrator/.dsh'
  const settings = path.join(home, 'dsh-gallery.json')
  const log = path.join(home, 'sessions',
    '--D-Downloads-comfyui~5DE5~4F5C~6D41api--',
    'session-9be34dbc-6053-4d71-a6bc-35a765b54789', 'session.v4.jsonl.zstd')
  if (!fs.existsSync(settings) || !fs.existsSync(log)) {
    t.skip('该会话日志 / 配置已不在，跳过本机集成')
    return
  }
  const config = JSON.parse(fs.readFileSync(settings, 'utf8'))
  const sid = 'session-9be34dbc-6053-4d71-a6bc-35a765b54789'
  const { resolveSessionScope } = scan
  const { resolveOptions } = await import(pathToFileURL(path.join(ROOT, 'host/settings.js')).href)
  const scope = await resolveSessionScope({}, sid, resolveOptions({}).roots)
  assert.ok(scope.sessionStartMs > 0, '必须拿得到会话开始时间')

  const g = await scan.scanGallery(config, 'image', 'global', sid, 1)
  const s = await scan.scanGallery(config, 'image', 'session', sid, 1)
  const cur = g.groups?.find((x) => x.sessionId === sid)
  const exact = (scope.relPaths ?? []).filter((p) => /\.(png|jpe?g|webp|gif|bmp)$/i.test(p)).length
  // 2026-12-02：组里现在含「本次产出」交付（产出根外），判历史图涌入要先把交付扣掉
  const deliveredN = Number(s.deliveredTotal ?? 0)
  // 放宽只允许带进会话期间的新文件，绝不能是几百张历史图。
  // 阈值别写死 5：老板会在同一个会话里连续出图（2026-11-16 上午就新增了 6 张，
  // 会话日志 10:55 仍在写），会话越活跃这条越容易假红。真正的回归是
  // 「几百张历史图涌进来」，留 20 的余量照样抓得到，另有下半句兜底。
  assert.ok(cur.fileCount - deliveredN <= exact + 20,
    `新对话组 ${cur.fileCount} 张（含交付 ${deliveredN}），精确引用只有 ${exact} 张，历史图又被放宽进来了`)
  assert.ok(cur.fileCount - deliveredN < Math.max(50, g.total * 0.5),
    `新对话组 ${cur.fileCount} 张，已接近全库 ${g.total} 张的一半 —— 这是真回归`)
  assert.equal(cur.fileCount, s.total + deliveredN, '全局组与当前对话视图张数必须一致（含本次产出交付）')
  const a = new Set((cur.files ?? []).map((f) => f.relPath))
  const b = new Set((s.items ?? []).map((f) => f.relPath))
  assert.equal(a.size, (cur.files ?? []).length, '组明细不许重复')
  for (const rel of b) assert.ok(a.has(rel), `全局组少了 ${rel}`)
  const summed = (g.groups ?? []).reduce((n, x) => n + x.fileCount, 0)
  // 2026-11-25：一张图可以同时属于多个「用过它」的对话（多归属），
  // 所以组内条目之和 >= 总数；判据改成「去重后必须覆盖全部」，既不丢也不重。
  assert.ok(summed >= g.total, '组内条目之和不可能小于总条目')
  const covered = new Set()
  for (const grp of (g.groups ?? [])) {
    for (const f of (grp.files ?? [])) covered.add(f.relPath)
  }
  // 2026-12-28 口径统一：引用资料也并入全局分组，覆盖集可比
  // 「根内 total + 交付 deliveredTotal」多出引用条数；核心契约仍是「只搬文件、不能丢」。
  assert.ok(covered.size >= g.total + Number(g.deliveredTotal ?? 0),
    '重新归属只搬文件，不能丢文件（交付与引用同样在组里）')
  assert.equal(g.scopeInfo.globalCurrentStartMs, scope.sessionStartMs)
})
