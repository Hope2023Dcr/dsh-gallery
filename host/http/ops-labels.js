/**
 * HTTP op 域 · 标签 / 反馈 / 判定 / 遮罩（getLabels / setLabel / setLabelsBatch / saveFrame / saveMask / getMarks / setFeedback / setFeedbackBatch / getPendingFeedback / ackFeedback / marks / marksBatch）（2027-01-01 拆分自 http.js，行为零变化）。
 */
import { LABEL_CATEGORIES, readLabels, setLabel, setLabelsBatch } from '../labels.js'
import { MARK_ACTIONS, readMarks, setMark, setMarksBatch } from '../marks.js'
import { ackFeedback, clearFeedback, readFeedback, setFeedback, setFeedbackBatch } from '../feedback.js'
import { frameTimecode, makeFrameName, makeMaskName, maskPolygonMeta, registerFrame } from '../frames.js'
import { promises as fsp } from 'node:fs'
import { isInside } from '../fsutil.js'
// v0.16.4 A 档：把待处理反馈渲染成成稿文本（纯函数，不碰落盘数据）
import { makeFeedback, renderFeedbackText } from '../feedback-text.js'
import path from 'node:path'
import { resolveOptions } from '../settings.js'
import { absoluteOf, changeTracker, json, listCache } from './shared.js'

export async function handleLabelsOps(op, body, resolved, config, ctx) {
          // 在文件管理器中定位该文件（仅 Windows）

          // ---- v0.14.2 手动标签覆写（持久，与反馈篮 marks 分开）----
          if (op === 'getLabels') {
            const stored = await readLabels(resolveOptions(config).settingsFile)
            return json({ ok: true, labels: stored.labels })
          }

          if (op === 'setLabel') {
            const relPath = String(body?.path ?? '')
            if (relPath === '') {
              return json({ ok: false, error: { code: 'bad-request', message: '缺少 path' } }, 400)
            }
            const label = body?.label
            if (label !== null && label !== undefined &&
                (typeof label !== 'object' || !LABEL_CATEGORIES.includes(label.category))) {
              return json({ ok: false, error: { code: 'bad-request', message: 'category 不合法' } }, 400)
            }
            try {
              const next = await setLabel(resolveOptions(config).settingsFile, relPath,
                label === undefined ? null : label)
              // 标签变了必须让下一次 list 立刻重扫，否则 4 秒缓存里还是旧角标
              listCache.clear()
              try { if (changeTracker !== null) changeTracker.bump('', 'added') } catch { /* 忽略 */ }
              return json({ ok: true, labels: next })
            } catch (error) {
              return json({ ok: false, error: { code: 'labels-write-failed', message: String(error?.message ?? error) } }, 500)
            }
          }

          if (op === 'setLabelsBatch') {
            const updates = Array.isArray(body?.updates) ? body.updates : null
            if (updates === null) {
              return json({ ok: false, error: { code: 'bad-request', message: '缺少 updates 数组' } }, 400)
            }
            if (updates.length > 200) {
              return json({ ok: false, error: { code: 'too-many', message: '单次最多 200 条' } }, 400)
            }
            for (const u of updates) {
              const label = u?.label
              if (label !== null && label !== undefined &&
                  (typeof label !== 'object' || !LABEL_CATEGORIES.includes(label.category))) {
                return json({ ok: false, error: { code: 'bad-request', message: 'category 不合法' } }, 400)
              }
            }
            try {
              const next = await setLabelsBatch(resolveOptions(config).settingsFile, updates)
              listCache.clear()
              try { if (changeTracker !== null) changeTracker.bump('', 'added') } catch { /* 忽略 */ }
              return json({ ok: true, labels: next, applied: updates.length })
            } catch (error) {
              return json({ ok: false, error: { code: 'labels-write-failed', message: String(error?.message ?? error) } }, 500)
            }
          }

          // ---- v0.14.3 视频截帧：直接写进当前对话资产，不再弹系统保存框 ----
          if (op === 'saveFrame') {
            const opts = resolveOptions(config)
            const videoRel = String(body?.path ?? '').replace(/\\/g, '/')
            const data = typeof body?.data === 'string' ? body.data : ''
            const frameMs = Number(body?.frameMs)
            if (videoRel === '' || data === '') {
              return json({ ok: false, error: { code: 'bad-request', message: '缺少 path 或 data' } }, 400)
            }
            if (!Number.isFinite(frameMs) || frameMs < 0) {
              return json({ ok: false, error: { code: 'bad-request', message: 'frameMs 不合法' } }, 400)
            }

            // 源视频必须真实存在于扫描目录内；同时拿到它所属的 root 以反算 relPath。
            // 不能用 resolveUnderRoots（它取第一个匹配的 root），多目录时会串错。
            let videoAbs = null
            let ownerRoot = null
            for (const root of opts.roots) {
              if (typeof root !== 'string' || root === '') continue
              const abs = path.resolve(root, videoRel)
              if (!isInside(root, abs)) continue
              try {
                const st = await fsp.stat(abs)
                if (st.isFile()) { videoAbs = abs; ownerRoot = root; break }
              } catch { /* 换下一个 root */ }
            }
            if (videoAbs === null) {
              return json({ ok: false, error: { code: 'video-not-found', message: '源视频不在扫描目录内' } }, 404)
            }

            const buf = Buffer.from(data, 'base64')
            if (buf.length < 8 || buf.length > 24 * 1024 * 1024) {
              return json({ ok: false, error: { code: 'bad-png', message: 'PNG 数据为空或超过 24 MB' } }, 400)
            }
            // PNG 魔数：不允许把任意 base64 写进资产目录
            if (!(buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47)) {
              return json({ ok: false, error: { code: 'bad-png', message: '数据不是 PNG' } }, 400)
            }

            const dir = path.dirname(videoAbs)
            const videoName = path.basename(videoAbs)
            let name = makeFrameName(videoName, frameMs)
            let abs = path.join(dir, name)
            // 同一帧重复截：不覆盖已有文件，依次加 -2 / -3 …
            let n = 2
            while (n <= 99) {
              let exists = true
              try { await fsp.access(abs) } catch { exists = false }
              if (!exists) break
              name = makeFrameName(videoName, frameMs, `-${n}`)
              abs = path.join(dir, name)
              n += 1
            }
            if (!isInside(ownerRoot, abs)) {
              return json({ ok: false, error: { code: 'outside-roots', message: '目标路径越出扫描目录' } }, 400)
            }

            // 原子写：先落到 .tmp 再改名，避免扫描读到半截 PNG
            const tmp = `${abs}.tmp-${process.pid}-${Date.now().toString(36)}`
            try {
              await fsp.mkdir(dir, { recursive: true })
              await fsp.writeFile(tmp, buf)
              await fsp.rename(tmp, abs)
            } catch (error) {
              try { await fsp.rm(tmp, { force: true }) } catch { /* 忽略 */ }
              return json({ ok: false, error: { code: 'frame-write-failed', message: String(error?.message ?? error) } }, 500)
            }

            const relPath = path.relative(ownerRoot, abs).split(path.sep).join('/')
            const timecode = frameTimecode(frameMs)
            try {
              await registerFrame(opts.settingsFile, {
                relPath,
                sessionId: String(body?.sessionId ?? ''),
                sessionTitle: String(body?.sessionTitle ?? ''),
                sessionCreatedAt: Number(body?.sessionCreatedAt) || 0,
                videoRelPath: videoRel,
                videoName,
                frameMs: Math.round(frameMs),
                timecode,
              })
            } catch (error) {
              return json({ ok: false, error: { code: 'frame-register-failed', message: String(error?.message ?? error) } }, 500)
            }

            // 新资产要立刻出现在列表里，不能等 4 秒缓存过期
            listCache.clear()
              try { if (changeTracker !== null) changeTracker.bump('', 'added') } catch { /* 忽略 */ }
            return json({
              ok: true, relPath, absPath: abs, name, timecode,
              frameMs: Math.round(frameMs), videoName,
            })
          }

          // ---- v0.14.5 矩形框选批注 → ComfyUI 可用 RGBA 遮罩 ----
          // 前端已按「框内 alpha=0、框外 255、RGB 保留原图」编码好 PNG；
          // 这里只负责安全落盘 + 登记当前对话，不解析像素、不请求 ComfyUI。
          if (op === 'saveMask') {
            const opts = resolveOptions(config)
            const imageRel = String(body?.path ?? '').replace(/\\/g, '/')
            const data = typeof body?.data === 'string' ? body.data : ''
            const region = body?.region
            if (imageRel === '' || data === '') {
              return json({ ok: false, error: { code: 'bad-request', message: '缺少 path 或 data' } }, 400)
            }
            const keys = ['x', 'y', 'w', 'h']
            const validRegion = region !== null && typeof region === 'object'
              && keys.every((k) => {
                const n = Number(region[k])
                return Number.isFinite(n) && n >= 0 && n <= 1
              })
              && Number(region.w) > 0 && Number(region.h) > 0
            if (!validRegion) {
              return json({ ok: false, error: { code: 'bad-request', message: 'region 不合法' } }, 400)
            }
            const normRegion = {
              x: Number(region.x), y: Number(region.y),
              w: Number(region.w), h: Number(region.h),
            }
            // v0.14.6 右键多边形：多边形仍然保留 region bbox（兼容旧文件名与旧遮罩），
            // 额外登记顶点像素坐标 / 外接框 / 面积；顶点不合法直接 400，不落脏数据。
            const polygonMeta = body?.polygon === undefined || body?.polygon === null
              ? null
              : maskPolygonMeta(body.polygon, body?.width, body?.height)
            if (body?.polygon !== undefined && body?.polygon !== null && polygonMeta === null) {
              return json({ ok: false, error: { code: 'bad-request', message: 'polygon 不合法（需 4–20 个归一化顶点与有效原图尺寸）' } }, 400)
            }

            // 源图必须真实存在于扫描目录内；同时拿到它所属的 root 以反算 relPath。
            let imageAbs = null
            let ownerRoot = null
            for (const root of opts.roots) {
              if (typeof root !== 'string' || root === '') continue
              const abs = path.resolve(root, imageRel)
              if (!isInside(root, abs)) continue
              try {
                const st = await fsp.stat(abs)
                if (st.isFile()) { imageAbs = abs; ownerRoot = root; break }
              } catch { /* 换下一个 root */ }
            }
            if (imageAbs === null) {
              return json({ ok: false, error: { code: 'image-not-found', message: '源图不在扫描目录内' } }, 404)
            }

            const buf = Buffer.from(data, 'base64')
            if (buf.length < 8 || buf.length > 24 * 1024 * 1024) {
              return json({ ok: false, error: { code: 'bad-png', message: 'PNG 数据为空或超过 24 MB' } }, 400)
            }
            // PNG 魔数：不允许把任意 base64 写进资产目录
            if (!(buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47)) {
              return json({ ok: false, error: { code: 'bad-png', message: '数据不是 PNG' } }, 400)
            }

            // v0.14.7 彩色填充预览图：与主遮罩同样只认 PNG / 24 MB。
            // 颜色和中文标签都走白名单，避免把任意字符串拼进文件名。
            const overlayData = typeof body?.overlay === 'string' ? body.overlay : ''
            let overlayBuf = null
            const overlayColor = ['green', 'red', 'blue'].includes(String(body?.fillColor ?? ''))
              ? String(body.fillColor) : 'green'
            const overlayLabel = ['绿', '红', '蓝'].includes(String(body?.fillLabel ?? ''))
              ? String(body.fillLabel) : '绿'
            if (overlayData !== '') {
              overlayBuf = Buffer.from(overlayData, 'base64')
              const isPng = overlayBuf[0] === 0x89 && overlayBuf[1] === 0x50
                && overlayBuf[2] === 0x4e && overlayBuf[3] === 0x47
              if (overlayBuf.length < 8 || overlayBuf.length > 24 * 1024 * 1024 || !isPng) {
                return json({ ok: false, error: { code: 'bad-png', message: '预览图数据为空、不是 PNG 或超过 24 MB' } }, 400)
              }
            }

            const dir = path.dirname(imageAbs)
            const imageName = path.basename(imageAbs)
            // 多边形遮罩文件名带「多边形」，与矩形遮罩一眼可分；重复导出仍加 -2 / -3。
            const baseSuffix = polygonMeta === null ? '' : '-多边形'
            let name = makeMaskName(imageName, normRegion, baseSuffix)
            let abs = path.join(dir, name)
            // 同一个框重复导出：不覆盖旧遮罩，依次加 -2 / -3 …
            let n = 2
            while (n <= 99) {
              let exists = true
              try { await fsp.access(abs) } catch { exists = false }
              if (!exists) break
              name = makeMaskName(imageName, normRegion, `${baseSuffix}-${n}`)
              abs = path.join(dir, name)
              n += 1
            }
            if (!isInside(ownerRoot, abs)) {
              return json({ ok: false, error: { code: 'outside-roots', message: '目标路径越出扫描目录' } }, 400)
            }

            // 原子写：先落到 .tmp 再改名，避免扫描读到半截 PNG
            const tmp = `${abs}.tmp-${process.pid}-${Date.now().toString(36)}`
            try {
              await fsp.mkdir(dir, { recursive: true })
              await fsp.writeFile(tmp, buf)
              await fsp.rename(tmp, abs)
            } catch (error) {
              try { await fsp.rm(tmp, { force: true }) } catch { /* 忽略 */ }
              return json({ ok: false, error: { code: 'mask-write-failed', message: String(error?.message ?? error) } }, 500)
            }

            const relPath = path.relative(ownerRoot, abs).split(path.sep).join('/')

            // v0.14.7 彩色填充预览：与主遮罩同目录、独立文件，不登记成遮罩帧。
            // 它会按「同目录外部素材」规则自动出现在当前对话并标为素材，方便目视核对选区。
            let overlayRelPath = ''
            let overlayNameFinal = ''
            if (overlayBuf !== null) {
              const stem = name.replace(/\.png$/i, '')
              let oName = `${stem}_${overlayLabel}填充预览.png`
              let oAbs = path.join(dir, oName)
              let k = 2
              while (k <= 99) {
                let exists = true
                try { await fsp.access(oAbs) } catch { exists = false }
                if (!exists) break
                oName = `${stem}_${overlayLabel}填充预览-${k}.png`
                oAbs = path.join(dir, oName)
                k += 1
              }
              if (isInside(ownerRoot, oAbs)) {
                const oTmp = `${oAbs}.tmp-${process.pid}-${Date.now().toString(36)}`
                try {
                  await fsp.writeFile(oTmp, overlayBuf)
                  await fsp.rename(oTmp, oAbs)
                  overlayNameFinal = oName
                  overlayRelPath = path.relative(ownerRoot, oAbs).split(path.sep).join('/')
                } catch {
                  try { await fsp.rm(oTmp, { force: true }) } catch { /* 忽略 */ }
                  // 预览图是附加产物，写失败不影响主遮罩成功
                }
              }
            }

            try {
              await registerFrame(opts.settingsFile, {
                kind: 'mask',
                relPath,
                sessionId: String(body?.sessionId ?? ''),
                sessionTitle: String(body?.sessionTitle ?? ''),
                sessionCreatedAt: Number(body?.sessionCreatedAt) || 0,
                sourceRelPath: imageRel,
                sourceName: imageName,
                region: normRegion,
                ...(polygonMeta ?? {}),
                ...(overlayRelPath !== '' ? { overlayRelPath, fillColor: overlayColor } : {}),
              })
            } catch (error) {
              return json({ ok: false, error: { code: 'mask-register-failed', message: String(error?.message ?? error) } }, 500)
            }

            // 新资产要立刻出现在列表里，不能等 4 秒缓存过期
            listCache.clear()
              try { if (changeTracker !== null) changeTracker.bump('', 'added') } catch { /* 忽略 */ }
            return json({
              ok: true, relPath, absPath: abs, name, region: normRegion,
              ...(polygonMeta ?? {}),
              ...(overlayRelPath !== '' ? { overlayRelPath, overlayName: overlayNameFinal } : {}),
            })
          }

          // ---- 标记（S3-a）----
          if (op === 'getMarks') {
            const settingsFile = resolveOptions(config).settingsFile
            const stored = await readMarks(settingsFile)
            return json({ ok: true, marks: stored.marks })
          }

          if (op === 'setFeedback') {
            /**
             * 记一条待处理反馈（用户做判定时调）。
             * 落盘 dsh-gallery-feedback.json —— 插件重启也不丢。
             */
            const relPath = String(body?.path ?? '')
            if (relPath === '') {
              return json({ ok: false, error: { code: 'bad-request', message: '缺少 path' } }, 400)
            }
            const item = body?.item
            if (item !== null && item !== undefined && typeof item !== 'object') {
              return json({ ok: false, error: { code: 'bad-request', message: 'item 不合法' } }, 400)
            }
            try {
              const settingsFile = resolveOptions(config).settingsFile
              const next = await setFeedback(settingsFile, relPath, item ?? null)
              return json({ ok: true, count: Object.keys(next).length, feedback: next })
            } catch (error) {
              return json({ ok: false, error: { code: 'feedback-write-failed', message: String(error?.message ?? error) } }, 500)
            }
          }

          if (op === 'setFeedbackBatch') {
            /**
             * 批量记待处理反馈（v0.16.4）：一次读改写 + 一次原子写。
             * 改标签可能一次动几十张图，逐条发请求会拖慢且互相覆盖。
             */
            const updates = Array.isArray(body?.updates) ? body.updates : null
            if (updates === null) {
              return json({ ok: false, error: { code: 'bad-request', message: '缺少 updates' } }, 400)
            }
            try {
              const settingsFile = resolveOptions(config).settingsFile
              const next = await setFeedbackBatch(settingsFile, updates)
              return json({ ok: true, count: Object.keys(next).length, feedback: next })
            } catch (error) {
              return json({ ok: false, error: { code: 'feedback-write-failed', message: String(error?.message ?? error) } }, 500)
            }
          }

          if (op === 'getPendingFeedback') {
            /**
             * 取待处理反馈（**纯读**）。
             *
             * A 档：Agent 主动来拉。
             * ⚠️ 这里**不**标记已读 —— Agent 拉走 ≠ 人处理完了。
             * 清零的时机是「人点发送」或「人点清空反馈篮」，走 ackFeedback。
             */
            try {
              const opts = resolveOptions(config)
              const settingsFile = opts.settingsFile
              // 传 settings：让 feedbackTtlHours 生效；不传则按默认 7 天过滤
              const fb = await readFeedback(settingsFile, opts)
              const marks = (await readMarks(settingsFile)).marks ?? {}
              /**
               * v0.16.5：一条落盘记录可能带**多条框选批注**（annotations 数组）。
               *
               * 原来一条记录只对应一处 region，同一张图框两处时后写的把先写的覆盖了。
               * 现在落盘按整组存，读取时展开成「一处理解一条 item」——
               * 这样 Agent 拿到的条数与人在图上框的处数一致，
               * 也和前端草稿里 `Annotation N` 的编号一一对应。
               *
               * 按图分组排序：同一张图的条目必须连续，不能被别的图的判定插进来，
               * 否则草稿读起来是断的。排序键取该图第一条的时间。
               */
              const buckets = []
              for (const entry of Object.entries(fb.feedback)) {
                const relPath = entry[0]
                const item = entry[1] ?? {}
                const mark = marks[relPath]
                const base = {
                  relPath,
                  absolute: absoluteOf(resolved.roots, relPath),
                  reason: String(item.reason ?? ''),
                  changeOnly: Array.isArray(item.changeOnly) ? item.changeOnly : [],
                  keep: Array.isArray(item.keep) ? item.keep : [],
                  preserve: Array.isArray(item.preserve) ? item.preserve : [],
                  region: item.region ?? null,
                  markedAt: Number(item.markedAt) || 0,
                  // v0.16.4：带上分类与归属会话 —— Agent 拿到就能判断该改哪个文件、归哪条对话
                  category: String(item.category ?? 'unknown'),
                  sessionId: String(item.sessionId ?? ''),
                  // v1.3.0：Agent 批示（gallery_reply 写入）。前端据此在反馈栏渲染批示卡片；
                  // 不是批示的条目这些字段为空字符串，不影响既有渲染与草稿。
                  kind: String(item.kind ?? ''),
                  replyText: String(item.text ?? ''),
                  replyOf: String(item.replyOf ?? ''),
                }
                const flatAction = String(item.action ?? '')
                const annots = Array.isArray(item.annotations)
                  ? item.annotations.filter((a) => a !== null && typeof a === 'object' && a.region)
                  : []
                const group = []
                if (annots.length === 0) {
                  // 旧格式 / 纯标记：一条记录就是一条
                  group.push({ ...base, action: flatAction })
                } else {
                  // 该图还有一条独立判定（如「交付不合格」）时，先出这一条
                  if (flatAction !== '' && flatAction !== 'annotate') {
                    group.push({ ...base, action: flatAction })
                  }
                  for (const a of annots) {
                    group.push({
                      ...base,
                      action: 'annotate',
                      reason: typeof a.note === 'string' ? a.note : '',
                      // 批注只管「这块改成什么」，不继承整图判定的只改 / 锁死
                      changeOnly: [],
                      keep: [],
                      preserve: [],
                      region: a.region,
                      markedAt: Number(a.markedAt) || base.markedAt,
                      annotId: String(a.id ?? ''),
                    })
                  }
                }
                buckets.push(group)
              }
              buckets.sort((x, y) => ((x[0]?.markedAt ?? 0) - (y[0]?.markedAt ?? 0)))
              const items = buckets.flat()
              /**
               * draft：把待处理条目渲染成**可直接粘进 composer 的成稿文本**。
               * Agent 不必自己拼格式；人也能直接拿去用。
               * 渲染是纯函数，不影响落盘数据，也不触发任何发送。
               */
              let draft = ''
              try {
                const locale = body?.locale === 'en' ? 'en' : 'zh'
                // v1.3.0：Agent 批示只在反馈栏给人看，不进「发给 Agent」的草稿 —— 否则等于把它自己的话再发回去。
                const draftItems = items.filter((it) => String(it?.kind ?? '') !== 'agent-reply')
                draft = renderFeedbackText(makeFeedback({ sessionId: '', items: draftItems }), { locale })
              } catch { draft = '' }
              return json({ ok: true, schema: 1, count: items.length, items, draft })
            } catch (error) {
              return json({ ok: false, error: { code: 'feedback-read-failed', message: String(error?.message ?? error) } }, 500)
            }
          }

          if (op === 'ackFeedback') {
            /**
             * 确认已处理 —— **人**点发送 / 人点清空反馈篮时调。
             * 移除给定路径的待处理反馈；不传 paths 表示清空全部。
             */
            try {
              const settingsFile = resolveOptions(config).settingsFile
              const paths = Array.isArray(body?.paths)
                ? body.paths.map((p) => String(p ?? '')).filter((p) => p !== '')
                : null
              const next = paths === null
                ? await clearFeedback(settingsFile)
                : await ackFeedback(settingsFile, paths)
              return json({ ok: true, count: Object.keys(next).length })
            } catch (error) {
              return json({ ok: false, error: { code: 'feedback-ack-failed', message: String(error?.message ?? error) } }, 500)
            }
          }

          if (op === 'marks') {
            const relPath = String(body?.path ?? '')
            if (relPath === '') {
              return json({ ok: false, error: { code: 'bad-request', message: '缺少 path' } }, 400)
            }
            // mark 为 null 表示清除；否则校验 action 合法性
            const mark = body?.mark
            if (mark !== null && mark !== undefined) {
              if (typeof mark !== 'object' || !MARK_ACTIONS.includes(mark.action)) {
                return json({ ok: false, error: { code: 'bad-request', message: 'action 不合法' } }, 400)
              }
            }
            try {
              const settingsFile = resolveOptions(config).settingsFile
              const next = await setMark(settingsFile, relPath, mark === undefined ? null : mark)
              return json({ ok: true, marks: next })
            } catch (error) {
              return json({ ok: false, error: { code: 'marks-write-failed', message: String(error?.message ?? error) } }, 500)
            }
          }

          if (op === 'marksBatch') {
            /**
             * 批量设 / 清标记（v0.13.7）。
             *
             * 一次写入搞定多个卡片，避免「批量确认 20 张 → 20 次读改写」。
             * 仍然是**只改标记文件、绝不改写自动分类**（数据边界）。
             *
             * body: { updates: [{ path, mark }] }  mark 为 null 表示清除
             */
            const updates = Array.isArray(body?.updates) ? body.updates : null
            if (updates === null) {
              return json({ ok: false, error: { code: 'bad-request', message: '缺少 updates 数组' } }, 400)
            }
            if (updates.length > 200) {
              return json({ ok: false, error: { code: 'too-many', message: '单次最多 200 条' } }, 400)
            }
            for (const u of updates) {
              if (typeof u?.path !== 'string' || u.path === '') {
                return json({ ok: false, error: { code: 'bad-request', message: 'updates 里有非法 path' } }, 400)
              }
              const m = u.mark
              if (m !== null && m !== undefined) {
                if (typeof m !== 'object' || !MARK_ACTIONS.includes(m.action)) {
                  return json({ ok: false, error: { code: 'bad-request', message: 'action 不合法：' + String(m?.action) } }, 400)
                }
              }
            }
            try {
              const settingsFile = resolveOptions(config).settingsFile
              const next = await setMarksBatch(settingsFile, updates)
              return json({ ok: true, marks: next, applied: updates.length })
            } catch (error) {
              return json({ ok: false, error: { code: 'marks-write-failed', message: String(error?.message ?? error) } }, 500)
            }
          }

  return undefined
}
