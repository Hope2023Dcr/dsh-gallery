/**
 * HTTP op 域 · 导出与状态清理（exportManifest / exportList / clearState / openExportDir）（2027-01-01 拆分自 http.js，行为零变化）。
 */
import { buildLinkedMaskIndex, framesFilePath, readFrames } from '../frames.js'
// v1.5.0：交付清单。一个内核两个出口 —— 导出（这里）与 gallery_manifest 工具（tools.js）
// 共用 manifest.js，保证「您看到的清单」和「我读到的清单」永远是同一份数字。
import { buildManifest, manifestFileBase, manifestToCsv, manifestToJson, sanitizeSource } from '../manifest.js'
import { contextFilePath, readState } from '../context.js'
import { createHash } from 'node:crypto'
import { feedbackFilePath, readFeedback } from '../feedback.js'
import { promises as fsp } from 'node:fs'
import { labelsFilePath, readLabels } from '../labels.js'
import { marksFilePath, readMarks } from '../marks.js'
import path from 'node:path'
import { resolveOptions } from '../settings.js'
import { spawn } from 'node:child_process'
import { writeFileAtomic } from '../atomic.js'
import { LOG_RESOLVE, appendExportIndex, collectAllEntries, derivedStamp, json, manifestExportDir, readExportIndex, uniqueFilePath } from './shared.js'

export async function handleExportOps(op, body, resolved, config, ctx) {
          // v1.5.0：导出交付清单。落 CSV / JSON，给人看、进 Excel 做物料表。
          // 与 gallery_manifest 工具共用 buildManifest —— 两边数字永远一致。
          if (op === 'exportManifest') {

            try {

              const kind = body?.kind === 'file' ? 'file'
                : body?.kind === 'media' ? 'media'
                  : 'image'
              const scope = body?.scope === 'session' ? 'session' : 'global'
              const sessionId = typeof body?.sessionId === 'string' ? body.sessionId : ''
              const format = body?.format === 'json' ? 'json'
                : body?.format === 'both' ? 'both' : 'csv'
              const allowed = ['final', 'input', 'intermediate', 'unknown']
              const categories = Array.isArray(body?.categories)
                ? body.categories.map((c) => String(c ?? '')).filter((c) => allowed.includes(c))
                : []
              const relPaths = Array.isArray(body?.relPaths)
                ? body.relPaths.map((p) => String(p ?? '')).filter((p) => p !== '')
                : []
              const includeNotes = body?.includeNotes !== false
              // v1.6.2：来源标签（「全局资产」或当前对话标题），拼进文件名并在索引里留档
              const sourceLabel = sanitizeSource(body?.sourceLabel)

              const optsResolved = resolveOptions(config)
              let settingsStamp = 0
              try { settingsStamp = (await fsp.stat(optsResolved.settingsFile)).mtimeMs } catch { /* 还没有设置文件 */ }
              const derived = await derivedStamp(optsResolved)

              const collected = await collectAllEntries(config, kind, scope, sessionId, optsResolved, settingsStamp, derived)

              // 四个登记一次读齐：补「来源视频 / 时间码」「是否人工改过」「反馈备注」「配套遮罩」。
              // 遮罩必须走 buildLinkedMaskIndex：扫描条目里没有 maskPath 字段，
              // 只有这个索引知道哪张原图配哪张遮罩图。
              const [labelsDoc, framesDoc, feedbackDoc, maskIndex] = await Promise.all([
                readLabels(optsResolved.settingsFile),
                readFrames(optsResolved.settingsFile),
                readFeedback(optsResolved.settingsFile, optsResolved),
                buildLinkedMaskIndex(optsResolved.settingsFile),
              ])

              const manifest = await buildManifest({
                entries: collected.entries,
                relPaths,
                categories,
                frames: framesDoc?.frames ?? {},
                labels: labelsDoc?.labels ?? {},
                feedback: feedbackDoc?.feedback ?? {},
                masks: Object.fromEntries(maskIndex ?? []),
                scope,
                kind,
                includeNotes,
                // 显式指名的一批就必须全导（含带「继承 / 共享」角标的）；
                // 只有按分类整批扫（未指名）时才排除，避免父子会话重复计数。
                includeInherited: relPaths.length > 0,
                maxItems: 20000,   // 全库实测 6930 条，5000 会把尾巴截掉
              })

              if (manifest.items.length === 0) {
                return json({
                  ok: false,
                  error: {
                    code: 'empty',
                    message: '这批没有可导出的文件（可能还没打分类）',
                  },
                }, 400)
              }

              const dir = manifestExportDir()
              const base = manifestFileBase(manifest, { categories, source: sourceLabel })
              const exts = format === 'both' ? ['csv', 'json'] : [format]
              const files = []
              for (const ext of exts) {
                const target = await uniqueFilePath(dir, `${base}.${ext}`)
                const content = ext === 'csv'
                  ? manifestToCsv(manifest, { withNotes: includeNotes })
                  : manifestToJson(manifest)
                await writeFileAtomic(target, content)
                files.push({ ext, path: target, bytes: Buffer.byteLength(content, 'utf8') })
              }

              // v1.6.2：登记到索引，供面板「导出记录」长期回看 / 再次引用。
              // 索引写失败不影响导出本身（文件已经在盘上了），只吞掉 —— 少了记录比丢清单严重得多。
              try {
                const csvEntry = files.find((f) => f.ext === 'csv') ?? files[0]
                const jsonEntry = files.find((f) => f.ext === 'json')
                await appendExportIndex({
                  file: csvEntry === undefined ? base : path.basename(csvEntry.path),
                  jsonFile: jsonEntry === undefined ? '' : path.basename(jsonEntry.path),
                  base,
                  at: Date.now(),
                  scope,
                  sessionId,
                  sessionTitle: sanitizeSource(body?.sessionTitle),
                  kind,
                  total: manifest.items.length,
                  counts: manifest.summary?.counts ?? {},
                  categories,
                  bytes: files.reduce((n, f) => n + (Number(f.bytes) || 0), 0),
                })
              } catch (error) {
                LOG_RESOLVE('exportIndexFailed', { message: String(error?.message ?? error) })
              }

              return json({
                ok: true,
                dir,
                base,
                source: sourceLabel,
                files,
                count: manifest.items.length,
                summary: manifest.summary,
                truncated: manifest.truncated || collected.truncated,
              })

            } catch (error) {

              return json({ ok: false, error: { code: 'export-failed', message: String(error?.message ?? error) } }, 500)

            }

          }

          // v1.6.2：导出记录（只读）。面板「导出记录」列历史清单，随时再说一次路径。
          // 索引给「来源 / 分类 / 条数」，目录给「还在不在 / 多大」—— 两边合起来才算准。
          if (op === 'exportList') {

            try {

              const dir = manifestExportDir()
              let names = []
              try { names = await fsp.readdir(dir) } catch { names = [] }
              const onDisk = []
              for (const name of names) {
                const lower = name.toLowerCase()
                if (lower === 'index.json') continue
                if (!lower.endsWith('.csv') && !lower.endsWith('.json')) continue
                let st = null
                try { st = await fsp.stat(path.join(dir, name)) } catch { st = null }
                if (st === null || !st.isFile()) continue
                onDisk.push({ name, size: st.size, mtime: st.mtimeMs })
              }

              const byName = new Map(onDisk.map((f) => [f.name, f]))
              const indexed = await readExportIndex()
              const items = []
              const seen = new Set()
              for (const entry of indexed) {
                const name = String(entry?.file ?? '')
                if (name === '' || seen.has(name)) continue
                seen.add(name)
                const st = byName.get(name)
                items.push({
                  ...entry,
                  file: name,
                  exists: st !== undefined,
                  size: st === undefined ? (Number(entry?.bytes) || 0) : st.size,
                })
              }

              // 索引里没有的（1.6.1 及更早导的、或人手放进去的）：从文件名里认时间与条数。
              for (const f of onDisk) {
                if (seen.has(f.name)) continue
                seen.add(f.name)
                if (f.name.toLowerCase().endsWith('.json')) continue   // 只按 csv 列一条，别 csv/json 各算一次
                const stamp = f.name.match(/(\d{8})-(\d{4})/)
                let at = f.mtime
                if (stamp !== null) {
                  const y = Number(stamp[1].slice(0, 4))
                  const mo = Number(stamp[1].slice(4, 6)) - 1
                  const d = Number(stamp[1].slice(6, 8))
                  const hh = Number(stamp[2].slice(0, 2))
                  const mi = Number(stamp[2].slice(2, 4))
                  const parsed = new Date(y, mo, d, hh, mi).getTime()
                  if (Number.isFinite(parsed)) at = parsed
                }
                const cnt = f.name.match(/_(\d+)张/)
                items.push({
                  file: f.name,
                  at,
                  total: cnt === null ? null : Number(cnt[1]),
                  size: f.size,
                  exists: true,
                  legacy: true,
                })
              }

              items.sort((a, b) => Number(b?.at ?? 0) - Number(a?.at ?? 0))
              return json({ ok: true, dir, items: items.slice(0, 100), total: items.length })

            } catch (error) {

              return json({ ok: false, error: { code: 'export-list-failed', message: String(error?.message ?? error) } }, 500)

            }

          }

          // v1.5.0 隐私：清空本地登记（浏览记录 / 手动标签 / 截帧登记 / 反馈 / 判定标记）。
          // 两阶段：先 dryRun 报数并发一个 digest，确认时必须回传同一个 digest 才动手。
          // 这批数据不可再生（手动标签是人的判断），误触不是「再点一次就好」。
          // **只清登记文件，绝不碰任何资产文件。**
          if (op === 'clearState') {

            try {

              const asked = String(body?.scope ?? '')
              const single = ['context', 'labels', 'frames', 'feedback', 'marks']
              const scope = asked === 'annotations' ? 'annotations'
                : (single.includes(asked) ? asked : '')
              if (scope === '') {
                return json({
                  ok: false,
                  error: { code: 'invalid-scope', message: 'scope 只能是 context / labels / frames / feedback / marks / annotations' },
                }, 400)
              }

              const optsResolved = resolveOptions(config)
              const settingsFile = optsResolved.settingsFile
              const targets = scope === 'annotations' ? ['labels', 'frames', 'feedback', 'marks'] : [scope]

              const counts = {}
              for (const name of targets) {
                try {
                  if (name === 'context') {
                    const st = await readState(settingsFile)
                    counts.context = (Array.isArray(st?.recent) ? st.recent.length : 0) + ((st?.item ?? null) === null ? 0 : 1)
                  } else if (name === 'labels') {
                    const doc = await readLabels(settingsFile)
                    counts.labels = Object.keys(doc?.labels ?? {}).length
                  } else if (name === 'frames') {
                    const doc = await readFrames(settingsFile)
                    counts.frames = Object.keys(doc?.frames ?? {}).length
                  } else if (name === 'feedback') {
                    const doc = await readFeedback(settingsFile, optsResolved)
                    counts.feedback = Object.keys(doc?.feedback ?? {}).length
                  } else if (name === 'marks') {
                    const doc = await readMarks(settingsFile)
                    counts.marks = Object.keys(doc?.marks ?? {}).length
                  }
                } catch {
                  counts[name] = 0
                }
              }

              const digest = createHash('sha1')
                .update(JSON.stringify([scope, counts]))
                .digest('hex')
                .slice(0, 12)

              if (body?.dryRun !== false) {
                return json({ ok: true, dryRun: true, scope, counts, digest })
              }
              if (String(body?.digest ?? '') !== digest) {
                return json({
                  ok: false,
                  error: { code: 'digest-mismatch', message: '这期间登记有变化，请重新确认后再清空' },
                }, 409)
              }

              const cleared = {}
              for (const name of targets) {
                try {
                  if (name === 'context') {
                    // 浏览记录是临时状态文件，直接删；读路径对「文件不存在」本来就是容错的
                    await fsp.rm(contextFilePath(settingsFile), { force: true })
                    cleared.context = counts.context ?? 0
                  } else {
                    const file = name === 'labels' ? labelsFilePath(settingsFile)
                      : name === 'frames' ? framesFilePath(settingsFile)
                        : name === 'feedback' ? feedbackFilePath(settingsFile)
                          : marksFilePath(settingsFile)
                    // 写回空结构而不是删文件：保留 schema 与文件权限，读侧无需处理「缺失」
                    await writeFileAtomic(file, JSON.stringify({ schema: 1, [name]: {} }, null, 2))
                    cleared[name] = counts[name] ?? 0
                  }
                } catch (error) {
                  cleared[name] = -1
                  LOG_RESOLVE('clearState: 单项失败', { name, message: String(error?.message ?? error) })
                }
              }

              return json({ ok: true, dryRun: false, scope, cleared, counts })

            } catch (error) {

              return json({ ok: false, error: { code: 'clear-failed', message: String(error?.message ?? error) } }, 500)

            }

          }

          // ---------- 打开导出目录（v1.6.0：清单落盘后的便捷入口）----------
          //
          // 只认「导出目录」这一个位置，不接受调用方传任意路径 ——
          // 否则这就是一个「用系统程序打开任意文件」的口子，没必要开。
          if (op === 'openExportDir') {
            const dir = manifestExportDir()
            try { await fsp.mkdir(dir, { recursive: true }) } catch { /* 打不开归下面统一报 */ }
            try {
              let command
              let args
              if (process.platform === 'win32') {
                command = 'explorer.exe'
                args = [dir]
              } else if (process.platform === 'darwin') {
                command = 'open'
                args = [dir]
              } else {
                command = 'xdg-open'
                args = [dir]
              }
              // 不手工加引号、不经 cmd 中转（v0.13.5 的教训：引号会变成字面字符）
              const child = spawn(command, args, { detached: true, stdio: 'ignore' })
              child.unref()
              return json({ ok: true, dir, via: command })
            } catch (error) {
              return json({ ok: false, dir, error: { code: 'open-failed', message: String(error?.message ?? error) } }, 500)
            }
          }

  return undefined
}
