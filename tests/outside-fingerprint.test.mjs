/**
 * P0 第二项回归：根外收录统一指纹（2026-12-21）。
 *
 * 旧实现把 present 交付（日志行数）和 Temp 引用（路径条数）分成两套指纹、
 * 两路 bump，虚拟根与批量目录卡完全没有信号。12-16 那次只补引用漏 present，
 * 同一病根反复发作。现在四类根外源收敛成一个纯函数产出的稳定指纹。
 *
 * 本文件锁的是纯函数行为：
 *   · 四类源都纳入、路径大小写归一、稳定排序（顺序无关）
 *   · 任一类增删都改变指纹；重复路径不重复计数
 *   · 空 scope / 失败 scope 返回空串，不误 bump
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { outsideFingerprintOf } from '../host/http.js'

const scopeOf = (over = {}) => ({ ok: true, ...over })

test('F1 四类根外源全部纳入指纹', () => {
  const base = scopeOf()
  const withPresent = scopeOf({ presentedDeliveries: [{ absPath: 'G:\\out\\a.png' }] })
  const withRef = scopeOf({ referencedDeliveries: [{ absPath: 'C:\\Temp\\b.png' }] })
  const withDir = scopeOf({ outsideDirsAbs: ['D:\\work'] })
  const withBatch = scopeOf({ batchFolders: [{ absPath: 'E:\\gallery' }] })

  assert.equal(outsideFingerprintOf(base), '', '没有任何根外源时返回空串')
  for (const s of [withPresent, withRef, withDir, withBatch]) {
    assert.notEqual(outsideFingerprintOf(s), '', '每一类根外源都要能单独产生指纹')
  }
  // 四类都在时，指纹必须包含四个路径
  const all = outsideFingerprintOf(scopeOf({
    presentedDeliveries: [{ absPath: 'G:\\out\\a.png' }],
    referencedDeliveries: [{ absPath: 'C:\\Temp\\b.png' }],
    outsideDirsAbs: ['D:\\work'],
    batchFolders: [{ absPath: 'E:\\gallery' }],
  }))
  for (const p of ['g:\\out\\a.png', 'c:\\temp\\b.png', 'd:\\work', 'e:\\gallery']) {
    assert.ok(all.includes(p), `缺少路径 ${p}`)
  }
})

test('F2 指纹稳定：与数组顺序无关、大小写归一、重复路径去重', () => {
  const a = scopeOf({
    presentedDeliveries: [{ absPath: 'G:\\Out\\A.png' }, { absPath: 'G:\\Out\\B.png' }],
    referencedDeliveries: [{ absPath: 'C:\\Temp\\C.PNG' }],
  })
  const b = scopeOf({
    presentedDeliveries: [{ absPath: 'g:\\out\\b.png' }],
    referencedDeliveries: [{ absPath: 'c:\\temp\\c.png' }, { absPath: 'G:\\OUT\\A.PNG' }],
  })
  assert.equal(outsideFingerprintOf(a), outsideFingerprintOf(b), '排序 + 小写归一后应完全一致')
})

test('F3 任一类增删都改变指纹，不局限于「条数增加」', () => {
  const before = scopeOf({
    presentedDeliveries: [{ absPath: 'G:\\out\\a.png' }],
    batchFolders: [{ absPath: 'E:\\gallery' }],
  })
  const added = scopeOf({
    presentedDeliveries: [{ absPath: 'G:\\out\\a.png' }],
    referencedDeliveries: [{ absPath: 'C:\\Temp\\new.png' }],
    batchFolders: [{ absPath: 'E:\\gallery' }],
  })
  const removed = scopeOf({ presentedDeliveries: [{ absPath: 'G:\\out\\a.png' }] })
  const f0 = outsideFingerprintOf(before)
  assert.notEqual(outsideFingerprintOf(added), f0, '新增源要改变指纹')
  assert.notEqual(outsideFingerprintOf(removed), f0, '删除源也要改变指纹（旧实现只认增加）')
})

test('F4 scope 失败或字符串条目都能安全处理', () => {
  assert.equal(outsideFingerprintOf({ ok: false, presentedDeliveries: [{ absPath: 'X' }] }), '', '失败 scope 不产生指纹')
  assert.equal(outsideFingerprintOf(null), '', 'null 安全')
  const s = outsideFingerprintOf(scopeOf({ outsideDirsAbs: ['D:\\work'] }))
  assert.ok(s.includes('d:\\work'), '字符串形式的路径条目也要收')
})
