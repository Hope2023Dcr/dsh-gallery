/**
 * 新对话「空状态」粘贴兜底（2026-11-15 本机补丁，未进 1.0.0 发布包）。
 *
 * 老板实测：新开一个对话、还没有任何产出时，产出台 Ctrl+V / 右键粘贴直接失败
 * （「无法确定当前对话目录」）。根因是 Host 的 resolveSessionDir 靠会话日志里
 * 出现过的路径反推落点目录，新对话没有产出 → 反推不出 → 返回 null，死锁。
 *
 * 修复：三个粘贴入口在 resolveSessionDir 返回 null 时，改用 resolveFallbackDir，
 * 落到首个真实存在的产出根下 `_对话素材/<会话短id>/`。归属仍靠 frames 登记。
 *
 * 这份测试钉死：
 *   ① 兜底函数真跑：落点在 root 内、带会话短 id、注入字符被清洗；
 *   ② 三个粘贴入口都接了兜底，裁剪不受影响；
 *   ③ 不改 resolveSessionDir / resolveSessionScope 的原语义（裁剪等依赖它返回 null）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { isInside } from '../host/fsutil.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const http = fs.readFileSync(path.join(ROOT, 'host/http.js'), 'utf8')

/** 按大括号配平切出真函数源码。 */
function sliceFn(src, name) {
  const start = src.indexOf(`function ${name}(`)
  assert.ok(start >= 0, `找不到函数：${name}`)
  let i = src.indexOf('{', start)
  let depth = 0
  for (; i < src.length; i += 1) {
    if (src[i] === '{') depth += 1
    else if (src[i] === '}') {
      depth -= 1
      if (depth === 0) { i += 1; break }
    }
  }
  const isAsync = src.slice(Math.max(0, start - 6), start) === 'async '
  return `${isAsync ? 'async ' : ''}${src.slice(start, i)}`
}

const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor

/** 真跑 resolveFallbackDir：只依赖 resolveOptions / path / fsp.stat / isInside。 */
function makeFallback(statStub, roots) {
  const optsStub = () => ({ roots: roots.map((r) => path.resolve(r)), settingsFile: '' })
  return new AsyncFunction(
    'path', 'isInside', 'resolveOptions', 'fsp',
    `${sliceFn(http, 'resolveFallbackDir')}
     return resolveFallbackDir`,
  )(path, isInside, optsStub, { stat: statStub })
}

test('兜底函数真跑：落在 root 内、带会话短 id、目录名经清洗', async () => {
  const rootA = path.resolve('G:/DSH产出')
  const rootB = path.resolve('G:/DSH任务文件')
  // 只有 rootB 真实存在 → 必须选它，不能赌 roots[0]
  const statStub = async (p) => {
    if (path.resolve(p) === rootB) return { isDirectory: () => true }
    throw new Error('ENOENT')
  }
  const fn = await makeFallback(statStub, [rootA, rootB])

  const dir = await fn(null, 'abc123de-6789-XXXX')
  assert.ok(dir, '有可用根时必须给出兜底目录')
  assert.ok(isInside(rootB, dir), '兜底目录必须落在真实存在的产出根内')
  assert.ok(dir.endsWith(path.join('_对话素材', 'abc123de-678')), '必须带清洗后的会话短 id（正则保留 -，取前 12 位）')

  // 注入字符被清洗成安全集合，不会拼出上层路径
  const dirty = await fn(null, '../../evil\\path:*?')
  assert.ok(dirty && isInside(rootB, dirty), '会话 id 注入必须被清洗，目录仍在根内')
  assert.ok(!dirty.includes('..'), '结果不能含 ..')

  // 空 id → 固定名 current
  const empty = await fn(null, '')
  assert.ok(empty && empty.endsWith(path.join('_对话素材', 'current')))

  // 没有任何可用根 → null（调用方明确报错，不凭空造）
  const noRootFn = await makeFallback(async () => { throw new Error('no') }, [rootA])
  assert.equal(await noRootFn(null, 'sid'), null)
})

test('三个粘贴入口都接了兜底；裁剪不受影响', () => {
  const nullLines = http.match(/if \(dir === null\) dir = await resolveFallbackDir\(config, sessionId\)/g) ?? []
  assert.equal(nullLines.length, 3, 'pasteImage / pasteFile / pasteFiles 三处都要接兜底')

  // 三处先正常解析、拿不到才兜底，原函数语义不变
  assert.equal(
    (http.match(/let dir = await resolveSessionDir\(config, sessionId\)/g) ?? []).length,
    3,
    '三处必须先走 resolveSessionDir',
  )
  // 裁剪走源图目录，不能误接兜底
  assert.doesNotMatch(http, /resolveFallbackDir[\s\S]{0,400}op === 'cropImage'/)
})

test('不改原语义：resolveSessionDir 仍对空 id / 无 scope 返回 null', () => {
  assert.match(http, /async function resolveSessionDir\(config, sessionId\)/)
  // 兜底是独立函数，没有改 resolveSessionDir 体内的 return null
  const s = http.indexOf('async function resolveSessionDir(')
  const e = http.indexOf('async function resolveFallbackDir(')
  const body = http.slice(s, e)
  assert.match(body, /if \(typeof sessionId !== 'string' \|\| sessionId === ''\) return null/)
  assert.match(body, /if \(!scope\?\.ok\) return null/)
})

test('归属链路仍在：三处都登记 sessionId，扫描按 frameByRel 收进当前对话', () => {
  // 兜底目录里的文件要能被归到当前对话，靠的是既有的 registerDerivedAsset(sessionId)
  assert.equal(
    (http.match(/relPath, kind: 'paste', sessionId/g) ?? []).length,
    3,
    '三处粘贴都要登记 sessionId',
  )
  const scan = fs.readFileSync(path.join(ROOT, 'host/scan.js'), 'utf8')
  assert.match(scan, /if \(String\(f\.sessionId \?\? ''\) === sessionId\)[\s\S]{0,200}sessionRelSet\.add\(rel\)/,
    '扫描必须把登记的派生资产收进当前对话范围')
})

test('前端空状态面板必须接粘贴入口（否则后台兜底永远走不到）', () => {
  // 老板实测发现：后台兜底修好后空对话仍粘不进 —— 根因是 items.length===0 分支
  // 的面板是裸 div，没设 hoveringRef，document 级 Ctrl+V 门控直接忽略；也没接
  // onPaste / onContextMenu。这里钉死空状态面板必须和「有图」分支一样接三样。
  const client = fs.readFileSync(path.join(ROOT, 'client.js'), 'utf8')
  const s = client.indexOf('} else if (items.length === 0 && deliveredItems.length === 0 && referencedItems.length === 0) {')
  assert.ok(s >= 0, '找不到空状态分支')
  const e = client.indexOf('// 全局模式 + 有分组数据', s)
  assert.ok(e > s, '找不到空状态分支结束位置')
  const branch = client.slice(s, e)
  assert.match(branch, /className: 'dg-bodyWrap'/, '空状态外层必须是 bodyWrap')
  assert.match(branch, /onMouseEnter: \(\) => \{ hoveringRef\.current = true \}/,
    '空状态必须设悬停标记，否则 document Ctrl+V 门控忽略')
  assert.match(branch, /onMouseLeave: \(\) => \{ hoveringRef\.current = false; pasteTargetRef\.current = null \}/,
    '离开面板要清掉落点')
  assert.match(branch, /onPaste: onBodyPaste/, '空状态必须接 Ctrl+V 监听')
  assert.match(branch, /onContextMenu: onBodyContextMenu/, '空状态必须接右键菜单')
  // 这三样都必须在本分支之前声明，否则渲染时 TDZ 白屏
  const ib = client.indexOf('const onBodyPaste =')
  const ic = client.indexOf('const onBodyContextMenu =')
  const ih = client.indexOf('const hoveringRef =')
  assert.ok(ib >= 0 && ib < s, 'onBodyPaste 必须声明在空状态分支之前')
  assert.ok(ic >= 0 && ic < s, 'onBodyContextMenu 必须声明在空状态分支之前')
  assert.ok(ih >= 0 && ih < s, 'hoveringRef 必须声明在空状态分支之前')
})
