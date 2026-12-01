import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const client = readFileSync(path.join(ROOT, 'client.js'), 'utf8')

test('右键菜单与「隐藏当前对话」并列多一个「打开对话」入口', () => {
  assert.match(client, /'data-gallery-ctx': 'open-session'/, '缺少打开对话菜单项')
  assert.match(client, /t\('groupOpenSession'\)/, '菜单项没复用「打开对话」文案')
  const idxMenu = client.indexOf("function GroupMenu(")
  assert.ok(idxMenu > 0)
  const block = client.slice(idxMenu, idxMenu + 3200)
  const openIdx = block.indexOf("'data-gallery-ctx': 'open-session'")
  const hideIdx = block.indexOf("'data-gallery-ctx': hidden ? 'show-session' : 'hide-session'")
  assert.ok(openIdx > 0 && hideIdx > 0, '两项都必须存在')
  assert.ok(openIdx < hideIdx, '打开对话应排在隐藏当前对话之前（更常用）')
  assert.match(block, /canOpen\s*\r?\n\s*\? h\('button'/, '打开入口必须受 canOpen 控制')
})

test('打开入口与展开组后的按钮走同一套调用，不另起炉灶', () => {
  const start = client.indexOf('const groupMenuLayer =')
  assert.ok(start > 0)
  const block = client.slice(start, start + 1800)
  assert.match(block, /openSessionById\(sid\)/, '没复用 openSessionById')
  assert.match(block, /reportOpenResult\(sid, r\)/, '没把实测结果记进 openResults')
  assert.match(block, /t\('groupOpenDone'\)/, '缺成功反馈')
  assert.match(block, /t\('groupOpenArchived'\)/, '缺归档反馈')
  assert.match(block, /t\('groupOpenMissed'\)/, '缺未找到反馈')
  assert.match(block, /copyText\(sid\)/, '找不到会话时应退回复制 ID')
  assert.match(block, /showToast\(/, '反馈必须可见（菜单关掉后没地方挂 note）')
  assert.match(block, /const sid = groupMenu\.sessionId/, '必须先取出 id 再异步（onClose 会清空菜单）')
})

test('当前对话不给打开入口；隐藏入口照旧', () => {
  assert.match(client, /isCurrent: group\.isCurrent === true/, '右键状态没记 isCurrent')
  assert.match(client, /canOpen: groupMenu\.isCurrent !== true/, '当前对话不该出现「打开对话」')
  assert.match(client, /hidden: groupMenu\.hidden === true/, '隐藏/放回状态没传')
  assert.match(client, /toggleSessionHidden\(groupMenu\.sessionId/, '隐藏入口逻辑不能被改掉')
})

test('中英文案齐全，且不引入新依赖数组', () => {
  assert.match(client, /groupOpenSession: '打开对话'/, '中文「打开对话」文案缺失')
  assert.match(client, /groupOpenSession: 'Open chat'/, '英文 Open chat 文案缺失')
  assert.match(client, /ctxHideSession: '隐藏当前对话'/, '隐藏当前对话文案仍在')
  const menuStart = client.indexOf('function GroupMenu(')
  const menuBlock = client.slice(menuStart, menuStart + 3200)
  assert.doesNotMatch(menuBlock, /React\.useEffect\(\[\s*\w+,\s*\w+\s*\]/, '菜单不应新增多依赖副作用')
})
