/**
 * HTTP op 域 · 查询与列表（selfcheck / list / categoryPaths / groupMore / raw / preview / changes / changesAck）（2027-01-01 拆分自 http.js，行为零变化）。
 */
import { OFFICE_TEXT_EXTS, renderOfficePreview, renderPreview } from '../preview.js'
import { contentTypeFor, resolveDeliveryAbsolute, resolveReadable } from '../media.js'
import { promises as fsp } from 'node:fs'
import path from 'node:path'
import { resolveOptions } from '../settings.js'
import { runRefreshSelfCheck } from '../refresh-selfcheck.js'
import { scanGallery } from '../scan.js'
import { GROUPS_FULL_CACHE_MS, GROUP_MORE_LIMIT_MAX, GROUP_PAGE, LIST_CACHE_MS, changeBucket, changeTracker, collectAllEntries, derivedStamp, groupsCacheKey, groupsFullCache, json, listCache, listInflight, outsideBaselineBySid, outsideFingerprint, pruneGroupsFullCache, pruneListCache, resolveAssetPath, slimGroups } from './shared.js'
import { applyAssetFilter } from './search.js'

export async function handleListOps(op, body, resolved, config, ctx) {
          // P0 · 2026-12-21：刷新链路自检（三表一致性 + 6 类历史根因）。
          // 面板首屏读一次画诊断条；异常时把脱节项直接摊给老板看。
          if (op === 'selfcheck') {
            try {
              return json({ ok: true, report: runRefreshSelfCheck() })
            } catch (error) {
              return json({ ok: false, error: { code: 'selfcheck-failed', message: String(error?.message ?? error) } }, 500)
            }
          }

          if (op === 'list') {

            try {

              // 三种画廊：图片 / 文件 / 音视频（v0.10.1）

              const kind = body?.kind === 'file' ? 'file'

                : body?.kind === 'media' ? 'media'

                  : 'image'

              const scope = body?.scope === 'session' ? 'session' : 'global'

              const sessionId = typeof body?.sessionId === 'string' ? body.sessionId : ''

              // ── v0.16.4：检索维度 ──────────────────────────────────
              // 目标：Agent 能按条件取资产（不只是「当前选中那一张」）。
              // 全部可选、AND 组合；分类取的是**手动标签覆写后的生效值**（与台面显示一致）。
              const filterLabel = typeof body?.label === 'string' ? body.label : ''
              const filterCategory = typeof body?.category === 'string' ? body.category : ''
              const filterAction = typeof body?.action === 'string' ? body.action : ''
              const filterExt = typeof body?.ext === 'string' ? body.ext.toLowerCase() : ''
              const filterQuery = typeof body?.q === 'string' ? body.q.trim().toLowerCase() : ''
              const filterLimit = Math.max(1, Math.min(500, Math.trunc(Number(body?.limit)) || 100))
              const hasFilter = filterLabel !== '' || filterCategory !== '' || filterAction !== ''
                || filterExt !== '' || filterQuery !== ''

              // 配置 / 隐藏列表写在 settingsFile 里，它的 mtime 变了就让缓存失效。
              // sessionId 必须在键里：切对话后不能复用上一会话的分组结果。
              let settingsStamp = 0
              try { settingsStamp = (await fsp.stat(resolved.settingsFile)).mtimeMs } catch { /* 文件还不存在 */ }
              // 2026-11-15：登记文件（画遮罩 / 粘贴 / 裁剪 / 改标签 / 判定）也会改变归属与分类，
              // 不纳入键就会返回旧快照 —— 详见 derivedStamp() 的注释。
              const derived = await derivedStamp(resolved)
              const cacheKey = JSON.stringify([
                kind, scope, sessionId, body?.page ?? 1,
                resolved.roots, resolved.windowHours, resolved.maxDepth,
                resolved.maxItems, settingsStamp, derived,
                // P0 第二项：四类根外收录源走同一份统一指纹（present / 引用 /
                // 虚拟根 / 批量目录卡），任一类新增或删除都换键，不再各算各的。
                scope === 'session' ? await outsideFingerprint(sessionId, config) : '',
                // 2026-12-03：目录变动也要算 —— 拷入 / 删除文件只动它，
                // 没有别的指纹可用。v1.7.0 起按 500ms 分桶，见 changeBucket()。
                changeBucket(),
                filterLabel, filterCategory, filterAction, filterExt,
                filterQuery, filterLimit,
              ])
              pruneListCache()
              const hit = listCache.get(cacheKey)
              if (hit !== undefined && Date.now() - hit.at < LIST_CACHE_MS) return json(hit.value)
              const inflight = listInflight.get(cacheKey)
              if (inflight !== undefined) return json(await inflight)

              const task = scanGallery(config, kind, scope, sessionId, body?.page)
                .then((value) => {
                  // 2026-12-03：扫描顺手算出「本对话在产出根外的工作目录」，
                  // 这里同步给变动监听挂上 fs.watch —— 老板往这些目录拷 / 删文件，
                  // 面板要立刻变，而不是等兜底轮询（原来虚拟根根本没人盯）。
                  if (changeTracker !== null) {
                    try {
                      changeTracker.syncExtraRoots(value?.outsideDirs?.dirs, value?.outsideDirs?.sessionId)
                    } catch { /* 监听失败不影响列表 */ }
                  }
                  // ── v0.16.4：按条件过滤 ────────────────────────────
                  // 判定动作来自 marks 文件；手动标签已在 scan 阶段
                  // 覆写到 item.category，所以这里直接用 category 即可。
                  if (!hasFilter) {
                    // 全量明细留在服务端缓存，响应瘦身：每组只带前 60 张。
                    if (scope === 'global' && Array.isArray(value.groups)) {
                      groupsFullCache.set(
                        groupsCacheKey(kind, scope, sessionId, resolved, settingsStamp, derived),
                        { at: Date.now(), groups: value.groups },
                      )
                      pruneGroupsFullCache(Date.now())
                    }
                    const slim = slimGroups(value, GROUP_PAGE)
                    listCache.set(cacheKey, { at: Date.now(), value: slim })
                    return slim
                  }
                  return applyAssetFilter(value, {
                    filterLabel, filterCategory, filterAction, filterExt,
                    filterQuery, filterLimit,
                    settingsFile: resolved.settingsFile,
                  }).then((filtered) => {
                    listCache.set(cacheKey, { at: Date.now(), value: filtered })
                    return filtered
                  })
                })
                .finally(() => { listInflight.delete(cacheKey) })
              listInflight.set(cacheKey, task)
              return json(await task)

            } catch (error) {

              return json({ ok: false, error: { code: 'scan-failed', message: String(error?.message ?? error) } }, 500)

            }

          }

          // ---------- 按分类取全部路径（2026-11-25）----------

          // 「按标签选择」需要该分类下的**全部**文件：列表接口在「当前对话」视图
          // 是分页的（每页 60），带 category 过滤也只是过滤当前页 —— 只在已加载
          // 的条目里挑，点了「选」却只选中 60 张，等于又一次「批量没生效」。
          // 这里单独给一个纯读接口，只回 relPath 数组。
          //
          // 速度：全局视图复用 groupsFullCache（老板刚看过列表就是热数据）；
          // 当前对话视图把 maxItems 抬到 5000 一次拿全，不按页重扫。
          if (op === 'categoryPaths') {

            try {

              const kind = body?.kind === 'file' ? 'file'
                : body?.kind === 'media' ? 'media'
                  : 'image'
              const scope = body?.scope === 'session' ? 'session' : 'global'
              const sessionId = typeof body?.sessionId === 'string' ? body.sessionId : ''
              const wanted = String(body?.category ?? '')
              if (!['final', 'input', 'intermediate', 'unknown'].includes(wanted)) {
                return json({ ok: false, error: { code: 'invalid-category', message: '分类只能是 final / input / intermediate / unknown' } }, 400)
              }

              const optsResolved = resolveOptions(config)
              let settingsStamp = 0
              try { settingsStamp = (await fsp.stat(optsResolved.settingsFile)).mtimeMs } catch { /* 文件还不存在 */ }
              const derived = await derivedStamp(optsResolved)

              // 与 exportManifest 共用同一个收集函数：圈中多少张，导出的就得是多少张
              const collected = await collectAllEntries(config, kind, scope, sessionId, optsResolved, settingsStamp, derived)
              const entries = collected.entries
              const truncated = collected.truncated

              const paths = []
              const seen = new Set()
              for (const f of entries) {
                const rp = typeof f?.relPath === 'string' ? f.relPath : ''
                if (rp === '' || seen.has(rp)) continue
                const cat = typeof f?.category === 'string' && f.category !== '' ? f.category : 'unknown'
                if (cat !== wanted) continue
                seen.add(rp)
                paths.push(rp)
              }

              return json({ ok: true, category: wanted, count: paths.length, truncated, paths })

            } catch (error) {

              return json({ ok: false, error: { code: 'scan-failed', message: String(error?.message ?? error) } }, 500)

            }

          }

          if (op === 'groupMore') {
            try {
              const kind = body?.kind === 'file' ? 'file'
                : body?.kind === 'media' ? 'media'
                  : 'image'
              const sessionId = typeof body?.sessionId === 'string' ? body.sessionId : ''
              // groupKey 优先用调用方给的；没给就用 sessionId 兜底 ——
              // 漏传就回空数组、前端再拿空数组覆盖整组，是「组只剩几张」那类事故的源头。
              const groupKey = String(body?.groupKey ?? '') || sessionId
              const offset = Math.max(0, Math.trunc(Number(body?.offset)) || 0)
              const limit = Math.max(1, Math.min(GROUP_MORE_LIMIT_MAX, Math.trunc(Number(body?.limit)) || GROUP_PAGE))
              let settingsStamp = 0
              try { settingsStamp = (await fsp.stat(resolved.settingsFile)).mtimeMs } catch { /* 文件还不存在 */ }
              // 与 list 用同一把尺子：登记文件变了，缓存必须换一份，否则「再显示 N 张」会回旧快照
              const derived = await derivedStamp(resolved)
              const gKey = groupsCacheKey(kind, 'global', sessionId, resolved, settingsStamp, derived)
              let entry = groupsFullCache.get(gKey)
              // v1.6.5：force=true 来自「点开已归档 / 已隐藏的对话」。
              // 这两类组平时不参与增量刷新，全靠点开这一次拿新数据，
              // 所以必须绕开 10 分钟缓存真扫一次，否则点开还是旧快照。
              if (body?.force === true || entry === undefined || Date.now() - entry.at > GROUPS_FULL_CACHE_MS) {
                const fresh = await scanGallery(config, kind, 'global', sessionId, 1)
                entry = { at: Date.now(), groups: Array.isArray(fresh.groups) ? fresh.groups : [] }
                groupsFullCache.set(gKey, entry)
                pruneGroupsFullCache(Date.now())
              }
              const keyOf = (g) => String(g?.sessionId ?? '__history__')
              const group = entry.groups.find((g) => keyOf(g) === groupKey)
              if (group === undefined) return json({ ok: true, files: [], total: 0, hasMore: false })
              const all = Array.isArray(group.files) ? group.files : []
              const files = all.slice(offset, offset + limit)
              return json({
                ok: true,
                files,
                total: Number(group.fileCount) || all.length,
                hasMore: offset + files.length < all.length,
              })
            } catch (error) {
              return json({ ok: false, error: { code: 'group-more-failed', message: String(error?.message ?? error) } }, 500)
            }
          }

          if (op === 'raw') {

            // raw 要给播放器取整个文件，必须用媒体上限（默认 200MB）。
            // 不传 byteCap 会回退到 maxImageBytes（64MB）—— 127MB 视频会被判「不可读」→ 404。
            const rawPath = String(body?.path ?? '')
            const found = rawPath.startsWith('@@delivery@@')
              ? await resolveDeliveryAbsolute(decodeURIComponent(rawPath.slice('@@delivery@@'.length)), resolved.maxMediaBytes)
              : await resolveReadable(resolved.roots, body?.path, resolved, resolved.maxMediaBytes)

            if (found === null) return json({ ok: false, error: { code: 'not-readable', message: '文件不存在或不可读' } }, 404)

            let bytes

            try {

              bytes = await fsp.readFile(found.absolute)

            } catch (error) {

              return json({ ok: false, error: { code: 'read-failed', message: String(error?.message ?? error) } }, 500)

            }

            return new Response(bytes, {

              status: 200,

              headers: {

                'content-type': contentTypeFor(path.extname(found.absolute).toLowerCase()),

                'content-length': String(bytes.byteLength),

                'cache-control': 'no-store',

              },

            })

          }

          // 图纸预览：DXF / DWG → SVG；PDF → 每页 PNG；Office → 纯文本（v1.7.1）。
          // 只允许资产台登记过的路径：根内走统一解析，根外只认交付白名单。
          if (op === 'preview') {
            const previewPath = String(body?.path ?? '')
            const foundPreview = await resolveAssetPath(previewPath, resolved, resolved.maxMediaBytes)
            const previewAbs = foundPreview === null ? '' : foundPreview.absolute
            if (previewAbs === '') {
              return json({ ok: false, error: { code: 'not-readable', message: '文件不存在或不可读' } }, 404)
            }
            // v1.7.1：Office 走专用分支 —— 只返回一段纯文字（kind='text'），
            // 与 md / txt 的缩略同一套呈现。不渲染首页图：那要调本机 PowerPoint
            // COM 起进程导出，成本远大于收益（老板已明确不要缩略图）。
            // 点开仍由前端交宿主右侧栏（源文件改动实时刷新）。缓存与图纸同一个目录。
            const previewExt = path.extname(previewAbs).toLowerCase()
            if (OFFICE_TEXT_EXTS.has(previewExt)) {
              const office = await renderOfficePreview(previewAbs)
              if (office.ok !== true) {
                return json({
                  ok: false,
                  error: { code: String(office.reason ?? 'office-text-failed'), message: '这份文档暂时无法读取' },
                })
              }
              return json({
                ok: true,
                kind: 'text',
                text: office.text,
                cached: office.cached === true,
              })
            }
            // v1.7.7：卡片要 1px 细线，放大浮层要 2px 粗线；同一份缓存两种线宽。
            const previewVariant = String(body?.variant ?? '') === 'thumb' ? 'thumb' : 'zoom'
            const preview = await renderPreview(previewAbs, resolved, previewVariant)
            if (preview.ok !== true) {
              // 200 + ok:false：前端据此显示「无法预览」并给复制 / 定位入口，不弹错误
              return json({
                ok: false,
                error: { code: String(preview.reason ?? 'preview-failed'), message: '这张图纸暂时无法预览' },
              })
            }
            // 2026-12-03：PDF 不走 SVG，返回每页 PNG 的 base64（kind='pdf'）。
            // 前端按 kind 决定渲染 <img> 列表还是单张 SVG。
            return json({
              ok: true,
              svg: preview.svg,
              kind: preview.kind === 'pdf' ? 'pdf' : 'svg',
              pages: Array.isArray(preview.pages) ? preview.pages : undefined,
              total: preview.total,
              cached: preview.cached === true,
              variant: preview.variant ?? 'zoom',
              ms: preview.ms ?? 0,
            })
          }

          // ---- 资产变动轮询（增量刷新，2026-11-16）----


          // 返回体极小：只有「哪个会话变了、增减多少」，不含资产明细。
          if (op === 'changes') {


            if (changeTracker === null) return json({ ok: true, version: 0, changed: [], unchanged: true })


            const since = Number(body?.since) || 0

            // P0 第二项：四类根外收录源（present 交付 / Temp 引用 / 虚拟根 /
            // 批量目录卡）都用同一份统一指纹补信号。指纹一变就 bump 到该会话，
            // 前端 scope=session 走 refresh() 整表重取。旧实现是 present 与
            // reference 各一路、各一个 baseline，加一类源就要改三处、漏过两次。
            const changeSid = typeof body?.sessionId === 'string' ? body.sessionId : ''
            if (changeSid !== '') {
              const fp = await outsideFingerprint(changeSid, config)
              if (fp !== '') {
                const prev = outsideBaselineBySid.get(changeSid)
                // 首轮只记基线不 bump（避免面板刚打开就整表重扫）；之后任何
                // 变化（含删除/改名）都补信号，不局限于「条数增加」。
                if (prev !== undefined && prev !== fp) changeTracker.bump('@@delivery@@outside', 'added')
                outsideBaselineBySid.set(changeSid, fp)
              }
            }

            const r = changeTracker.take(since)


            return json({ ok: true, ...r })


          }

          if (op === 'changesAck') {


            if (changeTracker === null) return json({ ok: true, version: 0 })


            return json({ ok: true, ...changeTracker.ack(Number(body?.since) || 0) })


          }

  return undefined
}
