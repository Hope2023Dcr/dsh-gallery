/**
 * v0.16.0 白屏事故回归测试 —— Hook 依赖数组的 TDZ 静态检查。
 *
 * 事故经过：粘贴事件接线把 `onBodyPaste` / document paste effect 写在 7668 行，
 * 依赖数组里却引用了 7889 行才声明的 `doPasteEvent`。React 的 useCallback /
 * useEffect 会在**渲染时立即求值依赖数组**，于是抛
 *   ReferenceError: Cannot access 'doPasteEvent' before initialization
 * 整个 GalleryBody 渲染失败 → 产出台 tab 纯白。node --check 查不出来
 * （语法完全合法），单测也测不到（组件没被渲染），故补这条静态防线。
 *
 * 检查法：收集所有 `const/let` 声明行号，再收集所有 `}, [deps])` 形态的
 * hook 依赖数组行号；若某个依赖标识符**只有在使用行之后**才有声明，判为 TDZ。
 * 函数声明（function foo）会提升，不受影响，故不在收集范围内。
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import assert from 'node:assert/strict'

const here = path.dirname(fileURLToPath(import.meta.url))
const clientPath = path.join(here, '..', 'client.js')
const lines = readFileSync(clientPath, 'utf8').split(/\r?\n/)

/** @type {Map<string, number[]>} 标识符 -> 所有 const/let 声明行号 */
const defs = new Map()
lines.forEach((line, i) => {
  const n = i + 1
  let m = line.match(/^\s*(?:const|let)\s+([A-Za-z_$][\w$]*)\s*=/)
  if (!m) m = line.match(/^\s*(?:const|let)\s*\[\s*([A-Za-z_$][\w$]*)/) // useState 解构
  if (m) {
    if (!defs.has(m[1])) defs.set(m[1], [])
    defs.get(m[1]).push(n)
  }
})

const IDENT = /^[A-Za-z_$][\w$]*$/

/**
 * 组件 props 是**函数参数**，进入函数体时已绑定，不受 TDZ 影响。
 * 例如 `function Card({ item, t, onOpen, limiter, onContextMenu })` 里的 limiter，
 * 与 GalleryBody 内同名的 `const limiter = React.useRef(null)` 是两个作用域，
 * 若不排除会误报。
 * @type {Set<string>}
 */
const paramNames = new Set()
lines.forEach((line) => {
  const m = line.match(/\bfunction\s+\w+\s*\(\s*\{([^}]*)\}/)
  if (!m) return
  m[1].split(',').forEach((part) => {
    const id = part.trim().split(/[:=]/)[0].trim()
    if (IDENT.test(id)) paramNames.add(id)
  })
})

/** @type {{ line: number, dep: string, definedAt: string }[]} */
const bad = []
lines.forEach((line, i) => {
  const n = i + 1
  const m = line.match(/\},\s*\[([^\]]*)\]\)/)
  if (!m) return
  const deps = m[1].split(',').map((s) => s.trim()).filter((s) => IDENT.test(s))
  for (const dep of deps) {
    if (paramNames.has(dep)) continue
    const decl = defs.get(dep) ?? []
    if (decl.length > 0 && decl.every((x) => x > n)) {
      bad.push({ line: n, dep, definedAt: decl.join(',') })
    }
  }
})

const describe = (b) => `  line ${b.line}: 依赖 ${b.dep}，却在 ${b.definedAt} 行才声明`

// 1. 没有任何「依赖先于声明」的情况（白屏根因）
assert.equal(
  bad.length,
  0,
  `发现 ${bad.length} 处 Hook 依赖 TDZ，会导致组件渲染即抛错、面板白屏：\n${bad.map(describe).join('\n')}`,
)

// 2. 保险：确认扫描器本身真的覆盖到了依赖数组，避免正则失效导致「假通过」
let depArrayCount = 0
lines.forEach((line) => { if (/\},\s*\[([^\]]*)\]\)/.test(line)) depArrayCount += 1 })
assert.ok(depArrayCount > 100, `扫描到的依赖数组太少（${depArrayCount}），正则可能失效`)

// 3. 钉住事故现场：粘贴相关的 useCallback 必须排在 doPasteEvent 之后
const findLine = (needle) => lines.findIndex((l) => l.includes(needle)) + 1
const doPasteEventAt = findLine('const doPasteEvent = React.useCallback')
const onBodyPasteAt = findLine('const onBodyPaste = React.useCallback')
const docPasteAt = findLine("document.addEventListener('paste'")
assert.ok(doPasteEventAt > 0 && onBodyPasteAt > 0 && docPasteAt > 0, '粘贴接线缺失')
assert.ok(onBodyPasteAt > doPasteEventAt, 'onBodyPaste 必须定义在 doPasteEvent 之后')
assert.ok(docPasteAt > doPasteEventAt, 'document paste effect 必须定义在 doPasteEvent 之后')

// 4. 钉死第二次事故：给 Viewer 加 onCrop 参数时误删了 `const item = items[index]`，
//    导致 ensureOriginal 的依赖数组 `[item.relPath, item.extension]` 抛
//    `ReferenceError: item is not defined` —— 一点开大图就崩。
//    语法检查抓不到（item 在别的组件里有定义），只有真渲染能抓到。
const srcText = lines.join('\n')
assert.match(
  srcText,
  /function Viewer\([^)]*\)\s*\{\s*const item = items\[index\]/,
  'Viewer 函数体第一行必须定义 item（曾因改签名被误删，导致点图即崩）',
)

console.log(`ok 1 - 无 Hook 依赖 TDZ（扫描 ${depArrayCount} 个依赖数组）`)
console.log('ok 2 - 扫描器覆盖有效')
console.log(`ok 3 - 粘贴接线顺序正确（doPasteEvent@${doPasteEventAt} < onBodyPaste@${onBodyPasteAt} < docPaste@${docPasteAt}）`)
