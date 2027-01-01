/**
 * HTTP op 域 · 设置 / 根目录 / 显示状态 / 定位（settings / setRoot / addRoot / removeRoot / setContext / setPanel / hide / setHiddenSessions / clearHidden / openDir / reveal）（2027-01-01 拆分自 http.js，行为零变化）。
 */
import { buildLinkedMaskIndex } from '../frames.js'
import { promises as fsp } from 'node:fs'
import { isBatchFolderAllowed } from '../media.js'
import path from 'node:path'
import { readHiddenList, readSettingsFile, readSettingsPayload, resolveOptions, validateRootCandidate, writeHiddenSessions } from '../settings.js'
import { spawn } from 'node:child_process'
// 阶段 3 / C1：记下「人正在看哪张图」，单独一份临时状态文件
import { writeContext, writePanel } from '../context.js'
import { LOG_RESOLVE, json, resolveAssetPath } from './shared.js'

export async function handleSettingsOps(op, body, resolved, config, ctx) {
          // 读取当前设置（含 root 来源、是否存在）
          if (op === 'settings') {

            try {

              return json({ ok: true, settings: await readSettingsPayload(config) })

            } catch (error) {

              return json({ ok: false, error: { code: 'settings-failed', message: String(error?.message ?? error) } }, 500)

            }

          }

          // 修改产出根目录（单值，保留兼容）：会覆盖 roots，只留这一个
          if (op === 'setRoot') {

            const candidate = body?.root

            const check = await validateRootCandidate(candidate)

            if (check.ok !== true) {

              const messages = {

                empty: '目录不能为空',

                'not-absolute': '必须是绝对路径，例如 /Users/you/outputs 或 D:\\产出',

                'not-directory': '该路径不是目录',

                'not-found': '目录不存在',

              }

              return json({

                ok: false,

                error: { code: check.reason, message: messages[check.reason] ?? '目录无效' },

              }, 400)

            }

            try {

              const opts = resolveOptions(config)

              // 写 roots 数组，并把旧的单值 root 清掉，避免重复

              const current = readSettingsFile(opts.settingsFile)

              delete current.root

              await fsp.mkdir(path.dirname(opts.settingsFile), { recursive: true })

              await fsp.writeFile(

                opts.settingsFile,

                JSON.stringify({ ...current, roots: [check.root] }, null, 2),

                'utf8',

              )

              return json({ ok: true, settings: await readSettingsPayload(config) })

            } catch (error) {

              return json({ ok: false, error: { code: 'write-failed', message: String(error?.message ?? error) } }, 500)

            }

          }

          // 追加一个扫描目录（多目录支持）
          if (op === 'addRoot') {

            const check = await validateRootCandidate(body?.root)

            if (check.ok !== true) {

              const messages = {

                empty: '目录不能为空',

                'not-absolute': '必须是绝对路径',

                'not-directory': '该路径不是目录',

                'not-found': '目录不存在',

              }

              return json({ ok: false, error: { code: check.reason, message: messages[check.reason] ?? '目录无效' } }, 400)

            }

            try {

              const opts = resolveOptions(config)

              const current = readSettingsFile(opts.settingsFile)

              const list = Array.isArray(current.roots) && current.roots.length > 0

                ? current.roots.slice()

                : opts.roots.slice()

              // 去重（大小写不敏感）

              if (!list.some((r) => path.resolve(r).toLowerCase() === check.root.toLowerCase())) {

                list.push(check.root)

              }

              delete current.root

              await fsp.mkdir(path.dirname(opts.settingsFile), { recursive: true })

              await fsp.writeFile(opts.settingsFile, JSON.stringify({ ...current, roots: list }, null, 2), 'utf8')

              return json({ ok: true, settings: await readSettingsPayload(config) })

            } catch (error) {

              return json({ ok: false, error: { code: 'write-failed', message: String(error?.message ?? error) } }, 500)

            }

          }

          // 移除一个扫描目录
          if (op === 'removeRoot') {

            const target = typeof body?.root === 'string' ? body.root.trim() : ''

            if (target === '') {

              return json({ ok: false, error: { code: 'empty', message: '缺少要移除的目录' } }, 400)

            }

            try {

              const opts = resolveOptions(config)

              const current = readSettingsFile(opts.settingsFile)

              const list = (Array.isArray(current.roots) && current.roots.length > 0

                ? current.roots.slice()

                : opts.roots.slice()

              ).filter((r) => path.resolve(r).toLowerCase() !== path.resolve(target).toLowerCase())

              if (list.length === 0) {

                return json({ ok: false, error: { code: 'last-root', message: '至少要保留一个扫描目录' } }, 400)

              }

              delete current.root

              await fsp.mkdir(path.dirname(opts.settingsFile), { recursive: true })

              await fsp.writeFile(opts.settingsFile, JSON.stringify({ ...current, roots: list }, null, 2), 'utf8')

              return json({ ok: true, settings: await readSettingsPayload(config) })

            } catch (error) {

              return json({ ok: false, error: { code: 'write-failed', message: String(error?.message ?? error) } }, 500)

            }

          }

          // 阶段 3 / C1：前端点开大图时把这张图同步过来，Agent 才答得出
          // 「我刚看的那张是什么」。只读状态，不碰 marks / labels / feedback。
          if (op === 'setContext') {
            try {
              const raw = (body?.item !== null && typeof body?.item === 'object') ? body.item : null
              const rel = String(raw?.relPath ?? '')
              if (rel === '') return json({ ok: false, error: { code: 'bad-context', message: '缺少 relPath' } }, 400)

              // 绝对路径优先用前端给的（Host rootOfAbs 的权威值）；没给就按真实所属根拼。
              let abs = String(raw?.absPath ?? '')
              if (abs === '') {
                for (const r of resolved.roots) {
                  const candidate = path.resolve(String(r ?? ''), rel.split('/').join(path.sep))
                  try { await fsp.stat(candidate); abs = candidate; break } catch { /* 换下一个根 */ }
                }
                if (abs === '' && resolved.roots.length > 0) {
                  abs = path.resolve(String(resolved.roots[0]), rel.split('/').join(path.sep))
                }
              }
              let maskRel = String(raw?.maskOf?.relPath ?? raw?.maskPath ?? '')
              if (maskRel === '') {
                // 原图 / 彩色填充预览图本身不带 maskOf：按登记反查配套主遮罩，
                // 口径与前端双击、拖图写进输入框完全一致。
                try {
                  maskRel = (await buildLinkedMaskIndex(resolved.settingsFile)).get(rel) ?? ''
                } catch { /* 读登记失败只当没有，绝不影响看图 */ }
              }
              let maskAbs = String(raw?.maskAbsPath ?? '')
              if (maskAbs === '' && maskRel !== '' && abs !== '') {
                const owner = resolved.roots
                  .map((r) => path.resolve(String(r ?? '')))
                  .filter((r) => abs === r || abs.startsWith(r + path.sep))
                  .sort((a, b) => b.length - a.length)[0] ?? ''
                if (owner !== '') maskAbs = path.resolve(owner, maskRel.split('/').join(path.sep))
              }
              // 第二档：文件自身改动时间也带上，活跃度排序要用它
              let fileMtime = Number(raw?.mtime) || 0
              if (fileMtime <= 0 && abs !== '') {
                try { fileMtime = (await fsp.stat(abs)).mtimeMs } catch { fileMtime = 0 }
              }
              await writeContext(resolved.settingsFile, {
                relPath: rel,
                absPath: abs,
                name: String(raw?.name ?? rel.split('/').pop() ?? ''),
                category: String(raw?.category ?? 'unknown'),
                categoryManual: raw?.categoryManual === true,
                maskPath: maskRel,
                maskAbsPath: maskAbs,
                sessionId: String(raw?.sessionId ?? ''),
                sessionTitle: String(raw?.sessionTitle ?? ''),
                mtime: fileMtime,
              })
              return json({ ok: true })
            } catch (error) {
              return json({ ok: false, error: { code: 'context-failed', message: String(error?.message ?? error) } }, 500)
            }
          }

          // 第二档：面板此刻长什么样（视图 / 类型 / 页码 / 总数 / 组数 / 分类开关）。
          // 只记界面状态，不碰任何资产；人切视图、改筛选时由前端防抖上报。
          if (op === 'setPanel') {
            try {
              const saved = await writePanel(resolved.settingsFile, body?.panel ?? null)
              if (saved === null) return json({ ok: false, error: { code: 'bad-panel', message: '缺少 panel' } }, 400)
              return json({ ok: true, panel: saved })
            } catch (error) {
              return json({ ok: false, error: { code: 'panel-failed', message: String(error?.message ?? error) } }, 500)
            }
          }

          // ---------- 隐藏 / 取消隐藏 ----------

          // 隐藏只记路径，不动文件；列表扫描时过滤掉。
          if (op === 'hide' || op === 'unhide') {

            // 2026-11-25：支持批量。前端批量隐藏时传 paths 数组，单条仍可传 path；
            // 非法项跳过并如实回报，不让一条坏路径把整批挡住。
            const rawHideList = Array.isArray(body?.paths)
              ? body.paths
              : (typeof body?.path === 'string' ? [body.path] : [])
            const hideRels = []
            const invalid = []
            const seenHide = new Set()
            for (const rawRel of rawHideList) {
              if (typeof rawRel !== 'string') { invalid.push(String(rawRel ?? '')); continue }
              const normalized = rawRel.replace(/\\/g, '/')
              if (normalized === '' || normalized.split('/').some((seg) => seg === '..' || seg === '')) {
                invalid.push(rawRel)
                continue
              }
              if (seenHide.has(normalized)) continue
              seenHide.add(normalized)
              hideRels.push(normalized)
            }
            if (hideRels.length === 0) {
              return json({ ok: false, error: { code: 'invalid-path', message: '缺少文件路径或路径非法' } }, 400)
            }

            try {
              const opts = resolveOptions(config)
              const hidden = new Set(await readHiddenList(opts.settingsFile))
              for (const normalized of hideRels) {
                if (op === 'hide') hidden.add(normalized)
                else hidden.delete(normalized)
              }
              await fsp.mkdir(path.dirname(opts.settingsFile), { recursive: true })
              // 只改 hidden 字段，其余设置保留
              const current = readSettingsFile(opts.settingsFile)
              const next = { ...current, hidden: [...hidden] }
              await fsp.writeFile(opts.settingsFile, JSON.stringify(next, null, 2), 'utf8')
              return json({ ok: true, hidden: hidden.size, changed: hideRels.length, invalid })
            } catch (error) {
              return json({ ok: false, error: { code: 'hide-failed', message: String(error?.message ?? error) } }, 500)
            }

          }

          // ---------- 全部恢复（清空隐藏列表）----------

          // ---------- v1.6.5：隐藏 / 恢复对话（全局资产的对话列表管理）----------
          //
          // 只写设置里的 hiddenSessions，不动文件、不动会话、不改扫描结果。
          // 走增量（add / remove）而不是整表覆盖：两处界面同时点，谁也不会抹掉谁。
          if (op === 'setHiddenSessions') {

            const add = Array.isArray(body?.add) ? [...body.add] : []
            const remove = Array.isArray(body?.remove) ? [...body.remove] : []
            const single = typeof body?.sessionId === 'string' ? body.sessionId.trim() : ''
            if (single !== '') {
              if (body?.hidden === true) add.push(single)
              else if (body?.hidden === false) remove.push(single)
            }
            if (add.length === 0 && remove.length === 0) {
              return json({ ok: false, error: { code: 'nothing-to-do', message: '缺少 sessionId 或 add/remove 列表' } }, 400)
            }

            try {
              const opts = resolveOptions(config)
              const list = await writeHiddenSessions(opts.settingsFile, { add, remove })
              return json({ ok: true, hiddenSessions: list })
            } catch (error) {
              return json({ ok: false, error: { code: 'hide-session-failed', message: String(error?.message ?? error) } }, 500)
            }

          }

          if (op === 'clearHidden') {

            try {

              const opts = resolveOptions(config)

              const current = readSettingsFile(opts.settingsFile)

              const before = Array.isArray(current.hidden) ? current.hidden.length : 0

              await fsp.mkdir(path.dirname(opts.settingsFile), { recursive: true })

              await fsp.writeFile(

                opts.settingsFile,

                JSON.stringify({ ...current, hidden: [] }, null, 2),

                'utf8',

              )

              return json({ ok: true, cleared: before })

            } catch (error) {

              return json({ ok: false, error: { code: 'clear-failed', message: String(error?.message ?? error) } }, 500)

            }

          }

          /**
          * v1.7.14（2026-12-09）：用资源管理器打开「批量图库文件夹」。
          *
          * 为什么不复用 reveal：reveal 走 resolveAssetPath，它只认**文件**
          * （目录会被判 not-readable）。而这张卡要打开的正是目录本身。
          *
          * 限权：只认本次扫描下发过的批量目录（media.js 的 rememberBatchFolders，
          * 30 分钟过期）。不设白名单就等于给前端开「用系统程序打开任意目录」的口子。
          */
          if (op === 'openDir') {
            const rawDir = String(body?.path ?? '')
            let absolute = ''
            try { absolute = path.resolve(rawDir) } catch { absolute = '' }
            if (absolute === '' || !isBatchFolderAllowed(absolute)) {
              return json({ ok: false, error: { code: 'not-allowed', message: '目录不在本次扫描范围内' } }, 403)
            }
            try {
              const stat = await fsp.stat(absolute)
              if (!stat.isDirectory()) {
                return json({ ok: false, error: { code: 'not-directory', message: '不是目录' } }, 400)
              }
            } catch {
              return json({ ok: false, error: { code: 'not-found', message: '目录不存在' } }, 404)
            }
            try {
              // 与 reveal 的 win32 分支同一条已验证通道：explorer 直接吃目录路径，
              // 引号只包路径、windowsVerbatimArguments 关掉 Node 的自动 quoting。
              const quoted = `"${absolute}"`
              const child = process.platform === 'win32'
                ? spawn('explorer.exe', [quoted], { windowsVerbatimArguments: true, detached: true, stdio: 'ignore' })
                : spawn(process.platform === 'darwin' ? 'open' : 'xdg-open', [absolute], { detached: true, stdio: 'ignore' })
              const outcome = await new Promise((resolve) => {
                let settled = false
                const done = (payload) => { if (!settled) { settled = true; resolve(payload) } }
                child.on('error', (error) => done({ ok: false, message: String(error?.message ?? error) }))
                setTimeout(() => done({ ok: true }), 800)
              })
              if (!outcome.ok) {
                return json({ ok: false, error: { code: 'spawn-error', message: outcome.message } }, 500)
              }
              return json({ ok: true, absolute })
            } catch (error) {
              return json({ ok: false, error: { code: 'spawn-failed', message: String(error?.message ?? error) } }, 500)
            }
          }

          if (op === 'reveal') {
            /**
             * 在资源管理器里定位 / 用系统程序打开。
             *
             * ⚠️ 历史坑（v0.13.5 及以前，「打开所在文件夹」一律打开「文档」）：
             *   旧实现 spawn('cmd.exe', ['/c','start','','explorer.exe', `/select,"${abs}"`])
             *   手写的双引号经 Node spawn 的自动 quoting + cmd start 两层转义后
             *   **残留在路径里**，explorer 实际收到 `/select,"G:\...png"` —— 引号成了字面字符，
             *   解析失败 → 回退打开默认位置「文档」。与文件名/类型/空格无关，三类资产全中。
             *
             * 修法：**不再手工加引号、不经 cmd 中转**，直接 spawn 目标程序，
             *   让 Node 自己处理空格与中文的 quoting（实测 argv 干净）。
             *
             * 另：不再用退出码当「已定位到」的证据 ——
             *   explorer 参数无效时 cmd 照样退出 0，那是**假成功**。
             *   现在语义是「命令已发出」，返回体带 absolute / via / platform 供排查。
             */
            LOG_RESOLVE('reveal: 开始', { path: body?.path, mode: body?.mode })

            // 定位文件不该受大小限制 —— 只校验存在 + 是否文件 + 路径越界。
            // 传 Infinity 让 resolveAssetPath 的 size 检查失效（它只跳过 size > cap 的项）。
            // v1.7.1：三种路径形态（相对根 / @@delivery@@ / 裸绝对路径）统一解析，
            // 卡片带 absPath 后不再靠 front-end 拼相对路径。
            const rawPath = String(body?.path ?? '')
            const found = await resolveAssetPath(rawPath, resolved, Number.MAX_SAFE_INTEGER)
            if (found === null) {
              return json({ ok: false, error: { code: 'not-readable', message: '文件不存在或不可读' } }, 404)
            }

            // mode: 'select' 在文件夹里选中文件；'play' 用默认程序打开（对媒体更直接）
            const mode = body?.mode === 'play' ? 'play' : 'select'
            const absolute = found.absolute

            try {
              const { spawn } = await import('node:child_process')
              let child
              let via
              let command
              /**
               * v1.7.1：Windows 上必须**自己控制引号位置**，不能让 Node 代劳。
               *
               * 真实现场（老板实测）：PPT 的「打开所在位置」跳到了「此电脑 → 文档」。
               * 原因是 Node 的 spawn 发现参数里有空格，会把**整个参数**包一层引号：
               *   `/select,G:\...\配色 方案.pptx` → `"/select,G:\...\配色 方案.pptx"`
               * 而 explorer 只认 `/select,` 后面紧跟引号的形式，参数整体被引号包住时
               * 它解析失败 → 退回默认位置「文档」。文件名没空格的图就正常，所以以前没暴露。
               *
               * 修法：`windowsVerbatimArguments: true` 关掉 Node 的自动 quoting，
               * 命令行由我们拼成 `explorer.exe /select,"<abs>"` —— 引号只包路径。
               * 路径里不可能出现双引号（Windows 文件名禁止），无需转义。
               */
              const quoted = `"${absolute}"`

              if (process.platform === 'win32') {
                if (mode === 'play') {
                  // v1.7.7：直接 spawn(文件) 在 Windows 上不走文件关联 ——
                  // dwg / dxf 这类非可执行文件会报 spawn EFTYPE（老板实测）。
                  // 改用 explorer.exe 打开：与下面 /select 分支同一条已验证通道，
                  // 由 explorer 按系统关联把文件交给 AutoCAD / 播放器 / 记事本。
                  via = 'win32-explorer-open'
                  command = `explorer.exe ${quoted}`
                  // 不要 windowsHide：实测它会抑制 explorer 窗口显示。
                  child = spawn('explorer.exe', [quoted], {
                    windowsVerbatimArguments: true,
                    detached: true, stdio: 'ignore',
                  })
                } else {
                  // explorer /select：引号只包路径，见上面注释。
                  via = 'win32-explorer-select'
                  command = `explorer.exe /select,${quoted}`
                  // ⚠️ **不要加 windowsHide**：实测它会抑制 explorer 的窗口显示
                  // （变量隔离：windowsHide:true → 窗口 0→0 不开；false/不设 → 0→1 正常）。
                  // reveal 的目的就是让用户看见窗口，隐藏它等于没做。
                  child = spawn('explorer.exe', [`/select,${quoted}`], {
                    windowsVerbatimArguments: true,
                    detached: true, stdio: 'ignore',
                  })
                }
              } else if (process.platform === 'darwin') {
                if (mode === 'play') {
                  via = 'darwin-open'
                  command = `open ${absolute}`
                  child = spawn('open', [absolute], { detached: true, stdio: 'ignore' })
                } else {
                  // macOS 用 -R 才能真正在 Finder 里选中文件（xdg/open 目录做不到选中）
                  via = 'darwin-open-reveal'
                  command = `open -R ${absolute}`
                  child = spawn('open', ['-R', absolute], { detached: true, stdio: 'ignore' })
                }
              } else {
                // Linux: 没有通用的「选中文件」协议，只能打开所在目录
                via = mode === 'play' ? 'linux-xdg-open-file' : 'linux-xdg-open-dir'
                const target = mode === 'play' ? absolute : path.dirname(absolute)
                command = `xdg-open ${target}`
                child = spawn('xdg-open', [target], { detached: true, stdio: 'ignore' })
              }

              // 观察 800ms 内的 spawn 错误；**不拿退出码当成功证据**
              const outcome = await new Promise((resolve) => {
                let settled = false
                const done = (payload) => {
                  if (settled) return
                  settled = true
                  resolve(payload)
                }
                child.on('error', (error) => done({
                  ok: false,
                  code: 'spawn-error',
                  message: String(error?.message ?? error),
                }))
                child.on('exit', (code, signal) => {
                  // 退出码只作为附加信息回报；explorer/cmd/open 都会把活交出去后立即退出，
                  // 退出码并不能证明「已定位到文件」。真正的验证由真机做（看窗口）。
                  done({ ok: true, exitCode: code, signal })
                })
                setTimeout(() => done({ ok: true, note: 'assumed-dispatched-after-800ms' }), 800)
              })

              if (child !== undefined && typeof child.unref === 'function') {
                try { child.unref() } catch { /* 忽略 */ }
              }

              if (!outcome.ok) {
                return json({
                  ok: false,
                  error: {
                    code: outcome.code ?? 'reveal-failed',
                    message: outcome.message ?? '命令未发出',
                    mode, via, command, absolute,
                  },
                }, 500)
              }

              // 成功语义 = 命令已发出；把 absolute / via / command 一并返回便于排查
              return json({
                ok: true,
                mode,
                via,
                platform: process.platform,
                absolute,
                basename: path.basename(absolute),
                dirname: path.dirname(absolute),
                command,
                detail: outcome,
              })
            } catch (error) {
              return json({
                ok: false,
                error: {
                  code: 'reveal-failed',
                  message: String(error?.message ?? error),
                  mode,
                },
                absolute,
              }, 500)
            }
          }

  return undefined
}
