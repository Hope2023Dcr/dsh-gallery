/**
 * HTTP 路由：媒体直链（webServer + 206 Range）与 op 路由（connection.fetch）。
 *
 * S1 拆分自 index.js 的 apply()（行为零变化）。
 * 2027-01-01：按 op 域拆出 host/http/ 子模块（shared / search / derived /
 * media-route / ops-*），本文件只保留路由注册入口与对外导出，接口与行为零变化。
 *
 * 两条路由的差别（这决定 P0 级 bug）：
 *   · 媒体路由走 ctx.webServer.register —— Node 原生 req/res，能返回 206
 *   · op 路由走 ctx.connection.fetch    —— Fetch API，走 /api 网关（需认证）
 */
import { ROUTE } from './constants.js'
import { resolveOptions } from './settings.js'
import { json } from './http/shared.js'
import { registerMediaRoute } from './http/media-route.js'
import { handleListOps } from './http/ops-list.js'
import { handleExportOps } from './http/ops-export.js'
import { handleSettingsOps } from './http/ops-settings.js'
import { handleLabelsOps } from './http/ops-labels.js'
import { handleDeleteOps } from './http/ops-delete.js'
import { handleMediaOps } from './http/ops-media.js'

// 对外接口保持不变：原 http.js 的全部导出名照旧可从本文件引入。
export { setChangeTracker, outsideFingerprintOf, resolveAssetPath } from './http/shared.js'
export { splitQuery, bigramFallback, haystackOf, relevanceScore, sortByRelevance, applyAssetFilter } from './http/search.js'
export { registerMediaRoute }

/**
 * 注册 op 路由（POST + op 区分动作，走 /api 网关）。
 */
export function registerOpsRoute(ctx, config) {
  ctx.effect(
    () =>
      ctx.connection.fetch.register({
        path: ROUTE,
        methods: ['POST'],
        requestBody: 'buffered',
        fetch: async (request) => {
          let body
          try {
            body = await request.json()
          } catch {
            body = {}
          }
          const op = typeof body?.op === 'string' ? body.op : ''
          // 每次请求都重新解析配置：这样用户在面板里改 root 后无需重启即生效
          const resolved = resolveOptions(config)

          // 按 op 域分派到 host/http/ops-*.js（各域内部仍是原样搬过去的 if 分支）；
          // 所有域都不认领 → 回 unknown-op，与原行为一致。
          for (const handle of [handleListOps, handleExportOps, handleSettingsOps, handleLabelsOps, handleDeleteOps, handleMediaOps]) {
            const response = await handle(op, body, resolved, config, ctx)
            if (response !== undefined) return response
          }

          return json({ ok: false, error: { code: 'unknown-op', message: `未知操作：${op}` } }, 400)
        },
      }),
    'dsh-gallery: api route',
  )
}
