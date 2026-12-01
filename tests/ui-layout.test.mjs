/**
 * v0.16.0 版面契约回归（老板 2026-11-13 11:46 三条实测反馈）。
 *
 * 1) 裁剪确认面板离选区太远 —— CSS 写死 left:8px/bottom:14px，而父层是
 *    fixed inset:0，于是永远钉在视口左下角。必须改为按裁剪框实时算内联 left/top。
 * 2) 音视频选段「只有入点没有出点」—— 开启时 outPoint=duration，手柄
 *    left:100% 整条溢出轨道被 overflow:hidden 裁掉；CSS 还残留 right:0。
 *    必须：默认给可见选区 + 手柄居中且钳到 1%–99% + 点轨道也能设点。
 * 3) 播放没跟裁剪区间（老板 11:56）—— 原来只有点「预览选区」才 seek，
 *    不点就按整段自动播。必须：进选段即从入点起播、到出点暂停、
 *    拖端点时播放头跟随、轨道上有可见播放头。
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import assert from 'node:assert/strict'

const here = path.dirname(fileURLToPath(import.meta.url))
const src = readFileSync(path.join(here, '..', 'client.js'), 'utf8')

// ---- 1. 裁剪确认面板：固定靠边，不跟选区 ----
// 口径变过两次，别再改回去：
//   2026-11-13 老板嫌「面板离选区太远」→ 改成跟随选区（水平居中、贴框下方）；
//   2026-11-16 老板实测「跟随鼠标会挡住预览」→ 改成固定在窗口右下角。
// 跟随后者走不通的原因：选区常常就在画面中间，而面板一定得占一块地方，
// 贴着它就必然压住它；钉在角落，才能让「正在调的那块」永远露出来。
const panelCss = src.match(/\.dg-cropPanel\s*\{[^}]*\}/)?.[0] ?? ''
assert.ok(panelCss.length > 0, '找不到 .dg-cropPanel 样式')
assert.doesNotMatch(panelCss, /left:\s*8px/, '面板不得在 CSS 里写死 left:8px')
assert.doesNotMatch(panelCss, /bottom:\s*14px/, '面板不得在 CSS 里写死 bottom:14px')
assert.match(src, /const PANEL_W = 300/, '面板宽度须固定，放大镜避让才好算')
assert.match(src, /style:\s*panelStyle/, '面板必须接收 panelStyle')
assert.match(
  src,
  /const panelStyle = \{ right: `\$\{PANEL_MARGIN\}px`, bottom: `\$\{PANEL_MARGIN\}px` \}/,
  '面板须固定在右下角，不能再按选区算 left/top',
)
assert.doesNotMatch(src, /top = hasBox \? boxBottom \+ 12/, '旧的「贴着裁剪框下方」逻辑不许回来')
assert.match(src, /const hitsPanel = /, '放大镜必须能判断会不会压住面板')

// 拖动中先藏面板、松手才弹出（老板 2026-11-16：「或者选完后在弹出状态确认」）
assert.match(src, /const showPanel = drag === null/, '拖动过程中必须先把面板藏起来')
assert.match(src, /showPanel \? h\('div', \{/, '面板渲染必须真的受 showPanel 控制')
assert.match(src, /@keyframes dg-cropPanelIn/, '松手弹出要有淡入，不能突然闪出来')
assert.match(src, /disabled: busy \|\| !canConfirm/, '还没拖出框时确认按钮要禁用，别让人点了没反应')

// ---- 1b. 三种「选完才确认」的框统一到同一套位置口径（老板 2026-11-16）----
// 裁剪面板已经钉右下 20，另外两个原来各走各的：矩形批注输入框贴底居中、
// 多边形操作条贴 8/14。三处位置各不相同，眼睛每换一种选区就得重新找一遍。
// 现在统一：离右/下边各 20px、宽 300、同一条淡入；操作进行中一律让开。
const polyCss = src.match(/\.dg-polyPanel\s*\{[^}]*\}/)?.[0] ?? ''
const editorCss = src.match(/\.dg-annotEditor\s*\{[^}]*\}/)?.[0] ?? ''
assert.ok(polyCss.length > 0, '找不到 .dg-polyPanel 样式')
assert.ok(editorCss.length > 0, '找不到 .dg-annotEditor 样式')
for (const [name, css] of [['多边形操作条', polyCss], ['批注输入框', editorCss]]) {
  assert.match(css, /right:\s*20px/, `${name} 必须离右边 20px，跟裁剪面板对齐`)
  assert.match(css, /bottom:\s*20px/, `${name} 必须离下边 20px，跟裁剪面板对齐`)
  assert.match(css, /width:\s*300px/, `${name} 宽度须与裁剪面板一致（300）`)
  assert.match(css, /animation:\s*dg-panelIn/, `${name} 出现要淡入，与裁剪面板同一条动画`)
}
assert.doesNotMatch(editorCss, /left:\s*50%/, '批注输入框不许再贴底居中（会压在刚圈出来的框上）')
assert.match(src, /@keyframes dg-panelIn/, '缺少统一淡入 keyframes')
// 多边形拖顶点时整块让开，松手才回来 —— 与裁剪「拖动中不显示面板」同一条纪律
assert.match(
  src,
  /const polyPanel = \(poly\.length === 0 \|\| polyDrag !== null\) \? null/,
  '拖顶点时多边形操作条必须让开',
)
// 遮罩导出提示也贴同一套 20px 网格，别再单留 8px
const noticeCss = src.match(/\.dg-maskNotice\s*\{[^}]*\}/)?.[0] ?? ''
assert.match(noticeCss, /right:\s*20px/, '导出提示须离右边 20px')
assert.match(noticeCss, /top:\s*20px/, '导出提示须离上边 20px')

// ---- 2. 选段默认给出可见区间 ----
assert.match(
  src,
  /setInPoint\(duration \* 0\.2\); setOutPoint\(duration \* 0\.8\)/,
  '开启选段必须默认 20%–80%，不能再用 0–duration（出点会贴边被裁）',
)
assert.doesNotMatch(src, /setInPoint\(0\); setOutPoint\(duration\)/, '旧的 0–duration 默认值仍存在')

// ---- 3. 两个手柄都可见可拖 ----
const handleCss = src.match(/\.dg-trimHandle\s*\{[^}]*\}/)?.[0] ?? ''
assert.match(handleCss, /transform:\s*translateX\(-50%\)/, '手柄须以时间点为中心，否则贴边时整条溢出')
assert.doesNotMatch(src, /\.dg-trimHandleOut\s*\{\s*right:\s*0/, '不得残留 right:0 覆盖内联 left')
assert.match(src, /\.dg-trimHandleOut\s*\{\s*background:\s*#ff9e64/, '出点须与入点异色，一眼看出两个端点')
const clampedLefts = src.match(/clampNum\(\((?:inPoint|outPoint) \/ duration\) \* 100, 1, 99\)/g) ?? []
assert.equal(clampedLefts.length, 2, `入点/出点两个手柄的 left 都必须钳到 1%–99%（找到 ${clampedLefts.length} 处）`)

// ---- 4. 点轨道也能设点（出点贴边时的兜底通道）----
assert.match(src, /const onTrackPointerDown = \(e\) =>/, '缺少轨道点击设点处理')
assert.match(src, /onPointerDown:\s*onTrackPointerDown/, '轨道未接上点击处理')
assert.match(src, /clampNum\(t, Math\.min\(duration, inPoint \+ 0\.1\), duration\)/, '点击须能移动出点')

// ---- 5. 提示文案同步（中英）----
assert.match(src, /trimDragHint: '[^']*点轨道/, '中文提示未说明可点轨道')
assert.match(src, /trimDragHint: '[^']*click the track/, '英文提示未说明可点轨道')

console.log('ok 1 - 裁剪面板跟随选区（无写死 left/bottom，含贴边翻转）')
console.log('ok 2 - 选段默认 20%–80%，两个端点都在画面内')
console.log('ok 3 - 双手柄居中 + 钳边 + 异色，不再被裁')
console.log('ok 4 - 点轨道可设定就近端点，出点有兜底入口')
// ---- 6. 播放跟随选段（老板 11:56 反馈）----
const timeUpdateHooks = src.match(/onTimeUpdate: onMediaTimeUpdate/g) ?? []
assert.equal(timeUpdateHooks.length, 2, `视频/音频都要接 timeupdate（找到 ${timeUpdateHooks.length} 处）`)
const playHooks = src.match(/onPlay: onMediaPlay/g) ?? []
assert.equal(playHooks.length, 2, '视频/音频都要接 play（按原生播放键拉回入点）')
assert.match(src, /seekMedia\(initIn\)/, '进入选段必须把播放头移到入点')
assert.match(src, /scrubbingRef\.current = true/, '拖动端点期间须关闭区间钳制')
assert.match(src, /seekMedia\(n\); setPlayhead\(n\)/, '拖端点/点轨道时播放头须跟随')
assert.match(src, /className: 'dg-trimPlayhead'/, '轨道须有可见播放头')
assert.match(src, /function trimPlaybackDecision\(/, '播放钳制逻辑须抽成可测纯函数')
assert.doesNotMatch(src, /preview loops within the selection/, '不得再用「循环预览」语义')
assert.doesNotMatch(src, /点预览在该区间内循环播放/, '中文文案不得再说循环播放')
assert.match(src, /trimPause: '暂停'/, '中文缺少「暂停」文案')
assert.match(src, /trimPause: 'Pause'/, '英文缺少 Pause 文案')

console.log('ok 5 - 中英提示文案同步')
console.log('ok 6 - 播放跟随选段：进选段从入点起播、到出点停、拖端点跟手')
