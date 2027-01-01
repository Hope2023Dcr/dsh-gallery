/**
 * HTTP 子模块 · 资产检索与后置过滤（2027-01-01 拆分自 http.js，行为零变化）。
 *
 * 纯函数为主：关键词拆词、两字兜底、相关性打分与排序、按条件过滤资产。
 */
import { readMarks } from '../marks.js'

/**
 * 2026-11-16 第一档：把用户/模型给的关键词拆成多个词。
 * 支持空格、逗号、顿号、分号、竖线、斜杠分隔；没有分隔符时整串当一个词。
 * 返回小写、去重、最多 8 段，避免一段超长输入把打分拖慢。
 */
/**
* v0.16.4：按条件过滤资产（后置过滤，不重扫）。
*
* 为什么后置：扫描本身有缓存、且要按 roots 遍历；筛选只影响「返回哪些」，
* 放在扫描后最省。分组的 counts 会按过滤后的集合重算，保证台面显示与筛选结果一致。
*
* 筛选维度（AND 组合）：
*   label / category —— 生效分类（手动标签优先，与台面显示一致）
*   action          —— 判定动作（来自 marks）
*   ext             —— 扩展名
*   q               —— 关键词（文件名 / 路径 / 对话标题 / 遮罩关联名）
*/
/**
* 2026-11-16 第一档：把用户/模型给的关键词拆成多个词。
* 支持空格、逗号、顿号、分号、竖线、斜杠分隔；没有分隔符时整串当一个词。
* 返回小写、去重、最多 8 段，避免一段超长输入把打分拖慢。
*/
export function splitQuery(q) {
  const rawq = String(q ?? '').toLowerCase().trim()
  if (rawq === '') return []
  const seen = new Set()
  const out = []
  for (const piece of rawq.split(/[\s,，、;；|/\\]+/)) {
    const term = piece.trim()
    if (term === '' || seen.has(term)) continue
    seen.add(term)
    out.push(term)
    if (out.length >= 8) break
  }
  return out
}

/**
 * 中文连着写没有分隔符时（如「门头定稿」），整串在文件名里通常不存在。
 * 这时退化成「两字一组」：门头 / 头定 / 定稿，任一组命中就算候选。
 * 只在整词一个都没命中时才启用，绝不会把整库都放进来。
 */
export function bigramFallback(term) {
  const s = String(term ?? '').trim()
  if (s.length < 3) return []
  const seen = new Set()
  const out = []
  for (let i = 0; i + 2 <= s.length; i += 1) {
    const gram = s.slice(i, i + 2)
    if (seen.has(gram)) continue
    seen.add(gram)
    out.push(gram)
    if (out.length >= 6) break
  }
  return out
}

/** 一条资产能被搜到的全部文本（一次拼好，多词复用）。 */
export function haystackOf(f) {
  return [
    f?.relPath, f?.name, f?.extension, f?.sessionTitle,
    f?.maskOf?.sourceName, f?.maskOf?.sourceRelPath,
  ].filter((x) => typeof x === 'string' && x !== '').join(' ').toLowerCase()
}

/**
 * 2026-11-16 第一档：关键词拆成多个词后再算分。
 * 旧做法把整串当一个词去找（`hay.includes(整串)`）：「门头 定稿」这种带空格的
 * 输入必然落空。现在每个词单独算，命中词越多分越高，全中的排最前。
 * 打分口径不变：文件名 3 / 路径 2 / 对话标题 2 / 遮罩来源名 2；每多命中一个词再加 4。
 */
/**
* 阶段 2：关键词命中打分（纯函数，导出给工具与测试复用）。
* 文件名 3 分 / 路径 2 分 / 对话标题 2 分 / 遮罩关联名 2 分，
* 再加 0~1 分的新鲜度；同分按时间倒序，再同分保持原顺序。
*/
/**
* 2026-11-16 第一档：关键词拆成多个词后再算分。
* 旧做法把整串当一个词去找（`hay.includes(整串)`）：「门头 定稿」这种带空格的
* 输入必然落空。现在每个词单独算，命中词越多分越高，全中的排最前。
* 打分口径不变：文件名 3 / 路径 2 / 对话标题 2 / 遮罩来源名 2；每多命中一个词再加 4。
*/
export function relevanceScore(f, q, maskNameOf) {
  const terms = Array.isArray(q) ? q : splitQuery(q)
  if (terms.length === 0) return 0
  const name = String(f?.name ?? '').toLowerCase()
  const rel = String(f?.relPath ?? '').toLowerCase()
  const title = String(f?.sessionTitle ?? '').toLowerCase()
  const mask = String((maskNameOf ? maskNameOf(f) : f?.maskOf?.sourceName) ?? '').toLowerCase()
  let score = 0
  let hit = 0
  for (const term of terms) {
    let local = 0
    if (name.includes(term)) local += 3
    if (rel.includes(term)) local += 2
    if (title.includes(term)) local += 2
    if (mask !== '' && mask.includes(term)) local += 2
    if (local > 0) {
      hit += 1
      score += local
    }
  }
  score += Math.max(0, hit - 1) * 4
  return score
}

/** 有关键词时按相关性排；没关键词时保持调用方给的顺序。接受字符串或已拆好的词数组。 */
/** 有关键词时按相关性排；没关键词时保持调用方给的顺序。 */
/** 有关键词时按相关性排；没关键词时保持调用方给的顺序。接受字符串或已拆好的词数组。 */
export function sortByRelevance(list, q, maskNameOf) {
  const terms = Array.isArray(q) ? q : splitQuery(q)
  const arr = Array.isArray(list) ? list.slice() : []
  if (terms.length === 0 || arr.length === 0) return arr
  let min = Infinity
  let max = -Infinity
  for (const f of arr) {
    const t = Number(f?.mtime) || 0
    if (t < min) min = t
    if (t > max) max = t
  }
  const span = max - min || 1
  const scored = arr.map((f, i) => ({
    f, i,
    s: relevanceScore(f, terms, maskNameOf) + ((Number(f?.mtime) || 0) - min) / span,
  }))
  scored.sort((a, b) => (b.s - a.s)
    || ((Number(b.f?.mtime) || 0) - (Number(a.f?.mtime) || 0))
    || (a.i - b.i))
  return scored.map((x) => x.f)
}

// v0.16.4: 导出以便真跑测试（纯函数，不改行为）
export async function applyAssetFilter(value, opts) {
  const {
    filterLabel, filterCategory, filterAction, filterExt,
    filterQuery, filterLimit, settingsFile,
  } = opts

  let marks = {}
  try {
    marks = (await readMarks(settingsFile)).marks ?? {}
  } catch { marks = {} }

  // 2026-11-16 第一档：先按整词匹配；整库一个都没命中、且是中文连着写时，
  // 才退化成「两字一组」再试一次。这样「门头定稿」能命中「门头_效果图_定稿.png」，
  // 但不会因为模糊而把一堆无关资产塞进结果。
  const terms = splitQuery(filterQuery)
  let activeTerms = terms
  let queryFuzzy = false
  if (terms.length === 1 && terms[0].length >= 3) {
    const probe = []
    if (Array.isArray(value?.groups)) {
      for (const g of value.groups) if (Array.isArray(g?.files)) probe.push(...g.files)
    }
    if (Array.isArray(value?.items)) probe.push(...value.items)
    if (Array.isArray(value?.files)) probe.push(...value.files)
    if (probe.length > 0 && !probe.some((f) => haystackOf(f).includes(terms[0]))) {
      const grams = bigramFallback(terms[0])
      if (grams.length > 0) {
        activeTerms = grams
        queryFuzzy = true
      }
    }
  }

  const labelSet = filterLabel !== '' ? new Set([filterLabel]) : null
  const categorySet = filterCategory !== '' ? new Set([filterCategory]) : null

  const keep = (f) => {
    const category = String(f?.category ?? '')
    if (labelSet !== null && !labelSet.has(category)) return false
    if (categorySet !== null && !categorySet.has(category)) return false

    const ext = String(f?.extension ?? '')
    if (filterExt !== '' && !ext.toLowerCase().endsWith(filterExt)) return false

    if (activeTerms.length > 0) {
      // 第一档：拆成多个词后「任一命中」即留下；多词全中靠打分往前排，
      // 不再要求文件名里原样出现整串关键词（那样多词必然落空）。
      const hay = haystackOf(f)
      let hit = false
      for (const term of activeTerms) {
        if (hay.includes(term)) { hit = true; break }
      }
      if (!hit) return false
    }

    const mark = marks[f?.relPath]
    if (filterAction !== '' && String(mark?.action ?? '') !== filterAction) return false

    return true
  }

  const decorate = (f) => {
    const mark = marks[f?.relPath]
    return {
      ...f,
      markAction: String(mark?.action ?? ''),
    }
  }

  const orderByQuery = (arr) => sortByRelevance(arr, activeTerms)

  const out = { ...value }
  out.filtered = true
  // 把实际用的词带回去：查图工具按同一套词排序，模糊兜底时两边口径才一致
  out.queryTerms = activeTerms
  out.queryFuzzy = queryFuzzy

  if (Array.isArray(value?.groups)) {
    const groups = []
    for (const g of value.groups) {
      const files = orderByQuery((Array.isArray(g.files) ? g.files : []).filter(keep).map(decorate))
      if (files.length === 0) continue
      groups.push({
        ...g,
        files,
        counts: {
          final: files.filter((f) => f.category === 'final').length,
          input: files.filter((f) => f.category === 'input').length,
          intermediate: files.filter((f) => f.category === 'intermediate').length,
          unknown: files.filter((f) => f.category === 'unknown' || f.category === undefined).length,
        },
      })
    }
    out.groups = groups
    out.total = groups.reduce((n, g) => n + g.files.length, 0)
  }

  if (Array.isArray(value?.items)) {
    out.items = orderByQuery(value.items.filter(keep).map(decorate)).slice(0, filterLimit)
  }

  if (Array.isArray(value?.files)) {
    out.files = orderByQuery(value.files.filter(keep).map(decorate)).slice(0, filterLimit)
    out.total = out.files.length
  }

  return out
}
