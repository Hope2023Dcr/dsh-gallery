/**
 * 常量与默认配置。
 *
 * S1 拆分自 index.js（行为零变化）。
 */

import os from 'node:os'
import path from 'node:path'

// 协议常量来自 src/shared/protocol.js（构建时生成 host/protocol.js）。
// 这是 Host 与 Client 的唯一真源，本文件不再重复定义。
export { ROUTE, MEDIA_ROUTE, IMAGE_EXTS, VIDEO_EXTS, AUDIO_EXTS } from './protocol.js'


/** 音视频直链（GET）：给 <video>/<audio> 用，支持 Range。 */


/** 媒体直链的分块阈值：小于它整块返回，大于它走 Range 分块（避免大视频读满内存）。 */

export const STREAM_THRESHOLD = 8 * 1024 * 1024

/** DSH 主目录：优先环境变量，回退 ~/.dsh。 */

export const DSH_HOME = process.env.DSH_HOME ?? path.join(os.homedir(), '.dsh')

/** 会话日志根目录（DSH 主目录下的 sessions）。 */

export const DEFAULT_SESSIONS_DIR = path.join(DSH_HOME, 'sessions')

/**
 * 运行时配置文件的默认位置。
 * 用户可在面板内直接改产出根目录，改动写这里；
 * 它的优先级高于 cordis.patch.yml，低于用户显式传入的 root。
 */

export const DEFAULT_SETTINGS_FILE = path.join(DSH_HOME, 'dsh-gallery.json')

/**
 * 会话日志里，哪些工具调用的参数算「本对话的产出」。
 *
 * 分三类：
 * 1. **直接写文件**：write / edit / present 等 —— 路径一定是产出。
 * 2. **脚本产出**：Python/命令行脚本跑出来的图，不在 write 调用里，
 *    但 Agent 一定会用 read_image 打开它看效果 —— 所以「看过的图」也算产出。
 *    这是「过程中即时可见」的关键：不然脚本生成的中间图和成品图都看不见。
 * 3. **不看文件**：read / grep / glob 等纯读取，不算产出（避免把别人的文件算进来）。
 */

export const OUTPUT_TOOLS = new Set([
  'write',
  'edit',
  'present',
  'dsh_im_return_file',
  'ops_write_file',
  'ops_edit_file',
])

/**
 * 「Agent 看过的图片」也算本对话产出。
 * 只对图片生效（read_image 的参数就是图片路径），风险低：
 * Agent 不会无缘无故打开一张与任务无关的图。
 */

export const VIEW_TOOLS = new Set(['read_image'])

/** 只从 VIEW_TOOLS 里接受的图片扩展名。 */

// 2026-12-07：SVG 归「文件」类（老板拍板）——宿主右侧栏能直接打开，
// 图片画廊不再收它；点击文件卡直连宿主原生预览，保留矢量缩略图。
export const VIEW_IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.bmp', '.gif', '.avif', '.tif', '.tiff'])

/**
 * 2026-12-03 老板拍板：资产台给人看，不给电脑看的文件留位。
 * 与 client.js 的 DG_MACHINE_FILE_RE 同一口径的宿主侧清单：
 * 交付 / 引用 / 全局分组里的机器文件在扫描层就被挡掉。
 *
 * 2026-12-07 v1.7.13：**移除 .obj** —— 它同时是编译器中间产物和 Wavefront
 * 三维模型。老板要的是后者（biang_1230.obj 与 .dae/.stl 摆在一起），
 * 机器文件清单把它挡在交付/引用分区之外，表现就是「资产台里没有 obj」。
 * 真正的编译中间产物一般叫 *.o，这份清单里仍然保留。
 */
export const MACHINE_FILE_EXTS = new Set([
  '.json', '.jsonl', '.ndjson', '.py', '.pyd', '.pyc', '.ipynb', '.js', '.mjs', '.cjs',
  '.ts', '.tsx', '.jsx', '.ps1', '.psm1', '.sh', '.bash', '.zsh', '.bat', '.cmd', '.vbs',
  '.sql', '.lua', '.rb', '.pl', '.php', '.lsp', '.log', '.exe', '.dll', '.so', '.dylib',
  '.bin', '.lib', '.pdb', '.class', '.jar', '.wasm', '.node', '.o', '.bak', '.tmp',
  '.dwl', '.dwl2', '.skb', '.save', '.pyw', '.chm', '.lock', '.sample',
  '.onnx', '.safetensors', '.ckpt', '.pt', '.pth', '.gguf',
  '.gitignore', '.gitattributes', '.editorconfig', '.env',
  '.yaml', '.yml', '.xml', '.toml', '.ini', '.cfg', '.conf', '.config', '.plist',
  '.properties', '.reg', '.inf', '.dat', '.nupkg', '.packlist',
])

/**
 * 命令执行类工具。它参数里的路径只作为「弱证据」：
 * 出现在命令文本里 → 该文件是被处理过的，不算「纯输入」。
 */

export const BASH_TOOLS = new Set(['ops_bash', 'pwsh', 'bash'])

/** zstd 帧起始魔数（小端 0x28B52FFD）。一个 .zstd 文件可能由多帧拼接而成。 */

export const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd])

export const DEFAULTS = {
  // 扫描时间窗口（小时）。默认一年：全局资产要能覆盖历史对话，
  // 否则「按对话分组」看不到旧成果。24 小时会把历史全滤掉。
  windowHours: 24 * 365,
  maxItems: 60,
  maxDepth: 3,
  /**
   * v1.5.0 隐私：浏览记录（dsh-gallery-context.json）保留多少小时。
   * **0 = 永不自动清理**（默认）：这是一份「你最近看了哪几张」的记录，
   * 自动删掉会让助手答不上「我刚看的那张是什么」，所以默认不碰，由用户自己决定。
   */
  contextTtlHours: 0,
  /**
   * v1.6.0 回收区：删除的文件在 `<settings 同目录>/gallery-trash/` 留多久。
   *
   * **这里是 168 小时（7 天）**，与浏览记录刻意相反：删除的文件占磁盘，
   * 不设上限会越攒越多；7 天足够覆盖「删错了想撤回」的全部真实场景。
   * 0 = 永不清理（磁盘自己管），由设置项覆盖。
   */
  trashTtlHours: 168,
  /**
   * 2026-12-09 老板拍板：技能批量抓取的图片**不该逐张算产出**（403 张会把面板塞满、
   * 真正的产出被淹没）。同一个下载目录里递归图片数 ≥ 这个值时，只显示一张
   * 「文件夹卡」+ 用资源管理器打开，图片本身一条都不收。
   * **0 = 关闭折叠**（全部按普通资产处理）。
   */
  batchFolderMin: 12,
  extensions: ['.png', '.jpg', '.jpeg', '.webp'],
  /**
   * 音视频画廊（v0.10.1）：视频 + 音频，独立一个 kind。
   * 用浏览器原生 <video>/<audio> 播放，不引入 ffmpeg 等后端转码，保持零依赖。
   * 体积大的片子先不进列表（见 maxMediaBytes），避免一次性拉几十 MB 把面板卡死。
   */
  mediaExtensions: [
    // 视频
    '.mp4', '.webm', '.mov', '.m4v', '.mkv', '.avi', '.ogv',
    // 音频
    '.mp3', '.wav', '.m4a', '.aac', '.flac', '.ogg', '.oga', '.opus', '.wma',
  ],
  /** 单个音视频文件的大小上限（字节）。超过就不列，避免加载卡顿。 */
  maxMediaBytes: 200 * 1024 * 1024,
  /**
   * 文件画廊：只放「产出文件」——文档、代码、数据、压缩包、链接。
   * 不收任何图片格式（图片归图片画廊），也不收音视频（音视频有独立画廊）。
   */
  fileExtensions: [
    // 2026-12-03 老板拍板：资产台是给人看的，不给电脑看的文件留位。
    // 去掉 .log / .json / .jsonl / 代码与脚本（py/js/ts/ps1/sh/bat/sql/ipynb 等），
    // 以及配置文件（yaml/yml/xml/toml/ini 等）——用户看不懂的都不展示。
    // 保留：文本/表格/文档/压缩包/图纸/快捷方式。
    '.md', '.markdown', '.txt',
    '.csv', '.tsv',
    '.pdf', '.docx', '.doc', '.xlsx', '.xls', '.pptx', '.ppt', '.rtf', '.odt',
    '.html', '.htm', '.mht',
    // 2026-12-07：SVG 归文件类 —— 宿主右侧栏能直接打开，点击走原生预览。
    '.svg',
    '.zip', '.7z', '.rar', '.tar', '.gz',
    '.url', '.lnk', '.webloc',
    '.dxf', '.dwg', '.skp', '.3dm',
    // 2026-12-07：STL 归文件类（老板拍板）—— 宿主原生打不开，
    // 按 CAD 的同一套处理：插件渲 SVG 剪影预览 + 右键本机软件外开。
    '.stl',
    // 2026-12-07：OBJ / DAE 与 STL 同一条链路（老板要求「也和 stl 一样收录进文件」）。
    '.obj', '.dae',
  ],
  skipDirs: [
    'library_merged',
    'node_modules',
    '.git',
    '.svn',
    '$RECYCLE.BIN',
    'System Volume Information',
    '__pycache__',
    '.venv',
    'venv',
    '.cache',
  ],
  maxDirectories: 4000,
  maxEntries: 60000,
  maxImageBytes: 64 * 1024 * 1024,
}

/** 读取运行时配置文件（<DSH_HOME>/dsh-gallery.json）；不存在或损坏返回空对象。 */
