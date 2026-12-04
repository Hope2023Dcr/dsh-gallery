/**
 * B1 · Agent 工具地基回归。
 *
 * 这套断言守住的是「产出台在 Agent 眼里到底存不存在」：
 *   · inject 必须有 'tools'，apply 必须真的调 registerTools
 *   · tool 定义零外部依赖、只读、绝不自动发送
 *   · output.schema 必须落在宿主 assertSupportedJsonSchema 的子集里
 *   · 注册失败必须被吞掉 —— 否则整个插件不激活（deep-view 踩过）
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  buildToolDefinition, registerTools, TOOL_NAME,
  rootOf, toRow, renderRows,
} from '../host/tools.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const indexSrc = fs.readFileSync(path.join(ROOT, 'index.js'), 'utf8')
const toolsSrc = fs.readFileSync(path.join(ROOT, 'host/tools.js'), 'utf8')

/** 宿主 dsh-tools 的 supported subset：type/oneOf/properties/required/additionalProperties/items/enum/const + 注解 */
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

test('B1 接线：inject 含 tools，apply 真的注册工具', () => {
  assert.match(indexSrc, /export const inject = \[[^\]]*'tools'[^\]]*\]/, 'inject 里必须声明 tools')
  assert.match(indexSrc, /import \{ registerTools \} from '\.\/host\/tools\.js'/)
  assert.match(indexSrc, /^\s*registerTools\(ctx, config\)/m, 'apply 必须调用注册')
})

test('B1 红线：零外部依赖、只读、不自动发送', () => {
  assert.doesNotMatch(toolsSrc, /from ['"]@deepseek-ai\//, '不许引入宿主包，保持零依赖')
  assert.doesNotMatch(toolsSrc, /writeFile|appendFile|mkdir\(|unlink\(/, '工具不得写文件')
  assert.doesNotMatch(toolsSrc, /submit\(|sendMessage|followup\(|\.send\(/, '工具不得替用户发送')
  assert.match(toolsSrc, /try \{[\s\S]*ctx\.tools\.register[\s\S]*\} catch/, '注册必须包 try/catch')
})

test('B1 定义形状：name / parameters / output.schema / render 都合规', () => {
  const def = buildToolDefinition({})
  assert.equal(def.name, TOOL_NAME)
  assert.equal(def.name, 'gallery_find')
  assert.ok(typeof def.description === 'string' && def.description.length > 20)
  assert.equal(typeof def.execute, 'function')

  // register 只校验 output 是对象 + render 是函数 + schema 受支持
  assert.equal(typeof def.output, 'object')
  assert.equal(typeof def.output.render, 'function')
  assert.equal(def.parameters.type, 'object')
  // 参数控制在 5 个以内，省模型上下文
  assert.ok(Object.keys(def.parameters.properties).length <= 5)

  for (const schema of [def.parameters, def.output.schema]) {
    walkSchema(schema, (node) => {
      for (const key of Object.keys(node)) {
        assert.ok(SCHEMA_KEYS.has(key), `schema 关键字 ${key} 不在宿主支持子集里`)
      }
      if (Array.isArray(node.required)) {
        for (const key of node.required) {
          assert.ok(Object.hasOwn(node.properties ?? {}, key), `required 里的 ${key} 没在 properties 声明`)
        }
      }
      if (Object.hasOwn(node, 'additionalProperties')) {
        assert.equal(typeof node.additionalProperties, 'boolean')
      }
    })
  }
  assert.ok(def.output.schema.properties.items.items.properties.absPath, '返回结构必须带绝对路径')
  assert.ok(def.output.schema.properties.items.items.properties.maskAbsPath, '返回结构必须带主遮罩绝对路径')
})

test('B1 render 直接把绝对路径与遮罩写进模型可见文本', () => {
  const value = {
    total: 1,
    items: [{
      relPath: 'proj/门头定稿.png', absPath: 'G:\\DSH产出\\proj\\门头定稿.png',
      category: 'final', sessionTitle: '校园西餐厅',
      maskAbsPath: 'G:\\DSH产出\\proj\\门头定稿_mask.png',
    }],
  }
  const out = renderRows({}, value)
  assert.equal(out.length, 1)
  assert.equal(out[0].type, 'text')
  assert.match(out[0].text, /G:\\DSH产出\\proj\\门头定稿\.png/)
  assert.match(out[0].text, /主遮罩：G:\\DSH产出\\proj\\门头定稿_mask\.png/)
  // 失败与空结果都不能崩
  assert.match(renderRows({}, { error: 'boom' })[0].text, /boom/)
  assert.match(renderRows({}, { total: 0, items: [] })[0].text, /没有符合条件/)
})

test('B1 跨产出根：遮罩绝对路径按所属根拼，不赌 roots[0]', () => {
  const roots = ['G:/DSH产出', 'G:/DSH任务文件']
  assert.equal(rootOf(roots, 'G:\\DSH任务文件\\proj\\a.png'), path.resolve('G:/DSH任务文件'))
  assert.equal(rootOf(roots, 'C:\\Windows\\notepad.exe'), '')

  const maskIndex = new Map([
    ['proj/a.png', { relPath: 'proj/a_mask.png' }],
  ])
  // groups 分支缺 maskOf → 靠扁平索引回查补齐
  const row = toRow(
    { relPath: 'proj/a.png', absPath: 'G:\\DSH任务文件\\proj\\a.png', name: 'a.png', category: 'final', mtime: 1 },
    roots, maskIndex,
  )
  assert.equal(row.maskAbsPath, path.resolve('G:/DSH任务文件', 'proj/a_mask.png'))
  assert.equal(row.categoryManual, false)
})

test('B1 注册失败必须被吞掉，不能让插件不激活', () => {
  const captured = []
  const okCtx = {
    tools: { register: (def) => { captured.push(def); return () => {} } },
    logger: { info() {}, warn() {} },
  }
  assert.equal(typeof registerTools(okCtx, {}), 'function')
  assert.deepEqual(captured.map((d) => d.name),
    ['gallery_find', 'gallery_context', 'gallery_regions', 'gallery_reply', 'gallery_manifest'])

  // 同名重复注册会抛；必须只记日志不抛
  const dupCtx = {
    tools: { register: () => { throw new Error('duplicate tool name') } },
    logger: { info() {}, warn() {} },
  }
  assert.doesNotThrow(() => registerTools(dupCtx, {}))
  // ctx.tools 压根没挂上（inject 未生效）也不能炸
  assert.doesNotThrow(() => registerTools({}, {}))
  assert.equal(typeof registerTools({}, {}), 'function')
})

test('B1 execute 查询异常时不抛，返回可读兜底', { timeout: 30000 }, async () => {
  const config = {
    roots: ['G:/dsh-gallery-test-root-does-not-exist'],
    settingsFile: path.join(os.tmpdir(), 'dsh-gallery-no-such-settings.json'),
  }
  const def = buildToolDefinition(config)
  const r = await def.execute({ query: 'x', limit: 3 }, {}, config)
  assert.equal(typeof r.total, 'number')
  assert.ok(Array.isArray(r.items))
  assert.equal(typeof r.error, 'string')
  // 兜底结果也必须能渲染，不能让模型这一轮废掉
  assert.equal(renderRows({}, r).length, 1)
})

test('B1 apply 冒烟：加了 tools 注入后插件入口仍能跑完五条注册', async () => {
  const idx = await import('../index.js')
  const captured = []
  const ctx = {
    effect: (fn) => fn(),
    webServer: { register: () => () => {} },
    connection: { fetch: { register: () => () => {} } },
    tools: { register: (def) => { captured.push(def); return () => {} } },
    logger: { info() {}, warn() {}, error() {} },
  }
  assert.doesNotThrow(() => idx.apply(ctx, {}), 'apply 不能因为注册 tool 而崩')
  assert.equal(idx.inject.includes('tools'), true)
  assert.deepEqual(captured.map((d) => d.name),
    ['gallery_find', 'gallery_context', 'gallery_regions', 'gallery_reply', 'gallery_manifest'],
    'apply 必须把五个工具都注册上去（含 v1.3.0 的 gallery_reply、v1.5.0 的 gallery_manifest）')
  for (const def of captured) {
    assert.equal(typeof def?.output?.render, 'function')
    assert.equal(typeof def?.execute, 'function')
  }
})
