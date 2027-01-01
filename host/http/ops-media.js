/**
 * HTTP op 域 · 粘贴 / 裁剪 / 剪贴板（pasteImage / pasteFile / copyAssets / clipboardFiles / pasteFiles / cropImage / cropMedia）（2027-01-01 拆分自 http.js，行为零变化）。
 */
import { cropMediaFile, findFfmpeg } from '../trim.js'
import { promises as fsp } from 'node:fs'
import { imageBufferFrom, makeDerivedName, pngBufferFrom, tmpPathFor } from '../derive.js'
import { internalClipboardPaths, pasteFilesIntoDir, readClipboardFilePaths, writeClipboardFilePaths } from '../clipboard.js'
import path from 'node:path'
import { resolveDeliveryAbsolute } from '../media.js'
import { resolveOptions } from '../settings.js'
import { changeTracker, deliveryRelToAbs, json, listCache } from './shared.js'
import { registerDerivedAsset, resolveFallbackDir, resolveSessionDir, resolveSourceUnderRoots, rootOfAbs, sessionMetaOf, uniqueName } from './derived.js'

export async function handleMediaOps(op, body, resolved, config, ctx) {
          // ---- 粘贴图片（剪贴板里的位图 / 截图，统一 PNG） ----
          if (op === 'pasteImage') {
            const opts = resolveOptions(config)
            const sessionId = String(body?.sessionId ?? '')
            const data = typeof body?.data === 'string' ? body.data : ''
            if (data === '') {
              return json({ ok: false, error: { code: 'bad-request', message: '缺少图片数据' } }, 400)
            }
            // 2026-11-15 放宽：剪贴板位图可能是 JPEG / WebP / GIF / BMP，不再只认 PNG；
            // 扩展名以真实魔数为准（不信前端传的 ext），避免后缀与内容不符。
            const img = imageBufferFrom(data)
            if (img === null) {
              return json({ ok: false, error: { code: 'bad-image', message: '图片数据为空、超过 24 MB，或不是 PNG / JPG / WebP / GIF / BMP' } }, 400)
            }
            const buf = img.buf
            const ext = img.ext
            let dir = await resolveSessionDir(config, sessionId)
            if (dir === null) dir = await resolveFallbackDir(config, sessionId)
            if (dir === null) {
              return json({ ok: false, error: { code: 'no-session-dir', message: '无法确定当前对话目录' } }, 400)
            }
            const { name, abs } = await uniqueName(dir, makeDerivedName('粘贴', ext))
            const tmp = `${abs}.tmp-${process.pid}-${Date.now().toString(36)}`
            try {
              await fsp.mkdir(dir, { recursive: true })
              await fsp.writeFile(tmp, buf)
              await fsp.rename(tmp, abs)
            } catch (error) {
              try { await fsp.rm(tmp, { force: true }) } catch { /* 忽略 */ }
              return json({ ok: false, error: { code: 'paste-write-failed', message: String(error?.message ?? error) } }, 500)
            }
            // v0.16.2：按落盘位置找所属根，多根环境不能赌 roots[0]
            const root = rootOfAbs(opts.roots, abs)
            const relPath = root === '' ? '' : path.relative(root, abs).split(path.sep).join('/')
            // 登记归属，否则全局资产会把这张图扔进 5000+ 条的「未归类」池底部
            const meta = await sessionMetaOf(config, sessionId)
            const registered = await registerDerivedAsset(opts, {
              relPath, kind: 'paste', sessionId,
              sessionTitle: String(body?.sessionTitle ?? '') || meta.title,
              sessionCreatedAt: Number(body?.sessionCreatedAt) || meta.createdAt,
            })
            listCache.clear()
              try { if (changeTracker !== null) changeTracker.bump('', 'added') } catch { /* 忽略 */ }
            return json({ ok: true, relPath, absPath: abs, name, registered })
          }

          // ---- 粘贴文件（剪贴板里复制的文件，Electron 给真实路径） ----
          if (op === 'pasteFile') {
            const opts = resolveOptions(config)
            const sessionId = String(body?.sessionId ?? '')
            const src = String(body?.srcPath ?? '').replace(/\\/g, '/')
            const hint = typeof body?.name === 'string' && body.name !== '' ? body.name : null
            if (src === '') {
              return json({ ok: false, error: { code: 'bad-request', message: '缺少源文件路径' } }, 400)
            }
            const srcAbs = path.resolve(src)
            let srcStat
            try { srcStat = await fsp.stat(srcAbs) } catch {
              return json({ ok: false, error: { code: 'src-not-found', message: '源文件不存在' } }, 404)
            }
            if (!srcStat.isFile()) {
              return json({ ok: false, error: { code: 'bad-request', message: '源路径不是文件' } }, 400)
            }
            if (srcStat.size > 2 * 1024 * 1024 * 1024) {
              return json({ ok: false, error: { code: 'too-large', message: '文件超过 2 GB，粘贴被拒绝' } }, 400)
            }
            let dir = await resolveSessionDir(config, sessionId)
            if (dir === null) dir = await resolveFallbackDir(config, sessionId)
            if (dir === null) {
              return json({ ok: false, error: { code: 'no-session-dir', message: '无法确定当前对话目录' } }, 400)
            }
            const base = (hint ?? path.basename(srcAbs)).replace(/[\\/:*?"<>|\r\n\t]/g, '_').trim() || 'file'
            const { name, abs } = await uniqueName(dir, base)
            try {
              await fsp.mkdir(dir, { recursive: true })
              await fsp.copyFile(srcAbs, abs)
              // 🔴 与 pasteFiles 同口径：Windows CopyFile 保留源 mtime，画廊按时间窗过滤，
              // 不刷新会让刚粘进来的旧素材在 global 视图里「消失」。粘贴 = 现在进入本对话。
              try { const now = new Date(); await fsp.utimes(abs, now, now) } catch { /* 忽略 */ }
            } catch (error) {
              return json({ ok: false, error: { code: 'paste-write-failed', message: String(error?.message ?? error) } }, 500)
            }
            // v0.16.2：按落盘位置找所属根，多根环境不能赌 roots[0]
            const root = rootOfAbs(opts.roots, abs)
            const relPath = root === '' ? '' : path.relative(root, abs).split(path.sep).join('/')
            // 与 pasteImage 同口径：登记归属，否则全局资产看不到这条粘贴
            const meta = await sessionMetaOf(config, sessionId)
            const registered = await registerDerivedAsset(opts, {
              relPath, kind: 'paste', sessionId,
              sessionTitle: String(body?.sessionTitle ?? '') || meta.title,
              sessionCreatedAt: Number(body?.sessionCreatedAt) || meta.createdAt,
            })
            listCache.clear()
              try { if (changeTracker !== null) changeTracker.bump('', 'added') } catch { /* 忽略 */ }
            return json({ ok: true, relPath, absPath: abs, name, registered })
          }

          // ---- v0.16.0 复制资产到系统剪贴板（单文件右键 / 批量选择共用） ----
          // 普通资产：只收 roots 内相对路径；对话交付：只收本次扫描登记过的绝对路径。
          // 两者都由 Host 解析，前端不拼路径、防穿越。
          if (op === 'copyAssets') {
            const opts = resolveOptions(config)
            const rels = Array.isArray(body?.paths) ? body.paths : []
            const absList = []
            const missed = []
            for (const rp of rels.slice(0, 200)) {
              const rel = String(rp ?? '').replace(/\\/g, '/')
              if (rel === '') continue
              const deliveryAbs = deliveryRelToAbs(rel)
              const found = deliveryAbs !== ''
                ? await resolveDeliveryAbsolute(deliveryAbs, Number.MAX_SAFE_INTEGER)
                : await resolveSourceUnderRoots(opts, rel)
              if (found === null) missed.push(rel)
              else absList.push(found.abs ?? found.absolute)
            }
            if (absList.length === 0) {
              return json({ ok: false, error: { code: 'copy-no-source', message: '选中的文件都不在可访问范围内' } }, 400)
            }
            const result = await writeClipboardFilePaths(absList)
            return json({ ok: true, count: result.count, mode: result.mode, missed })
          }

          // ---- v0.16.0 读系统剪贴板里的文件列表（音视频 / 任意文件粘贴用） ----
          // Chromium 的 paste 事件拿不到「资源管理器复制的文件」，只能从这里补。
          // 系统剪贴板没有文件列表时，退回插件内部剪贴板（复制→粘贴仍闭环）。
          if (op === 'clipboardFiles') {
            let paths = await readClipboardFilePaths()
            let mode = 'system'
            if (paths.length === 0) {
              paths = internalClipboardPaths()
              mode = 'internal'
            }
            const files = []
            for (const p of paths.slice(0, 200)) {
              const abs = path.resolve(String(p ?? '').replace(/\\/g, '/'))
              try {
                const st = await fsp.stat(abs)
                if (!st.isFile()) continue
                files.push({ path: abs, name: path.basename(abs), size: st.size })
              } catch { /* 剪贴板可能残留已删除的路径，跳过 */ }
            }
            return json({ ok: true, files, mode })
          }

          // ---- v0.16.0 批量把外部文件复制进当前对话目录（任意类型，含音视频） ----
          // 与 pasteFile 同口径：2GB 上限、重名自增、原子目标不覆盖原件、自动标「素材」。
          if (op === 'pasteFiles') {
            const opts = resolveOptions(config)
            const sessionId = String(body?.sessionId ?? '')
            const srcs = Array.isArray(body?.srcPaths) ? body.srcPaths : []
            let dir = await resolveSessionDir(config, sessionId)
            if (dir === null) dir = await resolveFallbackDir(config, sessionId)
            if (dir === null) {
              return json({ ok: false, error: { code: 'no-session-dir', message: '无法确定当前对话目录' } }, 400)
            }
            // v0.16.2：粘贴目标可能是别组、也可能是另一个产出根，按目录找根
            const root = rootOfAbs(opts.roots, dir)
            const { files: okFiles, failed } = await pasteFilesIntoDir(srcs, dir, root)
            if (okFiles.length > 0) {
              // 每个落盘文件都要单独登记（批量粘贴可能一次进来十几个）
              const meta = await sessionMetaOf(config, sessionId)
              const sessionTitle = String(body?.sessionTitle ?? '') || meta.title
              const sessionCreatedAt = Number(body?.sessionCreatedAt) || meta.createdAt
              for (const f of okFiles) {
                f.registered = await registerDerivedAsset(opts, {
                  relPath: f.relPath, kind: 'paste', sessionId, sessionTitle, sessionCreatedAt,
                })
              }
              listCache.clear()
              try { if (changeTracker !== null) changeTracker.bump('', 'added') } catch { /* 忽略 */ }
            }
            if (okFiles.length === 0) {
              return json({
                ok: false,
                error: { code: 'paste-files-failed', message: failed[0]?.message ?? '没有可粘贴的文件' },
                files: [], failed,
              }, 500)
            }
            return json({ ok: true, files: okFiles, failed })
          }

          // ---- 裁剪图片（前端已按框裁好 PNG，写源同目录） ----
          if (op === 'cropImage') {
            const opts = resolveOptions(config)
            const imageRel = String(body?.path ?? '').replace(/\\/g, '/')
            const data = typeof body?.data === 'string' ? body.data : ''
            if (imageRel === '' || data === '') {
              return json({ ok: false, error: { code: 'bad-request', message: '缺少 path 或 data' } }, 400)
            }
            const buf = pngBufferFrom(data)
            if (buf === null) {
              return json({ ok: false, error: { code: 'bad-png', message: '图片数据为空、超过 24 MB 或非 PNG' } }, 400)
            }
            const src = await resolveSourceUnderRoots(opts, imageRel)
            if (src === null) {
              return json({ ok: false, error: { code: 'image-not-found', message: '源图不在扫描目录内' } }, 404)
            }
            const dir = path.dirname(src.abs)
            const imageName = path.basename(src.abs)
            const { name, abs } = await uniqueName(dir, makeDerivedName('裁剪-' + imageName.replace(/\.[^.]+$/, ''), 'png'))
            const tmp = `${abs}.tmp-${process.pid}-${Date.now().toString(36)}`
            try {
              await fsp.mkdir(dir, { recursive: true })
              await fsp.writeFile(tmp, buf)
              await fsp.rename(tmp, abs)
            } catch (error) {
              try { await fsp.rm(tmp, { force: true }) } catch { /* 忽略 */ }
              return json({ ok: false, error: { code: 'crop-write-failed', message: String(error?.message ?? error) } }, 500)
            }
            const relPath = path.relative(src.ownerRoot, abs).split(path.sep).join('/')
            // 登记归属：裁剪产物同样不在会话日志里，不登记会掉进「未归类」
            const sessionId = String(body?.sessionId ?? '')
            const meta = await sessionMetaOf(config, sessionId)
            const registered = await registerDerivedAsset(opts, {
              relPath, kind: 'crop', sessionId,
              sessionTitle: String(body?.sessionTitle ?? '') || meta.title,
              sessionCreatedAt: Number(body?.sessionCreatedAt) || meta.createdAt,
              sourceRelPath: imageRel,
              sourceName: imageName,
            })
            listCache.clear()
              try { if (changeTracker !== null) changeTracker.bump('', 'added') } catch { /* 忽略 */ }
            return json({ ok: true, relPath, absPath: abs, name, registered })
          }

          // ---- 裁剪音视频（Host 调 ffmpeg 流拷贝切段，落源同目录） ----
          if (op === 'cropMedia') {
            const opts = resolveOptions(config)
            const mediaRel = String(body?.path ?? '').replace(/\\/g, '/')
            const start = Number(body?.start)
            const end = Number(body?.end)
            const kind = String(body?.kind ?? 'video')
            if (mediaRel === '' || !Number.isFinite(start) || !Number.isFinite(end)) {
              return json({ ok: false, error: { code: 'bad-request', message: '缺少 path 或起止时间' } }, 400)
            }
            if (start < 0 || end <= start) {
              return json({ ok: false, error: { code: 'bad-request', message: '起止时间不合法（结束须大于开始）' } }, 400)
            }
            const src = await resolveSourceUnderRoots(opts, mediaRel)
            if (src === null) {
              return json({ ok: false, error: { code: 'media-not-found', message: '源音视频不在扫描目录内' } }, 404)
            }
            const ffmpeg = await findFfmpeg()
            if (ffmpeg === null) {
              return json({ ok: false, error: { code: 'ffmpeg-missing', message: '未找到 ffmpeg，无法裁剪音视频' } }, 500)
            }
            const mediaName = path.basename(src.abs)
            const srcExt = path.extname(mediaName).replace(/^\./, '').toLowerCase()
            const outExt = srcExt || (kind === 'audio' ? 'mp3' : 'mp4')
            const { name, abs: outAbs } = await uniqueName(path.dirname(src.abs), makeDerivedName('裁剪-' + mediaName.replace(/\.[^.]+$/, ''), outExt))
            // 🔴 临时文件**必须保留扩展名**：ffmpeg 靠扩展名推断输出容器，
            // 写成 `xxx.mp4.tmp-123` 会报 "Unable to choose an output format" → HTTP 500。
            // 命名规则抽到 derive.tmpPathFor，测试直接打真函数，防止再次漂移。
            const tmpAbs = tmpPathFor(outAbs)
            let mode = 'copy'
            try {
              await fsp.mkdir(path.dirname(outAbs), { recursive: true })
              // 核心策略在 host/trim.js：先流拷贝，再用 ffprobe 校验时长，偏差 > 0.5s 才重编码。
              // 抽出去是为了能对真 ffmpeg 做集成测试（copy 只认关键帧这点必须实测才发现）。
              const result = await cropMediaFile({
                ffmpeg, src: src.abs, start, end, out: tmpAbs, outExt, kind,
              })
              mode = result.mode
              await fsp.rename(tmpAbs, outAbs)
            } catch (error) {
              try { await fsp.rm(tmpAbs, { force: true }) } catch { /* 忽略 */ }
              return json({ ok: false, error: { code: 'crop-failed', message: String(error?.message ?? error) } }, 500)
            }
            const relPath = path.relative(src.ownerRoot, outAbs).split(path.sep).join('/')
            // 与 cropImage 同口径：音视频片段也要挂回产出它的对话
            const sessionId = String(body?.sessionId ?? '')
            const meta = await sessionMetaOf(config, sessionId)
            const registered = await registerDerivedAsset(opts, {
              relPath, kind: 'crop', sessionId,
              sessionTitle: String(body?.sessionTitle ?? '') || meta.title,
              sessionCreatedAt: Number(body?.sessionCreatedAt) || meta.createdAt,
              sourceRelPath: mediaRel,
              sourceName: mediaName,
            })
            listCache.clear()
              try { if (changeTracker !== null) changeTracker.bump('', 'added') } catch { /* 忽略 */ }
            return json({ ok: true, relPath, absPath: outAbs, name, start, end, mode, registered })
          }

  return undefined
}
