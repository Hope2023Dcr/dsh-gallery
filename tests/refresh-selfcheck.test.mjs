import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { runRefreshSelfCheck } from '../host/refresh-selfcheck.js'

const SC = fs.readFileSync(fileURLToPath(new URL('../host/refresh-selfcheck.js', import.meta.url)), 'utf8')
const HTTP = fs.readFileSync(fileURLToPath(new URL('../host/http.js', import.meta.url)), 'utf8')
const CLIENT = fs.readFileSync(fileURLToPath(new URL('../client.js', import.meta.url)), 'utf8')
const INDEX = fs.readFileSync(fileURLToPath(new URL('../index.js', import.meta.url)), 'utf8')

test('S1 当前代码库自检全通过（4 项、零硬失败）', () => {
  const r = runRefreshSelfCheck()
  assert.equal(r.ok, true, r.problems.join(' | '))
  assert.equal(r.summary.total, 4)
  assert.equal(r.summary.failed, 0)
  assert.equal(r.summary.hardFailures, 0)
  assert.ok(r.at > 0)
})

test('S2 自检覆盖四类检查：扩展名 / 缓存键 / 补信号 / 前端兜底', () => {
  const r = runRefreshSelfCheck()
  const ids = r.checks.map((c) => c.id)
  assert.deepEqual(ids, ['ext-whitelist', 'cache-fingerprint', 'delivery-signal', 'unknown-change-fallback'])
  for (const c of r.checks) {
    assert.equal(typeof c.label, 'string')
    assert.equal(typeof c.ok, 'boolean')
    assert.equal(typeof c.detail, 'string')
  }
})

test('S3 自检能抓到扩展名白名单脱节（反向验证不是摆设）', () => {
  // 用源码文本断言自检确实拿真实集合做差集，而不是写死 ok:true
  assert.match(SC, /missingExts\s*=\s*\[\.\.\.scan\]\.filter\(\(e\)\s*=>\s*!ASSET_EXTS\.has\(e\)\)/)
  assert.match(SC, /import \{ ASSET_EXTS \} from '\.\/changes\.js'/)
  assert.match(SC, /import \{[\s\S]*?DEFAULTS,[\s\S]*?\} from '\.\/constants\.js'/)
})

test('S4 自检挂到宿主：op 路由 + 开机自检', () => {
  assert.match(HTTP, /if \(op === 'selfcheck'\)/, '面板可读的 selfcheck op')
  assert.match(HTTP, /return json\(\{ ok: true, report: runRefreshSelfCheck\(\) \}\)/)
  assert.match(INDEX, /runRefreshSelfCheck\(\)/, '开机跑一次')
  assert.match(INDEX, /刷新链路自检发现/, '异常写日志告警')
})

test('S5 前端诊断条：首屏读一次 + 异常默认展开 + 数据属性', () => {
  assert.match(CLIENT, /callHost\('selfcheck', \{\}\)/, '面板首屏读自检')
  assert.match(CLIENT, /data-gallery-selfcheck/, '诊断条带可测数据属性')
  assert.match(CLIENT, /const open = selfExpanded \|\| !isOk/, '异常时默认展开细节')
  assert.match(CLIENT, /selfcheckBar,/, '诊断条挂进根容器')
})
