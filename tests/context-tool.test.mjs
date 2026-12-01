/**
 * 阶段 3 / C1+C2 回归：
 *   · 「人正在看哪张图」单独落盘、只读、损坏/缺失都不炸
 *   · 后台新接口真的写进去，且能把完整路径与主遮罩补全
 *   · 给助手用的工具能读到、能报出绝对路径、说明书合规
 *   · 前端：查看器字段、同步接线、双击附图、绝不自动发送
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { writeContext, readContext, contextFilePath, sanitizeContext } from '../host/context.js'
import { buildContextToolDefinition, registerTools, CONTEXT_TOOL_NAME, renderContext } from '../host/tools.js'
import { registerOpsRoute } from '../host/http.js'
import { ROUTE } from '../host/constants.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const client = fs.readFileSync(path.join(ROOT, 'client.js'), 'utf8')
const httpSrc = fs.readFileSync(path.join(ROOT, 'host', 'http.js'), 'utf8')
const toolsSrc = fs.readFileSync(path.join(ROOT, 'host', 'tools.js'), 'utf8')

const SCHEMA_KEYS = new Set([
  'type', 'oneOf', 'properties', 'required', 'additionalProperties',
  'items', 'enum', 'const', 'description', 'title', 'default', 'examples',
])

function walkSchema(node, cb) {
  if (node === null || typeof node !== 'object' || Array.isArray(node)) return
  cb(node)
  if (node.properties && typeof node.properties === 'object') {
    for (const key of Object.keys(node.properties)) walkSchema(node.properties[key], cb)
  }
  if (node.items) walkSchema(node.items, cb)
  if (Array.isArray(node.oneOf)) for (const s of node.oneOf) walkSchema(s, cb)
}

function tmpSettings() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-gallery-context-'))
  return path.join(dir, 'dsh-gallery.json')
}

test('C1 状态文件单独一份，不碰三份业务数据', () => {
  const settings = tmpSettings()
  assert.match(contextFilePath(settings), /dsh-gallery-context\.json$/)
  assert.notEqual(contextFilePath(settings), settings)
  const src = fs.readFileSync(path.join(ROOT, 'host', 'context.js'), 'utf8')
  assert.doesNotMatch(src, /marks\.json|labels\.json|feedback\.json|frames\.json/)
})

test('C1 读写往返：只留白名单字段，嵌套大对象被拦掉', async () => {
  const settings = tmpSettings()
  await writeContext(settings, {
    relPath: 'proj/门头定稿.png',
    absPath: 'G:\\DSH产出\\proj\\门头定稿.png',
    name: '门头定稿.png',
    category: 'final',
    categoryManual: true,
    maskOf: { relPath: 'proj/门头定稿_mask.png', huge: { anything: 1 } },
    sessionTitle: '校园西餐厅',
    junk: '不该被存下来',
  })
  const got = await readContext(settings)
  assert.equal(got.relPath, 'proj/门头定稿.png')
  assert.equal(got.maskPath, 'proj/门头定稿_mask.png')
  assert.equal(got.sessionTitle, '校园西餐厅')
  assert.equal(Object.hasOwn(got, 'junk'), false)
  assert.equal(Object.hasOwn(got, 'maskOf'), false)
  assert.ok(got.updatedAt > 0)
  // 歪路径要被归一，不能原样报给模型
  const weird = sanitizeContext({ relPath: 'x/a.png', absPath: 'G://DSH产出//x//a.png' })
  assert.equal(weird.absPath, path.normalize('G:\\DSH产出\\x\\a.png'))
  assert.equal(weird.maskAbsPath, '')
  // 文件里只有一个 item（兼容字段）+ 第二档的 recent / panel，不掺别的键
  const parsed = JSON.parse(fs.readFileSync(contextFilePath(settings), 'utf8'))
  assert.deepEqual(Object.keys(parsed).sort(), ['item', 'panel', 'recent', 'schema', 'updatedAt'])
})

test('C1 缺失 / 损坏 / 空记录都不炸，返回 null', async () => {
  const settings = tmpSettings()
  assert.equal(await readContext(settings), null)
  fs.writeFileSync(contextFilePath(settings), '{坏掉的 json', 'utf8')
  assert.equal(await readContext(settings), null)
  fs.writeFileSync(contextFilePath(settings), JSON.stringify({ item: null }), 'utf8')
  assert.equal(await readContext(settings), null)
  await writeContext(settings, null)
  assert.equal(await readContext(settings), null)
})

test('C1 后台接口：写盘、补绝对路径、补主遮罩绝对路径', async () => {
  const settings = tmpSettings()
  let handler = null
  const ctx = {
    effect: (fn) => fn(),
    connection: { fetch: { register: (def) => { handler = def.fetch; return () => {} } } },
  }
  registerOpsRoute(ctx, { roots: ['G:\\DSH产出'], settingsFile: settings })
  assert.equal(typeof handler, 'function')
  const call = (body) => handler(new Request("http://local" + ROUTE, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }))
  const res = await call({
    op: 'setContext',
    item: {
      relPath: 'proj/a.png',
      absPath: 'G:\\DSH产出\\proj\\a.png',
      name: 'a.png',
      category: 'final',
      maskOf: { relPath: 'proj/a_mask.png' },
      sessionTitle: '门头效果图',
    },
  })
  assert.equal(res.status, 200)
  assert.equal((await res.json()).ok, true)
  const got = await readContext(settings)
  assert.equal(got.absPath, 'G:\\DSH产出\\proj\\a.png')
  assert.equal(got.sessionTitle, '门头效果图')
  // 跨根时按「最长匹配」找遮罩所属根，不赌 roots[0]
  assert.ok(got.maskAbsPath.length > 0)
  const bad = await call({ op: 'setContext', item: {} })
  assert.equal(bad.status, 400)
})

test('C1 工具：说明书合规、只读、零自动发送', () => {
  const def = buildContextToolDefinition({})
  assert.equal(def.name, CONTEXT_TOOL_NAME)
  assert.equal(def.name, 'gallery_context')
  assert.equal(def.parameters.type, 'object')
  assert.equal(Object.keys(def.parameters.properties).length, 0, '不占模型上下文的参数')
  assert.equal(typeof def.output.render, 'function')
  for (const schema of [def.parameters, def.output.schema]) {
    walkSchema(schema, (node) => {
      for (const key of Object.keys(node)) assert.ok(SCHEMA_KEYS.has(key), `不支持的 schema 关键字 ${key}`)
      if (Array.isArray(node.required)) {
        for (const key of node.required) assert.ok(Object.hasOwn(node.properties ?? {}, key))
      }
    })
  }
  assert.doesNotMatch(toolsSrc, /from ['"]@deepseek-ai\//, '保持零依赖')
  assert.doesNotMatch(toolsSrc, /submit\(|sendMessage|followup\(|\.send\(/, '绝不自动发送')
})

test('C1 工具真跑：读到刚打开的图，路径直接写进模型可见文本', async () => {
  const settings = tmpSettings()
  await writeContext(settings, {
    relPath: 'proj/门头定稿.png',
    absPath: 'G:\\DSH产出\\proj\\门头定稿.png',
    name: '门头定稿.png',
    category: 'final',
    maskAbsPath: 'G:\\DSH产出\\proj\\门头定稿_mask.png',
    sessionTitle: '校园西餐厅',
  })
  const def = buildContextToolDefinition({ settingsFile: settings })
  const value = await def.execute({}, {})
  assert.equal(value.found, true)
  assert.equal(value.item.absPath, 'G:\\DSH产出\\proj\\门头定稿.png')
  const text = def.output.render({}, value)[0].text
  assert.match(text, /G:\\DSH产出\\proj\\门头定稿\.png/)
  assert.match(text, /主遮罩/)
  assert.match(text, /校园西餐厅/)
  // 没有记录时也不能抛，给一句人能看懂的话
  const empty = buildContextToolDefinition({ settingsFile: path.join(os.tmpdir(), 'no-such-dir-xyz', 'x.json') })
  const none = await empty.execute({}, {})
  assert.equal(none.found, false)
  assert.match(none.text, /还没记下/)
})

test('C1 注册：五个工具都注册，单个失败不拖垮另一个', () => {
  const names = []
  const ctx = {
    tools: { register: (def) => { names.push(def.name); return () => {} } },
    logger: { info() {}, warn() {} },
  }
  assert.equal(typeof registerTools(ctx, {}), 'function')
  assert.deepEqual(names,
    ['gallery_find', 'gallery_context', 'gallery_regions', 'gallery_reply', 'gallery_manifest'])
  let calls = 0
  const halfBroken = {
    tools: { register: (def) => { calls += 1; if (def.name === 'gallery_find') throw new Error('重名'); return () => {} } },
    logger: { info() {}, warn() {} },
  }
  assert.doesNotThrow(() => registerTools(halfBroken, {}))
  assert.equal(calls, 5, '第一个失败也要继续注册后面四个')
})

test('C1 前端接线：查看器白名单 + 变化即同步 + 关闭不清空', () => {
  assert.match(client, /absPath: it\.absPath \?\? ''/, '查看器要能拿到绝对路径')
  assert.match(client, /maskOf: it\.maskOf \? \{ relPath:/, '查看器要能拿到主遮罩关联')
  assert.match(client, /sessionTitle: it\.sessionTitle \?\? ''/)
  assert.match(client, /void callHost\('setContext', \{/,'打开 / 切图要同步')
  assert.match(client, /\}, \[viewer\]\)/, '依赖数组只能是当前行之前已声明的 viewer')
  const effect = client.slice(client.indexOf("void callHost('setContext'"), client.indexOf('}, [viewer])'))
  assert.doesNotMatch(effect, /submit\(|\.send\(|writeDraftToComposer/, '同步状态绝不发消息、绝不写草稿')
  assert.doesNotMatch(client.slice(client.indexOf('const closeViewer'), client.indexOf('const closeViewer') + 500), /setContext/,
    '关闭查看器不清空，保留最后一次')
})

test('C2 双击附图：尽力而为、失败不影响文字、绝不自动发送', () => {
  assert.match(client, /async function attachAssetImageToComposer/)
  assert.match(client, /const alreadyPresent = result\.ok && result\.detail === 'already-present'/, '文字幂等要能识别「草稿已在输入框」')
  assert.match(client, /if \(result\.ok && !alreadyPresent\) void attachAssetImageToComposer\(info\)/, '只有文字确实新插入才附图，重复双击不再加缩略图')
  assert.match(client, /ev\.__dshGallerySynthetic = true/)
  assert.match(client, /if \(event\?\.__dshGallerySynthetic === true\) return/, '自己的粘贴监听要放行合成事件')
  const body = client.slice(
    client.indexOf('async function attachAssetImageToComposer'),
    client.indexOf('const writeAssetToComposer'),
  )
  assert.doesNotMatch(body, /submit\(|\.send\(|callHost\('pasteImage'/, '附图不许发送、不许落盘新资产')
  assert.match(body, /dt\.items\.add\(file\)/)
  assert.match(client, /const doubleClickInFlight = new Map\(\)/, '连点登记本要存在且模块级')
  assert.match(client, /\.finally\(\(\) => \{/, '处理完必须摘掉连点标记')
  assert.doesNotMatch(body, /setData\('text\/plain'/, '不许再插一遍文字')
  assert.match(body, /\} catch \(error\) \{/, '整段必须被异常兜住')
})

test('C1 render 兜底：没有记录时给一句人话', () => {
  const out = renderContext({}, { found: false, item: { relPath: '', absPath: '' }, text: '还没记下' })
  assert.equal(out[0].type, 'text')
  assert.equal(out[0].text, '还没记下')
})

