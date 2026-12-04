/**
 * 拖图带位置信息回归（纯函数真身 + 静态契约）
 *   node --test tests/drag-metadata.test.mjs
 *
 * 宿主源码实证（2026-11-12，导出件在 G:\DSH产出\2026-11-12-拖图信息调研\）：
 *   · dsh-client-ui-attachment 的 document 级 drop 只取 dataTransfer.files
 *     （或 application/x-dsh-file 令牌），**不读 text/plain / text/uri-list**；
 *   · dsh-client-ui-conversation 的 browserDraftAttachment(file) 保留原 File，
 *     encodeImage(file) 返回 { mediaType, data, name: file.name }。
 *   → 唯一可靠通道是「把位置信息写进拖出 File 的 name」。
 *
 * 红线：只写草稿附件、零自动发送；主 alpha 遮罩（RGB 原图 + alpha 二值）不动。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const client = fs.readFileSync(path.join(ROOT, 'client.js'), 'utf8')

/** 从 client.js 里抽纯函数真身，保证测的是要上线的代码。 */
function loadFn(marker, deps = {}) {
  const start = client.indexOf(marker)
  assert.ok(start >= 0, '找不到函数：' + marker)
  const end = client.indexOf('\n}', start)
  assert.ok(end > start, '函数边界异常：' + marker)
  const name = marker.match(/function (\w+)/)[1]
  const keys = Object.keys(deps)
  return new Function(...keys, `${client.slice(start, end + 2)}\nreturn ${name}`)(
    ...keys.map((k) => deps[k]))
}

const baseName = loadFn('function baseName(relPath) {', {})
const dragNameOf = loadFn('function dragNameOf(item, absPath) {', { baseName })

test('D1 dragNameOf：文件名 + 绝对路径 + 主遮罩 + 填充预览一并带出', () => {
  const item = {
    name: 'qwen-source_蓝填充预览.png',
    relPath: '2026-11-12-验证/qwen-source_蓝填充预览.png',
    maskOf: {
      relPath: '2026-11-12-验证/qwen-source_多边形.png',
      overlayRelPath: '2026-11-12-验证/qwen-source_蓝填充预览.png',
    },
  }
  const abs = 'G:\\DSH产出\\2026-11-12-验证\\qwen-source_蓝填充预览.png'
  const n = dragNameOf(item, abs)
  assert.match(n, /^产出台·qwen-source_蓝填充预览\.png/)
  assert.match(n, /路径=G:\\DSH产出\\2026-11-12-验证/)
  assert.match(n, /主遮罩=qwen-source_多边形\.png/)
  assert.match(n, /填充预览=qwen-source_蓝填充预览\.png/)
  assert.ok(n.length <= 240, '名字不能长到被 DSH 卡片截没')
  assert.ok(!n.includes('相对路径='), '有绝对路径时不必再塞相对路径')
})

test('D2 dragNameOf：缺字段 / 脏值 / 控制字符安全回落', () => {
  const a = dragNameOf({ relPath: 'dir/a.png' }, '')
  assert.match(a, /^产出台·a\.png/)
  assert.match(a, /相对路径=dir\/a\.png/)
  assert.equal(dragNameOf(null, null), '产出台·')
  const dirty = dragNameOf({ name: 'x\u0001y.png', relPath: 'd/x\u0001y.png' }, 'G:\\p\u0007q')
  assert.ok(!/[\u0000-\u001f]/.test(dirty), '控制字符必须清掉')
  assert.ok(!String(dirty).includes('undefined'), '脏值不能露出 undefined')
})

test('D3 dragNameOf：超长路径截断到 240 且关键信息仍在前面', () => {
  const long = 'G:\\' + '很长的目录名'.repeat(60)
  const n = dragNameOf({ name: 'm.png', relPath: 'd/m.png' }, long)
  assert.equal(n.length, 240)
  assert.match(n, /^产出台·m\.png ｜ 路径=G:/)
})

test('D4 syncImagePngBytes：同步从 <img> 重编码 PNG，失败返回 null', () => {
  const fakeDoc = {
    createElement: () => ({
      width: 0, height: 0,
      getContext: () => ({ drawImage() {} }),
      toDataURL: () => 'data:image/png;base64,AAAA',
    }),
  }
  const fakeAtob = (s) => Buffer.from(s, 'base64').toString('binary')
  const sync = loadFn('function syncImagePngBytes(img) {', {
    document: fakeDoc, atob: fakeAtob,
  })
  const bytes = sync({ tagName: 'IMG', naturalWidth: 2, naturalHeight: 1 })
  assert.ok(bytes instanceof Uint8Array)
  assert.equal(bytes.length, 3, 'AAAA → 3 字节')
  assert.equal(sync(null), null)
  assert.equal(sync({ tagName: 'DIV', naturalWidth: 2, naturalHeight: 1 }), null)
  assert.equal(sync({ tagName: 'IMG', naturalWidth: 0, naturalHeight: 0 }), null)
  const broken = loadFn('function syncImagePngBytes(img) {', {
    document: { createElement: () => ({ getContext: () => null }) }, atob: fakeAtob,
  })
  assert.equal(broken({ tagName: 'IMG', naturalWidth: 2, naturalHeight: 1 }), null)
})

test('D5 静态契约：捕获阶段拦截 dragstart，File 带元信息名且不写 text/plain', () => {
  assert.match(client, /document\.addEventListener\('dragstart', onDragStart, true\)/)
  assert.match(client, /document\.removeEventListener\('dragstart', onDragStart, true\)/)
  assert.ok(client.includes('target.closest(\'[data-gallery-relpath]\')'))
  assert.ok(client.includes('dragAssetIndex.get(relPath)'))
  assert.ok(client.includes('dt.clearData()'))
  // 2026-11-19 晚：拖拽方案已放弃并回滚（原因见 CHANGELOG 顶部），
  // 断言回到基线行为 —— File 用 dragNameOf 产出的名字（带路径元信息）+ image/png，
  // 且绝不写 text/plain（否则微信这类外部应用会把它显示成纯文本）。
  assert.ok(client.includes("dt.items.add(new File([bytes], name, { type: 'image/png' }))"),
    'File 用 dragNameOf 名字 + image/png')
  assert.ok(client.includes("dt.effectAllowed = 'copy'"))
  // 长元信息（路径 / 主遮罩）写剪贴板，留给 DSH 对话 Ctrl+V 定位
  assert.ok(client.includes('void copyText(name)'), '长元信息必须写剪贴板')
  const hStart = client.indexOf('const onDragStart = (event) => {')
  const hNext = client.indexOf("document.addEventListener('pointerdown'", hStart)
  const handler = client.slice(hStart, hNext > hStart ? hNext : hStart + 4000)
  // 只在拖拽 handler 内禁 text/plain；写草稿的 paste 模拟另有用途，不在此列
  assert.ok(!handler.includes("setData('text/plain'"),
    '拖拽不得写 text/plain（微信会退化成纯文本）')
  assert.ok(handler.indexOf('void copyText(name)') < handler.indexOf('syncImagePngBytes(img)'),
    '剪贴板写入必须在取字节之前，才能在失败时也自证代码执行过')
  // 列表索引同时覆盖扁平 items 与分组 groups[].files
  assert.ok(client.includes('if (Array.isArray(data.items)) data.items.forEach(put)'))
  assert.ok(client.includes('if (Array.isArray(g.files)) g.files.forEach(put)'))
})

test('D7 v0.17.0 双击/右键「写进输入框」确定性入口 + 红线', () => {
  // v0.17.0 起查看器顶部那个「⇥ 拖到对话」按钮已下线（列表卡片仍可拖），
  // 取而代之的是「双击卡片 / 右键写进输入框」直接把带路径信息写进 composer 草稿。
  assert.match(client, /ctxCopy: '写进输入框'/, '右键菜单必须是「写进输入框」')
  assert.match(client, /async function writeDraftToComposer\(text, sessionId\)/, '要有真正写草稿的函数')
  assert.match(client, /void writeDraftToComposer\(text, sessionId\)/, '双击/右键都要调用它')
  assert.match(client, /handleCardDoubleClick\(target, event\)/, '卡片双击要接到统一处理')
  assert.match(client, /dblClickHint: '双击 = 把带路径信息写进输入框（不自动发送）'/, '提示必须写明不自动发送')
  // 拖拽通道仍在：dragstart 兼容旧入口、以及从 Viewer 取预览大图的能力
  assert.ok(client.includes("card.hasAttribute('data-gallery-dragviewer')"), 'dragstart 仍兼容 Viewer 入口')
  assert.ok(client.includes("document.querySelector('.dg-viewerBody img')"), '从 Viewer 拖出时取预览大图')
  // 红线：大图本身仍不可拖、仍不吃指针，标注态中键平移 / 右键多边形不被抢
  assert.ok(client.includes('draggable: false,'))
  assert.ok(client.includes("pointerEvents: 'none'"))
})

test('D8 反查 overlayRelPath：拖预览图补主遮罩 + 工作流用法提示', () => {
  const dir = '2026-11-12-Qwen遮罩局部重绘验证'
  const preview = '对照-T2-修正386_遮罩_x63-y29-w14-h24-多边形_红填充预览.png'
  const mask = '对照-T2-修正386_遮罩_x63-y29-w14-h24-多边形.png'
  const item = {
    name: preview,
    relPath: `${dir}/${preview}`,
    maskOf: {
      relPath: `${dir}/${mask}`,
      overlayRelPath: `${dir}/${preview}`,
      linkedMask: true,
    },
  }
  const abs = `G:\\DSH产出\\${dir}\\${preview}`
  const n = dragNameOf(item, abs)
  assert.match(n, /^产出台·.*_红填充预览\.png/)
  assert.ok(n.includes(`路径=${abs}`))
  assert.ok(n.includes(`主遮罩=${mask}`))
  assert.ok(n.includes('工作流请用主遮罩，预览仅供目视'))
  assert.ok(!n.includes('填充预览='), '拖的就是预览图，不必重复塞预览名')
  assert.ok(n.length <= 240, `真实长度不能被 240 截断，实际 ${n.length}`)
})

test('D9 静态契约：预览图按 overlayRelPath / 原图按 sourceRelPath 反查', () => {
  assert.ok(client.includes('const dragMaskByOverlay = new Map()'))
  assert.ok(client.includes('dragMaskByOverlay.set(ov, m)'))
  assert.ok(client.includes('dragMaskBySource.set(src, m)'))
  assert.ok(client.includes('dragMaskByOverlay.get(relPath) ?? dragMaskBySource.get(relPath)'))
  assert.ok(client.includes('linkedMask: true'))
  assert.ok(client.includes('工作流请用主遮罩，预览仅供目视'))
})

test('D6 红线：零自动发送、不碰批注交互、主 alpha 遮罩契约不动', () => {
  assert.ok(!client.includes('.submit('), '绝不能调用 submit()')
  // 只看本次新增的 dragstart 监听函数体：不许写 composer、不许发送
  const from = client.indexOf('const onDragStart = (event) => {')
  const to = client.indexOf("}, 'dsh-gallery: drag asset metadata')", from)
  assert.ok(from >= 0 && to > from, '找不到 dragstart 监听')
  const handler = client.slice(from, to)
  assert.ok(!handler.includes('setDraft('), '拖图不写 composer 草稿')
  assert.ok(!handler.includes('submit('), '拖图不发送')
  assert.ok(!handler.includes('writeDraftToComposer'), '拖图不复用反馈草稿通道')
  assert.ok(client.includes('data[(i * 4) + 3] = alpha[i]'), '主遮罩仍只改 alpha')
  assert.ok(client.includes("data[((py * rect.width) + px) * 4 + 3] = maskAlphaAt(px, py, rect)"))
  assert.ok(!client.includes('previewCtx.putImageData'), '预览画布不回写主遮罩')
  assert.ok(client.includes('draggable: false'), 'Viewer 大图拖拽设置不能被改动')
  assert.ok(client.includes('pointerEvents: \'none\''), '批注层指针设置不能被改动')
})
