/**
 * v0.16.2 粘贴 / 裁剪落点：不能再一律塞进「当前对话」。
 *
 * 老板实测报的：全局资产里在**任何**历史对话组粘贴，资产都跑进当前对话目录。
 * 根因是前端固定用 slot 的 sessionId（= 当前对话），Host 也只能按它解析目录。
 *
 * 这份测试钉死四件事：
 *   ① 前端粘贴 / 裁剪必须走「目标解析」，不能再出现裸的 `sessionId: sessionId`；
 *   ② 目标解析的优先级：查看器来源组 → 鼠标所在组 → 当前对话；
 *   ③ Host 必须按落盘位置找所属产出根（多根环境不能赌 roots[0]）；
 *   ④ `resolveSessionScope` 必须带出绝对目录，跨产出根时拼不错。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { isInside } from '../host/fsutil.js'
import { resolveOptions } from '../host/settings.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const client = fs.readFileSync(path.join(ROOT, 'client.js'), 'utf8')
const http = fs.readFileSync(path.join(ROOT, 'host/http.js'), 'utf8')
const scan = fs.readFileSync(path.join(ROOT, 'host/scan.js'), 'utf8')

/** 按大括号配平切出真函数源码（不是复制品）。 */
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
  // `async function foo()` 的 async 在函数名之前，切片要带上，否则内部 await 语法非法
  const isAsync = src.slice(Math.max(0, start - 6), start) === 'async '
  return `${isAsync ? 'async ' : ''}${src.slice(start, i)}`
}

/** 切出 resolveSessionDir / rootOfAbs 这类 Host 内部 helper 并真跑一遍。 */
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor
/** resolveSessionDir 是 async，必须用 AsyncFunction 构造。 */
const hostHelpers = new AsyncFunction(
  'isInside', 'path', 'resolveSessionScope', 'fspStat', 'resolveOptions',
  `const fsp = { stat: fspStat }
   ${sliceFn(http, 'rootOfAbs')}
   ${sliceFn(http, 'resolveSessionDir')}
   return { rootOfAbs, resolveSessionDir }`,
)

test('前端：五个落盘 op 都走目标解析，没有裸 sessionId', () => {
  for (const op of ['pasteImage', 'pasteFile', 'pasteFiles', 'cropImage', 'cropMedia']) {
    assert.match(client, new RegExp(`callHost\\('${op}'`), `缺少 ${op} 调用`)
  }
  // 裸写 sessionId 会在任何历史对话组里都落当前对话（本次回归的正是这条）
  assert.doesNotMatch(
    client,
    /callHost\('paste(?:Image|File|Files)', \{\s*sessionId: sessionId \?\? ''/,
    '粘贴不能再固定用槽位的 sessionId',
  )
  assert.match(client, /sessionId: pasteTargetSid\(\)/, 'pasteFiles 必须用目标解析')
  assert.match(client, /sessionId: originSid !== '' \? originSid : pasteTargetSid\(\)/, 'cropImage 必须先来源组再目标解析')
  assert.match(client, /callHost\('pasteImage', \{ sessionId: pasteTargetSid\(\)/, 'pasteImage 必须用目标解析')
  assert.match(client, /callHost\('pasteFile', \{ sessionId: pasteTargetSid\(\)/, 'pasteFile 必须用目标解析')
})

test('前端：目标解析优先级 = 查看器来源组 → hover 组 → 当前对话', () => {
  const fn = new Function(
    'viewerRef', 'pasteTargetRef', 'sessionId', 't',
    `${client.slice(client.indexOf('const pasteTargetSid = () =>'), client.indexOf('const pasteFromClipboard = React.useCallback'))}
     return { pasteTargetSid, pasteTargetLabel }`,
  )
  const make = (viewer, hovered) => fn(
    { current: viewer }, { current: hovered }, 'sid-current',
    () => '当前对话',
  )

  // 查看器打开 → 用来源组（覆盖层上 hover 已失效，不能再赌鼠标位置）
  let api = make({ originSid: 'sid-from-viewer', originTitle: '看图来源' }, { sessionId: 'sid-hover', title: 'hover 组' })
  assert.equal(api.pasteTargetSid(), 'sid-from-viewer')
  assert.equal(api.pasteTargetLabel(), '看图来源')

  // 没有查看器 → hover 的组
  api = make(null, { sessionId: 'sid-hover', title: 'hover 组' })
  assert.equal(api.pasteTargetSid(), 'sid-hover')
  assert.equal(api.pasteTargetLabel(), 'hover 组')

  // 都没有 → 当前对话
  api = make(null, null)
  assert.equal(api.pasteTargetSid(), 'sid-current')
  assert.equal(api.pasteTargetLabel(), '当前对话')
})

test('前端：分组 hover / 右键都要写粘贴落点，离开就清空', () => {
  assert.match(client, /'data-gallery-group-title': group\.title/, '组节点必须带标题，右键菜单才能说清落点')
  assert.match(client, /onMouseEnter: \(\) => \{\s*pasteTargetRef\.current = group\.isHistory/, '组 hover 必须写落点')
  assert.match(client, /onMouseLeave: \(\) => \{ pasteTargetRef\.current = null \}/, '离开组必须清空落点')
  assert.match(client, /closest\('\[data-gallery-group\]'\)/, '右键要按所在组决定落点')
  assert.match(client, /onMouseLeave: \(\) => \{ hoveringRef\.current = false; pasteTargetRef\.current = null \}/,
    '离开面板必须连落点一起清空，否则粘到上次 hover 的组')
  assert.match(client, /originSid: originSid === '__history__' \? '' : originSid/, '未归类组没有会话，不能当落点')
})

test('前端：查看器记来源组，裁剪 / 选段跟着来源组走', () => {
  // 2026-11-17：末尾加了第 6 个可选参数 compareRel（批量选两张直接进对比）。
  // origin 必须仍是第 5 位 —— 位置一变，裁剪/选段的产物就会落到错误的对话组。
  assert.match(client, /openViewer = React\.useCallback\(\(index, anchorEl, list, asOriginal, origin(?:, compareRel)?\)/, 'openViewer 必须接收来源组且 origin 在第 5 位')
  assert.match(client, /originTitle: originSid === '__history__' \? '' : String\(origin\?\.title/, '来源组标题要一起记')
  assert.match(client, /openViewer\(pos, anchorEl \?\? null, list, false, \{ sessionId: groupKey, title: groupMeta\?\.title/, '分组卡片打开查看器必须带组')
  // v0.16.3: cardFor 定义在 data.groups.map 之前，函数体里引用 map 回调的 group 会抛 ReferenceError
  // （老板 2026-11-13 报「全局资产下单击放大图失效」的根因）
  // v1.6.3：末尾多了第 5 个可选参数 nameCounts（同名提示），groupMeta 仍是第 4 位。
  const cardForStart = client.indexOf('const cardFor = (item, groupKey, listForViewer, groupMeta, nameCounts) => {')
  assert.ok(cardForStart > 0, 'cardFor 必须显式接收 groupMeta')
  const cardForBody = client.slice(cardForStart, client.indexOf('const sidebarSnapshot'))
  assert.doesNotMatch(cardForBody, /\bgroup\./, 'cardFor 不能引用作用域外的 group')
  assert.match(client, /originSessionId: groupKey/, '分组里的音视频播放必须带组')
  assert.match(client, /mediaSameAsCurrent \? \(sessionId \?\? ''\) : mediaOriginSid/, '播放器落点必须跟来源组')
})

test('Host：按落盘位置找产出根，resolveSessionDir 优先已存在目录', () => {
  assert.match(http, /function rootOfAbs\(roots, abs\)/, '缺少 rootOfAbs')
  assert.doesNotMatch(http, /const root = opts\.roots\.find\(\(r\) => typeof r === 'string' && r !== ''\) \?\? ''/,
    '不能再用 roots[0] 推断 relPath')
  assert.match(http, /const root = rootOfAbs\(opts\.roots, abs\)/, 'pasteImage / pasteFile 必须按位置找根')
  assert.match(http, /const root = rootOfAbs\(opts\.roots, dir\)/, 'pasteFiles 必须按目标目录找根')
  assert.match(http, /for \(const abs of absDirs\)/, 'resolveSessionDir 必须先挑已存在的目录')
  assert.match(scan, /sessionDirsAbs: \[\.\.\.sessionDirsAbs\]/, 'resolveSessionScope 必须返回绝对目录')
})

test('Host：rootOfAbs 多根判定（真跑函数）', async () => {
  const { rootOfAbs } = await hostHelpers(isInside, path, null, async () => { throw new Error('no') }, resolveOptions)
  const roots = ['G:/DSH产出', 'G:/DSH任务文件']
  assert.equal(rootOfAbs(roots, 'G:/DSH任务文件/尺间/图书馆/a.png'), 'G:/DSH任务文件')
  assert.equal(rootOfAbs(roots, 'G:/DSH产出/2026-11-13/b.png'), 'G:/DSH产出')
  assert.equal(rootOfAbs(roots, 'C:/Windows/notepad.exe'), '', '根外必须返回空串')
  assert.equal(rootOfAbs([], 'G:/DSH产出/a.png'), '')
})

test('Host：resolveSessionDir 跨产出根不拼错，且优先已存在目录', async () => {
  const existing = new Set()
  const statStub = async (p) => {
    // 候选目录可能来自正斜杠字符串，比较前统一归一为平台路径
    if (existing.has(path.resolve(p))) return { isDirectory: () => true }
    throw new Error('ENOENT')
  }
  const scopeStub = async () => ({
    ok: true,
    sessionDirs: ['尺间/图书馆案例视频素材'],
    sessionDirsAbs: ['G:/DSH任务文件/尺间/图书馆案例视频素材', 'G:/DSH产出/已被删掉的目录'],
  })
  // 别让真实 ~/.dsh/dsh-gallery.json 的 roots 渗进测试：老板做 A/B 实操时
  // 往配置里加过「…/2026-11-14-A-B实操测试/测试素材」，真 resolveOptions
  // 会读它并覆盖这里传入的 config.roots —— 功能没坏，是测试不够隔离。
  // isInside 是纯字符串前缀比较，正斜杠 roots 会跟反斜杠绝对路径对不上；
  // 真 resolveOptions 会归一，stub 也必须归一，否则最后一步 isInside 直接返回 null。
  const optsStub = (cfg) => ({
    roots: (cfg?.roots ?? []).map((r) => path.resolve(r)),
    settingsFile: '',
  })
  const { resolveSessionDir } = await hostHelpers(isInside, path, scopeStub, statStub, optsStub)
  const config = { roots: ['G:/DSH产出', 'G:/DSH任务文件'] }

  // 两个候选都不存在 → 退回相对路径 + 首个根（旧行为，靠 mkdir 恢复）
  assert.equal(await resolveSessionDir(config, 'sid'), path.resolve('G:/DSH产出', '尺间/图书馆案例视频素材'))

  // 第二个根下的目录存在 → 必须先选它，不能拼到第一个根造出假路径
  existing.add(path.resolve('G:/DSH任务文件/尺间/图书馆案例视频素材'))
  assert.equal(await resolveSessionDir(config, 'sid'), path.resolve('G:/DSH任务文件/尺间/图书馆案例视频素材'))

  // 空 sessionId / 无 scope 一律 null，让调用方明确报错
  assert.equal(await resolveSessionDir(config, ''), null)
  const { resolveSessionDir: failDir } = await hostHelpers(isInside, path, async () => ({ ok: false }), statStub, optsStub)
  assert.equal(await failDir(config, 'sid'), null)
})

test('文案：中英都有落点名，提示里带目标组', () => {
  assert.match(client, /pasteFilesOk: '已粘贴 \{n\} 个文件到「\{target\}」：\{name\}'/)
  assert.match(client, /pasteFilesOk: 'Pasted \{n\} file\(s\) into "\{target\}": \{name\}'/)
  assert.match(client, /pasteTargetCurrent: '当前对话'/)
  assert.match(client, /pasteTargetCurrent: 'this chat'/)
  assert.match(client, /pasteTo: '粘贴到「\{target\}」'/)
  assert.match(client, /cropSaved: '已裁剪：\{name\}（已加入「\{target\}」素材）'/)
})
