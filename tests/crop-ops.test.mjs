/**
 * v0.16.0 四个新 op 的契约回归（静态断言，跑得快，能挡住回退）。
 *
 * 为什么用静态断言：op 处理器嵌在 apply() 里、依赖 DSH 注入的 ctx，
 * 单测没法直接实例化；但「路由在不在、边界有没有守住、有没有偷偷发网络请求」
 * 这类事情完全可以对源码断言，且比跑一遍更快、更不容易漏。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { HTTP_SRC } from './_http-src.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const httpJs = HTTP_SRC
const clientJs = fs.readFileSync(path.join(ROOT, 'client.js'), 'utf8')

test('Host 注册了四个新 op', () => {
  for (const op of ['pasteImage', 'pasteFile', 'cropImage', 'cropMedia']) {
    assert.ok(httpJs.includes(`op === '${op}'`), `缺少 op：${op}`)
  }
})

test('cropMedia 走抽出来的 trim 模块（可测的那份）', () => {
  assert.ok(httpJs.includes("trim.js'"), 'http.js 未引用 trim.js')
  assert.ok(httpJs.includes('cropMediaFile({'), 'cropMedia 未调用 cropMediaFile')
  const trim = fs.readFileSync(path.join(ROOT, 'host/trim.js'), 'utf8')
  assert.ok(trim.includes('probeDuration'), 'trim.js 缺少 ffprobe 校验')
  assert.ok(trim.includes("'-c', 'copy'"), 'trim.js 缺少流拷贝首遍')
  assert.ok(trim.includes('reencodeArgs'), 'trim.js 缺少重编码兜底')
})

test('派生文件命名共用 derive.js', () => {
  assert.ok(httpJs.includes("derive.js'"), 'http.js 未引用 derive.js')
  assert.ok(httpJs.includes("makeDerivedName('裁剪-'"), '裁剪产物缺少命名前缀')
  assert.ok(httpJs.includes('pngBufferFrom('), '图片落盘缺少 PNG 校验')
})

test('粘贴边界：文件大小上限与目录归属', () => {
  assert.ok(httpJs.includes('2 * 1024 * 1024 * 1024'), '粘贴文件缺少 2 GB 上限')
  assert.ok(httpJs.includes('resolveSessionDir('), '粘贴缺少当前对话目录解析')
  assert.ok(httpJs.includes('listCache.clear()'), '写入后未清列表缓存')
})

test('红线：新增 op 不发起任何外部网络请求', () => {
  // 只允许本地 fs / child_process；出现 fetch/axios/http.request 就是越界
  const opsStart = httpJs.indexOf("op === 'pasteImage'")
  const opsEndRaw = httpJs.indexOf("unknown-op", opsStart)
  const opsEnd = opsEndRaw > opsStart ? opsEndRaw : httpJs.length
  assert.ok(opsStart > 0 && opsEnd > opsStart, '定位新 op 区段失败')
  const region = httpJs.slice(opsStart, opsEnd)
  for (const bad of ['fetch(', 'axios', 'http.request', 'https.request']) {
    assert.equal(region.includes(bad), false, `新 op 区段出现外部请求：${bad}`)
  }
})

test('客户端侧三个入口都在', () => {
  assert.ok(clientJs.includes("callHost('pasteImage'"), '缺少粘贴图片调用')
  assert.ok(clientJs.includes("callHost('pasteFile'"), '缺少粘贴文件调用')
  assert.ok(clientJs.includes("callHost('cropImage'"), '缺少裁剪图片调用')
  assert.ok(clientJs.includes("callHost('cropMedia'"), '缺少裁剪媒体调用')
  assert.ok(clientJs.includes('webUtils.getPathForFile'), '缺少 Electron 44 取路径')
  assert.ok(clientJs.includes("document.addEventListener('paste'"), '缺少 document 级粘贴监听')
})

test('粘贴不抢对话输入框的按键', () => {
  // hover 门控 + 焦点门控两者必须同时存在
  assert.ok(clientJs.includes('hoveringRef'), '缺少 hover 门控')
  assert.ok(clientJs.includes("tag === 'input' || tag === 'textarea'"), '缺少焦点门控')
})
