/**
 * HTTP op 域 · 删除与回收站（deleteDiscarded / delete / undoDelete / trashList）（2027-01-01 拆分自 http.js，行为零变化）。
 */
import { createHash } from 'node:crypto'
import { deleteFrames, readFrames, restoreFrames } from '../frames.js'
import { deleteLabels, readLabels, setLabelsBatch } from '../labels.js'
// v1.6.0：删除先进回收区（可 Ctrl+Z 撤销），不再直接 rm
import { discardBatch, isSafeToken, listTrash, moveToTrash, restoreBatch, trashRootDir } from '../trash.js'
import { promises as fsp } from 'node:fs'
import { marksFilePath, readMarks, setMarksBatch, writeMarks } from '../marks.js'
import path from 'node:path'
import { readHiddenList, readSettingsFile, resolveOptions } from '../settings.js'
import { resolveDeliveryAbsolute, resolveReadable } from '../media.js'
import { deliveryRelToAbs, json, resolveUnderRoots } from './shared.js'
import { rootOfAbs } from './derived.js'

export async function handleDeleteOps(op, body, resolved, config, ctx) {
          if (op === 'deleteDiscarded') {
            /**
             * 清掉废稿（v0.13.7）—— **永久删除、不进回收站、不可逆**。
             *
             * 安全闸门（缺一不可）：
             *   1. 两阶段：先 dryRun 拿清单，人看完再 confirm 真删
             *   2. 清单一致性：真删时用 digest 校验「删的就是刚才看过的那批」
             *   3. 每批上限 10 个（超过由前端分批，服务端再兜一层）
             *   4. 只删 roots 内的普通文件
             *   5. 绝不删插件自己的数据文件（settings / marks）
             *   6. 删完同步清掉对应 marks，并返回被清的路径供前端清反馈篮
             *
             * body: { paths: string[], dryRun?: boolean, confirm?: boolean, digest?: string }
             */
            const paths = Array.isArray(body?.paths) ? body.paths : null
            if (paths === null || paths.length === 0) {
              return json({ ok: false, error: { code: 'bad-request', message: '缺少 paths 数组' } }, 400)
            }
            if (paths.length > 10) {
              return json({
                ok: false,
                error: { code: 'batch-too-large', message: '单批最多 10 个，请分批处理', count: paths.length },
              }, 400)
            }

            const opts = resolveOptions(config)
            const settingsFile = opts.settingsFile
            const marksFile = marksFilePath(settingsFile)
            const forbidden = new Set([settingsFile, marksFile, settingsFile + '.tmp', marksFile + '.tmp'])

            // ---- 逐个解析并校验 ----
            const entries = []
            const rejected = []
            for (const p of paths) {
              const relPath = String(p ?? '')
              if (relPath === '') { rejected.push({ path: relPath, reason: 'empty-path' }); continue }
              let abs
              try {
                abs = path.isAbsolute(relPath) ? relPath : resolveUnderRoots(opts.roots, relPath)
              } catch {
                rejected.push({ path: relPath, reason: 'outside-roots' }); continue
              }
              if (abs === null || abs === undefined) {
                rejected.push({ path: relPath, reason: 'outside-roots' }); continue
              }
              // 插件自身数据文件一律拒绝
              if (forbidden.has(abs)) {
                rejected.push({ path: relPath, reason: 'plugin-data-file' }); continue
              }
              let st
              try {
                st = await fsp.stat(abs)
              } catch {
                rejected.push({ path: relPath, reason: 'not-found' }); continue
              }
              if (!st.isFile()) {
                rejected.push({ path: relPath, reason: 'not-a-file' }); continue
              }
              entries.push({ relPath, absolute: abs, size: st.size })
            }

            // 清单指纹：路径排序后 hash，确保「确认的就是看过的」
            const digestOf = (list) => {
              const h = createHash('sha1')
              for (const e of [...list].map((x) => x.absolute).sort()) h.update(e)
              return h.digest('hex')
            }
            const digest = digestOf(entries)

            // ---- dryRun：只列清单，不动磁盘 ----
            if (body?.dryRun === true) {
              return json({
                ok: true,
                dryRun: true,
                count: entries.length,
                digest,
                files: entries.map((e) => ({ path: e.relPath, absolute: e.absolute, size: e.size })),
                rejected,
              })
            }

            // ---- 真删：必须显式 confirm + digest 一致 ----
            if (body?.confirm !== true) {
              return json({ ok: false, error: { code: 'confirm-required', message: '缺少 confirm 标记' } }, 400)
            }
            if (typeof body?.digest !== 'string' || body.digest !== digest) {
              return json({
                ok: false,
                error: { code: 'digest-mismatch', message: '文件清单已变化（可能被重新扫描或改动），请重新确认' },
              }, 409)
            }

            // ---- 执行删除（任一批失败立即停，不自动重试）----
            const deleted = []
            const failed = []
            for (const e of entries) {
              try {
                await fsp.unlink(e.absolute)
                deleted.push(e.relPath)
              } catch (error) {
                failed.push({ path: e.relPath, reason: String(error?.message ?? error) })
              }
            }

            // ---- 同步清掉这些路径的 marks ----
            let marksLeft = {}
            if (deleted.length > 0) {
              try {
                const cur = await readMarks(settingsFile)
                const next = { ...cur.marks }
                for (const rp of deleted) delete next[rp]
                await writeMarks(settingsFile, next)
                marksLeft = next
              } catch (error) {
                return json({
                  ok: false,
                  error: {
                    code: 'marks-cleanup-failed',
                    message: '文件已删但标记清理失败：' + String(error?.message ?? error),
                    deleted,
                  },
                }, 500)
              }
            }

            // 文件删了，手动标签覆写与截帧登记一并清掉（失败不影响删除结果）
            if (deleted.length > 0) {
              try { await deleteLabels(settingsFile, deleted) } catch { /* 忽略 */ }
              try { await deleteFrames(settingsFile, deleted) } catch { /* 忽略 */ }
            }

            return json({
              ok: failed.length === 0,
              deleted,
              failed,
              rejected,
              marks: marksLeft,
              note: `永久删除 ${deleted.length} 个文件（不进回收站）`,
            })
          }

          // ---------- 删除文件（不可逆，前端必须二次确认）----------
          if (op === 'delete') {

            // 2026-11-25：支持单条与批量。前端批量删除时传 paths 数组，
            // 旧调用仍可传 path 单条；两条通道走同一套清理逻辑。
            if (body?.confirm !== true) {
              return json({ ok: false, error: { code: 'need-confirm', message: '需要确认后才能删除' } }, 400)
            }

            const rawList = Array.isArray(body?.paths)
              ? body.paths
              : (typeof body?.path === 'string' ? [body.path] : [])
            const reqPaths = []
            const seen = new Set()
            for (const rawPath of rawList) {
              if (typeof rawPath !== 'string') continue
              const p = rawPath.trim()
              if (p === '') continue
              const key = p.replace(/\\/g, '/').toLowerCase()
              if (seen.has(key)) continue
              seen.add(key)
              reqPaths.push(p)
            }
            if (reqPaths.length === 0) {
              return json({ ok: false, error: { code: 'invalid-path', message: '缺少要删除的文件路径' } }, 400)
            }

            const opts = resolveOptions(config)
            const failed = []
            const notFound = []
            const targets = []

            // 先全部解析成绝对路径，再统一搬 —— 顺序不能反：
            // 解析失败的不能挡住已解析的，搬的时候也得知道它原本属于哪个产出根。
            for (const p of reqPaths) {
              const relKey = p.replace(/\\/g, '/')
              try {
                // 2026-12-02：本次产出可能在产出根外，仍按本次交付白名单解析；
                // 回收区 relPath 用「文件名」、root 用父目录，撤销才能拼回原位。
                const deliveryAbs = deliveryRelToAbs(p)
                const found = deliveryAbs !== ''
                  ? await resolveDeliveryAbsolute(deliveryAbs, Number.MAX_SAFE_INTEGER)
                  : await resolveReadable(resolved.roots, p, resolved)
                if (found === null) {
                  notFound.push(relKey)
                  continue
                }
                const isDelivery = deliveryAbs !== ''
                targets.push({
                  relPath: isDelivery ? path.basename(found.absolute) : relKey,
                  absPath: found.absolute,
                  root: isDelivery ? path.dirname(found.absolute) : rootOfAbs(resolved.roots, found.absolute),
                  stateRelPath: relKey,
                })
              } catch (error) {
                failed.push({ path: relKey, reason: String(error?.message ?? error) })
              }
            }

            // 删除前先拍登记快照：撤销时要把 marks / labels / frames 一起补回来。
            // 键大小写按「归一后」比，Windows 上同一文件两种写法都算命中。
            const touched = new Set(targets.flatMap((t) => [
              String(t.relPath ?? '').toLowerCase(),
              String(t.stateRelPath ?? t.relPath ?? '').toLowerCase(),
            ]))
            const pickByRel = (obj) => {
              const out = {}
              for (const [k, v] of Object.entries(obj ?? {})) {
                if (touched.has(String(k).toLowerCase())) out[k] = v
              }
              return out
            }
            const snapshot = { marks: {}, labels: {}, frames: {} }
            try { snapshot.marks = pickByRel((await readMarks(opts.settingsFile)).marks) } catch { /* 快照失败只影响撤销时补标记 */ }
            try { snapshot.labels = pickByRel((await readLabels(opts.settingsFile)).labels) } catch { /* 同上 */ }
            try { snapshot.frames = pickByRel((await readFrames(opts.settingsFile)).frames) } catch { /* 同上 */ }

            // v1.6.0：搬进回收区，不再 fsp.rm —— 撤销靠它，没有回收区就没有撤销
            const trashed = await moveToTrash(opts.settingsFile, targets, snapshot)
            const absByRel = new Map(targets.map((t) => [t.relPath, t.absPath]))
            const deletedRels = trashed.moved.map((m) => String(m.relPath))
            const deletedAbs = deletedRels.map((rel) => absByRel.get(rel) ?? '')
            for (const f of trashed.failed) failed.push({ path: String(f?.path ?? ''), reason: String(f?.reason ?? '') })

            if (deletedRels.length === 0) {
              return json({
                ok: false,
                error: {
                  code: notFound.length > 0 ? 'not-readable' : 'delete-failed',
                  message: notFound.length > 0 ? '文件不存在或不可读' : '删除失败',
                },
                failed,
                notFound,
              }, notFound.length > 0 ? 404 : 500)
            }

            // 删除后从隐藏列表里清掉，避免残留（批量时一次写盘）
            try {
              const hidden = new Set(await readHiddenList(opts.settingsFile))
              let hiddenChanged = false
              for (const rel of deletedRels) {
                if (hidden.delete(rel)) hiddenChanged = true
              }
              if (hiddenChanged) {
                const current = readSettingsFile(opts.settingsFile)
                await fsp.writeFile(opts.settingsFile, JSON.stringify({ ...current, hidden: [...hidden] }, null, 2), 'utf8')
              }
            } catch { /* 忽略：隐藏列表清理失败不影响删除结果 */ }

            // 标记 / 手动标签 / 截帧登记一并清掉，避免残留孤儿记录（失败不影响删除结果）。
            // 与快照同一口径：按键归一后匹配，别因为大小写不同留下一堆孤儿。
            let marksLeft = {}
            try {
              const cur = await readMarks(opts.settingsFile)
              const next = { ...cur.marks }
              for (const k of Object.keys(next)) {
                if (touched.has(k.toLowerCase())) delete next[k]
              }
              await writeMarks(opts.settingsFile, next)
              marksLeft = next
            } catch { /* 忽略 */ }
            try {
              const cur = await readLabels(opts.settingsFile)
              const hitKeys = Object.keys(cur.labels ?? {}).filter((k) => touched.has(k.toLowerCase()))
              if (hitKeys.length > 0) await deleteLabels(opts.settingsFile, hitKeys)
            } catch { /* 忽略 */ }
            try {
              const cur = await readFrames(opts.settingsFile)
              const hitKeys = Object.keys(cur.frames ?? {}).filter((k) => touched.has(k.toLowerCase()))
              if (hitKeys.length > 0) await deleteFrames(opts.settingsFile, hitKeys)
            } catch { /* 忽略 */ }

            return json({
              ok: failed.length === 0 && notFound.length === 0,
              deleted: deletedAbs,
              deletedPaths: deletedRels,
              failed,
              notFound,
              marks: marksLeft,
              // 前端拿它做 Ctrl+Z（撤销 = 把这批从回收区搬回来）
              undoToken: trashed.token,
              trashed: deletedRels.length,
              trashRetainHours: Number(opts.trashTtlHours) > 0 ? Number(opts.trashTtlHours) : 0,
            })

          }

          // ---------- 撤销删除（v1.6.0，前端 Ctrl+Z）----------
          //
          // 语义只有一条：**把这一批从回收区搬回原位**。
          // 不新建文件、不猜内容 —— 撤销能成立的前提是删除时压根没真删。
          //
          // 三处克制的设计：
          //   · 原位已有同名文件 → 记冲突，绝不覆盖（那份新的更可能是当前要用的）；
          //   · 登记（marks/labels/frames）只补「当前没有」的，不盖掉删除后重新做的标注；
          //   · 只有整批都还原成功才丢批次目录，有冲突/失败就留着，人能再试。
          if (op === 'undoDelete') {
            const token = String(body?.token ?? '')
            if (!isSafeToken(token)) {
              return json({ ok: false, error: { code: 'invalid-token', message: '撤销凭证无效' } }, 400)
            }
            try {
              const opts = resolveOptions(config)
              const result = await restoreBatch(opts.settingsFile, token)
              if (result === null || result.ok === false && !Array.isArray(result.restored)) {
                return json({
                  ok: false,
                  error: { code: 'batch-not-found', message: '这批已经不在回收区（可能已过保留期被清理）' },
                }, 404)
              }
              const restored = Array.isArray(result.restored) ? result.restored : []
              const failed = Array.isArray(result.failed) ? result.failed : []
              const conflicts = Array.isArray(result.conflicts) ? result.conflicts : []
              const state = result.state ?? { marks: {}, labels: {}, frames: {} }
              let stateRestored = 0

              try {
                const cur = await readMarks(opts.settingsFile)
                const have = new Set(Object.keys(cur.marks ?? {}).map((k) => k.toLowerCase()))
                const add = Object.entries(state.marks ?? {})
                  .filter(([k]) => !have.has(String(k).toLowerCase()))
                  .map(([k, v]) => ({ path: k, mark: v }))
                if (add.length > 0) {
                  await setMarksBatch(opts.settingsFile, add)
                  stateRestored += add.length
                }
              } catch { /* 登记补不回来不影响文件已还原 */ }

              try {
                const cur = await readLabels(opts.settingsFile)
                const have = new Set(Object.keys(cur.labels ?? {}).map((k) => k.toLowerCase()))
                const add = Object.entries(state.labels ?? {})
                  .filter(([k]) => !have.has(String(k).toLowerCase()))
                  .map(([k, v]) => ({ path: k, label: v }))
                if (add.length > 0) {
                  await setLabelsBatch(opts.settingsFile, add)
                  stateRestored += add.length
                }
              } catch { /* 同上 */ }

              // restoreFrames 自己会跳过已存在的键
              try { await restoreFrames(opts.settingsFile, state.frames) } catch { /* 同上 */ }

              let discarded = false
              if (failed.length === 0 && conflicts.length === 0) {
                discarded = await discardBatch(opts.settingsFile, token)
              }

              return json({
                ok: restored.length > 0,
                token,
                restored: restored.length,
                restoredPaths: restored.map((r) => String(r.relPath ?? '')),
                failed,
                conflicts,
                stateRestored,
                discarded,
              })
            } catch (error) {
              return json({ ok: false, error: { code: 'undo-failed', message: String(error?.message ?? error) } }, 500)
            }
          }

          // ---------- 回收区清单（排障用：还能撤销哪些批次）----------
          if (op === 'trashList') {
            try {
              const opts = resolveOptions(config)
              const batches = await listTrash(opts.settingsFile, 20)
              return json({
                ok: true,
                dir: trashRootDir(opts.settingsFile),
                batches,
                retainHours: Number(opts.trashTtlHours) > 0 ? Number(opts.trashTtlHours) : 0,
              })
            } catch (error) {
              return json({ ok: false, error: { code: 'trash-list-failed', message: String(error?.message ?? error) } }, 500)
            }
          }

  return undefined
}
