// 导出清单的「事后可用」这一侧（v1.6.2）的回归测试
//
// 老板报的两件事，本质是同一个毛病：导出完只有一条会消失的提示，
//   · 姓名认不出：一堆「交付清单_时间_全部_4张」混在同一个文件夹里；
//   · 事后用不上：换对话 / 隔天想再引用这批清单，没有入口。
// 这里的用例守三处：文件名带来源、每次导出都登记、面板有常驻入口。
import test from 'node:test'
import assert from 'node:assert/strict'
import { promises as fsp } from 'node:fs'

import { manifestFileBase, sanitizeSource } from '../host/manifest.js'

const manifestOf = (n) => ({
  generatedAt: new Date(2026, 10, 25, 10, 43, 0).getTime(),
  items: Array.from({ length: n }, (_, i) => ({ relPath: `a/${i}.png` })),
})

test('manifestFileBase：带来源时文件名能看出是哪个对话导的', () => {
  const base = manifestFileBase(manifestOf(4), { categories: ['final'], source: 'DSH辅助漫剧制作流程' })
  assert.match(
    base,
    /^交付清单_DSH辅助漫剧制作流程_20261125-1043_定稿_4张$/,
    '来源没进文件名，多次导出后仍然认不出谁是谁',
  )
})

test('manifestFileBase：不传来源时退回旧格式（老脚本按前缀找文件仍然有效）', () => {
  const base = manifestFileBase(manifestOf(3), { categories: ['final'] })
  assert.match(base, /^交付清单_\d{8}-\d{4}_定稿_3张$/)
})

test('sanitizeSource：Windows 非法字符与换行必须清掉，超长截到 16 字', () => {
  // 真实会话标题就长这样：冒号 + 空格
  assert.equal(sanitizeSource('提示词:你是一位室内设计视频'), '提示词 你是一位室内设计视频')
  assert.equal(sanitizeSource('a/b\\c*d?e'), 'a b c d e')
  assert.equal(sanitizeSource('第一行\n第二行'), '第一行 第二行')
  assert.equal(sanitizeSource(''), '')
  assert.equal(sanitizeSource(null), '')
  assert.equal([...sanitizeSource('一二三四五六七八九十一二三四五六七八')].length, 16, '没截到 16 字，时间戳会被挤出可见区')
})

test('文件名整体仍然不含 Windows 非法字符', () => {
  const base = manifestFileBase(manifestOf(2), { categories: [], source: '全局资产' })
  assert.doesNotMatch(base, /[\\/:*?"<>|\r\n]/)
})

test('契约：导出时必须把来源交给内核，并把这次导出登记进索引', async () => {
  const httpSrc = await fsp.readFile(new URL('../host/http.js', import.meta.url), 'utf8')
  assert.match(
    httpSrc,
    /manifestFileBase\(manifest,\s*\{\s*categories,\s*source:\s*sourceLabel\s*\}\)/,
    'exportManifest 没把来源传进 manifestFileBase，文件名里就没有来源段',
  )
  assert.match(httpSrc, /await appendExportIndex\(\{/, '导出后没登记索引，「导出记录」会一条都没有')
  assert.match(httpSrc, /if \(op === 'exportList'\)/, '缺 exportList 这个 op，面板读不到历史清单')
  // 索引本身是 .json 且落在导出目录里：列目录时必须排除它，否则它自己会变成一条「清单」
  assert.match(httpSrc, /lower === 'index\.json'\)\s*continue/, 'exportList 没排除 index.json，索引会把自己列成一条清单')
})

test('契约：前端提示只报文件名，并且撤销提示带上「哪个视图 · 哪一类」', async () => {
  const clientSrc = await fsp.readFile(new URL('../client.js', import.meta.url), 'utf8')
  assert.match(
    clientSrc,
    /format\(t\('exportOk'\),\s*\{\s*n:\s*count,\s*name:\s*fileName\s*\}\)/,
    '导出提示还在塞整条绝对路径，窄面板下会被压成一字一行',
  )
  assert.match(clientSrc, /sourceLabel,/, 'doExportManifest 没把来源标签发给 host')
  assert.match(clientSrc, /whereSessionNamed/, '撤销提示缺少「对话「名字」」这一档，切了对话就分不清')
  assert.match(clientSrc, /kindLabelOf/, '撤销提示没有分类名（图片/文件/音视频）')
  assert.match(clientSrc, /'data-gallery-export-history': true/, '标题栏没有常驻的「导出记录」入口')
  assert.match(clientSrc, /callHost\('exportList'/, '面板没调 exportList')
})

test('契约：带按钮的提示是竖排两段，不能退回横排（防「一字一行」回归）', async () => {
  const clientSrc = await fsp.readFile(new URL('../client.js', import.meta.url), 'utf8')
  const block = clientSrc.slice(clientSrc.indexOf('.dg-pasteNoticeAction {'))
  const css = block.slice(0, block.indexOf('}'))
  assert.match(css, /flex-direction:\s*column/, '带按钮的提示又变回横排，长路径会被挤成一字一行')
  assert.doesNotMatch(
    clientSrc.slice(clientSrc.indexOf('.dg-pasteText {'), clientSrc.indexOf('.dg-pasteText {') + 80),
    /word-break:\s*break-all/,
    '提示文字用 break-all 会被压到 1 字符宽',
  )
})
