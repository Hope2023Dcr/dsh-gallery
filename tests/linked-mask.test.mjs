/**
 * 阶段 3 补强回归：原图 / 彩色填充预览图反查配套主遮罩。
 *
 * 起因（真缺陷）：frames.json 只给「蒙版图自己」登记来源，原图这侧没有
 * maskOf；前端双击 / 拖图靠 dragMaskBySource / dragMaskByOverlay 补上了，
 * 但「助手查刚看的图」「gallery_find 列资产」没走这条，主遮罩一直报空。
 * 本组检查盯死：后台两处复用同一口径，且与前端一致；全程只读。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildLinkedMaskIndex, framesFilePath } from '../host/frames.js'
import { readContext } from '../host/context.js'
import { registerOpsRoute } from '../host/http.js'
import { ROUTE } from '../host/constants.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const client = fs.readFileSync(path.join(ROOT, 'client.js'), 'utf8')
const httpSrc = fs.readFileSync(path.join(ROOT, 'host', 'http.js'), 'utf8')
const toolsSrc = fs.readFileSync(path.join(ROOT, 'host', 'tools.js'), 'utf8')
const framesSrc = fs.readFileSync(path.join(ROOT, 'host', 'frames.js'), 'utf8')

function tmpSettings() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-gallery-linked-'))
  return path.join(dir, 'dsh-gallery.json')
}

function seedFrames(settings, frames) {
  fs.writeFileSync(framesFilePath(settings), JSON.stringify({ schema: 1, frames }), 'utf8')
}

test('反查表：原图、预览图都能找到主遮罩，同一原图取最新登记', async () => {
  const settings = tmpSettings()
  seedFrames(settings, {
    'proj/old_mask.png': {
      kind: 'mask', relPath: 'proj/old_mask.png',
      sourceRelPath: 'proj/source.png', sourceName: 'source.png', savedAt: 1000,
    },
    'proj/new_mask.png': {
      kind: 'mask', relPath: 'proj/new_mask.png',
      sourceRelPath: 'proj/source.png', sourceName: 'source.png',
      overlayRelPath: 'proj/new_mask_蓝填充预览.png', savedAt: 9000,
    },
    'proj/video_frame.png': { kind: 'frame', videoName: 'v.mp4', savedAt: 99999 },
  })
  const index = await buildLinkedMaskIndex(settings)
  assert.equal(index.get('proj/source.png'), 'proj/new_mask.png', '同原图多张遮罩取最新')
  assert.equal(index.get('proj/new_mask_蓝填充预览.png'), 'proj/new_mask.png', '预览图也要命中')
  assert.equal(index.get('proj/video_frame.png'), undefined, '截帧登记不许混进遮罩反查')
  assert.equal(index.get('proj/无关.png'), undefined)
})

test('反查表：登记文件缺失 / 格式坏 / 空都返回空表，绝不抛错', async () => {
  const missing = tmpSettings()
  assert.equal((await buildLinkedMaskIndex(missing)).size, 0)
  const broken = tmpSettings()
  fs.writeFileSync(framesFilePath(broken), '{坏掉的 json', 'utf8')
  assert.equal((await buildLinkedMaskIndex(broken)).size, 0)
  const empty = tmpSettings()
  seedFrames(empty, {})
  assert.equal((await buildLinkedMaskIndex(empty)).size, 0)
})

test('反查表纯只读：绝不写登记、绝不自动发送', async () => {
  const settings = tmpSettings()
  seedFrames(settings, {
    'a/m.png': { kind: 'mask', relPath: 'a/m.png', sourceRelPath: 'a/o.png', savedAt: 1 },
  })
  const before = fs.readFileSync(framesFilePath(settings), 'utf8')
  await buildLinkedMaskIndex(settings)
  assert.equal(fs.readFileSync(framesFilePath(settings), 'utf8'), before, '读一次不许改登记')
  assert.doesNotMatch(framesSrc, /submit\(|sendMessage|\.send\(|ackFeedback/, '反查表不碰消息与反馈')
})

test('后台接口：打开原图（自身没带遮罩）也要补出主遮罩完整路径', async () => {
  const settings = tmpSettings()
  seedFrames(settings, {
    'proj/原图_遮罩_多边形.png': {
      kind: 'mask', relPath: 'proj/原图_遮罩_多边形.png',
      sourceRelPath: 'proj/原图.png', sourceName: '原图.png', savedAt: 12345,
    },
  })
  const root = path.join(path.dirname(settings), '产出')
  fs.mkdirSync(path.join(root, 'proj'), { recursive: true })
  let handler = null
  const ctx = {
    effect: (fn) => fn(),
    connection: { fetch: { register: (def) => { handler = def.fetch; return () => {} } } },
  }
  registerOpsRoute(ctx, { roots: [root], settingsFile: settings })
  assert.equal(typeof handler, 'function')
  const res = await handler(new Request('http://local' + ROUTE, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      op: 'setContext',
      item: {
        relPath: 'proj/原图.png',
        absPath: path.join(root, 'proj', '原图.png'),
        name: '原图.png',
        category: 'input',
        // 故意不带 maskOf —— 真实场景里原图就是没有
      },
    }),
  }))
  assert.equal(res.status, 200)
  assert.equal((await res.json()).ok, true)
  const got = await readContext(settings)
  assert.equal(got.maskPath, 'proj/原图_遮罩_多边形.png')
  assert.equal(got.maskAbsPath, path.join(root, 'proj', '原图_遮罩_多边形.png'))
})

test('两处后台 + 一处前端都走同一口径，不许只修一半', () => {
  assert.match(httpSrc, /buildLinkedMaskIndex\(resolved\.settingsFile\)/, 'setContext 要反查')
  assert.match(toolsSrc, /buildLinkedMaskIndex\(opts\.settingsFile\)/, 'gallery_find 要反查')
  assert.match(toolsSrc, /linkedIndex\.get\(relPath\)/, '列表每行都要补')
  // 必须从这段注释往后找结尾：前面还有别的 effect 也以 [viewer] 结尾。
  const startAt = client.indexOf('阶段 3 / C1：把「人此刻正在看哪张图」告诉后台')
  const effect = client.slice(startAt, client.indexOf('}, [viewer])', startAt))
  assert.match(effect, /dragMaskByOverlay\.get/, '前端同步要用现成的预览图反查表')
  assert.match(effect, /dragMaskBySource\.get/, '前端同步要用现成的原图反查表')
  assert.match(effect, /maskOf: current\.maskOf \?\? \(linkedMask/, '补出来的遮罩要写进同步内容')
  assert.doesNotMatch(effect, /submit\(|\.send\(|writeDraftToComposer/, '同步状态绝不发消息')
})
