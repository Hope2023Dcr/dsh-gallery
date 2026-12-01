/**
 * 前后对比滑块（2026-11-17）契约回归。
 *
 * 老板口径：
 *   · 手动选两张为主路，智能推荐为辅（优先「生成遮罩的原素材 ↔ 成稿」）
 *   · 两种模式都要：滑块（左右滑动）+ 平铺（并排）
 *   · 选图要方便快捷
 *
 * 这里钉的是**容易做错且错了很难发现**的几条，不是数量：
 *   ① 裁剪容器不能带 transform —— 带了分割线就跟着缩放跑，放大后切到的不是你以为的地方
 *   ② 上层图必须按 imgBox 绝对定位 + 与主图同一组 pan/zoom —— 否则两层错位
 *   ③ 候选排序里「遮罩关系」必须压过「同尺寸」—— 否则圈过遮罩的原素材找不到
 *   ④ 对比中 Esc 先退对比、左右键归分割线 —— 否则一边看差异一边把图翻走了
 *   ⑤ 对比中批注层与裁剪层必须让位 —— 都要抢指针，留着必出双响应
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import assert from 'node:assert/strict'

const here = path.dirname(fileURLToPath(import.meta.url))
const src = readFileSync(path.join(here, '..', 'client.js'), 'utf8')

// ---- 1. 裁剪容器：按屏幕坐标裁，绝不带 transform ----
const clipCss = src.match(/\.dg-cmpClip\s*\{[^}]*\}/)?.[0] ?? ''
assert.ok(clipCss.length > 0, '找不到 .dg-cmpClip 样式')
assert.doesNotMatch(
  clipCss,
  /transform/,
  '裁剪容器带 transform 会让分割线跟着缩放平移跑，放大后切到的地方跟看到的不是一处',
)
assert.match(src, /clipPath: cmpSwapped === true/, 'Clip 必须区分左右对调的两个方向')
assert.match(src, /inset\(0 \$\{100 - splitPct\}% 0 0\)/, '默认保留左侧 splitPct%，其余裁掉')
assert.match(src, /inset\(0 0 0 \$\{splitPct\}%\)/, '对调后保留右侧，保证「前」图仍在左')

// ---- 2. 上层图与主图像素级重合 ----
assert.match(src, /left: imgBox\.left \+ 'px'/, '上层图必须按 imgBox 绝对定位')
assert.match(src, /top: imgBox\.top \+ 'px'/)
assert.match(src, /width: imgBox\.width \+ 'px'/)
assert.match(src, /height: imgBox\.height \+ 'px'/)
const cmpImgCss = src.match(/\.dg-cmpImg\s*\{[^}]*\}/)?.[0] ?? ''
assert.ok(cmpImgCss.length > 0, '找不到 .dg-cmpImg 样式')
assert.match(
  cmpImgCss,
  /max-width:\s*none/,
  '必须清掉 .dg-viewerBody img 的 max-width，否则大图会被二次压缩、与主图错位',
)

// 两层共用同一组 transform（这是「放大对比同一处」的全部意义）
const cmpImgStart = src.indexOf("className: 'dg-cmpImg'")
assert.ok(cmpImgStart > 0, '找不到上层图渲染块')
const cmpImgStop = src.indexOf('// 批注层贴着', cmpImgStart)
const cmpImgBlock = src.slice(cmpImgStart, cmpImgStop > cmpImgStart ? cmpImgStop : cmpImgStart + 1200)
assert.ok(cmpImgBlock.length > 0, '找不到上层图渲染块')
assert.match(
  cmpImgBlock,
  /translate\(\$\{pan\.x\}px, \$\{pan\.y\}px\) scale\(\$\{zoom\}\)/,
  '上层图必须与主图共用同一组 pan/zoom，否则放大后两边不是同一处',
)

// ---- 3. 分割线在屏幕坐标 ----
assert.match(src, /style: \{ left: splitPct \+ '%' \}/, '分割线按容器百分比定位，不跟着图缩放')
assert.match(src, /onPointerDown: onDividerDown/)
assert.match(src, /onPointerMove: onDividerMove/)
assert.ok(
  /\.dg-cmpHandle\s*\{[^}]*pointer-events:\s*auto/.test(src),
  '分割线热区必须可接收指针；外层 dg-cmpUi 是 pointer-events:none，否则会挡住拖图',
)

// ---- 4. 候选排序：遮罩关系压过同尺寸 ----
assert.match(src, /if \(maskLinked\) score \+= 1000/, '有遮罩关系必须是最强信号')
assert.match(src, /if \(sameSize\) score \+= 500/, '同尺寸是第二信号')
assert.ok(
  src.indexOf('score += 1000') < src.indexOf('score += 500'),
  '遮罩关系的权重必须高于同尺寸，顺序也别写反',
)
assert.match(src, /const sameSize = w > 0 && h > 0 && cw === w && ch === h/)
assert.match(src, /out\.sort\(\(a, b\) => b\.score - a\.score\)/)
assert.match(src, /return out\.slice\(0, 12\)/, '候选最多 12 个，别一次拉一堆缩略图')

// ---- 5. 键盘：Esc 先退对比，左右键归分割线 ----
assert.match(
  src,
  /if \(cmpTarget !== null\) exitCompare\(\)\s*\n\s*else onClose\(\)/,
  '对比中按 Esc 应先退对比，不能顺手把整个大图关掉',
)
assert.match(
  src,
  /const step = event\.shiftKey \? 10 : 2/,
  '对比中左右键移分割线（Shift 大步），不能继续翻图',
)
assert.match(src, /\(key === 'x' \|\| key === 'X'\) && cmpTarget !== null/, 'X 对调左右')
assert.match(src, /\(key === 't' \|\| key === 'T'\) && cmpTarget !== null/, 'T 切滑块/平铺')

// ---- 6. 对比中批注层与裁剪层让位 ----
assert.match(
  src,
  /imgBox === null \|\| cmpTarget !== null \? null : h\(AnnotationLayer/,
  '对比中不能画批注层，两套坐标系会打架',
)
assert.match(
  src,
  /cropActive && cmpTarget === null && isImageItem\(item\)/,
  '对比中不能开裁剪层，都要独占指针',
)

// ---- 7. 入口：查看器按钮 + 批量选两张 ----
assert.match(src, /'data-gallery-compare-toggle': true/, '查看器要有对比入口')
assert.match(src, /'data-gallery-compare-picker': true/, '要有快捷选图面板')
assert.match(src, /'data-gallery-batch-compare': true/, '批量工具条要有对比入口')
assert.match(src, /selectedCount === 2/, '批量对比只在正好两张时出现，三张以上没意义')
assert.match(
  src,
  /initialCompareDoneRef\.current = true/,
  '批量进来只自动进对比一次，之后左右翻页不能重复触发',
)

// ---- 8. 换图与卸载都要释放 ----
assert.match(src, /URL\.revokeObjectURL\(cmpUrlRef\.current\)/, '换图/退出必须释放对比图 URL')
assert.match(
  src,
  /releaseCmp\(\)\s*\n\s*setCmpTarget\(null\)/,
  '换图时必须清掉对比对象，否则会拿别人的图去比',
)
assert.match(src, /React\.useEffect\(\(\) => \(\) => \{ releaseCmp\(\) \}, \[releaseCmp\]\)/)

// ---- 9. 中英文案齐全 ----
assert.match(src, /cmpEnter: '对比'/, '中文缺文案')
assert.match(src, /cmpEnter: 'Compare'/, '英文缺文案')
for (const key of ['cmpPickTitle', 'cmpModeSlider', 'cmpModeTile', 'cmpSameSize', 'cmpSizeDiff', 'cmpBatchEnter']) {
  const zh = new RegExp(`${key}: '[^']+'`).test(src)
  assert.ok(zh, `缺少文案 ${key}`)
}

// ---- 10. 平铺模式共用缩放 ----
const tileBlock = src.match(/'data-gallery-compare-tile': true[\s\S]{0,1600}/)?.[0] ?? ''
assert.ok(tileBlock.length > 0, '找不到平铺层')
assert.match(tileBlock, /translate\(\$\{pan\.x\}px, \$\{pan\.y\}px\) scale\(\$\{zoom\}\)/, '平铺两格也要共用 pan/zoom')

// ---- 11. 滚轮缩放的不动点必须落在「光标所在那张图的中心」 ----
// 平铺两格各自居中，两个中心相差整整一格宽。若仍拿预览框中心当锚点，
// 不动点会被算到隔壁半格，放大时画面往一侧窜 —— 就是「以鼠标为中心缩放失灵」。
const wheelStart = src.indexOf('const onWheel = (event) => {')
const wheelEnd = src.indexOf("node.addEventListener('wheel', onWheel", wheelStart)
assert.ok(wheelStart > 0 && wheelEnd > wheelStart, '找不到滚轮缩放段')
const wheelBlock = src.slice(wheelStart, wheelEnd)
assert.match(wheelBlock, /cmpTileRef\.current/, '平铺模式必须单独判断锚点')
assert.match(wheelBlock, /closest\('\.dg-cmpPane'\)/, '平铺模式要取光标所在那一格的中心当不动点')
assert.match(wheelBlock, /ownImg\.offsetLeft/, '非平铺模式要用图片盒中心（预览框左右内边距不对称，框中心偏 16px）')
assert.ok(
  !/const cx = event\.clientX - \(rect\.left \+ rect\.width \/ 2\)/.test(wheelBlock),
  '不许退回「拿预览框中心当锚点」的老写法',
)
assert.match(src, /cmpTileRef\.current = cmpTarget !== null && cmpMode === 'tile'/, '平铺态要同步进 ref，否则闭包里读到旧值')

// ---- 12. 对比态点画面不许关窗 ----
// 平铺两格各占一半，比细节时鼠标很容易点在画面上；一点就把整个大图关了，只能重开。
const clickStart = src.indexOf('const onClickBody = (event) => {')
const clickEnd = src.indexOf('onClose()', clickStart)
assert.ok(clickStart > 0 && clickEnd > clickStart, '找不到点击退出逻辑')
assert.match(
  src.slice(clickStart, clickEnd),
  /if \(cmpTarget !== null\) return/,
  '对比态下点画面只是看图，不许顺手关掉大图（退出用工具栏按钮或 Esc）',
)

// ---- 13. 滚轮/按钮缩放：pan 不许嵌在 setZoom 的 updater 里 ----
// 2026-11-18 二次修：老板反馈平铺模式「以鼠标为中心缩放仍失效」。实测定位到
// setPan 嵌在 setZoom((current)=>{...}) 的 updater 内，React 严格模式会把 updater
// 跑两遍，pan 被算两次（离页量测漂移约 15px），看着就像锚点没生效。
// 现在改成从 viewRef 读当前值、算好后分别 set，互不嵌套。
assert.ok(
  !/setZoom\(\(current\)\s*=>[\s\S]{0,400}?setPan\(/.test(src),
  'setZoom 的 updater 里不许调用 setPan —— 严格模式重跑会把 pan 算两次',
)
assert.match(
  src,
  /const viewRef = React\.useRef\(\{ zoom: 1, pan: \{ x: 0, y: 0 \} \}\)/,
  '要有 zoom/pan 镜像 ref，供滚轮与缩放按钮读当前值',
)
assert.match(
  src,
  /viewRef\.current\.zoom = next[\s\S]{0,120}?viewRef\.current\.pan = nextPan[\s\S]{0,80}?setZoom\(next\)[\s\S]{0,80}?setPan\(nextPan\)/,
  '滚轮要即时写 ref 再分别 set，保证连续滚动读到最新值',
)
// 平铺锚点仍须取「光标所在格」的中心，不许退回预览框中心（上次已修，防止回退）
const wheelStart2 = src.indexOf('const onWheel = (event) => {')
const wheelBody = src.slice(wheelStart2, wheelStart2 + 1600)
assert.match(wheelBody, /closest\('\.dg-cmpPane'\)/, '平铺滚轮锚点须定位到光标所在格')
assert.match(wheelBody, /paneRect\.left \+ paneRect\.width \/ 2/, '锚点须用格子中心')

// ---- 14. 平铺层必须挂在 dg-viewerBody 内（2026-11-18 三次修）----
// 现象：滑块下滚到 1.7x，切到平铺后滚轮失效、卡在这一比例。真因不是锚点/步长，
// 而是 cmpTile 曾是 dg-viewerBody 的兄弟节点（挂在外层 stage），滚轮与拖拽的监听
// 都绑在 body 上，事件冒泡 pane→tile→stage 绕开了 body，监听根本收不到。
// 修法：把 cmpTile 挪进 body 的 imgfrag 内，与滑块层并列。
// 这里断言「从 cmpTile 的定义位置往前找，先遇到 body 的开始而非 stage 关闭」，
// 确保平铺层在 body 的子树里，滚轮/拖拽事件能冒泡到监听容器。
const tileIdx = src.indexOf("className: 'dg-cmpTile'")
assert.ok(tileIdx > 0, '找不到平铺层定义')
const annIdx = src.lastIndexOf('h(AnnotationLayer,', tileIdx)
assert.ok(annIdx > 0, '找不到批注层定义')
// 批注层到平铺层之间，不能出现 imgfrag 的闭合标志（']))' 后紧跟 : state.status 分支）。
// 若出现，说明平铺层被挂到了 body 之外 —— 滚轮事件就会绕开 body 上的监听而失效。
const annToTile = src.slice(annIdx, tileIdx)
assert.ok(
  !/\]\)\)\s*\n\s*: state\.status === 'binary'/.test(annToTile),
  '平铺层须与批注层同处 body 的 imgfrag 内，滚轮/拖拽才能冒泡到 body 监听',
)
assert.match(
  annToTile,
  /key: 'cmpTile'/,
  '平铺层须紧跟批注层之后渲染',
)

console.log('前后对比滑块：全部断言通过')
