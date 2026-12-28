/**
 * 批量删除 / 批量复制的回归（2026-11-25）。
 *
 * 老板实测两处：
 *   ① 批量选中后点「删除文件」只删了一张；
 *   ② 批量复制后粘贴只落最后一张。
 * 两个都是「批量被悄悄降级成单条」，用静态契约断言挡住回退。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const httpJs = fs.readFileSync(path.join(ROOT, 'host/http.js'), 'utf8')
const clientJs = fs.readFileSync(path.join(ROOT, 'client.js'), 'utf8')

test('Host delete 接受 paths 数组，单条只是长度 1 的特例', () => {
  assert.ok(httpJs.includes('Array.isArray(body?.paths)'), 'delete 未支持 paths 数组')
  assert.ok(httpJs.includes('typeof body?.path === \'string\' ? [body.path] : []'), '旧 path 单条通道丢了')
  assert.ok(httpJs.includes('deletedRels'), '缺少逐条删除的相对路径收集')
  assert.ok(httpJs.includes('notFound'), '缺少「文件已不存在」的单独回报')
})

test('Host 批量删除后同步清理 marks / 标签 / 截帧登记', () => {
  // v1.6.0：删除改走回收区，清理登记也改成「按键归一后匹配」，
  // 免得同一文件两种大小写写法留下一堆孤儿记录。
  assert.ok(httpJs.includes('if (touched.has(k.toLowerCase())) delete next[k]'), '删除后未清 marks')
  assert.ok(httpJs.includes('await deleteLabels(opts.settingsFile, hitKeys)'), '删除后未清手动标签')
  assert.ok(httpJs.includes('await deleteFrames(opts.settingsFile, hitKeys)'), '删除后未清截帧登记')
  assert.ok(httpJs.includes('hidden.delete(rel)'), '删除后未清隐藏列表')
})

test('Host 删除先搬进回收区（可 Ctrl+Z），不再直接 rm', () => {
  assert.ok(httpJs.includes('const trashed = await moveToTrash(opts.settingsFile, targets, snapshot)'), '删除没走回收区')
  assert.ok(httpJs.includes('undoToken: trashed.token'), '删除没把撤销凭证回给前端')
  assert.ok(httpJs.includes("if (op === 'undoDelete')"), '缺少撤销删除的入口')
  // 删除前必须拍登记快照，否则撤销回来只剩空壳文件
  assert.ok(httpJs.includes('snapshot.marks = pickByRel'), '删除前没拍 marks 快照')
  assert.ok(httpJs.includes('snapshot.labels = pickByRel'), '删除前没拍标签快照')
  assert.ok(httpJs.includes('snapshot.frames = pickByRel'), '删除前没拍截帧快照')
})

test('Host 批量删除：单个失败不影响其余，最后如实回报', () => {
  assert.ok(httpJs.includes('for (const p of reqPaths)'), '不是逐条处理')
  assert.ok(httpJs.includes('failed.push({ path: relKey'), '失败项没有记录')
  assert.ok(httpJs.includes('ok: failed.length === 0 && notFound.length === 0'), '部分失败时仍报成功')
})

test('前端 doDelete 一次把全部选中交给 Host', () => {
  assert.ok(clientJs.includes("callHost('delete', { paths: rels, confirm: true })"), 'doDelete 仍只传单条')
  assert.ok(clientJs.includes('const items = Array.isArray(target.items) ? target.items : []'), 'deleteTarget 未按清单取')
  assert.ok(clientJs.includes("showPasteNotice(failed > 0 ? 'fail' : 'ok', parts.join('；'), undoActions)"), '部分失败没有提示')
  assert.ok(clientJs.includes("format(t('ctxDeletePartial')"), '部分失败仍要点出失败条数')
})

test('批量条有「删除所选」，右键选中多张时删整批', () => {
  assert.ok(clientJs.includes("'data-gallery-batch-delete': true"), '批量条缺少删除入口')
  assert.ok(clientJs.includes('const rels = selected.size > 1 && selected.has(curRel) ? [...selected] : [curRel]'),
    '右键删除未按选中集判断')
  assert.ok(clientJs.includes("format(t('ctxDeleteSelected'), { n: selected.size })"), '右键菜单未提示将删几个')
})

test('批量删除确认弹窗列出文件名', () => {
  assert.ok(clientJs.includes('dg-confirmList'), '确认弹窗缺少清单容器')
  assert.ok(clientJs.includes("format(t('ctxDeleteManyTitle'), { n: deleteItems.length })"), '多条时未换标题')
  assert.ok(clientJs.includes('files.slice(0, 40)'), '清单缺少长度上限')
})

test('粘贴：文件列表优先于单张位图（批量复制只粘最后一张的根因）', () => {
  const body = clientJs.slice(
    clientJs.indexOf('const doPaste = React.useCallback'),
    clientJs.indexOf('const doPaste = React.useCallback') + 1400,
  )
  const filesAt = body.indexOf('pasteFromClipboard()')
  const imagesAt = body.indexOf('readClipboardImages()')
  assert.ok(filesAt >= 0 && imagesAt >= 0, 'doPaste 结构变了，检查测试锚点')
  assert.ok(filesAt < imagesAt, 'doPaste 仍先走图片通道，多文件会被吞成一张')
})

test('Ctrl+V：解析到一张图时先问系统文件列表', () => {
  assert.ok(
    clientJs.includes('if (parsed.files.length === 0 && parsed.images.length === 1)'),
    'Ctrl+V 缺少「单图先查文件列表」的兜底',
  )
})

test('批量隐藏：Host 支持 paths 数组、前端一次交全部', () => {
  assert.ok(httpJs.includes('rawHideList'), 'hide 未支持批量入参')
  assert.ok(httpJs.includes('for (const normalized of hideRels)'), 'hide 未逐条写入')
  assert.ok(httpJs.includes('invalid'), 'hide 未回报非法路径')
  assert.ok(clientJs.includes("callHost('hide', { paths: rels })"), 'doHide 仍只传单条')
  assert.ok(clientJs.includes("'data-gallery-batch-hide': true"), '批量条缺少隐藏入口')
  assert.ok(clientJs.includes('selected.size > 1 && selected.has(curRel) ? [...selected] : [ctxMenu.item]'),
    '右键隐藏未按选中集判断')
})

test('系统剪贴板本身能写多文件（复制侧无问题）', () => {
  // 写多文件->读回多文件已有 clipboard-system.test.mjs 真机覆盖，
  // 这里只守一条：写入函数必须保留全部路径，不能只取最后一条。
  const clip = fs.readFileSync(path.join(ROOT, 'host/clipboard.js'), 'utf8')
  assert.ok(clip.includes('new Set((Array.isArray(paths) ? paths : [])'), '写入未做整表去重')
  assert.ok(!clip.includes('cleaned[cleaned.length - 1]'), '写入疑似只取最后一条')
})
