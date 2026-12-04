/**
 * Office 文档 → PDF（复用宿主自带的 LibreOffice Kit）。
 *
 * v1.7.9：老板要 doc / docx / xls / xlsx / ppt / pptx 也能像图片一样
 * 放大、拖动、标记。宿主原生确实有 office / excel 渲染器（也认这些扩展名），
 * 但那是 canvas 渲染 + 只读，插件这边要统一交互，就在 host 侧把文档先转成 PDF，
 * 再交给已有的 PDF → 每页 PNG 管线（pypdfium2），三种格式共用同一套预览层。
 *
 * 为什么用宿主自带的 Kit 而不是自己装 LibreOffice：
 *   - Kit 就在 D:\DSH\resources\app.asar.unpacked 里，宿主已装好（含 win32-x64 引擎）；
 *   - 宿主 office 渲染器自己也是调它，行为一致、版本一致；
 *   - 不额外占磁盘、不引入第二套转换器（不重复造轮子）。
 *
 * 转换是同步阻塞的原生调用（一次约几百毫秒到数秒），所以：
 *   - 用 inflight 去重，同一个文件并发只转一次；
 *   - 结果落磁盘缓存（key 带文件指纹），第二次直接命中。
 */

import { createRequire } from 'node:module'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

/** 能转的扩展名（宿主 officeKit 支持的同一组）。 */
export const OFFICE_EXTS = new Set(['.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx'])

/** 宿主安装目录里 Kit 的位置（随 app.asar 一起分发，unpacked 目录才有真实文件）。 */
const KIT_ROOTS = [
  'D:/DSH/resources/app.asar.unpacked/dsh/node_modules',
]

let converterPromise = null
let kitMissing = false

/**
 * 定位宿主的 LibreOffice Kit 与其原生引擎。
 *
 * 引擎包名由 Kit 自己决定（win32-x64），这里把 resolveEnginePackage 指向
 * asar.unpacked 的 node_modules —— 引擎是原生 .node/.exe，必须在 unpacked 里。
 */
async function getConverter() {
  if (kitMissing) return null
  if (converterPromise !== null) return converterPromise
  converterPromise = (async () => {
    for (const root of KIT_ROOTS) {
      try {
        const requireFrom = createRequire('file:///' + root + '/@deepseek-ai/dsh-office-kit/index.js')
        const kitEntry = root + '/@deepseek-ai/libreoffice-kit'
        const pkg = requireFrom(kitEntry + '/package.json')
        if (pkg === null || pkg === undefined) continue
        const kit = requireFrom(kitEntry)
        if (typeof kit.createConverter !== 'function') continue
        const converter = await kit.createConverter({
          resolveEnginePackage: (name) => path.join(root, name, 'package.json'),
        })
        return converter
      } catch {
        // 换下一个候选根目录
      }
    }
    kitMissing = true
    return null
  })()
  return converterPromise
}

/**
 * 把 Office 文档转成 PDF 文件。
 *
 * @param {string} absPath 源文件绝对路径
 * @param {string} outPdf  输出 PDF 路径
 * @returns {Promise<string>} 成功返回 outPdf，失败返回空串
 */
export async function officeToPdf(absPath, outPdf) {
  const converter = await getConverter()
  if (converter === null) return ''
  try {
    await fsp.mkdir(path.dirname(outPdf), { recursive: true })
    // 转换器不允许覆盖已存在的输出（EEXIST）——同名文件残留会让整次转换失败。
    // 先删旧文件再转，保证「同一份源文件重新转一次」也能成功。
    await fsp.rm(outPdf, { force: true }).catch(() => {})
    const result = await converter.render(
      { inputPath: absPath, outputPath: outPdf },
      AbortSignal.timeout(120_000),
    )
    const st = await fsp.stat(outPdf)
    if (!st.isFile() || st.size <= 0) return ''
    return result === undefined ? '' : outPdf
  } catch {
    return ''
  }
}

/**
 * 在临时目录里转 Office → PDF（调用方负责清理）。
 *
 * @param {string} absPath 源文件
 * @param {string} tag     缓存/临时标识
 * @returns {Promise<string>} PDF 绝对路径；失败返回空串
 */
export async function officeToPdfTemp(absPath, tag) {
  const dir = path.join(os.tmpdir(), 'dsh-gallery-office', tag)
  await fsp.rm(dir, { recursive: true, force: true }).catch(() => {})
  const out = path.join(dir, 'converted.pdf')
  const ok = await officeToPdf(absPath, out)
  if (ok === '') {
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => {})
    return ''
  }
  return out
}
