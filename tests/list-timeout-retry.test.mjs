/**
 * 2026-11-27 回归：切换视图偶发「扫描超时」整屏红字。
 *
 * 现象：老板在「全局资产 / 当前对话 / 图片·文件·音视频」之间切换时，
 * 经常闪出「扫描失败：扫描超时了，点重试再来一次（宿主正忙时会这样）」，
 * 整个资产列表被清空成红字，5-6 秒后又被后台轮询救回来。
 *
 * 真因：callHost 对 list 设了 12 秒硬超时（HOST_TIMEOUT_MS）。宿主单线程，
 * 切换视图瞬间若正好赶上会话日志解析 / 图片请求 / 增量刷新排队，list 偶发
 * 被拖过 12 秒。旧实现一旦超时就 setView({status:'failed'}) 把整个列表换掉。
 * 实测单次扫描 0.1~1.8s、6 个视图并发也才 444ms —— 不是数据丢了，是排队。
 *
 * 修法（client.js，纯前端）：
 *   1) callHostListWithRetry：只对 gallery-timeout 静默退避重试（1.2s/2.4s），
 *      重试期间不碰 view，旧列表照常显示；三次都超时才把错误交回上层。
 *   2) refresh() 并发去重，堵住「当前对话」视图每秒轮询叠加多个全量 list。
 *   3) AbortError / 其它真实错误立即抛出，绝不重试。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const CLIENT = fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8')

/** 从 client.js 抽出 callHostListWithRetry 函数体，动态求值成可调用的真函数。 */
function extractRetryHelper() {
  const start = CLIENT.indexOf('async function callHostListWithRetry(')
  assert.ok(start > 0, 'client.js 应包含 callHostListWithRetry 定义')
  // 找函数结尾：从 start 起按大括号配平截取
  let depth = 0, end = -1, seen = false
  for (let i = start; i < CLIENT.length; i++) {
    const c = CLIENT[i]
    if (c === '{') { depth += 1; seen = true }
    else if (c === '}') { depth -= 1; if (seen && depth === 0) { end = i + 1; break } }
  }
  assert.ok(end > start, '应能截出完整函数体')
  const src = CLIENT.slice(start, end)
  // 用 Function 构造，注入 setTimeout；函数内只用 setTimeout / Promise / Error
  // eslint-disable-next-line no-new-func
  return Function('setTimeout', `${src}; return callHostListWithRetry`)(setTimeout)
}

test('T1 只对 gallery-timeout 重试：首次超时、第二次成功即返回，不抛错', async () => {
  const retry = extractRetryHelper()
  let calls = 0
  const data = await retry(async () => {
    calls += 1
    if (calls === 1) { const e = new Error('request timeout'); e.code = 'gallery-timeout'; throw e }
    return { ok: true, total: 42 }
  })
  assert.equal(calls, 2, '超时应触发一次重试')
  assert.deepEqual(data, { ok: true, total: 42 })
})

test('T2 最多三次尝试：连续超时最终把错误抛出（真卡死才显示失败页）', async () => {
  const retry = extractRetryHelper()
  let calls = 0
  await assert.rejects(
    () => retry(async () => {
      calls += 1
      const e = new Error('request timeout'); e.code = 'gallery-timeout'; throw e
    }),
    (e) => e?.code === 'gallery-timeout',
  )
  assert.equal(calls, 3, '共尝试 3 次（1 次 + 2 次重试）')
})

test('T3 非超时错误 / AbortError 立即抛出，绝不重试', async () => {
  const retry = extractRetryHelper()
  let realCalls = 0
  await assert.rejects(
    () => retry(async () => { realCalls += 1; throw new Error('HTTP 500: boom') }),
    /HTTP 500/,
  )
  assert.equal(realCalls, 1, '真实错误不重试')

  let abortCalls = 0
  await assert.rejects(
    () => retry(async () => {
      abortCalls += 1
      const e = new Error('aborted'); e.name = 'AbortError'; throw e
    }),
    (e) => e?.name === 'AbortError',
  )
  assert.equal(abortCalls, 1, 'AbortError 不重试')
})

test('T4 外部 signal 已 abort 时立即停，不再发起重试', async () => {
  const retry = extractRetryHelper()
  let calls = 0
  const ac = new AbortController()
  await assert.rejects(
    () => retry(async () => {
      calls += 1
      ac.abort()
      const e = new Error('request timeout'); e.code = 'gallery-timeout'; throw e
    }, ac.signal),
    (e) => e?.code === 'gallery-timeout' || e?.name === 'AbortError',
  )
  assert.equal(calls, 1, 'signal 取消后不再多试')
})

test('T5 源码契约：retry 辅助函数只认超时、refresh 去重、两条加载路径都走重试', () => {
  // helper 内部硬约束
  assert.match(CLIENT, /if \(error\?\.code !== 'gallery-timeout'\) throw error/, '只重试超时')
  assert.match(CLIENT, /if \(signal\?\.aborted \|\| error\?\.name === 'AbortError'\) throw error/, '取消立即抛')
  assert.match(CLIENT, /attempt <= 2/, '共三次尝试上限')
  // 并发去重
  assert.match(CLIENT, /const refreshInflightRef = React\.useRef\(null\)/, 'refresh 有去重 ref')
  assert.match(CLIENT, /if \(refreshInflightRef\.current !== null\) return refreshInflightRef\.current/, '重复调用复用在飞的任务')
  assert.match(CLIENT, /refreshInflightRef\.current = null/, '任务结束清空去重标记')
  // 两条 list 加载路径都走重试
  assert.match(CLIENT, /callHostListWithRetry\(\(\) => load\(undefined, kind, scope, page\)\)/, 'refresh 走重试')
  assert.match(CLIENT, /callHostListWithRetry\(\(\) => load\(controller\.signal, kind, scope, page\), controller\.signal\)/, '首屏/切视图 effect 走重试')
  // 失败页只在三次都超时后才出现（仍保留原兜底）
  assert.match(CLIENT, /error\?\.code === 'gallery-timeout' \? t\('listTimeout'\)/, '保留失败页文案兜底')
  // 12 秒硬超时未被偷偷改掉
  assert.match(CLIENT, /const HOST_TIMEOUT_MS = 12000/, '硬超时阈值保持 12000')
})
