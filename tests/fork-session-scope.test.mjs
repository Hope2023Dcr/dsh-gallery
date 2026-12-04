/**
 * 2026-11-24 回归：宿主「分叉会话」的资产来源标记。
 *
 * 宿主分叉会话的日志 = 来源会话到分叉点的历史（isSeeded: true +
 * session/end-seed 带 data.inherited:true）+ 之后自己的新事件。
 *
 * 口径（2026-11-24 老板修正）：继承资产**照常进主列表**，混在图片/文件/音视频
 * 各自分类里，交互能力（点开、引用、标记、批注、批量）跟本对话产出完全一样；
 * 只在条目上带 inherited:true 供前端加「继承」角标，删除时多一层同步删除提示。
 * 主线（global）视图不受影响。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import { resolveSessionScope, parseForkBoundary, scanGallery, findForkedChildren } from '../host/scan.js'

function makeFixture(isFork) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-fork-'))
  const outRoot = path.join(base, '产出根')
  fs.mkdirSync(outRoot, { recursive: true })
  const oldPng = path.join(outRoot, '旧产出.png')
  const newPng = path.join(outRoot, '新产出.png')
  const pngHead = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')
  fs.writeFileSync(oldPng, pngHead)
  fs.writeFileSync(newPng, pngHead)

  const sessGroup = path.join(base, 'grp')
  const sessDir = path.join(sessGroup, 'group1', 'session-test')
  fs.mkdirSync(sessDir, { recursive: true })

  const t0 = Date.now() - 100000
  const inheritedAt = t0 + 1000
  const forkAt = t0 + 2000
  const ownAt = t0 + 3000

  const lines = [
    JSON.stringify({
      type: 'session', version: 4, id: 'session-test', cwd: outRoot,
      createdAt: t0, ...(isFork ? { isSeeded: true } : {}),
    }),
    JSON.stringify({
      type: 'tool/call', time: inheritedAt,
      data: { name: 'present', arguments: JSON.stringify({ files: [{ path: oldPng, description: '继承产出' }] }) },
    }),
  ]
  if (isFork) {
    lines.push(JSON.stringify({ type: 'session/end-seed', time: forkAt, data: { inherited: true } }))
  }
  lines.push(JSON.stringify({
    type: 'tool/call', time: ownAt,
    data: { name: 'present', arguments: JSON.stringify({ files: [{ path: newPng, description: '分叉后产出' }] }) },
  }))
  fs.writeFileSync(path.join(sessDir, 'session.v4.jsonl.zstd'), zstdCompressSync(Buffer.from(lines.join('\n'), 'utf8')))

  const settingsFile = path.join(base, 'settings.json')
  fs.writeFileSync(settingsFile, JSON.stringify({ roots: [outRoot.replace(/\\/g, '/')] }))
  return { base, outRoot, sessGroup, settingsFile, oldPng, newPng, t0, forkAt }
}

function configOf(f) {
  return {
    roots: [f.outRoot.replace(/\\/g, '/')],
    settingsFile: f.settingsFile,
    sessionsDir: f.sessGroup,
  }
}

test('分叉会话：继承资产照常进主列表，另记入 inheritedPaths', async () => {
  const f = makeFixture(true)
  try {
    const scope = await resolveSessionScope(configOf(f), 'session-test', [f.outRoot])
    assert.equal(scope.isFork, true, '应识别为分叉会话')
    assert.equal(scope.forkAtMs, f.forkAt, '分叉边界时间应取 end-seed(inherited)')
    assert.equal(scope.sessionStartMs, f.forkAt, '有效会话开始时间应是分叉点')
    assert.ok(scope.paths.some((p) => p === f.oldPng), '继承资产仍在主列表（只标记、不隔离）')
    assert.ok(scope.paths.some((p) => p === f.newPng), '分叉后自己的资产也在主列表')
    assert.ok(scope.inheritedPaths.some((p) => p === f.oldPng), '继承资产另记在 inheritedPaths 供打标')
    assert.ok(scope.inheritedRelPaths.some((p) => p.endsWith('旧产出.png')), '继承相对路径也要带出')
    assert.ok(!scope.inheritedPaths.some((p) => p === f.newPng), '分叉后资产不该被误判为继承')
  } finally {
    fs.rmSync(f.base, { recursive: true, force: true })
  }
})

test('普通会话：不识别为分叉，所有资产照常归当前对话', async () => {
  const f = makeFixture(false)
  try {
    const scope = await resolveSessionScope(configOf(f), 'session-test', [f.outRoot])
    assert.equal(scope.isFork, false)
    assert.equal(scope.forkAtMs, 0)
    assert.equal(scope.sessionStartMs, f.t0, '普通会话沿用 createdAt')
    assert.ok(scope.paths.some((p) => p === f.oldPng), '普通会话的旧资产照常在主列表')
    assert.ok(scope.paths.some((p) => p === f.newPng), '普通会话的新资产照常在主列表')
    assert.equal(scope.inheritedPaths.length, 0, '普通会话不该有继承资产')
  } finally {
    fs.rmSync(f.base, { recursive: true, force: true })
  }
})

test('分叉会话：items 里两类资产都在，只有继承的带 inherited 标记', async () => {
  const f = makeFixture(true)
  try {
    const r = await scanGallery(configOf(f), 'image', 'session', 'session-test', 1)
    const items = Array.isArray(r.items) ? r.items : []
    const oldItem = items.find((it) => it.name.endsWith('旧产出.png'))
    const newItem = items.find((it) => it.name.endsWith('新产出.png'))
    assert.ok(oldItem, '继承资产应照常出现在 items 里')
    assert.ok(newItem, '分叉后自己的资产应出现在 items 里')
    assert.equal(oldItem.inherited, true, '继承资产带 inherited:true 供前端加角标')
    assert.equal(newItem.inherited, undefined, '本对话产出不该带继承标记')
    assert.equal(r.inheritedItems, undefined, '已撤掉单独的只读分组通道')
    assert.equal(r.scopeInfo.inheritedAssets, 1, '诊断计数带出继承资产数')
  } finally {
    fs.rmSync(f.base, { recursive: true, force: true })
  }
})

test('普通会话：items 里没有任何 inherited 标记', async () => {
  const f = makeFixture(false)
  try {
    const r = await scanGallery(configOf(f), 'image', 'session', 'session-test', 1)
    const items = Array.isArray(r.items) ? r.items : []
    assert.equal(items.length, 2, '两个资产都照常列出')
    assert.ok(items.every((it) => it.inherited === undefined), '普通会话不该出继承标记')
    assert.equal(r.scopeInfo.inheritedAssets, 0, '普通会话继承计数为 0')
  } finally {
    fs.rmSync(f.base, { recursive: true, force: true })
  }
})

test('主线视图：不带继承口径，不改变任何分类与计数', async () => {
  const f = makeFixture(true)
  try {
    const r = await scanGallery(configOf(f), 'image', 'global', '', 1)
    assert.equal(r.scopeInfo.inheritedAssets, 0, 'global 模式不启用继承判定')
    const items = Array.isArray(r.items) ? r.items : []
    assert.ok(items.every((it) => it.inherited === undefined), '主线视图不该出现继承标记')
  } finally {
    fs.rmSync(f.base, { recursive: true, force: true })
  }
})

/**
 * 主线 + 从它分叉出去的子会话。主线日志到分叉点为止；子会话日志把主线的
 * 12 条带 seq 的记录逐条复制过来，再挂上 end-seed(inherited) 和自己的新产出。
 */
function makePairFixture() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-forkpair-'))
  const outRoot = path.join(base, '产出根')
  fs.mkdirSync(outRoot, { recursive: true })
  const oldPng = path.join(outRoot, '主线产出.png')
  const newPng = path.join(outRoot, '分叉后产出.png')
  const maskPng = path.join(outRoot, '样张_遮罩.png')
  const overlayPng = path.join(outRoot, '样张_遮罩_红填充预览.png')
  const pngHead = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')
  for (const p of [oldPng, newPng, maskPng, overlayPng]) fs.writeFileSync(p, pngHead)

  const groupDir = path.join(base, 'grp', 'g1')
  for (const sid of ['session-main', 'session-child']) {
    fs.mkdirSync(path.join(groupDir, sid), { recursive: true })
  }
  const t0 = Date.now() - 100000
  const forkAt = t0 + 2000
  const prefix = [JSON.stringify({
    type: 'session', version: 4, id: 'session-main', cwd: outRoot, createdAt: t0,
  })]
  for (let i = 1; i <= 12; i += 1) {
    prefix.push(JSON.stringify({ type: 'step/start', seq: i, time: t0 + i, data: {} }))
  }
  prefix.push(JSON.stringify({
    type: 'tool/call', seq: 13, time: t0 + 1000,
    data: { name: 'present', arguments: JSON.stringify({ files: [{ path: oldPng, description: '主线产出' }] }) },
  }))
  const mainLines = prefix.concat([
    JSON.stringify({ type: 'session/end-seed', seq: 14, time: t0 + 9000, data: {} }),
  ])
  const childLines = [JSON.stringify({
    type: 'session', version: 4, id: 'session-child', cwd: outRoot,
    createdAt: forkAt + 3000, isSeeded: true,
  })].concat(prefix.slice(1), [
    JSON.stringify({ type: 'session/end-seed', seq: 14, time: forkAt, data: { inherited: true } }),
    JSON.stringify({
      type: 'tool/call', seq: 15, time: forkAt + 1000,
      data: { name: 'present', arguments: JSON.stringify({ files: [{ path: newPng, description: '分叉后产出' }] }) },
    }),
  ])
  const packed = (lines) => zstdCompressSync(Buffer.from(lines.join('\n'), 'utf8'))
  fs.writeFileSync(path.join(groupDir, 'session-main', 'session.v4.jsonl.zstd'), packed(mainLines))
  fs.writeFileSync(path.join(groupDir, 'session-child', 'session.v4.jsonl.zstd'), packed(childLines))

  // 遮罩与半透明填充只登记在 frames.json，不在任何会话日志里。
  const maskRel = path.basename(maskPng)
  const overlayRel = path.basename(overlayPng)
  fs.writeFileSync(path.join(base, 'dsh-gallery-frames.json'), JSON.stringify({
    frames: {
      [maskRel]: {
        relPath: maskRel,
        sessionId: 'session-child',
        sessionTitle: '分叉会话',
        kind: 'mask',
        overlayRelPath: overlayRel,
        sourceRelPath: path.basename(newPng),
        savedAt: forkAt + 5000,
      },
    },
  }))

  const settingsFile = path.join(base, 'settings.json')
  fs.writeFileSync(settingsFile, JSON.stringify({ roots: [outRoot.replace(/\\/g, '/')] }))
  return { base, outRoot, groupDir, settingsFile, oldPng, newPng, maskPng, overlayPng, forkAt }
}

function pairConfigOf(f) {
  return {
    roots: [f.outRoot.replace(/\\/g, '/')],
    settingsFile: f.settingsFile,
    sessionsDir: f.groupDir.replace(/[\\/]g1$/, ''),
  }
}

test('反向隔离：主线能认出分叉子会话，并拿到它分叉后的产出路径', async () => {
  const f = makePairFixture()
  try {
    const scope = await resolveSessionScope(pairConfigOf(f), 'session-main', [f.outRoot])
    assert.equal(scope.isFork, false, '主线不是分叉会话')
    assert.equal(scope.forkedChildren.children.length, 1, '应认出一条从它分叉出去的子会话')
    const kid = scope.forkedChildren.children[0]
    assert.equal(kid.id, 'session-child')
    assert.equal(kid.forkAtMs, f.forkAt)
    assert.ok(kid.paths.some((p) => p === f.newPng), '子会话分叉后的产出要带出来供排除')
    assert.ok(kid.inheritedPaths.some((p) => p === f.oldPng), '继承段路径要带出来供主线标「共享」')
    assert.ok(!kid.inheritedPaths.some((p) => p === f.newPng), '分叉后新产出不算继承来的')

    const direct = await findForkedChildren(pairConfigOf(f).sessionsDir, 'session-main', fs.readFileSync(
      path.join(f.groupDir, 'session-main', 'session.v4.jsonl.zstd'),
    ).toString('utf8'))
    assert.equal(direct.children.length, 0, '必须先解压 zstd 再比指纹；传原文不该误认')
  } finally {
    fs.rmSync(f.base, { recursive: true, force: true })
  }
})

test('共享标记：主线里被分叉带走的文件带 shared:true，未带走的没有', async () => {
  const f = makePairFixture()
  try {
    const r = await scanGallery(pairConfigOf(f), 'image', 'session', 'session-main', 1)
    const items = Array.isArray(r.items) ? r.items : []
    const oldItem = items.find((it) => it.name.endsWith('主线产出.png'))
    const newItem = items.find((it) => it.name.endsWith('分叉后产出.png'))
    assert.ok(oldItem, '被带走的原有资产照常显示在主线')
    assert.equal(oldItem.shared, true, '被分叉带走的文件在主线带 shared:true')
    assert.equal(oldItem.inherited, undefined, '主线不该出现继承标记')
    assert.equal(newItem, undefined, '分叉后产出仍不倒灌主线')
    assert.equal(r.scopeInfo.sharedAssets, 1, '诊断计数带出共享资产数')
  } finally {
    fs.rmSync(f.base, { recursive: true, force: true })
  }
})

test('共享标记：全局视图的当前对话组也标 shared，分叉会话自己的产出不误标', async () => {
  const f = makePairFixture()
  try {
    const r = await scanGallery(pairConfigOf(f), 'image', 'global', 'session-main', 1)
    const items = Array.isArray(r.items) ? r.items : []
    const oldItem = items.find((it) => it.name.endsWith('主线产出.png') && it.sessionId === 'session-main')
    const newItem = items.find((it) => it.name.endsWith('分叉后产出.png'))
    assert.ok(oldItem, '全局视图仍能看到主线资产')
    assert.equal(oldItem.shared, true, '全局当前组里的共享文件也要标 shared')
    assert.ok(newItem, '分叉后产出的文件仍在全局可见')
    assert.equal(newItem.shared, undefined, '分叉会话自己的产出不该被标成共享')
    assert.equal(newItem.sessionId, 'session-child', '归属仍是分叉会话')
    assert.equal(r.scopeInfo.sharedAssets, 1, '全局模式同样带出共享计数')
  } finally {
    fs.rmSync(f.base, { recursive: true, force: true })
  }
})

test('反向隔离：主线「当前对话」不显示分叉子会话分叉后的产出', async () => {
  const f = makePairFixture()
  try {
    const r = await scanGallery(pairConfigOf(f), 'image', 'session', 'session-main', 1)
    const items = Array.isArray(r.items) ? r.items : []
    assert.ok(items.some((it) => it.name.endsWith('主线产出.png')), '主线自己的产出照常显示')
    assert.ok(!items.some((it) => it.name.endsWith('分叉后产出.png')), '分叉子会话的新产出不能再倒灌进主线')
  } finally {
    fs.rmSync(f.base, { recursive: true, force: true })
  }
})

test('反向隔离：子会话自己照常看到继承 + 新产出，标记不受影响', async () => {
  const f = makePairFixture()
  try {
    const r = await scanGallery(pairConfigOf(f), 'image', 'session', 'session-child', 1)
    const items = Array.isArray(r.items) ? r.items : []
    const oldItem = items.find((it) => it.name.endsWith('主线产出.png'))
    const newItem = items.find((it) => it.name.endsWith('分叉后产出.png'))
    assert.ok(oldItem && newItem, '继承资产和分叉后产出都在子会话里')
    assert.equal(oldItem.inherited, true, '继承资产仍带继承标记')
    assert.equal(oldItem.shared, undefined, '分叉侧不出现共享标记')
    assert.equal(newItem.inherited, undefined, '分叉后自己的产出不带继承标记')
    assert.equal(newItem.shared, undefined, '分叉后自己的产出不带共享标记')
  } finally {
    fs.rmSync(f.base, { recursive: true, force: true })
  }
})

test('反向隔离：全局视图当前对话组不吞分叉子会话的产出', async () => {
  const f = makePairFixture()
  try {
    const r = await scanGallery(pairConfigOf(f), 'image', 'global', 'session-main', 1)
    const items = Array.isArray(r.items) ? r.items : []
    const newItem = items.find((it) => it.name.endsWith('分叉后产出.png'))
    assert.ok(newItem, '全局视图仍能看到这个文件')
    assert.equal(newItem.sessionId, 'session-child', '应归分叉子会话，不能归到主线的当前对话组')
  } finally {
    fs.rmSync(f.base, { recursive: true, force: true })
  }
})

test('反向隔离：分叉子会话的遮罩与填充预览不倒灌主线', async () => {
  const f = makePairFixture()
  try {
    const main = await scanGallery(pairConfigOf(f), 'image', 'session', 'session-main', 1)
    const mainNames = (Array.isArray(main.items) ? main.items : []).map((it) => it.name)
    assert.ok(!mainNames.includes(path.basename(f.maskPng)), '遮罩图不能出现在主线')
    assert.ok(!mainNames.includes(path.basename(f.overlayPng)), '填充预览不能出现在主线')

    const child = await scanGallery(pairConfigOf(f), 'image', 'session', 'session-child', 1)
    const childNames = (Array.isArray(child.items) ? child.items : []).map((it) => it.name)
    assert.ok(childNames.includes(path.basename(f.maskPng)), '分叉会话自己仍要看到遮罩')
    assert.ok(childNames.includes(path.basename(f.overlayPng)), '分叉会话自己仍要看到填充预览')
  } finally {
    fs.rmSync(f.base, { recursive: true, force: true })
  }
})

test('全局分组透传：groups[].files 必须带 shared / inherited（资产台卡片的数据源）', async () => {
  const f = makePairFixture()
  try {
    // 主线视角：被分叉带走的资产在 groups[].files 里也要带 shared
    const main = await scanGallery(pairConfigOf(f), 'image', 'global', 'session-main', 1)
    const mainGroups = Array.isArray(main.groups) ? main.groups : []
    const mainFiles = mainGroups.flatMap((g) => Array.isArray(g.files) ? g.files : [])
    const sharedInGroups = mainFiles.filter((it) => it.name.endsWith('主线产出.png') && it.shared === true)
    // 2026-11-25 多归属后同一张图会进多个组，至少有一条带标记即可
    assert.ok(sharedInGroups.length >= 1, '主线资产的 shared 标记必须透传到 groups[].files（资产台看的是这里）')

    // 分叉视角：继承资产在 groups[].files 里也要带 inherited
    const child = await scanGallery(pairConfigOf(f), 'image', 'global', 'session-child', 1)
    const childGroups = Array.isArray(child.groups) ? child.groups : []
    const childFiles = childGroups.flatMap((g) => Array.isArray(g.files) ? g.files : [])
    const inheritInGroups = childFiles.filter((it) => it.name.endsWith('主线产出.png') && it.inherited === true)
    assert.ok(inheritInGroups.length >= 1, '继承资产的 inherited 标记必须透传到 groups[].files')
    assert.equal(main.groups[0].files.every((it) => it.inherited === undefined || it.inherited === true), true, '分组明细字段形态正确')
  } finally {
    fs.rmSync(f.base, { recursive: true, force: true })
  }
})

test('parseForkBoundary：坏行与无继承标记的 end-seed 不误判', () => {
  const t = Date.now()
  const text = [
    JSON.stringify({ type: 'session', isSeeded: true }),
    'not-json',
    JSON.stringify({ type: 'session/end-seed', time: t + 1, data: {} }),
    JSON.stringify({ type: 'session/end-seed', time: t + 2, data: { inherited: true } }),
  ].join('\n')
  assert.deepEqual(parseForkBoundary(text), { isFork: true, forkAtMs: t + 2 })
  assert.deepEqual(parseForkBoundary(''), { isFork: false, forkAtMs: 0 })
  assert.deepEqual(parseForkBoundary(JSON.stringify({ type: 'session', isSeeded: true })), { isFork: false, forkAtMs: 0 })
})
