import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const client = readFileSync(path.join(ROOT, 'client.js'), 'utf8')

test('组头共用标记默认折叠：只有小圆点，不常驻数字', () => {
  assert.match(client, /className: 'dg-sharedDot'/, '缺少默认小圆点')

  const start = client.indexOf("className: 'dg-groupShared',")
  assert.ok(start > 0, '组头共用标记不见了')
  const spanBlock = client.slice(start, start + 500).split(']),')[0]
  assert.doesNotMatch(spanBlock, /format\(t\('groupShared'\)/, '组头仍常驻「共用 N」数字')
  assert.match(spanBlock, /'data-gallery-group-shared': String\(sharedCount\)/, '自动化标记必须保留')
  assert.match(spanBlock, /'aria-label': sharedTipOf/, '去掉 title 后要有 aria-label 兜底')
  assert.doesNotMatch(spanBlock, /title:/, '不应再挂原生 title（会和详情行成双份提示）')
})

test('详情行默认隐藏，悬停组头或键盘聚焦才展开', () => {
  assert.match(client, /\.dg-sharedDetail \{\s*\r?\n\s*display: none;/, '详情行默认没藏起来')
  assert.match(client, /\.dg-groupHead:hover \+ \.dg-sharedDetail/, '缺少悬停展开规则')
  assert.match(client, /\.dg-groupHead:focus-visible \+ \.dg-sharedDetail/, '键盘聚焦看不到详情')
  assert.match(client, /\.dg-sharedDetail:hover \{ display: block; \}/, '鼠标移到详情行上会闪掉')
  assert.match(client, /className: 'dg-sharedDetail'/, '缺少详情行节点')
  assert.match(client, /className: 'dg-sharedDetailTitle'/, '缺少详情标题')
  assert.match(client, /className: 'dg-sharedDetailBody'/, '缺少详情正文')
  assert.match(client, /'data-gallery-shared-detail': String\(sharedCount\)/, '详情行缺自动化标记')
  assert.match(client, /format\(t\('groupShared'\), \{ n: sharedCount \}\)/, '展开后要显示完整数字')
  assert.match(client, /sharedTipOf\(t, sharedCount, sharedPeers\)/, '展开后要显示归属与删隐边界')
})

test('详情行紧跟组头，且不用会被 clip-path 裁掉的浮层', () => {
  const idxHead = client.indexOf('className: `dg-groupHead')
  const idxDetail = client.indexOf("className: 'dg-sharedDetail'")
  assert.ok(idxHead > 0 && idxDetail > idxHead, '详情行必须在组头之后（相邻兄弟选择器才成立）')
  assert.match(client, /clip-path: inset\(0 round 8px\)/, '组仍有 clip-path（本方案的前提）')
  assert.doesNotMatch(client, /dg-sharedPop/, '不应残留向下浮出的绝对定位气泡')
})

test('文案单位明确，中英两份齐全；卡片级共用角标不受影响', () => {
  assert.match(client, /groupShared: '共用 \{n\} 张'/, '中文没写明单位「张」')
  assert.match(client, /groupShared: 'Shared \{n\} files'/, '英文没写明单位 files')
  assert.match(client, /groupSharedTip: '/, '共用说明文案仍在')
  assert.match(client, /\.dg-sharedWith \{/, '卡片级共用角标样式不能被误删')
  assert.match(client, /className: 'dg-sharedWith'/, '卡片级共用角标仍在渲染')
})

test('点小圆点不误折叠整组', () => {
  assert.match(client, /onClick: \(e\) => e\.stopPropagation\(\)/, '小圆点点击会冒泡到组头折叠')
})
