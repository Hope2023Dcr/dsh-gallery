> **编号纪律（2026-12-31 起）**
> 本文件只对**真正发布到 npm / GitHub 的版本**使用 `1.7.x` 公开版本号；本地迭代一律用日期号 `2026.MM.DD`，不再把 `1.7.7`–`1.7.29` 当版本号写进正文。
> 历史本地条目已统一改成日期号，原内部号记在对应条目的小字里，便于对照旧备份与 git tag（历史 tag / 备份目录名沿用原号，未改）。
> 目的：让 dsh.so 的 L5 记录、npm 的 tag、以及日后的自己，看到同一个版本号能对上同一段代码。
>
> **公开版本对照（npm `latest` 主线，仅这些号对应真实发布包）**
>
> | 公开版本 | 打包日期 | npm shasum |
> |---|---|---|
> | `1.7.6` | 2026-12-28 | `fa2b9944bfa8c6a672a17dd26ccb960e739ea96d` |
> | `1.7.5` | 2026-12-26 | `51a3208620ddf81d010e60829a493c576c562018` |
> | `1.7.4` | 2026-12-21 | `c5dd47fe11ddeb6fdb7f0a92b51ce5fb44fdaa1c` |
> | `1.7.3` | 2026-12-21 | `22d634827a7ba97831aea180323d4500fe86dd96` |
> | `1.7.2` | 2026-12-07 | `f78d2bb420d5228b95f44f31fcda8cdb305486db` |
> | `1.7.1` / `1.7.0` 及更早 | 2026-12-04 / 12-03 | 见历史发版资料 |
>
> 本文件保留 `1.7.0` 及更早条目以便对照；下方日期号条目均为本地开发记录，不单独发版。

## 2027.01.01 · 大文件拆分：host/scan.js 与 host/http.js 按职责拆子模块（本地）
> **【本地 · 未发布】** 纯搬家重构，行为零变化；对外导出名与接口保持不变。

- **scan.js 拆分**（原 154,777 B / 3,082 行 → 入口 87,059 B / 1,597 行）：`scan/walk.js`（目录遍历与扩展名分派）、`scan/classify.js`（分类与标签判定）、`scan/index-cache.js`（会话索引与磁盘缓存）；`host/scan.js` 只留入口与再导出，原 28 个导出名全保留。
- **http.js 拆分**（原 166,451 B / 3,511 行 → 入口 2,801 B / 61 行）：按 op 域拆成 `http/shared.js`（缓存/去重/共享工具）、`http/search.js`、`http/derived.js`、`http/media-route.js`、`http/ops-list.js`、`http/ops-export.js`、`http/ops-settings.js`、`http/ops-labels.js`、`http/ops-delete.js`、`http/ops-media.js`；入口按序调用 6 个 `handle*Ops`，未认领仍回 `unknown-op`，原导出名全部再导出。
- **自检与测试**：`host/refresh-selfcheck.js` 改为合并读取 `http.js` + `host/http/*.js`（口径与拆分前一致）；新增 `tests/_scan-src.mjs` / `tests/_http-src.mjs` 合并源码读取器，相关文本断言测试改用它。
- **打包**：`package.json` 的 `files` 补 `host/scan/*.js`、`host/http/*.js`（原 `host/*.js` 不含子目录）；`npm pack --dry-run` 确认 13 个子模块全部进包（共 64 文件）。
- **测试**：全量 743 项 / 735 过 / 0 败 / 8 跳；`client-render-smoke` 通过。
- **CI 上线**：`.github/workflows/ci.yml`（windows-latest + Node 22，push main / PR / 手动触发，跑全量测试 + smoke）。2027-01-01 20:06 UTC+8 首次运行 `53136118862` 全绿；另配本地 `.git/hooks/pre-push` 双保险。

## v1.7.6 · 引用资料融合主列表按对话时刻排序 + 全局口径统一 + 自更新通道（更新/稍后/跳过此版本）+ 撤旧版本按钮（2026-12-28，公开版）
> **【公开版 · 已发布】** npm tag `1.7.6`（2026-12-28，shasum `fa2b9944bfa8c6a672a17dd26ccb960e739ea96d`），GitHub Release `v1.7.6` 与 dsh.so L5 均对应本条代码。

在已发布的 `1.7.5` 之上，把 12-28 的全部改动合并发布：

1. **引用资料融合进主列表，按对话时刻倒序**：根外引用资料（Agent 读过的图）不再单独分区，直接并入主列表与产出同轴竞争；根外项排序键改为「对话读取时刻（`dialogAt`，引用取 `read_image` 的 lastMs、交付取 presentedAt）优先、回退文件 mtime」，根内仍按 mtime。取消「本批产出」对根外的末批截断与根内提升（`promoted` 撤除）。
2. **全局资产与当前对话统一口径**：引用资料也进入「当前对话 / 历史对话」分组并带「引用」角标；主列表引用卡片右上角显示「引用」标记，与复制/改标签按钮避让。
3. **自更新通道**：前端经宿主 `pluginManager`（`listBundles` → `listVersions` → `updateBundle`）检查/安装新版本；有新版本时顶部出现提示条（「有新版本 1.7.6」+「1.7.5 → 1.7.6」），按钮为「更新 / 稍后（24 小时）/ 跳过此版本」，侧栏入口挂「更新」标签；更新中 / 成功 / 待重启 / 失败均有状态展示并自动收起成功态。仅 `update: 'registry'` 安装才提示，folder/link 安装不提示；宿主版本列表只选稳定版（排除预发布、incompatible、deprecated、发布未满 10 分钟）；插件自身不下载、不安装，只有点「更新」才调宿主装包。
4. **撤掉旧「ⓘ 版本信息」按钮与弹窗**：1.7.5 的方案 A（标题栏常驻版本按钮、版本信息弹窗、`host/version.js`、`versionCheck` op）整体删除，插件自己不再请求 npm 镜像；更新提醒统一由自更新通道承担。README 隐私说明同步改写。
5. **缓存与测试**：会话索引磁盘缓存 `DISK_CACHE_VERSION` 8 → 9（首次打开一次性重建，含 dialogAt/origin 字段）；原 18 条历史遗留断言按新实现更新，全量 **743 项 / 735 过 / 0 败 / 8 跳**；新增 `tests/dialog-time-merge.test.mjs`、`tests/update-channel.test.mjs`，删除 `tests/version-check.test.mjs`。

安装方改了 Host（`host/scan.js`、`host/groups.js`、`host/session-index.js`、`host/http.js`）并删除 `host/version.js`，**必须彻底退出 DSH（含托盘）再打开**，只按 Ctrl+R 不够。首次打开会重建会话索引缓存（本机 208 个会话日志实测约 11 秒，之后恢复秒开）。

## v1.7.5 · 按钮统一 + 交付区改标签生效 + 本批产出方案 B + 分时段 + 更新提醒（2026-12-26，公开版）
> **【公开版 · 已发布】** npm tag `1.7.5`（2026-12-26，shasum `51a3208620ddf81d010e60829a493c576c562018`）。

在已发布的 `1.7.4` 之上，把 12-26 五处改动一次性发出：

1. **卡片右上角按钮统一**：图片 / 文件 / 音视频三类与「本批产出」分区统一有 ⧉ 复制到系统剪贴板、✎ 改标签两个按钮；文件类「本批产出」卡片的紫色角标下移避让。
2. **「本批产出」手动改标签生效**：交付项（`@@delivery@@` 路径）过去只在前端打手动印记、后端重扫不认这把钥匙，角标仍显示自动判定的类别；现在交付区 / 全局当前组 / 历史组统一按该键应用手动标签。
3. **「今日产出」改名「本批产出」+ 恢复最新批次提升（方案 B）**：标题与英文 `Latest batch` 对得上 `latestDeliveryBatch`、不承诺「今天」；保留根外交付按最新批次起点截断、根内最新批次产出从主列表提升到交付区（互斥不重复），解决「最新产出排在中间不好找」的初衷。
4. **主列表按产出时间分时段**（仅当前对话扁平主列表）：今天 / 昨天 / 近 7 天 / 近 30 天 / 更早，按本地自然日、空段不显示、段内仍 mtime 倒序；7 天内默认展开、超过 7 天默认折叠，点标题可切换（各自记住）。
5. **更新提醒（方案 A，只提示不更新）**：标题栏右上角常驻版本按钮，点开看「当前版本 vs 线上最新版」；有新版提示去让 DSH 推送 / 重装，附更新说明链接与复制按钮，绝不自动下载或安装。新增 `host/version.js` 与 `versionCheck` op：只查 npmmirror latest、5 秒超时、6 小时缓存、离线静默。

安装方改了 Host（`host/scan.js`、`host/http.js`、新增 `host/version.js`），**必须彻底退出 DSH（含托盘）再打开**，只按 Ctrl+R 不够。

## 2026.12.26 · 「今日产出」改名「本批产出」+ 恢复最新批次提升（本地，方案 B）
> **【本地 · 未发布】** 原内部号 `v1.7.29`；历史备份与 git tag 名沿用原号。

- **背景**：老板回忆起初做「今日产出 / 置顶最新批次」就是为了解决「最新产出排在中间不好找」——
  根内最新 present 产出会沉进 mtime 倒序主列表。方案 A（收窄为纯根外 + 取消提升）会丢掉这个能力，
  故改采方案 B。
- **改名**：分区标题 `deliveredSection` 由「今日产出」改为「本批产出」（英文 `Latest batch`），
  提示文案、README 同步；「本批」对得上 `latestDeliveryBatch`，不承诺「今天」。
- **行为**：保留 2026.12.21（「本次产出」= 最近一次有产出的对话）根外交付按最新批次起点截断、根内最新批次产出从主列表提升到交付区
  （互斥、不重复）；批次边界仍按本地自然日（2026.12.21 批次边界改为「当天」）。
- **保留两处 bugfix**：交付区（含提升项 / 全局当前组 / 历史组）按 `@@delivery@@` 应用手动标签；
  图片 / 文件 / 音视频与交付分区统一右上角 ⧉ 复制 + ✎ 改标签按钮，文件类角标下移避让。
- **测试**：U1 改断言「本批产出」并禁旧名；DL2 恢复为「根内产出提升后手动标签生效」；全量零新增失败。

## 2026.12.21 · 「本次产出」改名「今日产出」+ 插件介绍重写（本地）
> **【本地 · 未发布】** 原内部号 `v1.7.28`；历史备份与 git tag 名沿用原号。

- **改名**：前端分区标题 `deliveredSection` 由「本次产出」改为「今日产出」，提示文案（deliveredHint / referencedHint）与英文文案同步；口径不变（仍是当天最近一批产出的对话，2026.12.21）。
- **插件介绍**：README 重写为用户向简洁版（一句话定位 → 核心功能 → 界面 → 安装 → 使用 → 常见问题 → 兼容性与许可），去掉流水账式更新记录与过时描述；新增 ImageGen 生成的 hero 配图 `docs/screenshots/00-hero.jpg`。
- **对外描述**：`package.json` description、`locale/zh.json`、`locale/en.json` 精简为一段话，移除已下线的「表态层」描述。
- **测试**：`tests/delivery-section-ui.test.mjs` U1 改为断言「今日产出」，并禁止旧名再次出现在前端字典里。

## 2026.12.21 · 「本次产出」批次边界改为「当天」（本地）
> **【本地 · 未发布】** 原内部号 `v1.7.27`；历史备份与 git tag 名沿用原号。

- **背景**：2026.12.21 用「相邻 present 间隔 ≤ 30 分钟」圈批次；老板指出同一对话基本就是同一任务，
  阈值定「当天」更合适 —— 同一天上午/下午各产一批也应是同一次对话。
- **改动**：`extractLatestDeliveryBatch` 改为按**本地自然日**聚类：最后一条 present 所在本地日
  （00:00 起）的全部 present 算同一批，跨天自然截断；新增导出 `localDayKey(ms)`。
  删除 30 分钟常量 `DELIVERY_BATCH_GAP_MS`。
- **本机实测**：12-21 当天批次 = test.png + test2.png，12-19 及更早的旧交付跨天截断。
- **测试**：`tests/latest-delivery-batch.test.mjs` 重写为按天口径（跨天截断 / 同日跨小时合并 /
  跨午夜边界 / localDayKey），7 项全过；全量 653 项，零新增失败。

## 2026.12.21 · 「本次产出」= 最近一次有产出的对话（本地）
> **【本地 · 未发布】** 原内部号 `v1.7.26`；历史备份与 git tag 名沿用原号。

- **背景**：UI 复验时发现——任务结束报路径后新图 test.png / test2.png 会自动刷新出来，
  但在「当前对话」视图里它们沉在主列表里，不像全局视图那样置顶。老板拍板重新定义：
  **「本次产出」区 = 最近一次有产出的对话**（不是一个长会话从头到尾的所有交付）。
- **根因**：delivered 区只装「产出根之外的 present 交付」，而这两个新图写在产出目录内，
  走主列表；delivered 区里塞的却是 12-16 / 12-17 的一堆旧交付，新图自然被埋。
- **修法**：
  - 新增纯函数 `extractLatestDeliveryBatch(logText)`：按日志 turn + present 时间，
    圈出「最后一批连续产出」（相邻 present 间隔 ≤ 30 分钟并成一批），
    本机实测圈出 02:45 test.png + 02:47 test2.png，截断 12-19 及更早的旧交付。
  - `resolveSessionScope` 下发 `latestDeliveryBatch`；`scanGallery` session 分支据此：
    ① 根外交付里早于批次起点的旧交付移出「本次产出」区（仍在全局历史分组可见）；
    ② 批次点名的根内产出从主列表提升为 delivered 卡片，与主列表互斥、不重复。
  - 无 present 记录的历史会话保持原行为，避免回归。
- **验证**：本机真实数据 delivered 从一堆旧图变成 test2.png / test.png 两张，主列表无重复；
  全局视图当前组 27 张、delivered 恒空，未被改坏。全量 651 项，新增 5 项全过，零新增失败。
- **测试**：新增 `tests/latest-delivery-batch.test.mjs`（批次边界/去重/阈值/旧记录截断）。

## 2026.12.21 · 根外收录统一指纹（本地）
> **【本地 · 未发布】** 原内部号 `v1.7.25`；历史备份与 git tag 名沿用原号。

- **背景**：P0 第一项自检已上线，但根外收录的变动信号还是两套各算各的 ——
  `presentedCountOf` 数日志里 present 行数、`referenceCountOf` 数引用条数，
  两个 baseline Map、两路 bump。12-16 那次只补引用漏 present 就是这么复发的；
  虚拟根工作目录（③）和批量下载目录卡（④）至今完全没有指纹信号。
- **修法**：四类根外源收敛成**一个**纯函数指纹 `outsideFingerprintOf(scope)`：
  present 交付 / Temp 引用 / 虚拟根 / 批量目录卡的路径全部纳入，小写归一 + 排序拼接，
  复用 `resolveSessionScope` 的日志 mtime/size 缓存（与扫描器同源、不额外扫描）。
  - `changes` 轮询：一路 `@@delivery@@outside` bump，任一变化（含删除/改名）都补信号，
    首轮只记基线不 bump；
  - `list` 缓存键：带同一份统一指纹，覆盖旧的 present + 引用两个键位。
- **自检联动**：`refresh-selfcheck.js` 的「缓存键指纹」从四要素改三要素（根外统一 / 目录变动 /
  派生登记），「变动补信号」改为校验四类源全部纳入统一指纹 —— 以后少收一类开机即告警。
- **验证**：新增 `tests/outside-fingerprint.test.mjs` 4 项（四类覆盖 / 顺序无关 / 增删都变 / 空 scope 安全），
  更新 `change-watch-exts` / `present-delivery-refresh` 的契约断言；全量 646 项，零新增失败。
- **备份**：改前 `git tag v1.7.24` + 文件副本 `_备份/v1.7.24-刷新自检/`，可回退。

## 2026.12.21 · 刷新链路三表自检 + 面板诊断条（本地）
> **【本地 · 未发布】** 原内部号 `v1.7.24`；历史备份与 git tag 名沿用原号。

- **背景**：91 条需求里「扫到了但不刷新」复现 6 次，每次根因都不同（无归属键撞车 / 乱码路径 /
  present 无磁盘事件 / 虚拟根无人盯 / 白名单漏四类 / Temp 引用无信号）。共同本质是**改了一处忘另一处**，
  靠记忆防不住。按 12-21 调研报告 P0 第一项，把这类脱节做成开机自检。
- **自检 4 项**（`host/refresh-selfcheck.js`，纯只读、零副作用）：
  1. 扫描器扩展名白名单 ⊆ 变动信号白名单（抓 12-16 那类 SVG/STL/OBJ/DAE 漏网）；
  2. 列表缓存键四要素齐全（present 指纹 / 引用指纹 / 目录变动 / 派生登记）；
  3. 根外产出两路补信号都在（present + Temp 引用）；
  4. 前端无归属变动兜底（`__unknown__` + canPartial 整表回退）。
- **接入**：开机跑一次写日志（异常 WARN）；新增 `op === 'selfcheck'` 供面板读取；
  前端首屏拉一次画诊断条 —— 正常一行浅字默认收起，异常变红并自动展开逐项细节。
- **验证**：反向模拟删掉白名单四类 → 自检立即报 FAIL 并列出 `.svg .stl .obj .dae`，恢复后全过。
  新增 `tests/refresh-selfcheck.test.mjs` 5/5；全量零新增失败。

## 2026.12.16 · 当前对话新看图不自动刷新：补引用资料变动信号（本地）
> **【本地 · 未发布】** 原内部号 `v1.7.23`；历史备份与 git tag 名沿用原号。

- 老板追报：「当前对话中刚才产生的 PNG 也没触发刷新」（不只是 SVG / 三维）。
- 实测根因：当前会话 7 张引用资料 PNG 全在 `AppData\Local\Temp`；
  `isScannableOutsideDir` 明确禁止 `/temp/` 当虚拟根（防止整个 Temp 被吸进资产台），
  所以 fs.watch 不盯这些目录；`presentedCountOf` 又只数 present 交付，不覆盖引用资料。
  新增这类 PNG 时没有任何变动信号，只能手动刷新（全量扫描按 read_image 精确路径收录）。
- 修法：`changes` 轮询复用 `resolveSessionScope`（自带日志 mtime/size 缓存、与扫描器同源）
  取 `referencedDeliveries` 条数做指纹，用**唯一路径数**而非调用次数，
  避免同一张图被反复查看时白白整表重扫；条数增加才 bump。
  `list` 缓存键同步加入该指纹，避免新图 4 秒内命中旧快照。
- 实测开销：`resolveSessionScope` 100 次调用 515 ms（缓存命中），每秒轮询约 5 ms。
- 防回归：W3 / W4 两条断言；全量 636 项 609 pass / 18 既有 fail / 9 skip，零新增。
- 宿主改动，需彻底退出 DSH（含托盘）重开。

## 2026.12.16 · 新生成资产自动刷新失效：补变动信号白名单（本地）
> **【本地 · 未发布】** 原内部号 `v1.7.22`；历史备份与 git tag 名沿用原号。

- 老板报：「插件台新生成资产触发刷新失效了，手动点刷新才出现」。
- 实测根因：`host/changes.js` 的 `ASSET_EXTS` 是 2026-11-16 定的；
  12-07 起扫描器 `DEFAULTS.fileExtensions` 新增的 `.svg` / `.stl` / `.obj` / `.dae`
  没同步进去。fs.watch 收到事件后被 `shouldIgnore()` 丢掉，版本号不递增，
  前端每秒轮询看不到变动，只能等手动刷新（走全量扫描，扫描器白名单里有这四类）。
- 实测写入：`a.png` / `b.jpg` / `g.dxf` 触发，`c.svg` / `d.stl` / `e.obj` / `f.dae` 全部 IGNORED。
- 修法：`ASSET_EXTS` 补齐四类；新增 `tests/change-watch-exts.test.mjs` 两条断言，
  核对「扫描器能收的扩展名必须全部在变动信号白名单里」，防止两张表再次脱节。
- 复测：七类扩展名全部 TRIGGERED。
- 宿主改动，安装方必须**彻底退出 DSH（含托盘）重开**。

## 2026.12.09 · 修全局与当前对话的素材数不一致（本地）
> **【本地 · 未发布】** 原内部号 `v1.7.21`；历史备份与 git tag 名沿用原号。

- 老板截图：同一会话「餐饮 CAD 布局 Agent 可行性调研」，全局当前对话组显示
  素材 183 / 过程稿 8，当前对话显示素材 177 / 过程稿 8，差 6 张。
- 根因：那 6 张是**引用资料**（微信图片），在 session 视图单列且不计入素材数；
  全局模式扫虚拟根时 `deliveredAbsSet` 只用了 `scopeInfo` 的交付项，
  没带当前会话的 `referencedDeliveries`，于是被当普通素材收进组里。
- 修法：全局分支解析 `current.referencedDeliveries` → `globalCurrentReferenced`，
  加进虚拟根交付排除集；补交付项时也再排一次，双保险。
- 实测：全局组 191 → 185，素材 183 → 177，与当前对话 177 / 8 完全一致。
- 不改 session 分支；全库总数 226 → 220，组数仍 8。
- 不发 npm，仅本地自用。

## 2026.12.09 · 全局里的当前对话组与当前对话视图对齐（本地）
> **【本地 · 未发布】** 原内部号 `v1.7.20`；历史备份与 git tag 名沿用原号。

- 老板要求：全局资产下的「当前对话」组，内容要和切到「当前对话」时一致。
- 实测数据本来就一致（同会话两边都是 0 张资产 + 同一张 1191 张目录卡），
  差异只在呈现：当前对话视图有「未记录本对话产出」说明，全局组里只有卡。
- 修法：`isCurrent` 组且 `allFiles.length === 0` 时，在目录卡上方补同一句
  `t('scopeUnknown')`；测试补断言固定顺序。
- 不发 npm，仅本地自用。

## 2026.12.09 · 当前对话 0 条时也显示抓图目录卡（本地）
> **【本地 · 未发布】** 原内部号 `v1.7.19`；历史备份与 git tag 名沿用原号。

- 现象：2026.12.09 后切换不崩了，全局分组里目录卡正常；但「当前对话」仍是
  「未记录本对话产出」，卡没有。
- 根因：`items / delivered / referenced` 全空时，前端走独立的空态分支提前返回，
  根本到不了平铺分支的目录卡渲染；宿主 `slimGroups` 保留 `scan.batchFolders`，数据没问题。
- 修法：把 `renderBatchFolders` 再提到整个分支链之前，空态分支也画一份卡；
  测试补断言，防再次只挂一条分支。
- 不发 npm，仅本地自用。

## 2026.12.09 · 修复从全局资产切到当前对话崩溃（本地）
> **【本地 · 未发布】** 原内部号 `v1.7.18`；历史备份与 git tag 名沿用原号。

- 根因：2026.12.09 抽出的 `renderBatchFolders` 被定义在 `if (useGroups)` **块内**；
  全局资产走分组分支、当前对话走 `else` 平铺分支，后者看不到块级 `const`，
  渲染直接 `ReferenceError`，面板崩掉。
- 修法：把渲染器提到两条分支之上（同一外层作用域共用）；删除定位用的临时异常钩子；
  测试补断言「定义必须在 `if (useGroups)` 之前且只能有一份」，防再次回归。
- 不发 npm，仅本地自用。

## 2026.12.09 · 全局分组里保住当前对话 + 目录卡（本地）
> **【本地 · 未发布】** 原内部号 `v1.7.17`；历史备份与 git tag 名沿用原号。

老板 11:41 截图：「现在连当前对话都不显示了」。2026.12.09 全局数据已对（43 条），
但界面上「搜集包子店门头效果图」组整个消失，目录卡也不在。

- **根因 1**：`buildGroups()` 只从有资产的 summary 建组，当前对话图片全被排除后
  组本身就不存在了。补一个 `fileCount: 0` 的当前对话空组，并把 `batchFolders` 挂到组上。
- **根因 2**：前端有两条渲染分支 —— 当前对话用平铺 body，全局用分组 body；
  目录卡只挂在前者。抽出 `renderBatchFolders()` 共用，全局组内也画一份。
- 实测全局：10 组（原 9），当前对话组置顶、0 张、卡 1 张（`DSH-网图`，1191 张）。
- 测试 B5/B7 增补空组与分组内渲染断言；batch-folder 10/10、全量零新增失败。

## 2026.12.09 · 全局资产同样排除批量图库（本地）
> **【本地 · 未发布】** 原内部号 `v1.7.16`；历史备份与 git tag 名沿用原号。

老板 11:33 截图反馈：「好像没改对，当前对话还改坏了」。
用真实会话 `session-468b97cb`（搜集包子店门头效果图）复现，确认两件事：

- **全局资产没改到**：2026.12.09 只在 `scope === 'session'` 时取 `batchFolders`，
  全局分支拿到空数组 → 排除集为空 → `DSH-网图` 仍以「当前对话组」1191 张逐张列出。
  本次让全局分支从同一次 `resolveSessionScope()` 结果继承 `current.batchFolders`，
  虚拟根 / BFS / 深层补录三道排除与目录卡下发在全局同样生效。
- **当前对话不是改坏**：该会话 host 实测 `total=0`、`batchFolders` 命中 1 张卡
  （`DSH-网图`，1191 张 / 199 MB）。截图 2 拍在插件重载完成前；重载后卡片正常下发。

实测（同一会话，`kind=image`）：

| 视图 | 修复前 | 修复后 |
|---|---|---|
| 全局资产 | 1234 条，当前对话组 1191 张 | 43 条，目录卡 1 张 |
| 当前对话 | 0 条 + 目录卡 1 张 | 不变 |

`tests/batch-folder.test.mjs` B5 更新为「当前对话 + 全局都要带 batchFolders」，全量测试零新增失败。

## 2026.12.09 · 批量图库卡真正替代逐张收录 + 修掉无关图库卡（本地）
> **【本地 · 未发布】** 原内部号 `v1.7.15`；历史备份与 git tag 名沿用原号。

老板截图反馈：「抓取的图片好像被归类到产出图片了，并且多了一个与抓取目录无关的文件夹」。
这不是几毫秒的性能优化 —— 昨天会话面板 1191 条全是抓图，真产出被淹没，属于体感问题，故动手。

**根因 1｜1191 张既出卡又进列表**：2026.12.09 只加了目录卡，`scanGallery` 注释写着
「跳过批量目录」却从没真正排除。`DSH-网图` 被当作对话根外「虚拟根」整个放行。
- 新增 `batchFolderSkipSet`（图库目录绝对路径集），三道一起挡：
  虚拟根入 scanRoots 前跳过、BFS 目录入队时跳过、深层交付补录通道跳过。
- 实测昨天会话：图片条目 **1191 → 0**，目录卡仍 1 张；扫描 **145ms → 9ms**。

**根因 2｜`default-workspace` 无关卡**：`import collections` 的 `collect`、
`from PIL import Image` 的 `Image`、`print('图片 19 张')` 都命中了抓图关键词，
命令里的 `cd default-workspace` 被当成抓图输出目录（里面正好 19 张测试图）。
- `collect` / `fetch` / `scrape` / `crawl` 加 `\b` 词边界；
- 新增 `BATCH_CD_DOWNLOAD_RE`：`cd` 兜底**只认明确下载动作**（download / 下载 /
  抓取 / 采集 / collect …），不再用 `images?` / `图片` 这类「处理图片也会出现」的字样。
  `--out` 明示输出目录的主链路不受影响。
- 实测昨天会话：目录卡 **2 张 → 1 张**（只剩 `DSH-网图`）。

**测试**：新增 B9（三道排除）/ B10（误判收紧）两条行为断言；`tests/batch-folder.test.mjs` 10/10 通过。

## 2026.12.09 · 批量下载图库：只展示文件夹，不逐张算产出（本地）
> **【本地 · 未发布】** 原内部号 `v1.7.14`；历史备份与 git tag 名沿用原号。

老板原话：
> 「通过技能抓取的图片，并没有实时在资产台出现，这类产出如何安排比较合理呢，
> 全部按产出图片收录回很多很卡，也导致图片资产太多不好查找真正需要的产出，它们不应该归类为产出图片，
> 能付（否）在任务批量抓取下载图片一开始，生成存放图片的文件夹时候，资产台展示这个文件夹，
> 并提供打开链接按钮，引导用本机资源管理器查看」

截图现场：`wb-design-case-collector` 一次抓 31 个案例 / 403 张 / 168 MB，
活动面板只有 2 张被日志点名的过程稿，其余 401 张压根没进面板（也**不该**进）。

**做法：一个下载目录 = 一张「文件夹卡」，图片一条都不收。**

- **目录从命令证据来**（`host/scan.js` 新增 `extractBatchOutDirs`）：
  命令必须同时满足「含下载 / 抓取 / 采集 / 图片类关键词」且「能拿到输出目录」。
  输出目录三种写法都认 —— `$out="D:\…"` 变量赋值后再 `--out $out`（老板这批就是这种）、
  `--out "D:\…"` / `-o …` 直写、没写 `--out` 时退回 `cd "D:\…"`。
- **真伪由图片数把关**（`measureBatchFolder`）：递归数图片（上限 6000 个文件、深度 5），
  低于 `batchFolderMin`（默认 **12**）不出卡 —— 这样「普通的 `--out` 报告目录」「脚本源码目录」
  不会变成图库。实测那批 403 张统计只花 7 ms。
- **卡面**：目录名 + 「31 个文件夹 · 403 张 · 160.6 MB」+ 完整路径 + 「打开文件夹」按钮。
  「文件夹数」取的是**装着图片的目录数**（老板那批是 `图片/<31 个案例>/`，
  一级子目录只有 1 个「图片」，但人想看的是 31）。
- **打开走新 op `openDir`**（`host/http.js`）：不能复用 `reveal` —— 它走 `resolveAssetPath`，
  只认文件，目录会被判不可读。限权沿用交付白名单思路：`rememberBatchFolders` 只登记
  **本次扫描真正下发过**的目录，30 分钟过期，未登记一律 403（不给前端开「打开任意目录」的口子）。
- **默认折叠**：`settings.batchFolderMin`（`DEFAULTS` 里默认 12，`0` = 关闭折叠、全部按普通资产收）。
- **只作用于当前对话图片视图**：全局分组暂不折叠（避免把历史对话的下载目录全铺开）；
  文件 / 音视频视图不受影响。

验证：真实会话 `session-021b5a36` 扫描 157 ms，`batchFolders` 命中
`餐饮案例图库-2026-12-09`（403 张 / 31 个文件夹 / 168,367,642 B）；
新增 `tests/batch-folder.test.mjs` 7 项（命令证据三种写法、目录准入黑名单、
真实目录统计、host 下发与白名单、前端渲染与文案）。

## 2026.12.07 · OBJ / DAE 与 STL 同等：归文件类、剪影预览、本机软件外开（本地）
> **【本地 · 未发布】** 原内部号 `v1.7.13`；历史备份与 git tag 名沿用原号。

老板要求：「dae / obj 也和 stl 一样收录进文件」。

- **白名单**：文件画廊收下 `.obj` / `.dae`（`host/constants.js`），图片画廊照旧不收。
- **预览**：与 STL 完全同一条链路 —— `PREVIEW_EXTS` 加两项，同一支 `preview_render.py`
  出白底黑剪影 SVG，共用同一份磁盘缓存（`~/.dsh/gallery-previews`），卡片与放大浮层同一张图。
- **OBJ 解析**：逐行取 `v` / `f`，支持 `v`、`v/vt`、`v//vn` 三种索引写法与负数索引，
  多边形按扇形三角化；法向与纹理坐标不参与剪影，直接忽略。
- **DAE 解析**：标准库 ElementTree 读 COLLADA，按 `library_visual_scenes` 的 node 树
  累积 translate / rotate / scale / matrix，把 `instance_geometry` 的网格贴到世界坐标再投影；
  `instance_node` 按 id 递归展开（带环检测、64 层上限）。场景里没实例化任何网格时
  退回各 geometry 的原始坐标 —— 宁可位置不准也要有图。
- **公共渲染**：STL / OBJ / DAE 共用 `write_silhouette()`，面数上限、最短轴取景、
  独立 polygon、1 位小数这些踩过的坑只维护一份。
- **前端**：三维格式收成 `DG_MESH_EXTS`（stl / obj / dae），卡片按文档卡出缩略图，
  点击进插件浮层，提示「正视剪影 · 完整模型用本机软件打开」并给外开按钮；
  右键「用本机程序打开」按类型切换文案。
- **缓存**：`DISK_CACHE_VERSION` 7 → 8，旧会话索引里没有这两类条目，必须整体重建。

## 2026.12.07 · 预览浮层：右键菜单 + Esc 退出（本地）
> **【本地 · 未发布】** 原内部号 `v1.7.12`；历史备份与 git tag 名沿用原号。

老板要求：「文件进入预览后，能否也启用右键菜单，并且可以按 esc 退出放大预览」。

- **Esc 退出**：浮层新增键盘处理，优先级为「右键菜单 > 批注输入框 > 正在框选 > 关整个浮层」。
  菜单自己也监听 window 的 Esc（只 `preventDefault`、不 `stopPropagation`），所以浮层必须先看
  `.dg-ctxMenu` 在不在，否则一次按键会把菜单和预览一起关掉；正在画批注框时 Esc 只撤掉那一框。
- **右键菜单**：复用 `ContextMenu` 组件，但只挂与当前文件直接相关的五项 ——
  用本机程序打开 / 隐藏 / 在文件夹中定位 / 复制路径 / 删除；列表语境的「粘贴」「改标签」「复制文件本体」不进来。
  外开文案按类型切换：dxf/dwg → 「用 AutoCAD 打开」，STL/PDF/文本 → 「用本机程序打开」。
- **隐藏 / 删除前先收掉浮层**：动作会改列表，留着浮层就是盯着一张已删的图。
- **点菜单外面不连带关预览**：那一下会继续冒泡到浮层遮罩，用 250ms 时间窗吃掉。
- **浮层加 `role="dialog"`**：让「Esc 清空批量选择」那条全局逻辑认出这里压着一层，别顺手把选择清掉。
- 提示条补上 `Esc 关闭`（中英同步）。
- 新增 `tests/preview-menu-esc.test.mjs`（E1–E9 九条静态断言）。

## 2026.12.07 · STL 归「文件」类：正视剪影预览 + 本机软件外开（本地）
> **【本地 · 未发布】** 原内部号 `v1.7.9`；历史备份与 git tag 名沿用原号。

老板要求：「stl 文件收录到文件类，宿主原生打不开，按照 CAD 文件的处理方式，可预览，可以调用原生软件打开」。

**根因**：`.stl` 既不在文件画廊白名单，也不在宿主预览白名单 —— 扫描层直接丢掉，
卡片只剩「不可预览」占位，点击也没有任何接管者。

**改动**
- `host/constants.js`：`fileExtensions` 加入 `.stl`（文件画廊收下）。
- `host/preview_render.py`：新增 `render_stl()` —— 纯标准库（`struct`）解析二进制 / ASCII STL，
  三角面正交投影成白底黑剪影 SVG。观察方向自动取包围盒最短轴（平板字牌看正面）。
  试过等轴测线框与轮廓边提取，老板的 68196 面字模都糊成黑块，剪影反而最清楚。
- `host/preview.js`：`PREVIEW_EXTS` 加 `.stl`；渲染走 `--stl` 分派，与 CAD 共用指纹缓存
  与 `thumb`(1px) / `zoom`(2px) 两档 variant。
- `client.js`：STL 按文档卡渲染（矢量缩略图 + 类型徽标）；`isDocCard`、`DRAWING_EXTS`、
  `openDrawingOrExternal` 与 `openPreviewDoc` 都把 STL 并入图纸链路 ——
  点击先进插件浮层看剪影，渲不出来才退回本机关联软件；浮层里另给
  「用本机程序打开」按钮，并注明「正视剪影 · 完整模型用本机软件打开」。
- `tests/stl-preview.test.mjs`：锁死白名单、渲染层、前端链路，并实测扫描与渲染。

**实测**：`biang_1230.stl`（68196 面、3.4 MB）179 ms 出图、SVG 3.7 MB；
200×150 卡片能认出字形，900px 放大清晰、无网格噪点。全量 605 项：576 pass / 20 fail / 9 skipped，
失败清单与基线一致（P5 由失败转通过），无新增失败。

## 2026.12.07 · SVG 归「文件」类 + 点击直连宿主原生右侧栏（本地）
> **【本地 · 未发布】** 原内部号 `v1.7.8`，从未在 npm 发布。

老板反馈：「SVG 分到了图片里，但点击放大查看没反应，是不应该分到文件里，点击放大查看直接调用宿主原生右侧栏打开」。

**根因**：v1.7.6 把 SVG 同时塞进图片与查看白名单。归图片类后点击走 `openDrawingPreview`，
而它只认 dxf/dwg/pdf/text，对 svg 直接 `return false` —— 表现就是「点了没反应」。

**改动**
- `host/constants.js`：SVG 从 `VIEW_IMAGE_EXTS` 与图片画廊 `extensions` 移除，加入 `fileExtensions`；
  `host/scan.js` 的 `extraImageEx` / 交付项 `mediaType` 同步 —— 扫描层把 SVG 归到「文件」画廊。
- `client.js`：SVG 按文件卡渲染（带类型徽标），从图片卡判定与图片查看器 `isImageItem` 里排除；
  矢量缩略图保留（仍按 `image/svg+xml` 显示）。新增 `openNativePreview()`，`openDrawingOrExternal`
  与文件卡 `onPreviewDoc` 对 SVG 一律直连 `sidebarRight.openResource(address)`（源文件实时刷新），
  绝不落进插件浮层。交付/引用分区的图片正则同步去掉 svg。
- `host/session-index.js`：缓存版本 6→7，旧快照里 `mediaType='image'` 的 SVG 强制重建。

**实测**：本机 5 个 SVG（4 个 biang + icon.svg）全部从图片类移到文件类，图片类 0 个。
全量 600 项：571 pass / 20 fail / 9 skipped，失败清单与基线一致（P5 由失败转通过）。

## 2026.12.07 · 极简 DXF 可预览 + 缩略图 1px / 放大 2px 线宽（本地）
> **【本地 · 未发布】** 原内部号 `v1.7.7`；历史备份与 git tag 名沿用原号。

老板反馈：`biang_1230.dxf` 点开仍是「这张图纸暂时无法预览」，并要求 DXF 与 DWG 一样可预览，
「缩略图锁定 1 像素线宽，放大查看锁定 2 像素线宽」。

**根因**：这份 DXF 由脚本直写，只有 33 个 `LWPOLYLINE`，既没有 `$ACADVER` 版本头，
也没有 `100/AcDbPolyline` 子类标记；`ezdxf.readfile` 严格模式报
`missing 'AcDbPolyline' subclass in LWPOLYLINE`，`recover.readfile` 在同样的加载期异常处也救不回来。
所以走的是「无法预览 → 用 AutoCAD 打开」兜底，而不是渲染链路本身的配置问题。

**改动**
- `host/preview_render.py`：新增严格读 → `recover` → 极简格式补齐三级回退。补齐只在临时副本上写
  `$ACADVER=AC1015` 与 `AcDbEntity/AcDbPolyline` 标记，绝不改用户源文件；仍失败则报原错误。
- `host/preview.js`：缓存只存 **1px** 基准 SVG（标记 `.ve1`，旧 `.ve` 缓存自然失效）；
  新增 `svgWithStrokeWidth()`，`variant='zoom'` 时把 `stroke-width` 改成 **2px**。
  并发请求共用同一次渲染，再按各自 variant 出图。
- `host/http.js`：`op=preview` 解析并透传 `variant`（`thumb` / `zoom`，非法值退化 `zoom`）。
- `client.js`：文件卡缩略图显式要 `variant:'thumb'`，放大浮层显式要 `variant:'zoom'`；DWG 转 DXF 后同一条链路，行为一致。

**实测**：老板的 `biang_1230.dxf` 662ms 出图，缩略图 1px、放大 2px；200×150 卡片可见字形轮廓，
450×338 放大图清晰不过粗。全量 600 项：571 pass / 20 fail / 9 skipped，失败清单与基线一致（P5 由失败转通过）。

## 2026.12.07 · SVG 资产可见 + 分类筛空时给出恢复入口（本地）
> **【本地 · 未发布】** 原内部号 `v1.7.6`，与 npm 公开版 `1.7.6`（2026-12-28）不是同一段代码。

老板反馈：「显示有 4 个素材，但没有展示出来；`biang_outline.svg` 文件也没显示」，
并明确「SVG 属于宿主原生右侧栏可以直接打开的文件」。

**根因（两条独立链路）**
1. `.svg` 既不在默认图片白名单 `extensions`，也不在 `fileExtensions`；
   `VIEW_IMAGE_EXTS` / `IMAGE_EXTS` / 前端 `IMAGE_EXTS` 同样没有它 —— 扫描层直接丢弃，
   资产台根本拿不到卡片。
2. 即使补上白名单，`biang_outline.svg` 这类**脚本产出**仍漏：日志里只以
   `cd /c/... && ls -la biang_outline.svg` 的 POSIX 工作目录 + 裸文件名出现，
   原证据提取只认 Windows 绝对路径；`RAW_OUT_RE` 的扩展名清单也没有 svg。
3. 组头有计数、展开写「没有资产」：顶部四类开关被关掉后 `visibleFiles` 为空，
   界面没有区分「真没有」和「被筛没了」，看着像资产丢了。

**改动**
- 白名单：`host/protocol.js` / `host/constants.js` / `host/scan.js` / `client.js` 全部收下 `.svg`；
  `host/media.js` 返回 `image/svg+xml` MIME。
- 卡片：SVG 按图片卡显示矢量缩略图（不经过 `createImageBitmap`），
  点击走 `onPreviewDoc` → 宿主原生右侧栏 `openResource`（直指源文件、保留实时刷新）。
- 证据：新增 `cd（POSIX/Windows）+ 裸 SVG 名` 与 `write 脚本正文里的裸 SVG 名` 两类证据，
  只按会话工作目录解析、文件真实存在才算；`RAW_OUT_RE` 也补 `svg`。
- 会话索引：`DISK_CACHE_VERSION` 3 → 6，旧磁盘缓存必重建，否则改完重启仍是旧快照。
- 空组提示：组内确有条目但被分类开关筛空时，改成「本组有 N 项被当前分类筛选隐藏 · 点此全部显示」，
  一键恢复四类开关。

**实测**：本机 `biang_wall_work` 里 4 个 SVG（`biang_outline.svg`、`biang_solid.svg`、
`biang_1230_cut.svg`、`biang_1230_outline.svg`）全部进入「陕西 biangbiang 面顺口溜」组。
全量 597 项：567 pass / 21 fail / 9 skipped；失败清单与 1.7.5 基线逐条一致，未引入新失败。

**生效**：改了 host 侧，需彻底退出 DSH（含托盘）再打开。

## v1.7.5 · CAD 缩略图非缩放描边 2px（2026-12-05）

老板实测：黑白反转都没用 —— 「白底黑线或黑底白线都需要放大到十几二十倍才能看清」。

**根因（调研后定位）**：ezdxf 默认 `output_coordinate_space=1000000`，SVG viewBox 达
`640573 × 1000000`，而线宽只有 2~5 个画布单位 —— 缩到资产台卡片（约 200px）只剩约
**0.001px**，等于没有。黑白反转当然救不了亚像素线宽。

**调研与实测**（按"先调研再动手"规矩）
- MDN：`vector-effect:non-scaling-stroke` 让线宽不随 SVG 缩放/变换变化，
  2020 年起全浏览器支持；SVG 作为 `<img>` 加载时同样生效。
- ezdxf 1.4.5 官方文档：`layout.Settings.output_coordinate_space` 控制输出坐标空间。
  实测调小它会让线宽四舍五入成 `0`（此路不通），`lineweight_scaling` 仍受 100 万倍缩放影响。
- Edge 无头浏览器真截图对比 5 个变体（原版 / 非缩放描边 5px / 1.2px / 统一 2px / 比例缩放），
  **v3 统一 2px 是最佳平衡**：卡片看得清轮廓、放大不糊。

**改动**
- `host/preview_render.py`：SVG 生成后注入 `vector-effect:non-scaling-stroke`，
  并把所有描边线宽统一为 `2px`（只动 `stroke-width: 数字`，不影响 `fill`/`stroke:none`）。
- `host/preview.js`：缓存标记 `.light` → `.ve`，旧缓存自动失效。

**实测**：真实 1379 实体 DXF → 200×150 卡片清晰可见房间分隔与墙体，
450×338 放大图线条 2px 不过粗；2.16 秒出图。

**测试**：专项测试随方案改名 `tests/cad-preview.test.mjs`，4 项断言全过。
全量 592 项：562 pass / 21 fail / 9 skipped；失败清单与 1.7.4 基线逐条比对完全一致，**未引入新失败**。

## v1.7.4 · CAD 缩略图改白底黑线（2026-12-05）

老板实测 v1.7.3 的黑底白线「还是看不清」，要求「改成白色背景，黑色内容试试」。

**改动**
- `host/preview_render.py`：`render_cad` 配色从
  `ColorPolicy.WHITE + BackgroundPolicy.BLACK` 改为
  `ColorPolicy.BLACK + BackgroundPolicy.WHITE`，SVG 自带白色 `<rect>` 背景、
  所有实体/文字/填充强制黑色。卡片缩略图与放大浮层共用同一份 SVG，一起生效。
- `host/preview.js`：缓存标记 `SVG_STYLE_TAG` 从 `.dark` 改为 `.light`，
  读缓存与写缓存两处同时改，v1.7.3 的黑底缓存自动失效。下次配色再变改成 `.light2` 即可。

**实测**：真实 1379 实体 DXF → 背景 rect `#ffffff`、颜色集合只有 `#000000` + `#ffffff`，
2.2 秒出图。

**测试**：专项测试随配色改名 `tests/cad-light-preview.test.mjs`，3 项断言全过。
全量 591 项：561 pass / 21 fail / 9 skipped；失败清单与 1.7.3 基线逐条比对完全一致，**未引入新失败**。

## v1.7.3 · CAD 缩略图黑底白线（2026-12-05）

老板反馈（截图）：CAD 缩略图看不清，要求「渲染成黑色背景，内容白色」。

**根因**：ezdxf 默认按图层原色出图，且背景透明 —— 白线压在浅色卡片上几乎看不见。

**改动**
- `host/preview_render.py`：`render_cad` 给 `Frontend` 传
  `Configuration(color_policy=ColorPolicy.WHITE, background_policy=BackgroundPolicy.BLACK)`。
  所有实体/文字/填充强制白色，SVG 自带一个覆盖整页的黑色 `<rect>`。
  注意 ezdxf 1.4.5 的 `config` 要传给 `Frontend`，不是 `SVGBackend`（后者不接这个参数）。
- `host/preview.js`：SVG 缓存名加版本标记 `SVG_STYLE_TAG = '.dark'`，
  读缓存与写缓存两处同时改，旧白线缓存自然失效。下次配色再变改成 `.dark2` 即可。

**实测**：真实 1379 实体 DXF → SVG 颜色集合只有 `#000000`（背景 rect）+ `#ffffff`（白线），
2.3 秒出图。卡片缩略图与放大浮层共用同一份 SVG，配色一致。

**测试**：新增 `tests/cad-dark-preview.test.mjs` 3 项断言全过。
全量 591 项：561 pass / 21 fail / 9 skipped；与 1.7.2 基线失败清单完全一致，**未引入新失败**。

## v1.7.2 · 不可预览文件卡片：大号扩展名占位 + 本机程序打开按钮（2026-12-05）

老板原话：
> 「点击不能预览的文件时候，弹出的提示改为：'此文件暂不支持预览，可右键用对应软件打开'
> 并且预览列表空着不好看，有没有易于实现的形式，比如显示大大的文件拓展名例如：'zip压缩文件'；
> 或者并列再加个按钮：点击用本机对应程序打开」

**改动**

1. **提示文案**：`noPreviewCopied` 中英双语改为「此文件暂不支持预览，可右键用对应软件打开」
   / `Preview unavailable for this file; right-click to open it with an app`。

2. **破图根因修复**：zip / rar / exe / psd 这类既非图片、也非文档 / 文本的文件，
   `Card` 的第二个 effect 仍走 `fetchRaw → makeScaled`，二进制流解不出图，
   兜底 `<img src=blob>` 渲染成碎图标（老板截图里 zip 卡片的空白）。
   现在在文档 / 文本分支后加 `if (!isImageCard) return undefined` 止步，
   保持第一个 effect 设的 `doc` 状态。

3. **大号扩展名占位**：不可预览文件渲染 `dg-docThumb--file`，
   40px 大号扩展名（用九色分型的 `--dg-ftype` 着色）+ 中文类型名
   （zip → 压缩文件、exe → 可执行程序、psd → Photoshop 文件…），
   英文环境走 `DG_FILEKIND_EN` 映射。可预览但取图失败的文档卡仍显示原来的「点击预览」。

4. **用本机程序打开按钮**：占位里并列一个按钮，复用右键同一条 `doOpenExternal`
   （宿主 `reveal mode=play`，按系统关联交给对应软件）。通过 `fileCardExtras`
   接到分组 / 扁平 / 交付 / 引用四处文件卡，不另造通道。

**测试**：新增 `tests/unpreviewable-card.test.mjs` 5 项断言全过。
全量 588 项：558 pass / 21 fail / 9 skipped；用 `git stash` 对比 1.7.1 基线
（26 fail，含 5 项新测试必然失败），本次**未引入任何新失败**，
其余 21 项为 1.7.0 同步时丢失 tests 目录导致的历史遗留断言过时。

## v1.7.1 · 文件卡「看」法归位：Office 文字预览 / 定位修正 / 左键放大 / 九色分型（2026-12-04）

> 改了 host（`http.js` / `preview.js` / 新增 `office-text.js` / 新增 `ole-text.js`）与前端（`client.js`）。
> **需彻底退出 DSH（含托盘）重开**才能生效。

### 老板的四条反馈（原话）

1. 「PPT、Excel、word，宿主应该有预览功能，希望能像 md\txe 一样看到文字预览」
2. 「ppt 打开文件所在位置，路径不对，指向了此电脑-文档」
3. 「所有文件左键点击进入放大预览（调用宿主原有的右侧预览能力，CAD 等宿主原生右侧栏
   无法打开的进入高清预览图）右键增加调用本机编辑软件打开」
4. 「不同类型文件名称分色没有很好的分开」

### 逐条落地

| # | 之前 | 现在 |
|---|---|---|
| 1 | Office 卡片只有一个「PPTX 点击预览」空占位 | 卡片直接显示**正文前几行**（docx 段落 / xlsx 行列 / pptx 逐页），与 md、txt 同一套文本缩略 |
| 2 | 含空格的文件名（如「配色 方案.pptx」）点「打开所在位置」跳到「此电脑 → 文档」 | 引号只包路径 + 前端改传绝对路径，正确定位并选中文件 |
| 3 | 图纸左键直接甩给 AutoCAD | 左键统一进放大预览：宿主能开的走宿主右侧栏，CAD 进插件高清浮层（渲不出时浮层里给「用 AutoCAD 打开」按钮）；右键**所有文件**都有「用本机程序打开」 |
| 4 | Word / Excel / PPT / 文本 / 图纸 全是相近的淡蓝淡橙，扫一眼分不出 | 九色拉开 + 左侧 3px 实色竖条 + 徽标实色白字；PPT 从文档蓝里拆出来单独一色 |

### Office 文字预览怎么做的

`host/office-text.js`：纯 Node 解 ZIP（`zlib.inflateRawSync`）+ 抽 XML 文本，**零新增依赖**。

- `docx` → `word/document.xml`；`</w:p>` 转换行、`<w:br/>` 转换行、`<w:tab/>` 转制表
- `xlsx` → `sharedStrings.xml` + 第一个 worksheet，按行抽 `<c>`（支持 `t="s"` / `inlineStr` / 数值），制表符对齐
- `pptx` → `ppt/slides/slideN.xml` **按数字排序**（不是字典序），页间空一行
- 老二进制 `doc/xls/ppt`（OLE 复合文档，不是 ZIP）走**另一个**解析器 `host/ole-text.js`：
  自己读 CFB 容器（FAT / MiniFAT / 目录项）按需取流，再按 BIFF / Word 二进制格式抽文字。
  分派**看文件头魔数不看扩展名** —— 老板手上常有「另存为 .ppt」的 pptx，反之亦然。

  实测老板那两份：195 MB 的 `.ppt` 抽出 584 字（母版 + 模板标题，够认出是什么），
  22 KB 的 `.xls` 抽出 428 字（18 条材质对比全在）。纯 Node，零依赖，不调 Office。

实测：pptx 2686 字 / 14ms，docx 6000 字 / 1ms，195 MB 的 ppt 76ms；
结果按「路径 + mtime + size」落 `~/.dsh/gallery-previews/<指纹>.office.txt`，二次 0ms。

### 补丁：CAD 浮层滚轮缩放（2026-12-04 晚，两轮才修对）

老板原话：「CAD 文件，点击放大查看，滚轮放大不起作用」；补充实测：「滚轮会显示放大倍数、
拖动也有反应，但文件画面不变」。

**第一轮判断偏了。** 我先怀疑监听范围，把 wheel 从 `.dg-drawingBody` 提到浮层根节点
`.dg-drawingLayer` 并走 capture —— 结果老板那儿连倍数都不变了，也拖不动了。
教训是：**「数字在变」就等于事件已经到位，不要再往事件链上找。**

（顺带踩到一个 React 坑，一并记下：监听改挂根节点后，依赖数组只剩稳定的
`zoomDrawingTo`，而浮层是「打开后才渲染」的节点，effect 首次跑时 ref 还是 null，
之后永不重跑 —— 监听压根没绑上。依赖里必须带 `drawingPreview`。）

**真因在「放大靠什么撑开」这条路上。** 原来是给舞台设 `height: 200%`、再由
`img { max-height: 100% }` 跟随涨。宿主实测：倍率数字在跳，img 的显示尺寸一动没动 ——
百分比高度在这一层没解析成功，img 一直被「适应窗口」的尺寸卡着。百分比宽度生效了但舞台
透明，所以看上去就是「画面固定不变」。

改法：

- **不再依赖百分比高度**：首次放大那一刻量出 img「适应窗口」的实际 `offsetWidth/Height`
  当基准，之后按 `基准 × 倍率` 直接给 `width/height`（px），并把 `max-width/max-height`
  设成 `none` —— 否则 max-* 会把尺寸又压回原样，这正是画面不动的直接原因；
- 量尺寸有三级兜底（offset → getBoundingClientRect → 固有比例塞进容器），量不到才退回
  原来的百分比路径，绝不因为量不到就「看着没反应」；
- 回到 100% 时清掉基准，窗口尺寸变过会重新量；
- 缩放仍是「重新布局 + 重绘矢量」，不是 `transform: scale`，放到 20 倍线条依旧锐利；
- 顺手补 `deltaX` 兜底（触控板横滚、行 / 页模式的滚轮 `deltaY` 可能是 0），并且只在真正
  要缩放时才 `preventDefault`，多页 PDF 在 100% 时照样能滚着翻页。

契约测试：`tests/drawing-wheel-zoom.test.mjs`（W1–W6）；D11 的缩放不变量测试同步更新。

### 补丁：CAD 放大后拖动平移无效（2026-12-04 深夜）

老板：「放大和双击复位可以。放大后还拖动平移无效」。

放大 / 复位已经对了，说明滚轮事件、倍率、布局尺寸都是通的 —— 问题只在平移这条路上。
平移原来写的是「拖动就改 `scrollLeft / scrollTop`」，它有个隐藏前提：容器必须真的产生
滚动溢出。把浮层结构原样搬进真实 Chromium、用真实鼠标事件（CDP
`Input.dispatchMouseEvent`）跑过一遍才看清两件事：`setPointerCapture` 之后浏览器会补发
边界事件，`onPointerLeave` 一触发就把拖动收尾；而溢出量一旦算不出来（宿主里
百分比 / flex 这一层不按常规解析），拖动就只剩「抓手变了、图一动不动」。

改法三条一起做，缺一条都还会「拖不动」：

- **平移改成写 `transform: translate3d(px, px, 0)`**，直接作用在舞台上，与滚动、与溢出
  彻底脱钩；图本身仍按倍率重新布局（矢量清晰），平移只是把这张画好的图挪位置，不是缩放；
- **平移量双向夹取**：舞台居中，内容比视口大多少，两侧各能挪一半，拖到头就停住，
  不会把图拖丢；缩回 100% 时上限归零，平移自动回正；
- **事件换成原生监听**：按下挂在浮层根节点（capture，和滚轮同一条路子），
  `pointermove / pointerup / pointercancel` 全挂到 `window` —— 拖到标题栏、拖出浮层都跟手，
  也不再有指针捕获后的边界事件把拖动提前掐断；状态只走 ref，拖动过程不重渲染浮层。

只动图纸：PDF / 文本仍走滚动（那两种形态滚动本来就是对的），批注模式照旧让位。
放大锚点一并换成平移量换算，所以「滚轮放大时指哪定哪」在图纸上依旧成立。
这里用 `transform` 只为平移，不是 `scale`，倍数再高线条也不会糊。

契约测试：`tests/drawing-pan-transform.test.mjs`（P1–P5，含「光标下的那点缩放前后不动」的
数值断言）；D8 / D11 / D12 三条旧断言按新实现改写。

### 明确不做的：PPT 首页缩略图

老板 2026-12-04 拍板：「不搞缩略图了，并不重要的功能……如果要大费周章的渲染成图片
再呈现就没必要了，这样还会造成更重要的改动同步功能」。

试过的那条路一并记在这里，免得日后再走一遍：PPT 里没有可直接取用的首页图
（`.ppt` 的 `\x05SummaryInformation` 只有 280 字节），要出图只能调本机
PowerPoint COM（`Presentations.Open` → `Slides.Item(1).Export`）。实测 195 MB
文件 1.43 秒、导出的 PNG 984 KB（换 JPG 135 KB），还要串行排队、管临时文件、
判断 COM 是否可用。产出只是一张卡片缩略图，收益不值这个复杂度，已整体撤除。

卡片上现在给的是**文字**：母版标题 + 正文前几行，一眼也能认出是哪份文件。

### 「打开所在位置」的真因（有实测证据）

Node 的 `spawn` 发现参数里含空格时，会把**整个参数**包一层引号：

```
旧："/select,C:\...\配色 方案.pptx"     ← explorer 解析失败 → 退回默认位置「文档」
新：/select,"C:\...\配色 方案.pptx"     ← 引号只包路径，正确定位并选中
```

修法：`windowsVerbatimArguments: true` 关掉 Node 的自动 quoting，命令行自己拼。
文件名不含空格时两种写法都正常，所以这个坑一直没暴露。

### 顺手修掉的隐患

`reveal` / `preview` 现在统一走 `resolveAssetPath`：相对根路径、`@@delivery@@`
编码路径、**裸绝对路径**三种形态都认。限权口径没放宽 —— 仍然是「配置根内」
或「本次交付白名单」，二者之外一律 404。

前端卡片也开始携带绝对路径（`previewPath`）：虚拟根与同名文件不再靠 relPath 拼，
拼错导致「打开了别处」这一类问题一起消掉。

### 补丁：`.ppt` 点开全黑 / 卡片文字不随文件更新（2026-12-04 夜）

老板：「pptx 点击可以预览，ppt 点击预览全黑，并且列表预览状态抽取的文字好像不能跟随文件内容改变」。

**全黑是两个原因叠在一起**

1. 浮层正文容器的底色是硬编码的 `#101319`，而正文与提示文字的颜色跟着主题走。
   浅色主题下就是深字压深底 —— 整页看着全黑，连「这份文档暂时无法读取」都不显示。
   修：文本模式单独加 `.dg-drawingBody--text`，底色固定 `#fff`、文字固定 `#1b1f26`；
   深底上的提示文字固定浅色 `#cfd6e2`。**底色一旦硬编码，文字色也必须硬编码。**
2. 老版 PowerPoint（`.ppt` / `.pps`）走的是宿主 LibreOffice→PDF 那条链路，转出来是空的。
   修：这两类不进宿主，由插件解二进制抽文字，浮层里再给「用本机程序打开」。
   **刻意不动 `.doc` / `.xls`** —— Word 走宿主原生是老板明确要的「源文件改动实时刷新」，
   不能为了一个黑屏把更重要的能力换掉。

**文字不随内容变**

文档 / 文本卡的预览 `useEffect` 依赖里只有 `relPath`，文件被覆盖后 `relPath` 没变，
effect 不重跑，卡片一直显示上一次抽出来的文字。修：依赖补 `item.mtime` / `item.size`
（与图片卡的 `mediaUrlOf` 缓存破坏同一个口径）。

## 2026.12.04 · PDF 拖动放大；Word/Excel 回归宿主原生预览（本地，未发布）
> **【本地 · 未发布】** 原内部号 `v1.7.8`，从未在 npm 发布。
> 本次改了 host（preview.js / 删除 office.js）与前端（client.js）。
> **需彻底退出 DSH（含托盘）重开**才能生效。

### 老板拍板

> 「就是只给 pdf 添加拖动放大那一版，word 和 excel 不加」
> 「原有的预览直接指向源文件，修改变动可以实时预览，现在只为了预览，
> 把原先更重要的实时互动给该没了」

### 根因：2026.12.04（Office 统一走浮层，已回退）把 Office 也劫持到了插件浮层

宿主原生右侧栏的 `openResource(address)` **直接指向源文件**，宿主带 revision/reload
机制盯着文件，源文件一改预览就跟着刷新 —— 这是「实时互动」。

2026.12.04 那版为了让 doc/xlsx 也能拖动放大 + 框选批注，把它们从宿主原生改道到插件浮层，
而插件浮层是「源文件 →(LibreOffice Kit)→ PDF →(pypdfium2)→ PNG **静态快照**」：
源文件改动后画面是死的，实时互动没了。**为了预览的小功能，牺牲了更重要的能力。**

### 现在的行为

| 类型 | 预览方式 | 交互 |
|---|---|---|
| **PDF** | 插件浮层（pypdfium2 渲每页 PNG） | 滚轮缩放（免 Ctrl）、拖动平移、双击复位、**矩形框选批注** |
| **Word / Excel / PPT** | **宿主原生右侧栏**（`openResource` 直指源文件） | 宿主原生渲染，**源文件改动实时刷新** |
| 图纸 dxf/dwg | 本机 AutoCAD 外开（v1.7.6 起） | — |
| md / txt / csv 等文本 | 宿主原生（v1.7.3 起） | — |

### 改动清单

- **client.js**：`onPreviewDoc` 里的浮层分支从 `pdf || Office` 收窄为**只 `pdf`**；
  `openDrawingPreview` 不再接受 Office 扩展名；卡片侧 `isDocCard` 仍认 Office
  （否则 xlsx/docx 被当图片卡走 `<img>`，卡片空白 —— 这是 2026.12.04 修对的，保留）。
- **host/preview.js**：删除 `renderOffice` 整条 Office→PDF 链路；`PREVIEW_EXTS`
  移除 Office 扩展名；不再 import `office.js`。
- **host/office.js**：**整个文件删除**（LibreOffice Kit 转换器已无调用方）。
- **host/preview_render.py**：回退到 2026.12.04 之前的整页渲染（撤掉分级取景的
  fit/full 分级取景与墨迹检测）。

### 保留的 2026.12.04 成果

- 2026.12.04 的 `UNVIEWABLE_EXTS` 修正**保留**：doc/docx/ppt/pptx 与 xls/xlsx 由宿主
  office / excel 渲染器认领，不能算 unviewable —— 否则注册表虽匹配到、判定却把它们
  踢回插件兜底（复制路径），预览一片空白。
- PDF 的浮层拖动放大 + 矩形框选批注**全部保留**。
- 完整测试套件（85 个测试文件）保留入仓。

### 备份

上述 2026.12.04 回退改动已三重备份，**未发布**：
- git 分支 + tag：`backup/v1.7.10-office-crop`（指向 77bc640）
- 补丁文件：`D:/DSH/插件开发/_备份/v1.7.10-Office取景/v1.7.10-Office取景.patch`
- 文件副本：`D:/DSH/插件开发/_备份/v1.7.10-Office取景/文件副本/`

### 顺带记录（分级取景期间发现，留档备查）

- `host/office.js` 的 `officeToPdf` 没删旧输出 → 转换器不允许覆盖已存在输出
  （EEXIST），同名残留会让整次转换失败。**该文件本次已删除，问题随之消失。**
- pypdfium2 的 `crop` 参数语义是「从四边各切掉多少」（PDF 画布单位、左下原点），
  不是「保留哪个矩形」。若将来重做取景功能，别再踩。

## 2026.12.04 · Office 预览分级取景（**已回退，未发布**）
> **【本地 · 未发布】** 原内部号 `v1.7.10`；历史备份与 git tag 名沿用原号。
> **本条已回退**，内容保留备查 —— 老板拍板 Word/Excel 回归宿主原生，
> 分级取景不再需要。备份见 `backup/v1.7.10-office-crop`。

> 本次改了 host（preview.js / preview_render.py / office.js）与前端（client.js）。
> **需彻底退出 DSH（含托盘）重开**才能生效。

老板反馈：Excel / Word 预览「渲染太大了」——整页 A4 铺在浮层里，文字缩到看不清。

### 需求原文（逐条落地）

> 内容如果很少，就只用渲染内容区域即可；内容如果很多，Excel 只用渲染文件左上角
> 包含标头的几行几列，能看清文字；Word 如果内容多，只用渲染左上角 1/8 页面范围即可，
> 这样能看清字，点击查看时 Exce 按内容渲染全，Word 按页面渲染。

### 做法：两档取景，fit / full

- **fit 档（浮层首次打开）**——按内容多少自动取景：
  - 稀疏（墨迹占比小）→ 只渲染有内容的那块，空白裁掉；
  - 密集（墨迹占比大）→ 只渲染左上角一小块：
    - Excel：含表头的几行几列（实测 6 列表头 + 15 行数据，字清晰）；
    - Word：左上角 1/8 页面范围（实测标题 + 6 章正文，字清晰）。
  - 密集裁剪的**起点贴内容左上角**，不是页面左上角 —— Word/Excel 都有页边距，
    从页面角开始裁会带上大片空白，看着还是「渲染太大」，字反而被挤到右下。
- **full 档（浮层头部「查看完整内容」按钮）**：
  - Excel → **按内容渲染全**（整张表铺开，去掉周围白边）；
  - Word → **按页面渲染**（整页版式原样，不裁）。
  - 两档是两张不同的图，host 侧分别渲染、各自缓存（缓存名带 office 类型 + 档位）。
- **真 PDF 不参与这套**：PDF 本来就是分页文档，整页渲染才符合阅读习惯，保持原样。

### 墨迹检测怎么做的

- 先用 1 倍探针渲一次，量出非白像素的包围盒（PIL `getbbox`），
  墨迹面积占整页比例 > 30% 判为「密集」。
- 裁剪用 pypdfium2 的 `crop` 参数直接按区域重渲（不生成整页大图再切），
  倍率仍是 4 倍，放大后依然锐利。

### 批注坐标：存整页坐标，按裁剪框换算

- 同一页在 fit / full 两档里显示的是**不同的裁剪区域**。批注若按「当前显示图坐标」存，
  切档位后框就飘了 —— 看着像乱标。
- 改成：批注一律存**整页归一化坐标**，显示时按当前档位的裁剪框换算回显示坐标。
  落盘格式不变（region 归一化），Agent 侧读法不变。

### 顺带修掉的真实缺陷

- `host/office.js` 的 `officeToPdf` 没删旧输出文件 → 转换器不允许覆盖已存在的输出
  （EEXIST），**同名文件残留会让整次转换失败**（docx 重转必挂）。已先删再转。

### 踩坑记录

- pypdfium2 的 `crop` 语义是「**从四边各切掉多少**」（PDF 画布单位、左下原点），
  不是「保留哪个矩形」——当成保留矩形传会直接抛 `Crop exceeds page dimensions`。
- Office 页面缓存名原本只带倍率标记，fit / full 会共用同一份缓存 → 串图。
  现在带 office 类型 + 档位；inflight key 同样带档位，避免两档互相等待。

验证：10 项新增专项断言全过、588 项测试（14 项为 v1.7.0 同步时丢失测试目录导致的
既有断言过时，与本次无关）、fit/full 八种组合端到端实测、运行副本与源码 SHA1 一致。

## 2026.12.04 · Office/Excel/PDF 统一走插件浮层（**部分回退，未发布**）
> **【本地 · 未发布】** 原内部号 `v1.7.9`；历史备份与 git tag 名沿用原号。
> **本条中的 Office/Excel 部分已回退** —— 老板拍板 Word/Excel 回归宿主原生，
> 保留「实时互动」。本版**仅 PDF 走插件浮层的部分生效**，即 2026.12.04（PDF 拖动放大）的实际行为。
> 备份见 `backup/v1.7.10-office-crop`。

> 本次改了 host（新增 host/office.js、preview.js），**需彻底退出 DSH（含托盘）重开**。

老板反馈：① Excel / Word 预览内容不显示；② PDF 在宿主右侧栏能看，但 Ctrl+滚轮缩放、
拖动都不方便，希望能像图片一样放大、拖动、标记。

### 根因（读 app.asar 源码确认，不是猜）

- **1.7.3 的 unviewable 清单列错了**：宿主 documentpreview 里其实有 office 渲染器
  （doc/docx/ppt/pptx）和 excel 渲染器（xlsx/xls/csv/tsv），我把它们误列进
  UNVIEWABLE_BINARY_EXTENSIONS，判定时把它们踢回插件兜底（复制路径）→ 预览空白。
- **卡片侧另有一处**：isDocCard 只认 dxf/dwg/pdf，xlsx/docx 被当图片卡走 <img> 取图
  （必然失败），点击又落到图片查看器。
- **PDF 交互**：宿主 PDF 有 ZoomViewport（Ctrl+滚轮缩放），但**没有图片那套 bindImagePan**
  拖动平移，也没有任何标记能力。

### 做法：统一走插件浮层，三种格式一套交互

- host 侧新增 `host/office.js`：复用**宿主自带的 LibreOffice Kit**
  （app.asar.unpacked 里已装好，含 win32-x64 引擎），doc/xls/ppt → PDF。
  不另外装 LibreOffice —— 宿主 office 渲染器自己也是调它。
- PDF → Office → PDF 页面图（pypdfium2）→ 前端浮层，PDF / docx / xlsx 共用同一预览层。
- 浮层交互：滚轮缩放（**不用按 Ctrl**）、拖动平移、双击复位、页码指示，全部沿用现成实现。
- 新增**矩形框选批注**：浮层上加「标记」按钮 → 进入标记模式 → 左键拖框选区域 →
  写说明 → 落盘到「待处理反馈」。坐标与落盘格式与图片批注完全一致（region 归一化），
  Agent 侧读法不变。
  标记模式是必须的：浮层里左键拖 = 平移，两种手势不能同时占用左键拖动。
- 卡片缩略图同步受益：office 卡片现在显示真实内容缩略图，不再是空白类型图标。

### 踩坑记录

- renderOffice 与 renderPdf 都用 inflight 去重且**用了同一个 key** → renderPdf 拿到
  外层未完成的 job 自己等自己，死锁（请求永久挂起）。已把 PDF 渲染的并发槽位拆开。

验证：23 项分流/渲染断言全过、xlsx→页面图端到端实测（2382×3368，转换后 286ms）、
578 项测试 0 败、运行副本与源码四文件 SHA1 一致。

## 2026.12.04 · 修 reveal play 的 spawn EFTYPE（本地，未发布）
> **【本地 · 未发布】** 原内部号 `v1.7.7`；历史备份与 git tag 名沿用原号。
> 本次改了 host/http.js，**需彻底退出 DSH（含托盘）重开**，Ctrl+R 不够。

老板实测 1.7.6：点 dwg 报「打开失败：HTTP 500: spawn EFTYPE」。

- **根因**：host 的 `reveal mode=play` 分支直接 `spawn(absolute, [])` —— Windows 上
  spawn 一个非可执行文件（dwg / dxf）不走文件关联，Node 直接抛 EFTYPE（Exec format error）。
  这条通道原本是给媒体外开用的，图纸是第一次真正踩到。
- **修法**：Windows 的 play 分支改 `spawn('explorer.exe', [absolute])`，
  与已验证可用的 `/select` 分支同款 —— 由 explorer 按系统关联把文件交给 AutoCAD。
  路径不加引号，交给 Node 的 spawn 自动 quoting（避开历史 cmd start 双引号坑）。
- macOS / Linux 分支不动（open / xdg-open 本就是可执行文件）。

验证：8 项逻辑断言（EFTYPE 根因消除 + 其他平台未受影响）全过、578 项测试 0 败、
两份 http.js SHA1 一致。

⚠️ 本沙箱环境拦截了所有外部 GUI 启动（explorer / shell / cmd start 均 exit 1、无新进程），
无法在本地证明「AutoCAD 真的弹出」；但「不再 spawn 非可执行文件」已静态确认。
请老板在真宿主实测点 dwg：若仍不弹，下一步兜底是直接调 acad.exe（本机路径已确认）。

## 2026.12.04 · DWG/DXF 取消 SVG 浮层，交本机 AutoCAD 打开（本地，未发布）
> **【本地 · 未发布】** 原内部号 `v1.7.6`，与 npm 公开版 `1.7.6`（2026-12-28）不是同一段代码。
> 前端改动，Ctrl+R 即可生效。

老板反馈图纸 SVG 浮层「看不清、很乱」，且调研确认右侧栏做不到接近原生 CAD 的查看/编辑：

- **点 dwg/dxf 卡 = 直接用本机 AutoCAD 打开**：复用 host 现成的 `reveal mode=play`
  （spawn 文件走系统关联，不碰宿主 API、不改 ezdxf 管线），本机已装 AutoCAD 2023、
  dwg/dxf 关联均已配好。
- **取消图纸 SVG 浮层**：`onPreviewDoc` 所有分支（主文件卡 + 交付/引用分区 + 全局分组）
  对 dxf/dwg 一律提前外开；PDF / 文本浮层保留，md/txt 仍走宿主原生右侧栏。
- **右键菜单新增「用 AutoCAD 打开」**（🖥，仅图纸类出现），与点卡行为一致。
- 外开结果带成功/失败提示（复用现有操作提示条），失败不静默。

验证：19 项分流断言全过、578 项测试 0 败、验证台 UI 冒烟正常、两份 client.js SHA1 一致。

## v1.7.5 · 引用类权限对齐：删除 = 隐藏 = 取消展示（2026-12-04）

> 改了前端 + host，**需彻底退出 DSH（含托盘）重开**（host 侧改动）。

资产来源三类：**产出 / 素材 / 引用**。权限规则对齐：

| 来源 | 权限 |
|---|---|
| 产出、素材 | 完全权限：标记读写、删除、隐藏、复制等照旧 |
| 引用（产出根外，Agent 读过但没写出证据） | **删除 = 隐藏 = 取消展示**（只从列表拿掉，不删原文件）；查看放大、标记、复制与素材一致；**改标签仍屏蔽** |

### 修复一：引用类删除被一刀切屏蔽（前端 client.js）

原来 `ctxMenu.isDelivery === true` 时 `onDelete / onHide / onEditLabel` 全设 undefined，
引用类根本删不掉。现在保留「删除」按钮，点击直接走 `doHide`（带撤销、提示不删文件）。
批量混选时 `doDelete` 内按 `isDeliveryItem` 分流：引用类 → `hide`，产出 / 素材 → 真删，
绝不误删外部文件。确认框对引用类给出「只取消展示，不删原文件」提示。

### 修复二：隐藏对引用类根本不生效（host/scan.js）

`delivered / referenced` 走 `@@delivery@@` 虚拟路径，原来直接返回、没过 `hiddenSet`，
导致前端写了隐藏设置、刷新后引用条目照样出现。现在返回前按 relPath 过滤，
`deliveredTotal` 同步用过滤后集合计数；`deliveredAbsSet` 不动，避免隐藏后从主列表冒出来。

验证：13 项逻辑断言全过（三类分流 / 批量混选 / 菜单屏蔽 / host 过滤），578 项测试 0 败。

老板定版：引用类保留删除按钮但执行隐藏，改标签继续屏蔽；标记指批注 / 区域标记（已开放）。

## v1.7.4 · 文件卡整行底色 + 清诊断黄条（2026-12-04）

> 前端改动，Ctrl+R 即可生效。

- **文件名底色面积太小**：之前只给文件名 span 一层淡底、徽标 10% 底色，色块太小认不出。
  改成给整个名称行（徽标 + 文件名）铺 20% 格式色底 + 30% 描边，面积大、一眼可辨。
- **MD / TXT 同色分不出**：txt/rtf/scr/lsp/bas 从 doc（蓝）拆到新建的 text 类（橙），
  现在 md 蓝、txt 橙、sheet 青、pdf 红、drawing 橙、video 紫、audio 粉、other 灰。
- **诊断黄条残留**：诊断期往 body 插的黄条 div，代码清掉后已插入的节点不会自动消失；
  插件加载时主动移除 `#__dg-diag` 残留节点。

老板反馈：txt 已能走原生右侧栏 ✅。
## v1.7.3 · txt/csv 等文本也走原生预览（2026-12-04）

> 前端改动，Ctrl+R 即可生效。

### 修复：只有 md 能开，txt 还是黑底浮层

1.7.2 修好了 ctx.get 取服务，但老板实测 txt 仍进黑底浮层。读 app.asar 查宿主
document tab 的真实判定，发现根因：

- 宿主 `textBodyDefinition` 的 `extensions: []` 是空的 —— txt 走的是宿主 tab 的
  **text 兜底渲染器**，根本不进 `documentPreviews.candidates()` 注册表。
- 所以 `candidates(path).length > 0` 不能当「宿主能不能开」的判据：md 匹配到渲染器，
  txt 匹配不到但宿主照样能开，1.7.2 误判成打不开 → 回退浮层。

判定改为对齐宿主 tab 的真实逻辑：

1. dxf / dwg → 插件 SVG 浮层（宿主没有矢量渲染器，老板明确要求保留放大能力）。
2. 注册表匹配到渲染器（md / pdf / office / 代码…）→ 宿主原生。
3. 注册表没匹配但不是 unviewable 二进制（txt / csv / 无扩展名…）→ 宿主有 text 兜底，
   仍走原生。
4. unviewable 二进制（mp4 / zip / docx…）→ 宿主打不开，插件兜底。

unviewable 清单与宿主 app.asar 的 `UNVIEWABLE_BINARY_EXTENSIONS` 一一对齐。
验证：md / txt / csv / 无扩展名 → 原生；dxf / dwg / mp4 / zip → 插件路径。
## v1.7.2 · 原生预览真生效（2026-12-04）

> 前端改动，Ctrl+R 即可生效。

### 修复：1.7.1 在真宿主里点 md 仍然进黑底浮层

1.7.1 的验证台通过了，但真宿主 Ctrl+R / 重启后点 md 依旧是插件黑底浮层。诊断条抓到现场：
`ctx.documentPreviews === undefined`。根因是 cordis 的服务**只通过 `ctx.get(name)` 取**，
不是 `ctx[name]` 直接属性；验证台当时把服务 mock 成 ctx 属性，掩盖了这个差异。

- 改用 `ctx.get('documentPreviews', false)` 取宿主渲染器注册表（`strict=false` 避免加载时序问题）。
- 顺带补上异步失败回退：真宿主的 `openResource` 返回 Promise，workspace 外文件会 reject，
  原来同步 try/catch 抓不到、点了没反应；现在接住 Promise 失败并回退插件浮层。
- 验证台的 ctx 桩补 `get(name)`、mock `openResource` 改返回 Promise，并加 `?native=none` / 
  `?nativefail=1` 两个开关，专门覆盖「服务拿不到」和「异步失败」两条以前测不到的路径。

老板实测：真宿主 Ctrl+R 后点 md 已能走原生右侧栏。
## v1.7.1 · 点击查看各归各位（2026-12-04）

> 改了前端，Ctrl+R 即可生效（不涉及 host）。

### 文件卡点击分流：宿主原生优先（老板实测反馈）

之前 md / txt 等文件点击后进的是插件自己的黑底浮层（复用图纸浮层的容器），白字黑底看不清、也没有 markdown 渲染。这版把「怎么查看」交给宿主：

- **宿主右侧栏能预览的（md / pdf / 文本 / office / excel / 图片…）一律调宿主原生右侧栏打开**：markdown 有真渲染（标题/列表/代码块），pdf 有正规翻页缩放。不再指定 kind，让宿主按扩展名挑最佳渲染器。
- **宿主打不开的（dxf / dwg 图纸等）才走插件自己的浮层**（SVG 矢量 + 滚轮缩放），行为不变。
- **判定不维护扩展名清单**：直接查宿主渲染器注册表（documentPreviews.candidates，按文件名匹配），宿主以后加了新渲染器（比如 xlsx 新格式）自动跟进。
- **打开地址用「文件归属会话」的 id**（对话即根，宿主按归属会话的工作目录解析与限权）：全局视图里点历史对话的文件也能读对，不再一律按当前会话解析。
- 宿主调用失败时自动回退插件浮层 / 复制路径，不白点。

验证台实测：点 md 卡 → openResource(dsh-resource://file/session/<归属会话>/<路径>.md) ✅；点 dxf 卡 → 插件 SVG 浮层 ✅。
## v1.7.0 · 资产跟着对话走，面板不再卡（2026-12-03）

> 改了 Host + 前端，**需彻底退出 DSH（含托盘）重开**。本版含 1.6.9 之后全部未发版提交、换机适配、机器文件过滤、对话即根与这一轮的性能改造。

### 零、这一版最重要的一件事：不再预设根目录

资产台回归本职 —— **只管 agent 产出相关的资产，与对话任务无关的本地资产交回资源管理器**。

- 不再要求「文件必须在某个固定目录里」。一个对话在哪里干过活（写文件、跑脚本、交付、引用），那里就是它的根。
- 丢进对话用过的目录里的新图，自动出现并标「素材」，不用先改配置。
- 目录里原有的一堆历史文件不会被吸进来：只认**对话开始之后**出现的文件。
- 系统目录、依赖目录、DSH 运行数据、下载与桌面一律拒绝（实测下载目录一次吸进 86 张无关贴图）。
- 顺手把 `I:/DSH/餐饮店布局方案` 这类临时加过的根从配置里撤掉了 —— 靠规则就够，不需要人工维护清单。

### 零点五、响应速度（这一轮的主线，全部实测）

| 场景 | 改造前 | 改造后 | 做法 |
|---|---|---|---|
| 全局图片（6983 张） | 1300ms | **200ms** | 图片尺寸落盘缓存，不再每张 open/read/close |
| 全局文件 | 137ms | 122ms | — |
| 当前对话（文件视图） | 516ms | **94ms** | 会话解析结果缓存 + 找子会话只读日志开头 |
| 切回上一个对话 | 440ms | **100ms** | 同上 |
| 首次打开面板 | 1.3s | 200ms（第二次起） | 首次仍需建一次尺寸缓存 |

具体四处：

- **图片尺寸持久缓存**（新 `host/size-cache.js`）：宽高按「绝对路径 + mtime + size」记在 `~/.dsh/gallery-size-cache.json`，文件没变就不再读。写盘节流 10 秒、tmp+rename 原子写、失败只吞不影响扫描。实测 20025 张图的尺寸读取从 2945ms 降到命中即 0。
- **会话日志只读开头**：`readSessionLogHead` 名字一直写着「只解第一帧」，实现却是整份读取 + 全量解压。现在按 64K → 256K → 1M 逐级试，188 份日志全部在 64K 内命中（平均 0.47ms）。找子会话改为并发 + 关系缓存，167ms → 37ms。
- **同一份日志只切一次行**：资产表、交付、命令目录、结果媒体、松媒体证据、分叉边界这六七个提取器原来各自 `split('\n')` 一遍（5MB 日志 × 7 次）。现在共用 `linesOf()` 的结果。
- **一次性解析结果缓存**：会话解析结果按「日志 + mtime + size + 产出根」缓存 8 条，命中返回深拷贝（避免派生标签跨轮污染）。切入切出同一对话不再重复付 250ms。
- **变动合并窗口**：原来是「变动一次、缓存换一份」，等于缓存永不命中；agent 一次产出连写几个文件就触发好几次全量扫描。现在按 500ms 分桶，同一窗口只重扫一次，代价是最多 500ms 陈旧。

### 零点六、文件卡的文件名不再是「白纸上的白字」（老板当天反馈）

文件卡的预览是白纸黑字（那是文件内容本身，不能染），名字也顶在同一片白里就找不着了。图片卡不受影响 —— 缩略图本身就是识别锚点，名称保持原样。

- 只在**非图片**卡片上给文件名加一条**淡底标签**：14% 透明度的格式色打底 + 1px 同色描边 + 加粗字，标题从正文里浮出来。
- **按格式分色**：文档蓝、图纸橙、PDF 红、表格青、视频紫、音频品红、其他灰。
- 文字色用「格式色 62% + 正文色」混合，亮色主题自动压深、暗色主题自动提亮，不维护两套主题。
- 只加 class，**DOM 结构与预览逻辑一个节点都没动**，省略号、悬停全名、点击预览全部保持原行为。

### 零点七、文件卡「有的有预览、有的没预览」修好了（老板实测反馈）

同一屏里 md / dxf 有预览，txt / dwg / scr 只剩占位；全局资产的「文件」更是一片占位。两个原因：

- **路径判定写错（主因）**：配置里的根写成 `G:/DSH产出`（正斜杠），而 `path.resolve()` 给出 `G:\DSH产出\...`（反斜杠）；`isInside()` 拿两种形态直接做前缀比较，恒判「不在根内」，于是 raw / preview 请求全部 404。改成先统一分隔符再比较，并保留 `G:/DSH产出` 不误吞 `G:/DSH产出X` 的边界。这一条同时把**全局资产的文件视图**一起修好 —— 它走的是同一条读取链路。
- **文本预览漏了脚本类**：`.scr`（AutoCAD 脚本）、`.lsp`、`.bas` 补进文本预览，卡片直接显示前几行，不再只给一个大字母占位。

实测：当前对话文件视图 89 项、全局文件视图 120 项，修复后**逐条可读率 100%**（修复前相对根路径全 404）。

### 零点八、文件视图彻底统一：预览 + 类型 + 快捷按钮（老板实测反馈）

老板截图：文件标签页里一半是带预览的新卡、一半还是「只有类型和两个按钮」的老卡；全局资产的「文件」一个预览都没有。

真因不是预览坏了，是**同一个标签页里跑着两套卡片**：

- 「本次产出 / 引用资料」两个分区用的是预览卡，所以那十几张有预览；
- 当前对话的扁平网格与全局分组网格用的是老文件卡 —— 它**根本没有预览区**，只有类型徽标和按钮。

统一做法：

- 文件视图一律走同一张预览卡：文本（md / txt / csv / scr…）出前几行正文、图纸（dxf / dwg）与 PDF 出真图、其余（docx / xlsx / skp / zip）出「大字母 + 点击预览」占位。点卡片任意位置都能开预览，不再有「一块白板什么都没有」。
- 老卡上要保留的东西全部补齐：**类型徽标**（MD / TXT / DWG…，与名称同一行）、**写进输入框**、**复制文件**、**打开位置**（📂 靠体积行右端）。
- 文件卡根节点从 `<button>` 换成 `div[role=button]`（按钮不能嵌套按钮），Enter / 空格仍可打开预览。
- 尺寸信息改成对文件有意义的口径：图片看像素尺寸，文件看「体积 · 时间」。
- 阶段角标不再压住正文首行（文本预览顶部让开 26px）。
- 四个调用点（当前对话 / 全局分组 / 本次产出 / 引用资料）共用一份 `fileCardExtras`，以后不会再出现「某个视图没接上」。
- 老 `FileCard` 组件不再被任何视图使用（测试钉死 `h(FileCard` 出现次数为 0，防止某天又被人接回去）。

实测该对话文件视图 15 项（12 个文本 + 3 个 DWG），逐条可读、可出预览，0 个读不到。

### 一、文件 / 交付分区不再显示机器文件（老板实测反馈）

某个对话把整个工作目录 present 进来（400 个文件：py×115、json×43、pyd×36、dll、exe、chm…），想要的 dwg/dxf 被彻底淹没。资产台是给人看的：

- **Host 文件画廊白名单去掉机器文件与配置文件**：.log / .json / .jsonl / 代码与脚本（py js ts ps1 sh bat sql ipynb 等）/ 配置（yaml yml xml toml ini cfg 等用户看不懂的）不再进扫描结果；保留文本 / 表格 / 文档 / 压缩包 / 图纸（dxf dwg skp 3dm）/ 快捷方式。
- **前端交付 / 引用分区加机器文件黑名单**：交付项不走 host 白名单（原样下发、前端分流），黑名单再挡一道 —— 代码 / 脚本 / 二进制 / 配置（yaml yml xml toml ini cfg conf plist properties reg 等）/ 模型权重（onnx safetensors ckpt pth gguf）/ 锁文件（dwl dwl2 skb）/ 临时备份一概不进面板。
- 效果实测：400 交付的对话，文件视图从 400 张卡降到 62 张，全是 skp / md / dxf / dwg / txt 等用户文件。

### 一·五、资产展示需求对齐（2026-12-03 老板拍板）

- **不再固定目录限定**：历史对话在产出根外的明确产出（present / 写出 / agent 读过 / bash 提及且会话期间新出现）并入各自对话组 —— 产出跟对话走。
- **「agent 所有产出即时列举」**：会话工作目录里「新出现 + 日志零提及」的文件不再算产出（老板自己放进工作目录的 WeightMap / 贴图不再混入）；有日志证据的（哪怕只是 agent 读过）都算。
- **引用标注**：agent 读取 / 引用的原有资产在面板标「引用」。
- **产出根内无归属文件**按「素材」展示；产出根外无关联文件不展示。
- session-index 磁盘缓存升 v3（证据尺对齐后旧缓存自动重建）。
### 二、换机适配（2026-12-03）

- trim.js / http.js 不再写死旧机 G 盘 ffmpeg 路径：环境变量 DSH_GALLERY_FFMPEG 优先 + C/D 盘常见位置 + PATH 兜底；http.js 删除重复的第二份 findFfmpeg。
- 测试不再硬编码旧机路径（按 import.meta.url 推算仓库根）；缺 ffmpeg 的机器只跳过真链路用例，不再整文件崩。

### 三、1.6.9 后的 12 个未发版提交（按主题）

| 主题 | 内容 |
|---|---|
| 统计口径 | 顶部统计与全局分组把「本次产出」算进去（当前对话不再 0/0） |
| 分区 | items 为空时不再吞掉「对话交付」分区；产出与引用分家；会话内新出现文件算产出 |
| 交付卡片 | 右键「复制文件 / 打开所在位置」；产出根外文件也能删除 |
| 图纸预览 | DXF/DWG 渲 SVG（ezdxf + accoreconsole）；PDF 渲 PNG 多页内联（pypdfium2）；卡片直开不再给 .tmp 写页 |
| 清晰度 | 缩放改布局尺寸驱动（不再 transform 拉缩略图），上限 20 倍，PDF 渲染 4 倍 |
| 杂项 | 自查截图移出仓库 |

### 四、往对话产出目录拷入 / 删除文件，面板即时跟着变（2026-12-03 老板实测）

老板把自己找的素材拖进对话产出目录，资产台要等十几秒才出现；删掉一张也不消失。他以为「定时刷新早该取消了」，事实是两条都在：每秒一次的 `changes` 只问版本号（变了才重取，不扫盘），而真正把界面救回来的是那条 15 秒兜底整表刷新 —— 它在替一个真正的漏洞兜底。

漏洞在监听范围。变动追踪器只在插件启动时给三个配置产出根挂了 `fs.watch`；「对话即根」新引入的虚拟根（对话在根外干过活的目录，例如 `I:\DSH\餐饮店布局方案`）从来没人盯，所以拷入 / 删除都不产生任何事件。

- **虚根清单回传宿主**：扫描结果新增 `outsideDirs {sessionId, dirs}`，宿主在每次列表扫描后 `syncExtraRoots` 热插拔递归监听；换对话整体替换，不留旧目录白烧 IO。
- **键与扫描器同形**：动态根里的文件解析成 `@@delivery@@<encodeURIComponent(绝对路径)>`，归属直接取该目录的会话，与 `scan.js` 完全一致 —— 标签、隐藏、媒体路由的键才对得上。
- **缓存键带变动版本号**：不带的话 4 秒内的旧缓存会把「刚变过的目录」原样返回，看着就像没刷新；同时给列表缓存加了过期淘汰与 16 条封顶，避免新键维度把内存撑大。
- **兜底 15s → 60s**：监听补齐后兜底不必高频；它只负责网络盘 / 同步盘漏报时自愈，不必每 15 秒重解一次会话日志。
- **拒收高危目录**：盘根、Windows / Program Files / AppData、node_modules 之类一律不递归监听。

实测（真实会话 `1d3ec680`）：虚拟根识别到 `I:\DSH\餐饮店布局方案` 与 `H:\餐饮-工作文件\1130-刘大勇-广济街店`，放文件 **56ms** 收到新增信号、删除 **58ms** 收到删除信号；新增 8 条回归测试锁住这条链（含「缓存键必须带版本号」）。

## v1.6.9 · present 过的图立刻出现在产出台（2026-12-02，未发布，内容已并入 1.7.0）

> 改了 Host + 前端，**需彻底退出 DSH（含托盘）重开**。1.6.8 的对话交付分区、1.6.7 的乱码路径复原、1.6.6 的框选与静默重试都在。

1.6.8 已经把技能 `present` 出去的文件收进「对话交付」分区，但老板反馈「对话里明明列出了产出路径，产出台还是没显示」。

根因不在扫描：宿主能正确认出 3 张交付图。坏在刷新链 —— 变动追踪器只用 `fs.watch` 盯着 G 盘的两个扫描根，而交付图在 I 盘工作目录里，`present` 不产生 G 盘磁盘事件；前端每秒问一次「变了没」，答案永远是 `unchanged`，面板就卡在打开那一刻的空结果上。另外列表缓存键不含交付指纹，就算手动刷新，4 秒内也会命中旧空快照。

这版把三处接起来：

- **轮询带上当前会话号**：前端 `changes` 请求带 `sessionId`；
- **宿主数交付条数补变动信号**：按会话日志里 `deliverables/presented` 的条数算指纹，条数增加就 bump 一条无归属变动，前端据此走整表重取；计数按日志 `mtime + size` 缓存，日志没长就不重复解压；
- **列表缓存键带上同一指纹**：`present` 之后即使立刻刷新，也不会读到旧空快照。

基线按会话号单独存，和按日志文件路径存的计数快照分开，避免多会话互相串扰，也避免基线被缓存淘汰后漏报。

> 口径提醒：对话里 `read_image` 读取的参考图不是产出，磁盘上也不存在，按设计不进资产台；资产台只收真正落盘、且属于交付或产出的文件。

## v1.6.8 · 技能交付的图能看能用 + 渲染完视频立刻出现（2026-12-01）

> 改了 Host + 前端，**需彻底退出 DSH（含托盘）重开**。1.6.7 的音频识别、框选、静默重试都在。

这一版修的是「明明已经产出，资产台却像没看见」的最后两种形态：一是技能目录里 `present` 出去的图，二是渲染命令落盘但结果里只有日志路径的 mp4。

### 一、新增「对话交付」分区：present 过的文件也进资产台

技能（例如 `lanshu-create-ai-presenter-video`）用 `present` 展示的文件，过去只在对话正文里，资产台不收。现在读会话记录里的 `deliverables/presented`：只要是真实存在的文件，就算它在产出根之外，也单独进「对话交付」分区，用 `@@delivery@@` 前缀做唯一键，不参与产出根拼接。

这条只读路由靠**本次交付过的绝对路径白名单**：只有本次真的 present 过的路径能读，未登记的路径一律 404，不会变成任意文件读取口。

### 二、交付卡片不再是死的：放大、引用、标记都能用

上一版把交付卡片做成纯只读，结果老板反馈「左右键点击都没反应」。这次改成：

- 双击卡片：把「文件名 + 绝对路径」写进对话框输入框（引用草稿，**不自动发送**）；
- 单击 / 回车：在面板内打开查看器，放大看图、音视频直接播，不跳外部窗口；
- 右键：安全菜单，保留查看 / 引用 / 粘贴，删掉删除 / 隐藏 / 移动 / 改标签等危险操作 —— 交付物只能读和引用，不能就地改。
- 尺寸占位：文件读不到宽高时显示「尺寸未知」，不再显示 `(w) × (h)` 这种占位符。

### 三、渲染命令没写文件名，视频也能立刻出现

`p4-v8` 那次渲染，命令结果只有「日志: …\finalize.log」和「share: 12.1 MB」，**一个 mp4 名字都没打印**；命令里又是 POSIX 写法 `cd "/g/DSH产出/p4-v8"` + 相对目录 `outputs`，旧扫描只认「结果里的裸文件名 + 清单绝对路径」和 Windows 绝对路径的 `cd`，两条路全落空。视频躺在磁盘上，资产台等到助手 `present` 把绝对路径写进日志才突然显示。

现在 `host/scan.js` 只认命令工具里**明确 cd 过的目录**（POSIX / Windows 都认），按命令时刻 **±30 分钟**扫这个目录里的真实媒体，按精确路径并入资产；子会话同样接上。交付前标「过程稿」，交付后自动升「成片」。依旧不做无条件目录级放宽，老文件不会被误吸。

真实日志对照（截在 21:49:55 交付前）：补丁前 1 条（此前已交付的 v10 share），补丁后 6 条全在（v8 share / master、v10 share / master 及两条 renders）。

### 四、这一版改了哪些文件

- `client.js`：对话交付分区渲染、交付卡片查看器 / 双击引用 / 安全右键、尺寸未知显示；
- `host/scan.js`：`extractPresentedDeliveries()` 对话交付扫描、命令工作目录识别 `extractCommandWorkDirs()` / `mergeCommandWorkMedia()`、交付图宽高读取；
- `host/http.js` / `host/media.js`：绝对路径白名单只读路由；
- 测试新增 `presented-deliveries.test.mjs` / `delivery-readonly.test.mjs` / `delivery-section-ui.test.mjs` / `command-work-dir-media.test.mjs`，全量 **536/536** 通过，行尾合规，四处安装逐字节一致。

## v1.6.7 · 脚本自己写的音频，现在真的能看见（2026-11-29）

> 只改了 Host，**需彻底退出 DSH（含托盘）重开**。前端一行没动，1.6.6 的框选 / Esc / 超时重试都在。

这是我第二次修「生成完看不见」。上一版（1.6.6）修的是**面板不刷新**，这一次是**文件根本没被认成本对话的产出**。两件事完全不同，所以 1.6.6 装上也照样看不见。

### 一、为什么又看不见：路径先被弄坏了

老板把配音和音效生成完，「当前对话」还是 15 条老素材，磁盘上躺着三个新文件：

- `story/audio/narration.wav`（4.9 MB）
- `story/audio/narration_raw.mp3`（611 KB）
- `film/assets/audio/sfx.wav`（20.4 MB）

拉开会话日志看命令结果，路径长这样：

```
G:\DSH????\p3-deliver\film\assets\audio\sfx.wav peak -25.0 dBFS
```

`DSH????` 里的四个问号不是省略号，是四个 `U+FFFD`。脚本在 Windows 的 GBK 控制台里 `print` 中文路径，宿主按 UTF-8 收：`产出` 两个字的 GBK 字节 `B2 FA B3 F6` 一个都解不出来，就变成四个替换符。

资产台靠「日志里的绝对路径」认文件。路径坏了 → `stat` 失败 → 这个文件对任何对话都不成立 → 既不属于当前对话，也不进历史池，直接消失。另一条命令更干脆，只打印了 `narration.wav: ok`，连目录都没有，精确配对同样无从下手。

### 二、三条补救，判据一步没松

1. **乱码路径复原**（`repairMojibakeMediaPath`）：坏段只出现在目录名上，后面的相对尾部是完好的 —— 丢掉坏段，把尾部依次拼回每个扫描根。拼错的结果会被 `stat` 与时间窗口挡掉，不会误收。
2. **裸名兜底**（`buildBareMediaIndex`）：命令结果只有文件名时，在扫描根里建「文件名 → 路径」索引找它。实测 3143 目录 / 38632 文件 / 425 ms，模块级缓存 60 秒。
3. **索引必须能被新命令打破**：索引只在「建立时间 ≥ 命令时刻」时复用，否则刚生成的音频会被 60 秒旧索引挡住 —— 那就还是「生成完不出来」。这一条不做，前两条等于白写。

三条都仍然只收 **mtime 与命令时刻相差 30 分钟内的真实文件**，不做目录级放宽，不会把同目录的历史素材一起吸进来。

### 三、实测

同一份 97 MB 真实会话日志（`session-8ac43b47`，`G:\DSH产出` 工作区）：

- 补丁前：当前对话 15 条，今天三个音频一条不在；
- 补丁后：**25 条**，`sfx.wav`、`narration.wav`×3、`narration_raw.mp3`×2 全部出现，连 11-27 第二期 V2 漏掉的旁白也一起补上。

`narration.wav` 显示三个，是同一份料在 `story/audio`、`film/assets/audio`、`第三期交付` 三个目录各存一份；按「同名不同路径互不影响」各自保留，卡片上标出目录。

扫描耗时 1.9 s → 2.3~2.6 s（索引 0.4 s，60 秒内复用）。

### 四、配套：让脚本别再输出乱码（环境侧，不属于包内容）

资产台现在能容忍乱码，但日志本身还是乱的，读着难受。本机已做两件事，建议保留：

- 用户级环境变量 `PYTHONIOENCODING=utf-8`；
- 产出脚本入口加 `sys.stdout.reconfigure(encoding='utf-8', errors='replace')`。

两件都做之后，脚本打印的中文路径就是 UTF-8，日志里不再出现 `????`。

### 五、这一版改了哪些文件

- `host/scan.js`：新增 `repairMojibakeMediaPath` / `buildBareMediaIndex` / `extractLooseMediaEvidence`，`mergeResultMedia` 改 async；
- `tests/result-media-mojibake.test.mjs` 新增 7 条（含「只有路径、没有文件名」这个坑）；
- 全量 **512/512** 通过，行尾全部合规，四处安装位置逐字节一致。

## v1.6.6 · 生成的音频不再「看不见」+ 切视图不闪红字 + 批量框选 + Esc 收手（2026-11-27）

> 改了 Host + 前端，**需彻底退出 DSH（含托盘）重开**才全部生效；只验前两项的话 Ctrl+R 就够。

这一版没有新功能，全是「手动起来才知道别扭」的地方：一个是我自己上一版弄出的回归，其余四件是老板一天里连着提的手感问题。

### 一、音频已经生成，资产台却不显示（修 1.6.5 的回归）

老板 11-26 半夜截图来问：「我刚才已经用 edge-tts 生成了 9 段配音，资产台没见显示，是 BUG 没修好吗？」
截图里「当前对话」只有 3 条老 MP4。

**真因不在扫描口径**，是 1.6.5 自己引入的前端回归：

- `index.js` 的 `sessionOfPath` 只查 `dsh-gallery-frames.json`，Agent 新写进磁盘的 mp3 查不到归属 → 变动记 `sessionId = ''`；
- 原设计是「无归属变动 → 前端退化成整表 refresh 兜底」，注释里写明了；
- 1.6.5 加「历史资产池也收起」时，`client.js` 把 `''` 映射成 `'__history__'` —— 正好和真正的历史池撞在同一个键上，被 `tuckedRef` 一起过滤掉；
- 于是 `activeChanged` 为空 → 这一轮只 `changesAck`，**既不局部刷也不整表刷** → 面板永远停在旧数据，而磁盘上文件确实在。

做法（纯前端）：`keyOfChange` 把 `''` 改成永不进 `tuckedRef` 的 `'__unknown__'`；
`canPartial` 仍要求每一条都有明确 `sessionId`，于是无归属变动自然落到
`if (!canPartial) { void refresh(); return }` 走整表刷新。已隐藏 / 已归档 / 历史池自己的变动照旧只 ack，不多发一次请求。

同条件对照（补丁前后各跑一次真实扫描）：当前对话 media 都是 `total=24`、都含那 9 个 mp3 ——
**扫描一直是好的**，坏的是「扫到了却不刷新面板」这一层。

### 二、切视图偶发红屏「扫描超时」

老板 11-27 截图：「全局资产，切换当前资产，或者其他对话经常弹出这个，5-6 秒后界面恢复。」

先量后改，没有直接调超时阈值：

- 稳态单次 `scanGallery` **100–200 ms**；切进 26.5 MB 的超大会话日志 **0.6–1.8 s**；6 个视图并发全做完 **444 ms** —— 不是扫描慢。
- 12 秒是前端 `HOST_TIMEOUT_MS` 的**硬超时**。宿主是单进程事件循环，同时扛着 AI 生成、每秒 `changes` 轮询、图片请求；偶发排队过 12 秒 → 前端 abort。
- 真正难看的是处理方式：一超时就 `setView({ status: 'failed' })`，把**已经正常显示的整个列表清空成红字**并逼人手点「重试」；下一轮轮询成功又自己恢复 —— 正好是「弹出 → 5–6 秒自己好」。
- 「当前对话」视图 `canPartial` 恒为 false，任何变动都整表 `refresh()`，再叠上没有并发去重，把偶发放大成「经常」。

做法（纯前端，后端与 12 秒阈值一个字节没动）：

- 新增 `callHostListWithRetry`：`list` 超时先**静默退避重试** 2 次（1.2 s / 2.4 s），**期间完全不碰 view**，旧列表照常显示、平滑替换；三次都超时才交回上层按原逻辑报失败页。
- `refresh()` 加 `refreshInflightRef` **并发去重**，同一时刻只飞一个 list，堵住轮询叠加。
- 失败页、文案、样式一律不变 —— 那是宿主真卡死时唯一该让人看见的画面。

### 三、批量选择支持按住左键框选

老板原话：「当前在批量选择下，按住左键拖动会直接拖动图片，把这个劲用掉，改为按住鼠标左键拖动出现框选，选框碰到的都被选中。」

原因：卡片包装层写死 `draggable: true`（为「拖到对话」服务），批量模式没有关掉，浏览器原生拖放先把 pointer 手势抢走了，框选根本没机会出现。

做法：

- `draggable: !batchMode`；并在 document 捕获层按 `[data-gallery-batch="1"]` 再兜一层 `preventDefault`，连 `<img>` 的原生拖拽也一并挡住。
- 新增 `beginMarquee`：`dg-body` 上 `onPointerDown` 起手，document 捕获阶段跟 `pointermove / pointerup`；**部分相交即选中**。
- 选框几何**绝不进 state** —— 分组视图上千张卡片，每帧 `setState` 会卡死；直接写 DOM style，只有「命中集合签名变了」才 `setSelected` 一次。
- 起手时把卡片矩形一次性缓存成**内容坐标**（`rect − bodyRect + scroll`），框选期间列表滚动也算得对。
- 每次重算都从起手时的 `base` 快照重来 → 拖回去能自动撤掉本次框到的，不会越拖越乱。
- `marqueeClickGuardRef`（now + 600 ms）吃掉框选结束那一下 click，否则起点那张卡片会被反选。
- 排除：非左键、`pointerType !== 'mouse'`（触屏走原生滚动）、卡片上的小按钮、滚动条区域。

### 四、卡片上任意位置都能起框 + 拖到边缘自动滚动

老板反馈：「这个起点落在空白处选框才生效，操作不友好，空白占比很小，加上拖到边缘自动滚动。」

真因挺讽刺：起手过滤写了「命中 `button, a, input, textarea, select` 就 return」，本意是让开卡片上的小按钮，
而三类卡片的根节点**本身就是 `<button class="dg-card">`**（为键盘可达）—— 整张卡片被当成路人推开，只剩卡片缝隙能起手。

做法：

- 命中 button 后**多看一层**：是 `.dg-card` 就放行；小按钮另用
  `[data-gallery-label-edit] / [data-gallery-card-check] / [data-gallery-card-copy-file] / [data-gallery-grab-frame]` 精确排除。
- 边缘自动滚动：`requestAnimationFrame` 自驱，上下各 44 px 感应区，越靠边越快（`MAX_STEP = 26`/帧）；
  `scrollTop` 不变（到顶 / 到底）自动停；`onUp` 里 `cancelAnimationFrame`。`step` 先判 `moved`，避免一次单击就空转起帧。
- 真实 Edge headless 验（起点**故意**落在第一张卡片本体，320 px 容器 48 张卡片）：`sel=12 top=95 boxH=372`
  —— 卡片起框、自动滚动、命中随滚动增长三者同时成立。截图 `G:\DSH产出\2026-11-27-框选自查\框选-自动滚动自查.png`。

### 五、Esc 退出批量并清空选择

- 语义与批量条「清空选择」按钮**完全一致**：`setSelected(new Set()) + setBatchMode(false)`，不是只清选择把模式留着。
- 让位：文件里已有 8 处 Esc（大图 / 标签弹窗 / 删除确认 / 右键菜单 / 涂抹 / 批注输入 / 对比…），**全部只 `preventDefault`、不 `stopPropagation`**，
  所以新监听自己查 `[role="dialog"], [role="alertdialog"], .dg-ctxMenu` 有没有开着 —— 开着就先让它；输入框里（`isTypingTarget`）也不理会。
- 生效条件是 `selectMode = batchMode || selected.size > 0`：退出批量但选择还留着时，Esc 同样能清。
- 顺带堵一个坑：框选的 document 监听不随重渲染摘除，Esc 中途退出会留下一个还在画、还在自动滚的框 →
  新增 `batchModeRef` 每帧回写，`paint()` 与 `step()` 开头各判一次（不画、且把框 `display: none`，`step` 直接 return）。
- 「清空选择」按钮补了 `title` 提示「…（也可以直接按 Esc）」，否则这快捷键藏得太深。

### 六、命令结果里的媒体文件进精确白名单（健壮性，非上述修复）

11-24 的 `extractCommandMediaDirs()` 只认「命令里 `cd 绝对路径` + 媒体通配符」。当脚本把输出目录写在
Python 正文里、命令行只有 `& $py "...\02_tts.py"` 时，这个目录就记不上。

新增 `extractResultMediaFiles()`：从 `tool/call` 对应的 `tool/result` 里取「裸媒体文件名 + 清单绝对路径」，
拼成**精确文件白名单**（不是放宽到目录），只收 mtime 与命令时刻相差 30 分钟内（`RESULT_MEDIA_WINDOW_MS`）、
落在产出根内、真实存在的媒体文件；主日志与子智能体日志都接入。

真实 4.3 万行会话日志实测：100 个候选精确文件 → 过滤后正好 9 条（全是本次的 `s1.mp3`~`s9.mp3`），历史批次 **0 误吸**。
刻意不做目录级放宽 —— 那会重演 11-15「3 张变成 217 张老图」。

### 七、两条排查教训（写下来免得下次再踩）

1. **探针的 `sessionId` 必须带 `session-` 前缀**。会话目录名是 `session-<uuid>`，传裸 uuid 会 `session-not-found`，
   扫描全跳过、返回 0 条，看着就像「扫不到」。我第一轮就是拿错参的探针，误判成「11-24 的补丁口径太窄」。
2. 凡「数字不对 / 不显示」，先核**探针参数**与**进程启动时间**，再用备份版代码做**补丁前后同条件对照**，
   证据闭合之后再动代码 —— 否则容易修一个不存在的 bug，还把真的那个留着。

验证：全量 **505/505**。新增 `tests/unknown-change-refresh.test.mjs`（5 条）、
`tests/result-media-files.test.mjs`（5 条）、`tests/list-timeout-retry.test.mjs`（5 条，含真跑退避重试与取消）、
`tests/batch-marquee-select.test.mjs`（11 条，把 `beginMarquee` 从源码里扒出来注入假 DOM 真跑）、
`tests/batch-esc-clear.test.mjs`（6 条，把 `onKey` 原码扒出来真跑）；更新 `tests/tucked-groups.test.mjs`
（原断言锁死了错误的 `'' → '__history__'` 映射）与 `tests/native-drag.test.mjs` 的 N7（原断言锁死「卡片必须可拖」。
现在改成「非批量模式可拖、批量模式必须让位」）。渲染冒烟与 hooks 两关在列。

## v1.6.5 · 两个合集 + 按需刷新 + 共用角标收得起 + 右键直达对话（2026-11-25）

> 改了 Host + 前端，**需彻底退出 DSH（含托盘）重开**，Ctrl+R 不够。

### 一、卡片上标出「共用 N 个对话」

老板原话：「组头显示了『共用 N』，在列表里就应该标注出来哪几张是被共用的。」

- `host/groups.js`：给每条明细打 `sharedWith`（这张图一共被几个对话记着）。
  仍然在 `slice(0, maxPerGroup)` **之前**、按**全量**算 —— 前端每组只拿 60 条，
  自己数会把大组全部显示成 60。
- `client.js`：卡片文件名上方加一行紫色小字 `共用 8 个对话`（与「同名 2 份 · 目录」的
  琥珀色错开：同名是两份真文件，共用是同一个文件，两件事）。悬停给出完整口径。
- 实测：`Chief` 组 143 张 → 共用 **136** 张（与 27 个对话）。

### 二、隐藏对话合集

老板原话：「对话列表太多了，不方便管理。」

- `host/settings.js`：新增 `hiddenSessions`（只存 sessionId），配
  `readHiddenSessions` / `writeHiddenSessions`。**只记 id，不移动、不删除任何文件，
  也不改会话状态** —— 隐藏 ≠ 删除，助手照旧能搜到这些对话的资产。
- `host/http.js`：新增只写这一个字段的 op `setHiddenSessions`，走 **add / remove 增量**
  （整表覆盖会在两处界面同时操作时互相抹掉）。
- `host/scan.js`：全局视图的返回体带上 `hiddenSessions`。**后端不过滤** ——
  分区在前端做，点一下立刻生效，不必为一次隐藏把全库扫描（约 6 秒）重跑。
- `client.js`：
  · 全局资产里**右键任意对话行** → 「隐藏当前对话」，该行立刻移进列表底部的
    **「已隐藏对话 N 个」**折叠合集（默认收起）；
  · 合集里**右键** → 「在全局列表显示」，放回原位置；
  · 先改界面再写盘，写盘失败会自动退回并提示，绝不让人以为存住了；
  · 「历史资产」池没有真实对话，不给这个入口。

### 三、已归档对话单独成合集（老板 22:29）

- 归档认**宿主官方字段** `global.archivedSessionIds`，组上的 `sessionState === 'archived'`；
  全局资产底部多一个 **「已归档对话 N 个」**折叠合集，与「已隐藏对话」并列、各自独立。
- 既归档又被隐藏的按**隐藏优先**只进隐藏合集，同一个组不会在两个合集里出现两次；
  「历史资产」池不参与归档/隐藏分区。
- 归档是宿主的状态，本版**只读不改**：不移动文件、不改归属、不动标注，
  组头原有的「已归档」徽标与「打开对话」入口照旧保留。

### 四、收起的对话默认继承上次扫描结果，点开才刷一次（省资源）

老板原话：「为减少卡顿和资源占用，已归档 和 已隐藏 的资产默认继承上次扫描结果，
只有点开对应对话才激活当前对话的一次刷新。」

**为什么要改**：每秒的 `changes` 轮询会对每个变动组调 `groupMore`，
而 `groupMore` 的 10 分钟缓存一旦过期就触发 **一次全库扫描**（本机 6941 张 / 约 5.8 秒）。
收起来的组照样被轮询，等于反复为看不见的东西扫全库 —— 这才是卡顿的大头。

- `client.js`：渲染体每帧把「收起组」（归档 + 隐藏）的 sessionId 回写进 `tuckedRef`；
  轮询先按它过滤，这些组的变动**既不 `groupMore` 也不整表 `refresh`**，只把版本号 ack 掉。
  若一批变动全是收起组，这一轮直接结束，连一次网络请求都不多发。
- `client.js`：点开某个收起组时，才对该组发 **一次** `groupMore({ force:true, limit:5000 })`，
  局部替换这一组的明细；同一组在一次会话内只自动刷一次，反复折叠展开不会重复扫。
  拿不到新数据时**保留上次那一份**，绝不把整组抹空。
- `host/http.js`：`groupMore` 认 `force:true` → 绕开 10 分钟缓存真扫一次并回写缓存；
  否则「点开刷新」拿到的还是旧快照，等于没刷。
- **历史资产池同样处理（老板 23:07）**：它 3000+ 张、比任何单个对话都多，却没有
  `sessionId`。现在统一用 `__history__` 键收进 `tuckedRef`：轮询把无归属变动也一并
  过滤掉，点开「历史资产」才发一次 `force:true` 全量刷新；刷新时用主列表同一把尺子
  （`props.sessionId`）扫描，后端 `groupMore` 的 `keyOf` 也认这个键。
- 边界：用户手动点顶部「刷新」仍是全量（那是显式动作，不算「默认」）；
  若某视图里历史池没被收起，无归属变动仍走整表刷新兜底。

### 五、修 1.6.4 的一个显示坑（重要）

**现象**：装了 1.6.4 但没重启 DSH 时，`Chief` 的 `共用` 显示成 **60**，实际是 136。

**原因**：`host/groups.js` 是启动之后才写进磁盘的，Node 早已把旧模块读进内存
（此时它还没有 `sharedCount`），前端拿不到宿主数字就退回「按已加载的 60 条现算」——
凡是超过 60 张的组，共用数必然被截在 60。全库 55 个真实组里有 16 组受影响。

**本版处理**：卡片标注一律用宿主下发的 `sharedWith`；并给渲染冒烟测试补了一条
「全局分组 + 归档/隐藏两个合集」用例 —— 原来只渲染空状态，分组那一大块代码一次都不会执行。
以后再遇到「某些数字看着不对」，先比 `DSH 进程启动时间` 与 `host 文件 mtime`。

### 六、为什么本机的共用数会这么高（口径澄清，22:45 实测修订）

共用 = **同一个文件**（同一 `relPath`）被 ≥2 个对话的日志或目录记录引用。
本机偏高是因为**会话副本**：`Chief (3)`–`(9)` 在几分钟内依次创建，资产路径集合
两两交集 1146/1146，是同一段对话被复制后继续用（后续副本还越攒越多）。
注意：早先记的「日志 9,097,943 B 三份全同」只是**体积相同** —— 实测压缩日志、
解压全文、剥掉时间戳的正文 sha1 全都互不相同，抓不到所谓「日志指纹」。

**「按指纹合并对话家族」已实测否决**：严格指纹抓不到副本；退一步按资产集合完全相同
合并，全库共用件仅 1523 → 1515（0.5%），因为这些路径还被家族外的对话引用着。
共用数高是**事实不是算错**，家族化只是换「谁来数」的定义，不是纠错，本版不做。
观感问题改用第七节的「组头默认折叠」解决，列表拥挤用两个合集解决。

### 七、组头「共用 N」默认折叠，悬停才展开（老板 22:54）

老板拍板：不刺眼，但想看时还得看得到。

- 组头不再常驻 `共用 136` 这样的数字，只留一个**琥珀小圆点**（16px 虚线细圈）；
- 鼠标悬停组头（或键盘 Tab 聚焦组头）时，组头**下方**展开一行详情：
  标题 `共用 136 张` + 完整口径（与哪些对话共用、删除/隐藏会一起生效、同名不同路径互不影响）；
- 详情行走**正常流**，不用绝对定位气泡 —— `.dg-group` 有 `clip-path: inset(0 round 8px)`，
  向下浮出的浮层会被直接裁掉；撑高组则不受影响；
- 文案单位明确为「张」（英文 `files`），不再让人把 `共用 136` 读成「136 个对话」；
- 小圆点带 `aria-label`，点击 `stopPropagation`，**不会误把整组折叠**；
  卡片上的紫色 `共用 8 个对话` 保持不变（单张图口径，与组头不是一回事）。

### 八、右键直达「打开对话」（老板 23:02）

老板截图：以前必须先展开组，才能看到那颗「打开对话」按钮。现在**对话行上右键**，
菜单里「打开对话」与「隐藏当前对话」并列，不用展开就能切过去。

- 复用展开组里按钮的同一套 `openSessionById` 调用与成功/归档/未找到三种反馈，
  结果同样记进 `openResults`（标注跟着实测走，不另起一套判定）；
- 反馈改用面板轻提示（菜单关掉后没有地方挂按钮旁的 note）；找不到会话时照旧复制会话 ID；
- **当前对话不给这一项**（本来就在，和展开组的按钮条件一致）；历史资产池仍不给右键菜单；
- 「隐藏当前对话 / 在全局列表显示」两项位置与行为不变，只是菜单多了一行。

验证：新增 `tests/hidden-sessions.test.mjs` 7 条、`tests/tucked-groups.test.mjs` 7 条、
`tests/group-shared-fold.test.mjs` 5 条、`tests/group-menu-open.test.mjs` 4 条；
渲染冒烟补了归档组用例。全量 **473/473**。

### 九、重启后不再全库解压日志（老板「我的要求是不卡顿」）

老板反馈「重启后打开资产台要 10 秒左右，卡顿明显」，并要求「重启也不要全局扫描」。
这一版先做 CPU profile 找真因，没有直接照着「后台追平 / 扫描结果快照」去做：

- 实测 `scanGallery(global)` 冷启动 **7189 ms**；CPU 采样 5.65 s，几乎全耗在
  `node:zlib` 解压（31%）、`extractAssetInfo`（17.2%）、`extractSessionTitle`（10.6%）、
  `utf8Slice`（8.9%），文件 `stat` 不到 1% —— **瓶颈是反复解压并通读同一批
  `.zstd` 会话日志**，不是历史资产展示、不是响应太大、也不是目录遍历。
- 同进程热缓存只要 **136 ms**，说明「解析结果可复用」就是天花板。把扫描挪到后台
  照样烧 5.6 秒，只是卡得晚一点，属假优化，已放弃；盲从阶段写的
  `host/scan-snapshot.js` 全项目零引用，已删除。

做法：把 `buildSessionIndex()` 里「日志 → 标题 / 资产 / 目录」的解析结果，
按 `logPath + (mtime|size)` 落到 `<settings 同目录>/gallery-session-index.json`。
日志没变就绝不解压、绝不重解析；日志一变只重算那一份；`roots` 变了整表作废重算；
缓存损坏 / 版本升级自动重建。判据仍是 **mtime**，没有「快照陈旧」问题。
只在生产链路（`scan.js` 通过 `deps.cacheFile`）启用，测试直调不传则行为与旧版逐字一致。

实测（三个独立 node 进程模拟真实重启）：冷启动 **7095 ms** → 重启后 **181 / 185 ms**，
约 **39 倍**，数据完全一致（`total=6940`、`groups=56`）；缓存文件约 1.1 MB。
首次仍需建一次缓存，之后长期受益；热扫描不做任何磁盘写入。

验证：新增 `tests/session-index-disk-cache.test.mjs` 8 条（重启复用、增量失效、
roots 作废、损坏自愈、单条坏只重算一条、测试不写盘等）。全量 **473/473**。

## v1.6.4 · 共用资产标出归属（不合并、不去重）（2026-11-25）

> 改了 Host + 前端，**需彻底退出 DSH（含托盘）重开**，Ctrl+R 不够。

老板 11-25 拍板：两个对话都真用过同一张图时，**不合并、也不去重**，
但不能让人误以为数据重复 —— 要把「归属」标出来。

拍板前先核清的两条边界（这是前提，不是猜测）：

| 情况 | 删除 | 隐藏 |
|---|---|---|
| **同名但不同路径**的两份真文件 | 互不影响（删除按完整 `relPath` 走） | 互不影响（隐藏按路径记） |
| **同一路径**的共用件 | 两处一起生效 | 两处一起生效 |

改动：

- `host/groups.js`：`buildGroups` 在**全量**数据、且在 `slice(0, maxPerGroup)` **截断之前**
  统计每个相对路径的归属集合，给每组下发 `sharedCount`（本组有几张是别的对话也在用）
  与 `sharedPeers`（都是谁）。「历史资产」池不参与 —— 它没有真实归属，
  算进来会把一大批无主图误标成共用。
- `client.js`：组头分类 chips 后面加**虚线琥珀角标 `共用 11`**，悬停给出完整说明
  （同一个文件、哪几个对话在用、删/隐会一起生效、同名不同路径互不影响）。
  只在真有共用件时出现；「历史资产」池永远不标。
- 旧版后端没有这两个字段时，前端退回按已加载条目录算，不会显示成 0。

实测（本机全库 56 组）：**42 个组存在共用件**。`Chief` 系列最密集 —— 85 张全部与
其他 27 个对话共用，组头只显示 `共用 85`，名字全放悬停里（最多点 3 个 +
「等 N 个对话」），不会把组头撑爆。老板截图那两个 `DSH辅助漫剧制作流程` 组：
各 11 张共用，互相指认。

验证：新增 `tests/shared-ownership.test.mjs` 5 条。其中一条专门锁死最容易写错的地方 ——
**明细被截断到 1 条时，`sharedCount` 仍须等于 3**（前端每组只拿 60 条，
若在截断后统计，大组的共用数会被严重低估）。全量 **441/441**。

## v1.6.3 · 同名文件标出所在目录（「重复展示」其实是两份真文件）（2026-11-25）

> 只改前端，**Ctrl+R 即可生效**（不必退出 DSH）。

老板 11-25 截图：「DSH辅助漫剧制作流程」组里并排两张 `老人手部_GPT25_0.png`、
两张 `老人形象_GPT25_0.png`，看着像资产重复展示。逐条查证后**不是重复**：

- `漫剧手册分析/老人手部_GPT25_0.png`（09:43）—— 手册分析那轮从日志精确引用；
- `退订漫剧/图卡/GPT25备用/老人手部_GPT25_0.png`（22:50）—— 他自己拷的备用件。
- 两份路径不同、mtime 不同、都是**日志精确引用**过的真文件，同组内 `relPath` 无一条重复。

**问题在卡片只显示文件名**：两份同名并排时，缩略图与文字几乎一模一样，只能靠
「时间差一小时」猜。修法：

- 卡片元信息顶部加一行 **`同名 N 份 · 所在目录`**（目录取相对路径尾两段，
  如 `图卡/GPT25备用`），琥珀色，与分类角标的绿/橙/灰错开；
- **只在同一视图内出现同名时**才加这一行 —— 其余卡片视觉零变化、不变高；
- 分组视图按组算一次同名表（`countNamesOf(visibleFiles)`）传进 `cardFor`，
  不在每张卡里重算（「再显示」堆到上千张时会卡）；扁平视图（当前对话）用同一套；
- 根目录文件显示 `根目录`，不出现空括号。

验证：新增 `tests/same-name-hint.test.mjs`（真跑 `Card`，断言重名时渲染出
`同名 2 份 · 图卡/GPT25备用`、不重名不加行、未传 `nameCounts` 不崩，并锁住
两处调用都接了同名表）。全量 **436/436**。

> 说明：跨组重复是另一回事 —— 两个**同名对话**（`DSH辅助漫剧制作流程` 与 `(1)`）
> 都引用过同一批 `退订漫剧/图卡/` 素材，按 v1.6.1 定的「一张图属于用过它的每个对话」，
> 两组会各有这批图。本版不做跨组合并或去重，需要时另行决定口径。

## v1.6.2 · 导出清单能「事后还用」+ 撤销提示说清是哪个对话、哪一类（2026-11-25）

> 改了 Host 与前端，**需彻底重启 DSH（含托盘）生效**。

**1. 导出清单：不再「导完就找不回来」**
老板实测：批量导出后只有一条几秒就消失的提示，事后想再用这批清单，只能自己去
`~\.dsh\gallery-exports\` 里翻；而且多次导出的文件全叫 `交付清单_时间_全部_N张`，
混在同一个文件夹里认不出谁是谁。

- **文件名带来源**：`交付清单_<来源>_<时间>_<分类>_<N>张.csv`，来源是「全局资产」
  或当前对话标题（标题里的 `:` `?` `"`、换行都会清洗掉，超长截到 16 字）。
  不传来源时仍退回旧格式，老脚本按 `交付清单_` 前缀找文件不受影响。
- **每次导出都登记**：`gallery-exports/index.json` 记一条（来源视图 / 对话标题 /
  条数 / 分类计数 / 文件名 / 时间），最多留 200 条。索引坏掉或缺失不影响导出本身。
- **标题栏常驻「📁」入口**：点开是「导出记录」面板，按时间倒序列出历史清单，
  每条两个按钮 —— **写进输入框**（把这批清单再递给助手）、**复制路径**；
  底部是导出目录，可一键打开文件夹。换对话、隔天、重开 DSH 都还在。
- 1.6.1 及更早导的清单（没有索引）也从文件名里认出时间与条数，标「早期导出」，
  照样能引用 —— 老板目录里那 7 次 14 个文件不会再是「翻不到的孤儿」。

**2. 提示条不再被压成「一字一行」**
带按钮的提示原来是横排，一长串绝对路径 + `word-break: break-all` 被挤到 1 字符宽，
整条竖成一根柱子（老板截图）。改成上下两段：文字一行（只报文件名与条数），
按钮在下面一行、空间不够自动换行。

**3. 撤销提示说清「在哪儿撤的、撤的是什么」**
- 全局资产：`已撤销：3 个文件回到原位（全局资产 · 图片）`；
- 某个对话：`已撤销：3 个文件回到原位（对话「DSH辅助漫剧制作流程」· 图片）`——
  以前只写「当前对话」，切了几个对话之后根本分不清是哪一批。
- 跨视图按 Ctrl+Z：`这里没有可撤销的操作；最近一批在「对话「XXX」」的图片里…`

**验证**
全量 **435/435**（新增 `export-history.test.mjs` 7 条守卫，含一条防「一字一行」回归的
CSS 断言）；白屏两关通过；行尾业务文件全 CRLF、裸 LF=0。

---

## v1.6.1 · 全局对话组与「打开对话」逐条对账 + 撤销按视图分区（2026-11-25）

> 改了 Host 与前端，**需彻底重启 DSH（含托盘）生效**。

**1. 修「不在这个对话时，全局里那组只有两张」**
老板实测：全局里「DSH辅助漫剧制作流程」只有 2 张，点进该对话却有 13 张。
根因不在扫描，而在归属：一个文件只归一个对话，规则是「谁最近引用算谁的」。
只要另一个对话（这里是同名的 `(1)`）贴过同一张图，原对话的组就少一张。
11 张图卡就这样被 11-24 20:21 才开张的对话抢走 —— 而它们 13:25 就产出了。

- 改成**多归属**：一张图属于「每个用过它的对话」，分组时各入各的组。
  实测全库 3527 个被引用的文件里 1523 个被多个对话引用；组内条目总数
  6944 → 7961（+14.6%），每组仍只渲染 60 条，滚动到底再取下一批。
- 归属判据补一档「用过的目录 + 时间窗口」：文件落在该对话用过的目录里、
  且 mtime 晚于对话开始，即算它用过（**只看 mtime，不看 birthtime** ——
  跨盘复制会把创建时间变成复制时间，实测正是这条让图又被抢走一次）。
- 截帧 / 粘贴登记（frames.json）仍是最硬证据，排最前。
- 手动标签同步到每个副本，否则同一张图在两个组里分类不一致（实测量到 1 张差异）。
- 出组顺序不变：当前对话置顶、历史资产兜底。

**2. 修「Ctrl+Z 跟当前看的地方无关」**
以前撤销就是一个先进后出的栈，按删除倒序撤 —— 在 A 对话按 Ctrl+Z，
可能把 B 对话刚删的东西搬回来。现在每批操作记下它发生在哪个视图
（全局资产 / 某个对话 / 图片·文件·音视频各自分开），Ctrl+Z 只撤**当前视图**里的那一批；
当前这里没有就直说「最近一批在『全局资产』里，切过去再按 Ctrl+Z」。
成功提示也带上归属：`已撤销：3 个文件回到原位（当前对话）`。

**3. 带出前两版的修复**
- 每秒增量刷新漏传 `groupKey` → 服务端回空清单 → 前端拿它**整组覆盖**（1.6.0）。
- 删除先搬进回收区、可撤销；导出清单落盘后有三个入口（1.6.0）。
- 交付清单（一个内核两个出口）+ 本地登记可清除（1.5.0）。

**验证**
全量 **428/428**（新增 `group-parity-undo.test.mjs` 4 条守卫）；白屏两关通过。
本机对账：47 个非历史组里 **51/55 组**（含 `DSH辅助漫剧制作流程` 13 张、
`产线测试快速反馈 (1)` 21 张）与打开对话的张数、分类**逐条一致**。
剩 4 组是「全局只扫 3 层目录」的既有边界（深层尺寸变体扫不到），非归属问题。

---

## v1.6.0 · 删错能撤回（Ctrl+Z）+ 清单落盘有入口 + 修「其他对话资产显示不全」（2026-11-25）

> 改了 Host 与前端，**需彻底重启 DSH（含托盘）生效**。

**1. 删除改成「先搬进回收区」，可 Ctrl+Z 撤回**
以前删除是 `fs.rm` 直接删字节，任何「撤销」都只能是假的。现在删除 = 把文件搬进
`<DSH_HOME>/gallery-trash/<批次>/`，撤销 = 搬回原位（记录原产出根，多根环境也回得去）。

- 批量删除算**一步**：一次 Ctrl+Z 全部回来。
- 撤销只补「当前没有」的登记：删除时一并清掉的 marks / 手动标签 / 截帧登记，会按删除前的快照补回；但删除后你又重新做的标注**不会被盖掉**。
- 原位已有同名文件 → 记「冲突」，**绝不覆盖**（那份新的更可能是当前要用的），并在提示里说清几个冲突。
- 回收区保留 **7 天**（新设置项 `trashTtlHours`，0 = 永不清理），启动时按 TTL 清一次。
- 跨盘（资产在 G 盘、回收区在 C 盘）自动退回「复制 + 删源」，**复制失败绝不动源文件**。
- 「删除」确认框文案随之改成「移到回收区？可撤销」——不再声称不可恢复。

**2. 隐藏也能 Ctrl+Z**
隐藏只改登记不动文件，撤销就是把这批从隐藏列表里删掉。批量隐藏同样算一步。

**3. 导出清单落盘后给三个入口**
提示条（底部）现在带按钮：**打开文件夹** / **复制路径** / **写进输入框**。

- 「打开文件夹」走新 op `openExportDir`，**只认导出目录这一个位置**，不接受调用方传任意路径 —— 不给插件开「用系统程序打开任意文件」的口子。
- 「写进输入框」只写不发，写不进去就退回剪贴板。

**4. 修 bug：全局资产里「其他对话」显示不全（老板实测）**
一个 28 张的组只剩 2 张，切到那个对话又齐全。根因在前端每秒的增量刷新：

- 它发现某组有变动就去重取该组明细，但调用 `groupMore` 时**漏传 `groupKey`**；
- 服务端按 groupKey 找不到组，返回 `{ ok: true, files: [] }`（**ok 是 true**，前端以为是成功）；
- 前端拿这个空数组**覆盖整组 files** —— 那组就只剩几张没被覆盖的旧卡。

三处一起修：调用带 `groupKey` 且要全量（`limit: 5000`）；服务端缺 `groupKey` 时用 `sessionId` 兜底；空返回一律不信 —— 原本非空的组收到空数组就整表重来，不覆盖。

**验证**
全量 **424/424**；白屏两关（`hooks-tdz` + `client-render-smoke`）通过；新增 `group-refresh.test.mjs` 5 条守卫（漏传 groupKey、上限回退到 60、空数组覆盖整组，任一条回归立刻红）。
实测（服务端）：全库 34 组，「DSH辅助漫剧制作流程 (1)」28 张全部在盘上，分类计数 5/2/21 与逐条统计一致。

---

## v1.5.0 · 交付清单（一个内核两个出口）+ 本地登记可清除（2026-11-25）

> 这一版只**加东西**，不改任何已有交互：现有标签 / 遮罩 / 批量 / 对比全部照旧。
> 改了 Host（新增模块）与前端（批量条 + 设置区各加一处），**需彻底重启 DSH（含托盘）生效**。

**1. 导出交付清单（批量条 →「导出清单」）**
选中一批 → 点一下 → CSV 与 JSON 同时落到 `<DSH_HOME>/gallery-exports/`，同名自动加 `-2`，绝不覆盖。

- CSV **带 UTF-8 BOM**。这条不能省：Excel 双击打开无 BOM 的 UTF-8 会按系统 ANSI（中文环境 GBK）解析，中文全变乱码。
- 列：序号 / 文件名 / 相对路径 / 分类 / 尺寸 / 体积 / 修改时间 / 来源对话 / 来源视频 / 时间码 / 遮罩 / 备注（备注列可由调用方关掉）。
- 转义按 RFC 4180 走：逗号、引号、换行都整格包引号，内部引号写成两个 —— 少做一步，Excel 就会把一格拆成两列。
- **尺寸不额外读盘**：扫描结果本身带 `width` / `height` / `size`，直接取；只有缺字段的才读文件头补（`regions.js` 的零依赖解析，一次 open 同时拿 stat）。实测全库 6930 条，需要读盘的只有个位数。
- **落点刻意不在产出目录**：清单是 `.csv` / `.json`，而扫描扩展名里正好有这两类，写进产出目录下次刷新它就成了一个「文件资产」，越导越多。所以固定落 `<DSH_HOME>/gallery-exports/`。

**2. 第 5 个 Agent 工具 `gallery_manifest`（只读）**
`find / context / regions / reply` 之外新增一个：按分类或选中范围取结构化清单，带尺寸、体积、来源对话、**来源视频与时间码**、有无遮罩、反馈备注。

- 这是「收集完能驱动下一轮」的那一半：您说「把这批定稿的清单给我，然后按批注改」，一次调用就能拿到全部依据，不用手工截图或抄文件名。
- 与导出共用 `host/manifest.js` 的同一个 `buildManifest()` —— 模型读到的条数、分类计数、时间码，跟您导出的 CSV 必须完全对得上。
- 只读：不落盘、不发消息。要文件请点面板上的「导出清单」。
- 首次调用约 7 秒（全库 6930 个文件的扫描成本），之后 12 秒内复用；同一轮连问两次不会扫两遍。

**3. 本地登记（隐私）：看得见、清得掉**
设置面板底部新增一栏，把「插件到底在你机器上存了什么」摆在明面上：

- **清空浏览记录**：删 `dsh-gallery-context.json`（你看过哪几张），不影响标签、遮罩、反馈。
- **清空全部标注**：手动标签 + 截帧登记 + 反馈 + 判定标记。**要点两次**：第一下只把按钮变成「确认清空？」，并明确告知「点这一下什么都没动」。
- Host 侧是两阶段：先 `dryRun` 报出各类条数并发一个 `digest`，确认时必须回传同一个 digest，中途登记有变化就拒绝（409）—— 防「看着 3 条、删掉 30 条」。
- **只清登记文件，绝不碰任何资产文件**：`clearState` 里唯一的删除操作是浏览记录，其余四类写回空结构（保留 schema）。
- 新增设置项 `contextTtlHours`（默认 **0 = 永不自动清理**）：这是「你最近看了哪几张」的记录，自动删掉会让助手答不上「我刚看的那张是什么」，所以默认不碰，想要自动清的人自己开。

**4. 文档纠错（旧文档的错，不是新功能）**
README 隐私段原写「只有**五个**文件」，实际第六个 `dsh-gallery-context.json`（浏览记录）从 v0.10 就在写，一直没列入。
本版补齐为六个，并新增「能不能自己清干净」一行。同时把「按标签」的说法统一为「按分类」—— 插件里是四个固定分类，没有自由标签，旧措辞会让人以为能自定义标签。

**5. 显式选中的继承 / 共享资产不再被静默丢弃（交付前排障）**
批量选了 10 张、其中 2 张带「继承」角标，导出只出 8 条，而提示照样写「已导出 8 条清单」—— 用户不数一遍根本发现不了。
根因不在内核：`buildManifest()` 的两种行为都对（默认排除、`includeInherited:true` 包含），
错在两个调用方（op `exportManifest` 与工具 `gallery_manifest`）都**没把「用户在界面上手动选中」这件事透进去**，于是永远走默认排除。
现在改成：显式指名（有 `relPaths` / `selected`）就一定全导；只有「不选、按分类整批扫」时才排除，避免父子会话重复计数。
测试也补在调用方这一层（只测内核测不出这个坑，两种行为都是对的）。

**6. 全局资产里，子智能体的产出并进父对话组（11-25 老板实测报的「其他对话资产显示不全」）**
现象：全局资产里「DSH辅助漫剧制作流程」组只有 5 张，点进这个对话却有 35 张，看着像资产丢了。
根因不是扫描漏了，是**两套尺子**：

- 「当前对话」视图会把子智能体（`parentSession` 指向本会话）的产出合并进来（`resolveSessionScope` 的修法 C）；
- 全局按对话分组只认「文件属于哪个会话」，于是 8 个子会话各自成组，父对话组只剩自己亲手产的那 5 张。
  截图里那个「任务：老板已下令停止视频生 · 23 张」就是其中一个子会话。

修法：新增 `buildRootSessionResolver()`（`host/groups.js`），全局分组时把子会话归到**根父会话**，标题与创建时间用父会话的，
原始产出会话留在 `ownerSessionId` 备查（诊断用，前端不显示）。只有父会话自己也有产出（进了会话索引）时才归一 ——
否则会把子会话挂进一个不存在的空组，比现状更糟。

实测：DSH 组 **5 → 28 条**，「任务」组消失；把别的对话设为当前对话，这 28 条不再变化（以前随当前对话漂移，最少只显示 5）。
仍有 **7 条只在「当前对话」视图可见**：脚本生成 / 外部拷进来的图，日志没记录路径，只靠「用过的目录 + 时间窗口」兜底进当前对话视图；
全局按日志归属，它们落在「历史资产」组。这是既有设计边界，本版未动。

**验证**
全量 **418/418**；白屏两关（`hooks-tdz` + `client-render-smoke`）通过；
新增 `manifest.test.mjs` 15 条、`privacy.test.mjs` 7 条、`sub-session-group.test.mjs` 8 条。
实测：全库 6930 条一次导出 CSV 978 KB / 19 ms 组装 / 读盘 0 次；Agent 工具 `total 136 / returned 8 / 尺寸全部补齐`；
分组：空当前对话 34 组 / DSH 组 28 条，换任意对话当当前对话结果不变。

## v1.4.2 · 资产台：深层文件 / 脚本音频 / 分叉共享 / 反向隔离 / 缩略图兜底 + 批量操作（2026-11-25 发布）

> 相对 1.4.0 的补丁版 + 交互补充：改了 Host 扫描与前端卡片，需彻底重启 DSH（含托盘）生效。
> 线上 1.4.1（2026-11-24）只发布了本条里的第 1 项「深层交付文件保底」，`client.js` 与 1.4.0 字节完全相同；
> 1.4.2 把 11-21 起在本机热修的六件事 + 批量操作补全一次性补齐，装上才真正看到资产台的变化。

**1. 深层交付文件保底（11-21 热修）**
对话里 present 过的音视频卡若埋在第 6 层（`.../film/outputs/`），扫描 BFS 默认只走 3 层会漏掉，看着像「音视频丢了」。
现在 BFS 之后把日志明确 present/write 过的精确绝对路径直接补进候选，跳过深度限制，仍过 stat（时间 / 体积 / 隐藏）过滤；只补有记录的，不递归扫深目录、不拖慢全库。

**2. 脚本直接下载的音频能显示（11-24）**
配音 mp3 由脚本调接口直接写盘，没有 present / write / meta.path，只在命令里以 `cd "目录" + *.mp3` 出现，导致音频目录没登记、BFS 直接丢弃。
新增 `extractCommandMediaDirs()`：只认命令类工具 + 媒体通配符 + cd 到产出根内的绝对路径，把这些目录登记进 `sessionDirs`；真实文件仍过既有深度与时间门槛。

**3. 分叉会话资产按来源标记（11-24，同日按老板意见修正口径）**
宿主分叉日志会复制来源会话到分叉点的历史（`isSeeded:true` + `session/end-seed(data.inherited:true)`，其 time 即分叉点）。
新增 `parseForkBoundary()`：以分叉点为有效会话开始时间，按日志最后提及时间划分继承段与自有段。
**最终口径**：继承资产照常进主列表，混在图片 / 文件 / 音视频各自分类里，点开、引用、标记、批注、批量能力完全相同；
只在条目上带 `inherited:true`，前端给卡片加一个「继承」角标区分来源，**不再是只读隔离分组**。
删除时多一层提示：「将从源对话资产同步删除」。
主线视图里被它带走的文件同样加虚线框 +「共享」角标（全局视图的当前对话组也一样），
删除时提示「将同步删除共享对话文件」；两侧都是同一批文件，只标来源、不改交互。

**4. 主线分叉后生成的不算继承**
分叉锚点之后主线自己新产出的文件，即便被复制进分叉日志，也按最后提及时间判为自有资产，不会误挂「继承」标记；
按日志算出的绝对路径集合打标，不靠可能被拷贝改新的 mtime。

**5. 分叉后互不干扰：子会话的新产出不再倒灌回主线（11-24 晚补充）**
宿主在分叉时刻意不留「我派生了谁」：主线日志到分叉点就停了，子会话日志则把主线历史逐条复制过来。
新增 `findForkedChildren()`：按日志前缀指纹（`seq / type / time` 逐条一致）或首行 `parentSession` 反查子会话，
只收分叉点之后由 present / 写入工具明确产出的绝对路径；主线扫描（含全局视图「当前对话」组）按路径硬排除，
主线自己日志精确记录过的路径优先保留。遮罩图与半透明填充预览只在 `frames.json` 登记、不在会话日志里，
另按 `sessionId` 把这两类相对路径（含 `overlayRelPath`）一并挡在主线之外。
复制资产不做——日志里的原路径不会跟着改，复制出来的那份没人认。

**6. 新生成的图缩略图不再一次失败就永久占位（11-24 深夜）**
刚写出的图取图可能超时 / 解码失败，旧版直接钉成「无法加载」，而点开大图时文件已完整。
现在取图失败按 1.5s / 3s 退避重试两次；解码仍失败就退回原图 Blob 交给 `<img>` 显示
（查看器同款路径），并留 `data-gallery-thumb-raw` 便于回归核对。

**7. 全局资产台（分组视图）的继承 / 共享标记补齐（11-25）**
前六件事的标记只透传到了「当前对话」视图的 `items`，而资产台卡片读的是全局 `groups[].files`，导致重启后看不到角标。
现在 `allItemsSummary` 与 `buildGroups` 都透传 `inherited` / `shared`，全局分支也按子会话继承段算出 `inherited` 集合，
主线与分叉两侧在资产台都能看到同款虚线框 + 角标；回归用例改为直接断言 `groups[].files`。

**8. 批量操作补全 + 按标签圈选（11-25 晚）**
老板实测「批量选了 5 张，删除 / 隐藏 / 复制都只作用最后一张」——三处根因都是入口仍按单条取值：
右键删除 / 隐藏只看当前卡片；右键「复制文件」写死 `[ctxMenu.item.relPath]`；粘贴先读图片通道，多文件被系统剪贴板吞成一张。
现在 Host 的 `delete` / `hide` 接受 `paths` 数组逐条处理并如实回报失败项；右键在「多选且当前卡在选区里」时一律作用于整批，
菜单文案改成「删除 / 隐藏 / 复制选中的 N 个文件」，改标签同样改整批；批量条补「全选当前 / 反选」，删除确认列出文件名清单。
**按标签圈选**：图例每个分类旁一个「选」字按钮，点一次选中该分类下的全部文件（再点取消），圈完直接落到批量条上
做改标签 / 复制 / 删除 / 隐藏 —— 圈选与批量动作在同一条操作线上，不再各走一套。
路径不取前端已加载的 60 条：新增 Host 纯读接口 `categoryPaths`（只回 `relPath` 数组，**不写盘**），
全局视图复用分组缓存，当前对话视图把 `maxItems` 抬到 5000 一次取全，避免「按页翻、只选到 60 张」。

**验证**：`deep-deliverable` / `fork-session-scope` / `command-media-dir` / `tag-pick` 四组回归齐备；hooks-tdz + client-render-smoke 通过；全量 **388/388**。
四处 `scan.js` 哈希 `acb4a586…`，四处 `http.js` 哈希 `9710b7f2…`，桌面 `client.js` `703dcae7…`。

## v1.4.1 · 深层交付文件保底（修复 2026-11-21；发布 2026-11-24）

> 1.4.0 之后的补丁版：改 Host 扫描逻辑 + 前端卡片 + 文档。
> 解决「对话里 present 了音视频，但产出台的『当前对话』却显示 0 条」等问题；四项修复见上方总览。改了 Host 与前端，需彻底重启 DSH（含托盘）生效。

**现象**：对话里 present 了音视频卡（如 `kv-cache-master.mp4`），右侧「产出台 · 当前对话 · 音视频」却显示 0 条；同批浅层图片正常，看起来像"音视频丢了"。

**根因**：扫描 BFS 受 `maxDepth`（默认 3）限制。这次视频落在 `.../正式成片/kv-cache/film/outputs/`（从产出根算是第 6 层），BFS 走到第 3 层就不再深入，视频根本没进候选；而会话日志里其实有明确的 present 记录。实测 `maxDepth=3` → 0 个视频，`maxDepth=6` → 2 个视频立刻出现。

**修法**（`host/scan.js`）：BFS 之后，把「本对话日志明确 present/write 过的绝对路径」直接补进候选，跳过深度限制，仍照常经过 stat（时间窗口 / 体积 / 隐藏）过滤。只补日志明确记录的精确路径，不递归扫深目录、不猜，避免拖慢全库或扫进无关文件；已在候选里的路径按大小写不敏感去重。

**验证**：新增 `tests/deep-deliverable.test.mjs`（2 条：深层 present 视频能进画廊 + 日志未记录的深层文件不被误扫）；全量 **348/348** 通过。四处 `scan.js` 哈希一致 `826945e9…`（后续三项热修后为 `5f1a5077…`）；包内文件数仍为 42。

---

## v1.4.0 · 收口三件事：tmp 不再漏、反馈会过期、遮罩能涂（2026-11-19，未发布）

### 1. 修：落盘 tmp 一直在漏（实测 54 个 / 680 KB，漏了 5 天）
五处「写 tmp → rename」都没有失败清理：进程被杀、磁盘满、rename 撞上被占用，都会漏一个。
新增 `host/atomic.js`（`writeFileAtomic` + `sweepStaleTmp`），`context` / `feedback` / `marks` / `labels` / `frames`
统一改用它；插件启动时扫一次 `~/.dsh`，只清「本模块命名格式」且超过 1 小时的残留。
对外接口（`writeContext` / `setFeedback` / `writeMarks` / `writeLabels` / `writeFrames`）签名一个没变。

### 2. 新：反馈 7 天过期（防无限累积）
`readFeedback` **只过滤、绝不写盘** —— 守住「getPendingFeedback 纯读」这条红线（连续两次读一致 + 落盘不变）；
真正把过期项从盘上删掉的是 `sweepExpiredFeedback`，只在插件启动时跑一次。
缺 `markedAt` 的老记录**一律保留**（宁可多留，也不无故吞掉用户标过的意见）；
`settings.feedbackTtlHours` 可覆盖默认值，`<= 0` 表示永不过期。

### 3. 新：右键按住涂抹生成遮罩
- 右键**按住拖动** = 涂抹：每 4 屏幕像素采一点 → 松手按**填充区域**取外轮廓（见第 7 条）→ 带边界的半透明填充。
- 右键**单击** = 原来的逐点落点，两种方式并存、互不抢（按下先记轨迹，松手没移动才算一个顶点）。
- 松手**不立刻导出**：面板给「闭合并生成遮罩 / 清空」，还能反悔。
- 点数统一收敛到 4–20（host `saveMask` 的硬契约，超了直接 400）；alpha / RGB 契约、导出链路一点没动。

### 4. 修（老板真机实测）：涂抹一圈被误判成「面积太小」
`toNorm()` 给出的是 `{x,y}` 对象，而 RDP 用的 `polygonPointLineDist` 只按数组 `p[0]` 取值 →
距离全是 `NaN` → 整圈被压成首尾 2 个点 → 面板报「选区面积太小（点几乎连成一条线）」。
新增 `polygonXY()` 统一取值（`[{x,y}]` / `[[x,y]]` 都吃，输出保持原形态），两种形态结果完全一致。
此前 7 条涂抹测试全用数组形态，才让这个 bug 漏过去；本次补 `S8` 专测真实对象形态。

### 5. 改（老板指定）：卡面复制入口统一成「复制文件」
- **文件卡片**：按钮从「⧉ 带路径复制」（复制"文件名+绝对路径+遮罩"那段长文本）换成「⧉ 复制文件」，
  走 `doCopyAssets` → Host `copyAssets` → 系统剪贴板（CF_HDROP），与右键菜单那条完全同一条通道。
  老的长文本行为保留为兜底（调用方没传 `onCopyFile` 时仍可用）。
- **图片卡片**：右上角 ✎ 左侧新增 `⧉` 小图标（`kind === 'image'` 才出，文件卡片已有自己的按钮），
  点一下即复制文件本体，成功短暂变 ✓，失败走面板原有红色提示。
- `doCopyAssets` 现在返回 `true` / `false`，供按钮判断该不该打勾（失败不装成功）。
- 批量模式放行名单加入新图标，避免点它被当成"选中卡片"。

### 7. 改（老板真机实测）：涂抹只描「区域外轮廓」，不再描内部交叉笔迹
轨迹自相交时，SVG `<polygon>` 的描边沿**每一条边**画，内部交叉的线段也被描出来，
看着像「一堆路径」而不是「一整块区域」（填充本身一直是对的，错的只有描边）。
松手改为先按**填充区域**取外轮廓，再描边：
轨迹按 nonzero 环绕规则栅格化到 bbox 局部网格（几乎填不上时按奇偶规则补算一次，取大的）
→ 取面积最大的 8 连通域 → Moore 邻域追踪外环 → RDP 简化回 4–20 顶点。
洞与内部交叉线天然不参与，输出保证是**简单多边形**（自交次数 0）。
配套两处：
- 涂抹**进行中**只画笔迹（折线、不填充）——此刻 `poly` 还是原始轨迹，按多边形填充会从起点拉出一大片三角扇；
- 简化容差再被「短边 30%」夹一道，否则极窄选区（细长条只有 2 格高）会被整条压平。
实测：8 字轨迹 202 点 → 16 点、面积 0.183（两瓣并集），圈内来回横扫 161 点 → 18 点、面积与纯圆差 0.05%。

### 6. 改（老板指定）：文件卡片「预览」按钮 → 「写进输入框」
- 位置不变、仍是主按钮（蓝边），但点下去不再开侧栏，而是走 `writeAssetToComposer`：
  把「文件名 + 绝对路径 + 主遮罩」写进对话输入框草稿，**只写不发**；写不进就退到剪贴板并提示。
- 与**双击卡片**同一条链路（`handleCardDoubleClick`），不另造通道，附图与 toast 反馈都跟着一起来。
- 侧栏预览没丢：**点整张卡片 / 按 Enter** 仍是它。
- 按钮带 `data-gallery-write-draft` 标记；不带 `text/plain` 的旧「预览」按钮与其属性已移除。

### 验证
- 全量 **340/340**：原 310 + tmp 4 + TTL 6 + 涂抹 8 + 卡面入口 12；另更新 7 条既有交互测试以适配「右键按下不再立刻落点」。
- `node --check` 九个文件通过；hooks-tdz + client-render-smoke 通过。
- 行尾：`client.js` / `index.js` / `package.json` / `README.md` / CHANGELOG 与 host 下非例外文件全 CRLF（bareLF=0）；`host/{feedback,labels,...}` 六个纯 LF 例外按原样保留。
- 新增测试真跑：`atomic-write.test.mjs`（失败路径必须清 tmp）、`feedback-ttl.test.mjs`（纯读不改盘 / 缺 markedAt 保留 / 边界 / 关闭开关）、`smear-polygon.test.mjs`（共线压缩、拐角保真、≤20 点、面积误差 <15%）。

---

## 拖拽方案已放弃并回滚（2026-11-19 晚）

**结论：网页无法把非图片文件“拖”给外部应用，这条路机制上走不通。**

- WorkBuddy 只认 png/jpeg/webp/gif，其它类型直接抛 `UnsupportedImageMediaTypeError`；非图片必须由 `fileDrag` 拿到**磁盘真实路径**才变成 `@路径` 引用，而网页构造的 `File` 永远没有路径。
- 微信只认系统级拖放（`webContents.startDrag`），网页 `dataTransfer` 一律不认。
- 原生拖放桥与 HTML5 文件载荷并存会让 Electron 宿主崩溃（三轮实测），不可用。
- 图片拖进 WorkBuddy 本来就能用（走 uploads，不需要路径），保持原样。

连试七轮（原生桥 / 同步取字节 / 拖起自动写剪贴板）均未达成，按老板决定**放弃**：`client.js` 回滚至 `a502a785`、`tests/native-drag.test.mjs` 回滚至 `4914c83b`，未升版本、未打包、未碰 host。外部传递改用**右键复制 → 目标窗口 Ctrl+V**，图片与文件都可用。

---
## 未升版热修 · 拖到微信/外部对话失效（2026-11-19）

老板实测：从资产台拖卡片到 WorkBuddy 对话 / 微信，只出现文件名文本、收不到文件。定位到三处硬伤并修复。

### 根因
1. 原生桥 `prepare` 是异步的（fetch 字节 → IPC 写宿主临时文件 → 取图标），`dragstart` 同步栈里 `nativePrep` 常常还没就绪 → `start()` 从未调用。实证：DSH 临时目录留下 4 个 prepare 成功却没用上的 `.md`。
2. 兜底通道把「产出台·名字 ｜ 路径=G:\…」长元信息塞进 `File.name`，微信不认，退化成纯文本显示。
3. 文件卡片（MD 等）DOM 里没有 `<img>`，`syncImagePngBytes` 返回 null 就 `return`，dataTransfer 整个空掉 → 浏览器把卡片 DOM 当富文本塞进输入框（图一那个「预览 / 带路径复制」壳）。
4. `releaseNative` 只释放 `nativeActive`，没释放已就绪的 `nativePrep`，也没作废旧 token → 迟到回填、临时文件泄漏。

### 修复
- **hover 预取**：鼠标移入卡片即 fetch 原始字节进内存缓存（LRU 8 条，globalThis 单份）；pointerdown 复用同一个 fetch promise，dragstart 同步栈里直接命中缓存。
- **兜底通道重写**：用缓存里的原始字节 + 干净文件名（`nativeDragCleanName`）构造 `File`，`text/plain` 也写干净名；长元信息仍写剪贴板供 DSH 对话 Ctrl+V 定位。字节没缓存时才回落到缩略图重编码，且不再因缺图直接 return。
- **清理补全**：`releaseNative` 同时释放 active 与 prep、作废在途 token；hover 监听在 effect 卸载时移除。

### 验证
全量 314/314（原 303 + drag-metadata 调整 + native-drag 新增 N8-N11），`node --check` + hooks-tdz + client-render-smoke 通过；端到端仿真确认外部应用读到的是「干净文件名 + 原始 PNG 字节」。仅改 client.js，未升版本、未打包、未碰 host，Ctrl+R 生效。

---

## v1.3.0 · 回环自动化（2026-11-19）

**补上闭环的"回来"那一段**：Agent 改完图，新终稿在资产台高亮、批示回到反馈栏，人点头核准才算完成。
现有的「改标签附意见 → Agent 自动取回」主力路径保持不变；反馈篮保留备用。两条交互同时有效。

### 新增
1. **第 4 个 Agent 工具 `gallery_reply`**：Agent 执行完改图后显式调用，把「做了什么、请验收」的批示写进反馈篮
   （`kind=agent-reply`，一次性消息）。写前校验 relPath 非空/在产出根内/文件真实存在，防挂错图。
   红线：只写批示，**不 ack、不发送、不 cancel、不碰资产**。前三个工具仍只读。
2. **这批刚产出的终稿高亮**：`fs.watch` 感知到新增批次后，把该批 `category=final` 的资产高亮（绿框+「新」角标），
   按 mtime 取最新 3 张。只认 `added>0`，删除/改标签不触发。高亮是纯前端渲染，不新增落盘文件。
3. **反馈栏批示卡片 + 核准/驳回**：批示单独成块显示（不占 Annotation N 序号、不进草稿），
   人点「核准」清掉批示，点「驳回」清批示并写一条人的驳回意见供 Agent 下次取回。全程零自动发送。
4. 台面打开时低频（5 秒）只读轮询批示，Agent 是另一个进程写批示时无需刷新即可出现。

### 不变的
- 三个只读工具、前后对比、遮罩/裁剪/音视频、排序口径、四处同步与行尾纪律全部不动。
- 不新增落盘文件（撤销了早期草案里的 review-queue），README 隐私段的五个文件清单仍准确。

### 验证
全量 303/303（原 290 + 新增 13 条 reply-tool 回归），node --check 三文件通过，
hooks-tdz + client-render-smoke 通过（含一次真实捕获并修掉的 locale 作用域 ReferenceError）。

---

## v1.2.1 · 勘误（2026-11-18；**未单独发布**，已随 1.3.0 一并上线）

> 这一版只改了文档、没有单独发 npm。下述三处更正从 1.3.0 起生效；
> npm 上的版本序列是 1.1.0 → 1.2.0 → 1.3.0，**不存在 1.2.1**。


**纯文档勘误，功能与 1.2.0 完全相同，一行代码都没动。** 第三方评估指出 README 的安全声明
低估了真实执行面，核实属实 —— 1.2.0 发布时 README 写「唯一的 `spawn` 是资源管理器定位」，
但代码实际会按需调起四类本机程序。这不是代码缺陷（四类调用都是固定程序名、参数受约束、须用户主动触发），
是说明书漏写；但按错误说明书评估出的风险等级会比实际低一档，所以单独发一版把这处讲清楚。

### 更正三处

1. **安全段**（原「风险等级：低 / 不执行任何文件 / 唯一的 spawn」）：改为「低～中」，如实列出四类外部进程——
   `powershell.exe`（复制目录项时读写 CF_HDROP 剪贴板）、`explorer.exe` / `open` / `xdg-open`（定位 / 播放）、
   `ffmpeg` / `ffprobe`（音视频选段）、`execFile(python + PIL/numpy)`（框选裁剪与遮罩）。
   强调均为固定程序名、JSON 传参或受约束参数、须用户主动操作，不经 shell 拼命令、不执行任意脚本；
   并说明缺 python / ffmpeg 时降级而非静默失败。
2. **删除入口自相矛盾**：进度表原写「删磁盘入口已停用」，但右键菜单有「🗑 删除文件」、
   代码 `op === 'delete'` 也是活的三层闸门。统一为「删除可用（三层保护）」，隐藏才不动磁盘。
3. **build 指令**：原教 `npm run build`，但 npm 包内无 `scripts` 字段、无 `src/`、无构建脚本。
   改为说明「npm 包只含构建产物、无需也无法在包内重建，改源码请去 GitHub 源码仓库」。

### 顺带核对

- 逐条核实第三方评估其余五条：发版节奏快、耦合宿主内部实现、规模阈值、可审计性弱、功能蔓延 ——
  均属实但属设计取舍 / 已知边界，不是 bug，本次不改代码。
- 全量回归 **290/290**（无代码改动）；包内 41 文件与源码逐文件零差异；零运行时依赖。

## v1.2.0 · 正式发布（2026-11-18）

局部重绘之后要拿「改前 / 改后」对一眼，原来只能开大图翻来翻去，或者自己拼图。
这一版给查看器加了**前后对比**：两张图叠在同一位置，中间一条滑块左右拖；
放大到 8 倍看颗粒时，两张始终锁在同一处，分割线留在屏幕上不动。

### 三种入口，选图都只要一两下

- **批量选两张** → 工具条出现「⇄ 对比两张」，点一下直接进对比，不用再点第三次。
- **看图时对比**：查看器工具栏「⇄ 对比」→ 弹出候选面板，缩略图一格一格，点谁比谁。
- **智能推荐**：候选面板前三张标「推荐」。排序口径按可靠度叠加 ——
  ① 有遮罩关系（这是「圈过遮罩的原素材 ↔ 遮罩产物」，最确定）＋1000
  ② 同尺寸（局部重绘必然同尺寸，尺寸不同就没什么可比）＋500
  ③ 时间更晚的（更像成稿）＋120，距离越近减得越少
  ④ 文件名主干一致（去掉 `改 / 重绘 / inpaint / v2` 这类后缀后相同）＋80
  最多列 12 个，不同尺寸的会标出来，不装作能对齐。

### 两种看法

- **滑块**（默认）：左「前」右「后」，拖分割线、键盘 ← → 微调（Shift 大步）、`X` 对调左右、`T` 切模式。
- **平铺**：左右各一格并排，共用同一组缩放平移。滚轮缩放以**光标所在那一格的中心**为不动点，两格各自居中、两个中心相差整整一格宽，拿预览框中心去算会让画面往一侧窜。

### 两条必须写下来的实现约束

- **裁剪容器不参与 transform**。分割线要按屏幕坐标切，所以 `clip-path` 挂在一个没有 `transform` 的外层上，
  内层 `img` 才跟着 `pan/zoom` 走。写反了就会出现「放大后切到的位置跟看到的不是一处」——这种错很难一眼发现。
- **上层图按 `imgBox` 绝对定位**，与主图共用同一组 `pan/zoom`（`transform-origin` 都是 center），
  两层像素级重合。`imgBox` 本来就有（批注层靠它对齐），这次直接复用。
  另外必须清掉 `.dg-viewerBody img` 的 `max-width`，否则上层大图会被二次压缩。

### 互斥与边界

- 对比中**批注层与裁剪层让位**：三者都要独占指针，留着必出双响应。
- 对比中按 `Esc` 先退对比，不会顺手把整个大图关掉；左右键归分割线，不再翻图。
- 换图 / 退出 / 卸载都释放对比图的 object URL，不留在内存里。
- 两张尺寸不同时给明确提示，位置只作参考。

### 补修（2026-11-17 晚，老板实测反馈）

- **平铺模式滚轮缩放不再跑偏**。原来缩放的不动点一律取「预览框中心」，可平铺两格各自居中，
  两个中心相差整整一格宽 —— 光标那一格的不动点被算到隔壁半格，同一点滚一格实测漂 58px，
  看着就是「以鼠标为中心缩放失灵」。现在按「光标所在那一格的中心」取。
  顺带把非平铺模式也从「预览框中心」改成「图片盒中心」：预览框左内边 10px、右内边 42px 不对称，
  框中心本来就偏了 16px，只是大图上不明显。
- **对比态点画面不再顺手关掉大图**。平铺两格各占一半，比完细节很容易点在画面上；退出对比用工具栏按钮或 `Esc`。
- **（11-18 二次修）平铺滚轮缩放的真正根因：pan 被算两次**。上次换了锚点取值，老板实测仍失灵。
  用真实 CSS + 真实 DOM + 浏览器合成变换量测后定位到：`setPan` 嵌在 `setZoom` 的 updater 里，
  React 严格模式会把 updater 跑两遍，pan 叠加两次（实测漂移 −15.5 / +6.9px）；缩放按钮同病。
  改为 `zoomRef`/`panRef` 镜像读当前值、算好后分别 set，互不嵌套；真实布局实测漂移归零。
- **（11-18 三次修）切到平铺后滚轮完全失效：事件到不了监听**。老板实测：滑块下能滚到 1.7x，
  一切平铺就卡在这一比例、滚轮毫无反应。前两次都盯锚点/pan，方向错了 —— 真因是滚轮与拖拽监听
  都绑在 `dg-viewerBody` 上，而平铺层 `.dg-cmpTile` 曾是 body 的**兄弟节点**（挂在外层 stage），
  事件冒泡 pane→tile→stage 绕开了 body，监听根本收不到；滑块对比图在 body 内故正常。
  修法：把平铺层挪进 body 的 imgfrag 内，与滑块层、主图并列。选图面板仍留 body 外（要原生滚动，
  不能被滚轮缩放拦截）。真实浏览器验证：wheel 从 pane 冒泡到 body 成功、平铺层满铺 body。
  新增第 14 组测试钉死「平铺层必须与批注层同处 body 内」，防止回退。

### 自检

- 新增 `tests/compare-slider.test.mjs`：钉住上面每一条（裁剪容器无 transform、`imgBox` 定位、遮罩关系压过同尺寸、Esc 与左右键归属、互斥、入口只在两张时出现、URL 释放）。
- 全量 **290/290**。顺带修掉一条**原本就在红**的断言（`rebase` T2 把无参 `groups.slice()` 也判成裁剪，属误伤，收紧为「带数字的 slice」），并同步三条因签名扩展而失效的旧断言。

## v1.1.0 · 正式发布（2026-11-16）

上一线上版 **1.0.0**（2026-11-15）。这一版把 11-15 晚到 11-16 的全部本机改动一次收齐：
查得更快、助手能自己看见你在图上框了哪儿、排序按「正在看 / 标记过」优先、现成遮罩直通、裁剪框照参考图重做、
三种状态确认框统一到右下角，外加新对话空状态粘贴三连修。
**零自动发送、零外部请求两条红线不变。**

### 第一档：查得更快、关键词更敢写

- **扫描改并发**：原来每个文件逐个 `await stat`（全库 5846 个文件），现在先收集候选路径、再以 32 路并发读文件信息。实测同一批文件：串行 167 ms → 并发 46 ms（约 3.6 倍）。过滤条件一条没改，结果逐条一致。
- **关键词拆词**：支持空格 / 逗号 / 顿号 / 分号 / 竖线 / 斜杠分隔，「门头 定稿」不再要求文件名里连续出现整串；任一命中即进候选，命中越多分越高（每多中一个词 +4）。
- **中文连写兜底**：「门头定稿」这种没有分隔符的写法，整库都找不到整串时，自动退化成「门头 / 头定 / 定稿」两字一组再找一遍；只在整串一个都没命中时才启用，不会把整库塞进结果。
- **去掉内部 500 条截断**：宽词命中的候选池原来被砍到 500 条，真正的头名可能被挡在外面。

### 第二档：从「最后一张」到「最近十几张 + 面板现状」

- **看图记忆扩成列表**：`dsh-gallery-context.json` 升到 schema 2，记最近打开过的 20 张（同图重看不占位、次数累加），外加面板状态（视图 / 类型 / 页码 / 总数 / 组数 / 四类分类开关）。老文件（只记最后一张）读取时自动迁移，不需要手动清理。
- **活跃度排序**（口径 2026-11-16 上午改定：**此刻正开着的、打过标记的优先展示；最近标注、生成、改动、查看次之**）：第一梯队 正在看 1000 分 / 打过标记 500 分；第二梯队 最近标注 60 分、最近生成或改动 50 分（都按 24 小时内满分、之后两天减半衰减）、手动改过标签 20 分、看过次数 15 分（对数计分 × 每天减半）。梯队之间刻意拉开距离，第二梯队全部加满也到不了 500，所以「标记过的」永远不会被「刚改过的」累计分反超。
- **「此刻正开着的是 X」单独一行**：即使它已经靠排序排到第一，仍单独写一行确认，避免助手把「我这张图」认错。
- **面板状态由前端防抖上报**（600 ms）：切视图、改分类开关、翻页时才写，不碰任何资产，失败只记日志。
- **最近标注参与排序**：批注时间（`markedAt`）取每张图最近一次，排在「生成 / 改动」之前 —— 人主动划的一笔，比文件时间戳更能说明「在这张图上动过脑子」。批注清空后该信号自然消失，不额外留痕。
- **「标记过但没看过」单独点名**：标记记录里只有相对路径，多根目录时硬拼会拼错，所以只报文件名与标记日期，并让助手用 `gallery_find` 去取绝对路径 —— 宁可少给，不给错。

### 第三项：区域感知 —— 让助手知道「用户在图上框了哪儿」（2026-11-16 真机事故驱动）

**事故**：老板在产出台打开一张门头图，左键逐点框住招牌上的 `CLICK`，然后说「框选区域的字母改为小雨点」。助手**整整 328 秒**才交活，其中：

| 阶段 | 耗时 | 在干什么 |
|---|---|---|
| 调 `gallery_context` | 3.4 秒 | 只拿到「你在看哪张图」 |
| 翻文件找框 | **97 秒** | 连续 7 次 pwsh，翻 frames.json / context.json / 临时目录按时间倒查 |
| 自己算框 | **150 秒** | 写 PIL 反解归一化坐标、算白字覆盖率、画诊断图 |
| 真正干活 | 80 秒 | 提交重绘、下载、验收 |

**根因**：批注只存在于 `dsh-gallery-feedback.json`，前端看得见、助手看不见（`getPendingFeedback` 只是给前端的 op，从来没注册成 tool）。助手只能自己当侦探。

**修法**：
- **`gallery_context` 直接报批注**：输出新增 `annotationCount` 与 `annotations[]`（形状、百分比坐标、说明、顶点数），正文写明「用户在这张图上框了 N 处」，并直接指向新工具。没框时一个字都不提，不制造噪音。
- **新增工具 `gallery_regions`**（第三个 Agent 工具）：
  - 返回每块区域的**整图像素矩形**（与前端 `maskPixelRect` 同一算法，不靠模型自己乘百分比）；
  - 返回**外扩一圈的裁剪小图绝对路径**，可直接 `read_image` 看清框里是什么（实测正好框住 CLICK 五个字母）；
  - `withMask=true` 时按前端口径生成**临时 RGBA 遮罩**：全尺寸、RGB 与原图逐字节一致、选区内 alpha=0、严格二值。实测 940×769 图上 alpha 只有 {0, 255} 两种取值。
  - 不传 `relPath` 默认取「此刻开着的那张」。
- **新增 `host/regions.js`**：图片尺寸解析（PNG / JPEG / GIF / WebP 文件头，不需要任何图像库）、`maskPixelRect`、批注展平、裁剪与遮罩。走宿主自带 python(PIL)；**探不到就降级成只给坐标**，绝不抛异常把模型这一轮废掉。
- **技能说明书补第 -1 步**：`dsh-gallery-inpaint/SKILL.md` 明确要求「用户一提框选区域，第一个动作是调 `gallery_regions`」，并禁止翻文件、禁止自己反解坐标；同时把「左键逐点框选本来就不生成遮罩文件」写成表格，避免助手再误判成「用户没画」。

**一个必须记住的形态坑**：`feedback.json` 里批注坐标是**套在 `region` 里**的（`{ id, note, region: { x, y, w, h, polygon?, shape? }, markedAt }`），不是平铺。第一版直接读 `a.x` 全是 `undefined`，算出来的框是 0×0。`flattenAnnotation` 现在两种形态都认。

### 第四项：现成遮罩直通 + 执行纪律（2026-11-16 上午，真机 8 分 39 秒复盘）

**事故**：老板右键逐点画好遮罩并导出后，说「把这块的 PACE 改成哗啦啦」。整轮 **8 分 39 秒（518 秒）**：

| 花在哪 | 耗时 |
|---|---|
| 真正干活（提交重绘 + 下载成品） | 11 秒 |
| 全部工具执行（30 次 pwsh + 5 次看图 + 1 次读状态） | 61 秒 |
| **模型自己思考、量像素、反复看图** | **457 秒（88%）** |
| ├ 前段：确认「遮罩盖住的是哪个字」 | 约 3.5 分钟 |
| └ 后段：验证成品合不合格 | 约 4 分钟 |

**根因**：`gallery_regions` 只认 `feedback.json` 里的批注。老板走的是「右键填充 → 导出遮罩」，批注为空 → 工具回答「没有批注，按整图处理」→ 模型只能自己写 PIL 量 alpha、画包围盒、放大看图。

**修法**：
- **`gallery_regions` 增加遮罩分支**：当前图有主遮罩时，直接读遮罩算包围盒 + 生成外扩裁剪图，返回 `source: "mask"`。实测老板那份 940×769 遮罩：一条命令给出「左 638 上 306 宽 145 高 103」（与模型自己量了三分半的结果一致，选中像素 9989 也对得上），裁剪图正好框住 `PACE`。
- **`gallery_context` 第一步就点明**：当前图有遮罩时，正文直接写「这张图已经有用户手动画好的遮罩：（路径）现成可用，直接拿去重绘」。
- **`host/regions.js` 新增 `materializeMaskRegion`**：只读遮罩、原样复用，绝不重新生成；遮罩尺寸与原图不符、或读不出来时，明说原因并降级，不抛错。
- **技能说明书加「执行纪律」硬规矩**：有现成遮罩直接用；只允许看一眼裁剪图；禁止统计 alpha 像素、算覆盖率、画诊断图；成品出来立刻交付；好坏由用户判断。同时删掉了原文里「顺手量一下 alpha 像素数跟上一版比比」那句 —— 那正是诱导自检的源头。

**保留的边界**：遮罩边界是用户画的，工具只量不复刻；裁剪图仍落系统临时目录，不登记、不污染产出台。

### 第五项：裁剪框交互照老板给的参考图重做（2026-11-16 中午）
- **倍率定为 4 倍（老板当天返工）**：初版照参考图做了 10 倍，老板当场否掉 ——「10 倍太夸张，呈现像素细动态块并不好用」，并补充「4-6 倍都可以」。最终取 **4 倍 / 148px**：格子 4px 看得出台阶又不至于几格糊满一片；148 必须能被 4 整除（否则光标格偏半格、十字压到格缝上）；148÷4 = 37 是奇数，光标那格才正好落在正中。这三个数互相咬死，改倍率必须同步重算尺寸，`tests/crop-frame-ui.test.mjs` 已用断言钉住（倍率 4 / size%factor=0 / 取样边长奇数 / CSS 与 canvas 尺寸一致）。


老板给了一张截图，要求「图片放大时的裁剪框交互参照这个改」，并明确补充「原有裁剪十字线白色看不清，改为绿色高亮」。

| 项目 | 改之前 | 改之后 |
|---|---|---|
| 选框 | 蓝色 `#6a92ff` 1px + 框外压暗 50% | **绿色 `#00e676` 1px，框外不压暗**（同参考图，整图亮度不变） |
| 手柄 | 只有四角，13×13 蓝底白边圆角 | **四角 + 四边中点共 8 个**，9×9 绿方块深色描边；边中点只沿单轴拖，不会把手宽带歪 |
| 尺寸 | 没有 | 左上角外侧显示「705 × 456」，即裁下来多少**原图像素**（按自然尺寸换算，不是屏幕像素） |
| 放大镜 | 圆形 130px、3 倍、白色十字 | **方形 148px、4 倍**（37×37 源像素），关插值出硬边色块，**绿色十字线**（线宽 2，压在中格中线上） |
| 坐标色值 | 没有 | 放大镜下方白卡：`坐标 820, 536`、`色值 #B89A8F`、`按 Ctrl+C 复制色值` |

- **确认面板固定右下角、拖动时先隐藏（2026-11-16 老板二次反馈）**：原来面板按选区水平居中、贴框下方（微信截图式），老板实测「跟随鼠标会挡住预览」，并给了备选「或者选完后在弹出状态确认」。两条一起做 —— 位置钉死在窗口右下角（内联 `right/bottom`，不再按选区算），拖动过程中先不挂载、松手才出现（0.14s 淡入）。放大镜新增避让：会压到面板就换到左下 / 右上 / 左上；还没拖出框时「确认裁剪」按钮置灰。`tests/ui-layout.test.mjs` 改按新口径断言，并明确写了「11-13 跟随 → 11-16 固定，别再改回去」的原因。
- **Ctrl+C 复制色值**：走捕获阶段 + `stopImmediatePropagation` —— 查看器自己的 Ctrl+C 是「复制文件」，不先截住就会把文件写进剪贴板。只在光标确实在图上、取到颜色时才接管；取不到就照旧复制文件。
- **裁剪时左右键不再翻页**：翻页后裁剪框还留着，会把框套到另一张图上，裁错图。
- **放大镜贴光标右下方**（参考图即如此），右边或下边放不下自动翻到另一侧。
- 回归测试 `tests/crop-frame-ui.test.mjs`：八手柄齐全、尺寸像素数（800×600 裁 30%×40% = 240×240）、坐标换算（0.5→400 / 0.25→150）、绿十字与关插值三项源码级断言，以及「框外压暗不许改回来」。

### 第六项：三种「状态确认框」统一到右下角（2026-11-16）

老板接上一项继续提：「标记的遮罩、选区绘制，的状态确认框一起改一下」—— 裁剪面板钉到右下之后，另外两个框还各走各的：

| 框 | 改之前 | 改之后 |
|---|---|---|
| 左键拖框 → 批注输入框 | 贴底居中（`left:50%` + `translateX(-50%)`）、宽 `min(340px,80%)` | **右下角 20px、宽 300px、淡入** |
| 左键逐点 → 区域标记操作条 | 右下角但贴 `8px / 14px`、宽 `min(320px,76%)` | **右下角 20px、宽 300px、淡入** |
| 右键逐点 → 填充遮罩操作条 | 同上（同一个面板复用） | 同上 |
| 遮罩导出结果提示 | 右上角 8px | **右上角 20px** |
| 左上批注列表 | 8px | **20px** |

- **一套网格**：界面只剩 20px 这一档边距；三个确认框宽度统一 300px，与裁剪面板完全对齐。换一种圈法不用重新找按钮。
- **同一条淡入**：新增 `@keyframes dg-panelIn`（0.14s / 上移 6px），与裁剪面板那条同参 —— 三个框「弹出来」的手感必须一样。
- **操作中让开**：拖顶点时多边形操作条整块收起（`polyDrag !== null` 时不挂载），松手带淡入回来；矩形批注本来就是松手才挂载。规矩和裁剪面板「拖动中先藏、松手才出现」是同一条。
- **顺手补两处可读性**：`.dg-annotInput` 与 `.dg-polyNoteInput` 的 `::placeholder` 原来用浏览器默认灰，在深色底上几乎看不见，改成跟 `.dg-input` 一样的 `#9aa8b8`。
- **测试**：`tests/ui-layout.test.mjs` 新增 1b 段（三种框的 right/bottom 20、宽 300、同一条动画、批注框不许回贴底居中、拖顶点让开、提示条 20px）。全量 **289/289**。

### 第七项：新对话空状态粘贴三连修（2026-11-15 晚）

新开对话、还没有任何产出时，`Ctrl+V` / 右键粘贴报「无法确定当前对话目录」，素材放不进去。
三个补丁串起来才通：后台得有兜底落点、前端空状态分支得真的把请求发出去、图片格式得按真实魔数认。

#### ① 后台兜底（2026-11-15 22:50）

- **问题**：新开对话、还没任何产出时，产出台 Ctrl+V / 右键粘贴报「无法确定当前对话目录」，放不进素材。
- **根因**：`resolveSessionDir` 靠会话日志里出现过的路径反推落点目录，新对话没有产出 → 反推不出 → 返回 null，死锁。
- **修法（`host/http.js`）**：新增 `resolveFallbackDir`，三处粘贴入口（pasteImage / pasteFile / pasteFiles）在正常解析拿到 null 时，落到首个真实存在产出根下 `_对话素材/<会话短id>/`。目录在 root 内、带会话短 id、注入字符清洗；归属仍靠既有 `registerDerivedAsset(sessionId)` + 扫描 `frameByRel` 收进当前对话。**不改 `resolveSessionDir` / `resolveSessionScope` 原语义**，裁剪等依赖它返回 null 的路径不受影响。
- **测试**：新增 `tests/empty-chat-paste.test.mjs` 4 条（真跑兜底函数：落点在根内 / 会话隔离 / 注入清洗 / 无根返 null；三入口接线；原语义不变；归属链路）；全量 **237/237**。
- 🔴 **只改后台，须彻底退出重开 DSH**；四处后台 21 文件零差异。回退点 `G:\DSH回退备份\2026-11-15-pre新对话粘贴兜底\`。

#### ② 空状态面板补粘贴入口（2026-11-15 23:10）

- **现象**：22:50 后台兜底已装、实例也已重开，但老板实测空对话仍粘不进 —— 任何反应都没有。
- **根因**：`client.js` 的 `items.length === 0` 空状态分支渲染的是裸 `dg-body`，没有外层 `dg-bodyWrap` 的 `onMouseEnter/onMouseLeave`（`hoveringRef` 不置真），document 级 Ctrl+V 门控 `if (hoveringRef.current !== true) return` 直接忽略；也没接 `onPaste` / `onContextMenu`。后台兜底再对，前端压根没把请求发出去。
- **修法（`client.js`，纯前端）**：空状态分支改成与「有图」分支一致的双层结构 —— 外层 `dg-bodyWrap` 带悬停标记，内层 `dg-body` 带 `onPaste: onBodyPaste` 与 `onContextMenu: onBodyContextMenu`。`onBodyPaste / onBodyContextMenu / hoveringRef` 均在本分支之前声明，无 TDZ。
- **测试**：`tests/empty-chat-paste.test.mjs` 新增 1 条钉死空状态面板三入口 + 声明顺序；三条必跑 7/7，全量 **238/238**。
- 🔴 **纯前端改动，Ctrl+R 刷新即可，不用重开 DSH**（后台补丁 22:50 那次已随重开生效）。client.js 已同步桌面安装；回退点 `G:\DSH回退备份\2026-11-15-pre空状态粘贴入口\`。

#### ③ 图片格式放宽（2026-11-15 23:15）

- **现象**：空状态粘贴入口修好后，粘 `某宝缩略图.jpg` 仍失败，提示「图片数据为空、超过 24 MB 或非 PNG」。
- **根因**：`host/derive.js` 的 `pngBufferFrom` 只认 PNG 魔数（`89 50 4E 47`），而老板粘的是 **JPEG**；前端又把 `ext` 写死 `'png'` 并一律按 PNG 上报，JPG 素材全被挡在门外。
- **修法**：① `host/derive.js` 新增 `imageBufferFrom(data)` —— 按真实魔数识别 PNG / JPEG / WebP / GIF / BMP，返回 `{ buf, ext }`；② `host/http.js` 的 `pasteImage` 改用它，扩展名取真实魔数（不信前端 ext）；裁剪 `cropImage` 仍走 `pngBufferFrom`（canvas 产物必然是 PNG）；③ `client.js` 新增 `imageExtOf(mime, dataUrl)` 按真实类型上报，并加空壳检测：`base64` 为空或 `file.size === 0` 时改走系统剪贴板按真实路径复制。
- **真机实测**：五种格式各粘一次，全部落盘、扩展名正确、字节与源完全一致（不转码不缩水）；测试 sessionId 产物已清理。
- **测试**：`tests/derive.test.mjs` +4 条（五格式识别 / 非法拒绝 / 粘贴走新校验裁剪仍走 PNG / 前端不写死 png）；全量 **242/242**。
- 🔴 **改了后台，须彻底退出重开 DSH**（不是单纯 Ctrl+R）；四处 host 21 文件零差异。回退点 `G:\DSH回退备份\2026-11-15-pre粘贴格式放宽\`。

### 已知瓶颈（下一档再解）

- 全库扫描的 6.6 秒里，约 **6.5 秒花在「会话索引」**（解压 76 个会话日志、提取产出路径），stat 只占 0.17 秒。这份索引目前只有进程内缓存，**DSH 重开后第一次仍要重建**。解决办法是把索引落盘（记 logPath + mtime + size 做失效判断），属下一档。

## v1.0.0 · 正式版定版（2026-11-15，已发布）

上一线上版 `0.17.0`（2026-11-14）。本机在 0.17.0 基础上又完成阶段 1–4 与多轮手验修复，此版一次性打包全部改动，作为 1.0.0 正式版。

### 相对线上 0.17.0 的新增能力
- **助手能主动查资产**：新增只读工具 `gallery_find`（按关键词 / 对话标题搜、按修改时间从新到旧、默认给最新 20 条）与 `gallery_context`（知道你正在看哪张图），桌面与命令行调试门都可用。
- **双击卡片 = 文字 + 缩略图一起进输入框**；同一张图重复双击不再堆缩略图。
- **全局资产按对话分组**：顶部与四个分类数字按全库统计；每组先显示 60 张、按需「再显示 60 张」，避免加载卡顿。
- **主遮罩反查**：原图 / 彩色预览图也能报出对应主遮罩，双击与助手查图口径一致。
- **左键单击逐点圈不规则区域**：直接标记进反馈篮（不生成图片文件）；左键按住拖动＝矩形框、右键逐点闭合＝填充遮罩，三种互不干扰。
- **查图不误收历史图**：新对话只读查询不再把扫过的 200+ 张老图算进本对话。
- **当前对话口径统一**：全局「当前对话」组与「当前对话」视图逐张一致。
- **反馈篮保留、界面条数数字下线**：批量打包草稿、编辑、清空能力不变，零自动发送。

### 定版自检
- 全量回归 **233/233** 通过；包内文件与源目录逐文件零差异；CRLF 一致、裸 LF / 双 CR 均为 0；零运行时依赖。
- 完整发布资料：`G:\DSH产出\2026-11-15-releases-1.0.0\`（tgz / zip / 给DSH的发布指令 / 发布校验清单 / Release 正文）。

---

## v0.17.0 · 阶段 3 + 阶段 4（本机定版，未发布）
### 21:03 老板拍板：左键单击改成「圈区域进反馈篮」（未发布）
- **需求**：保留左键拖动矩形、右键多点闭合填充；左键单击改为「多点闭合区域选区，标记进反馈篮」。
- **实现（只动 `client.js` + 测试 + 说明书，后台零改动）**：
  · `dragStartRef` 记下按下起点与「有没有真拖动」，`ANNOT_DRAG_THRESHOLD = 0.008` 区分拖框与单击；**松手才分派**，单击不再闪虚线框，「点两下成矩形」（`pendingStart`）彻底下线。
  · 多边形点集新增 `polyMode`：`note`（左键单击 → 区域标记）/ `mask`（右键 → 填充遮罩），两套互斥、切换即清空旧点。`commitPolygon` 按模式分派：`note` 走 `onAdd(normalizeAnnotation({shape:'polygon',...}))` 直接进反馈篮并给提示，`mask` 仍走 `runExportMask` 原遮罩链路。
  · `normalizeAnnotation` 特判放行 `polygon` 形状、保留 4–20 个归一化顶点与填充色（不碰 Host 的 `ANNOTATION_SHAPES` 契约）；`toStoredAnnot` 把顶点挂在 `region` 里原样透传，Host / 草稿端无需改动；反馈篮批注行显示「不规则区域 · N 点」。首点圆点在够点数时不再抢事件，左键「点回起点」能正常闭合。
  · 操作条按模式换标题 / 提示 / 闭合按钮，`note` 模式多一个可选说明框（`polyNote`），红绿蓝色板两种模式共用。
- **测试**：新增 `tests/left-click-area-mark.test.mjs` 8 条（抽出真实函数体跑点击序列：4 点闭合一次、模式互斥、满 20 点自动闭合、松手 / 按下 / 移动阈值判定、静态接线、红线与行尾）；`tests/polygon-mask.test.mjs` P10 文案与契约同步。全量 **233/233**（首跑曾因本机系统剪贴板被占用偶发 1 项失败，复跑全绿；该项与本次改动无关，插件内部兜底可用）。
- 🔴 **只改前端，Ctrl+R 刷新即可**，不必彻底重开。备份 `G:\DSH回退备份\2026-11-15-pre左键区域标记\`。

### 20:40 老板拍板：反馈篮保留，界面上的条数数字下线（未发布）
- **判断**：今天助手能自己查资产、记住刚打开的那张、双击卡片直接带图进输入框；反馈文件自 12:24 起为空，「攒意见 → 角标提醒 → 等助手来拉」不再走。右下「N 条待处理」小黄标与「反馈篮 · N 条」按钮 / 标题数字成了空转。
- **但反馈篮不能删**：一次把多条意见（框选区域、说明、理由、只改 / 锁死、`Annotation N` 序号、路径）打包成草稿、编辑单条、清空，以及「人处理完才清零、标签保留」的一次性消息语义，双击卡片替代不了。
- **改法（只动 `client.js`）**：按钮恒显「反馈篮」、面板标题恒显「反馈篮」、`pendingBadge` 恒为 `null`。**数据层零改动**：`pendingCount` 读写、`getPendingFeedback` / `setFeedbackBatch` / `ackFeedback` 全部照旧。
- **说明书改准**：README 原写「A 档：Agent 自己调 seam 拉待处理反馈」，实际模型正式工具只有 `gallery_find` / `gallery_context`，都不读 `feedback.json`；seam 是页面内备用通道。命令行门实测助手答「0 条」靠的是自己跑 `scripts/gallery.mjs feedback` + 直读文件（13.3 秒）。
- **验证**：全量 **225/225**；`tests/asset-console.test.mjs` 契约改为「数字已下线、反馈篮按钮 / 生成草稿 / 清空 / ack 都还在」。行尾 client.js 保持 CRLF、测试文件保持纯 LF。
- 🔴 **只改前端，Ctrl+R 刷新即可**，不必彻底重开。备份 `G:\DSH回退备份\2026-11-15-pre反馈数字下线\`。

### 20:20 老板手验：同一张图重复双击会堆缩略图（已修，未发布）
- **现象**：同一张图连双击 4 次，文字只有一份、缩略图堆了 4 张。
- **根因**：文字写入有幂等（`detail: 'already-present'`，草稿已在输入框就不插文字），附图只判 `result.ok`，于是每次双击都再合成一次粘贴事件塞一张图。两把尺子不一致。
- **修法（`client.js`）**：① 附图条件收紧为「文字确实新插入」，`alreadyPresent` 时跳过并提示「这张图已经在输入框里了，没有重复添加」；② 新增模块级 `doubleClickInFlight`（Map + 5 秒超时兜底 + `finally` 摘除）挡连点；③ 幂等探针由固定前 24 字改为草稿首段「产出台·文件名」（最长 120 字）—— 同一组图（原图 / 主遮罩 / 蓝填充预览）文件名共享长前缀，旧探针会把它们误判成同一份草稿，双击第二张连文字都不写。
- **验证**：新增 `tests/double-click-dedupe.test.mjs` 8 条（含 2 条把双击段拎出来注入假依赖真跑：连点 4 次断言附图只 1 次）；`context-tool.test.mjs` 旧契约同步。全量 **225/225**；四处副本 21 个后台文件 + 桌面主文件零差异；行尾裸 LF / 双 CR 全 0。
- 🔴 **只改了前端，Ctrl+R 刷新即可**，不必彻底重开（CDP 复核后台已是 19:55 修复版）。备份 `G:\DSH回退备份\2026-11-15-pre双击附图去重\`。

### 19:55 老板手验又报两处（已修，未发布）
- **只读查一次图，新对话被塞进 217 张历史图**：`host/scan.js` 的「同目录放宽」把引用过的目录里所有老图都算成本对话素材（真实复现 217 张、其中 207 张 input）。修法：新增 `isFreshSince(stat, sessionStartMs)`、`resolveSessionScope` 透传会话开始时间，session 视图与全局置顶组两处放宽只收「本对话开始之后新出现 / 改动」的文件；`birthtimeMs` 透传保证两视图同尺子。真实资产 **217 → 12**，两视图逐张一致，分组合计 5847 = 顶部；文件一个没搬。
- **问「最后三张定稿图」用了 2 分 6 秒**：查图本身 6.9 秒给出正确三张，慢在模型额外跑了 34 次工具调用（命令行 / PowerShell / 读源码 / 把 limit 调到 100）反复核对。修法（`host/tools.js`）：去掉「需要更多请提高 limit」诱导、输出首句写「本清单即最终依据」并加最新三张速览、说明与末句写死禁止再用命令行 / 脚本 / 读源码复核、加 12 秒短时复用扫描结果（键含状态文件时间戳，364 ms → 1 ms）。模型是否遵守待重开后真机复问。
- 全量自动检查 **217/217**（新增 `tests/query-scope-hygiene.test.mjs` 4 条守卫）；`session-counts.test.mjs` 的旧文案断言同步；四处副本 21 个后台文件零差异；行尾裸 LF / 双 CR 全 0。备份 `G:\DSH回退备份\2026-11-15-pre查图归属与复核\`。
- 🔴 改了后台，**必须彻底退出重开 DSH** 才生效（CDP 复核运行实例仍是旧版）。

### 19:18 老板手验又报两处（已修，未发布）
- **问「最后三张定稿图」思考很久**：`gallery_find` 的说明与给模型看的文字里写着「还有没列全请把 limit 调大再查一次」，模型为确认「最后」反复调大条数重查，每次都要重扫全库。修法（`host/tools.js`）：说明与输出第一句写死「不填关键词＝按文件修改时间从新到旧，第一条就是最新的；问最后几张直接取前几条，保持默认 20 条即可，不要反复重查」，末句改成「只有确实需要看更多条时才调大」。命令行门实测一次调用 11.4 秒答出三张，不再反复查。
- **全局「当前对话」组与「当前对话」视图不一致**：图和总数其实完全一致（真实资产 159 对 159、逐张零差异、分类 13/138/8 一致），错的是「当前对话」视图顶部的分类小数字只数了第一页 60 张。修法：`host/scan.js` 返回全量 `counts`，`client.js` 优先读它、不再数 `items`。真实资产三处核对一致。
- 全量自动检查 **213/213**（新增 `tests/session-counts.test.mjs` 三条守卫）；四处副本指纹零差异；行尾裸 LF / 双 CR 全 0。回退点 `G:\DSH回退备份\2026-11-15-pre查图与分类数字\`。
- 🔴 改了后台，**必须彻底退出重开 DSH** 才生效（只刷新不够）。

### 全局资产：「当前对话」组显示不全（2026-11-15 老板第二次手验发现）
- **现象**：对话「查找产出目录定稿图路径」在全局资产置顶的「当前对话」组只有 2 张，
  切到「当前对话」视图是 4 张。
- **根因**：全局分组的归属由全库会话索引 `ownerByAbs` 决定（同一文件被多个对话
  引用时取创建时间最近者），两张图被更早引用过它们的老对话抢走；而 session 视图
  按「本对话日志精确路径 + 本对话用过的目录」放行。v0.14.8 的
  `globalCurrentDirs` 分支排在 `owner !== undefined` 之后、只对「无归属」生效，
  抢不回来。两把尺子不一致。
- **修法**（`host/scan.js`）：全局模式先解析本对话范围，保存精确路径集合
  `globalCurrentExactRels` 与分类表 `globalCurrentCategory`；归属判定时把
  「精确命中或目录命中」的资产统一归到置顶的「当前对话」组，**排在 owner 之前**，
  分类复用 `categoryForSessionAsset` 与 session 视图同口径。其余资产仍按
  索引 / 登记归属，历史资产与总数不变（不复制、不重复计数）。
- **真实资产实证**（G 盘 5826 张图 + 75 个真实会话日志，非构造数据）：
  当前对话组 2 → 4 张，与 session 视图逐张双向零差异；
  total 5826 / 组数 31 / 分组合计 5826 三项修复前后完全一致；
  全库仅 2 张换归属（两个老对话 → 当前对话），
  分类 input 86→87、intermediate 296→295，final 98 / unknown 5346 不变。
- **顺带复核分批加载**：真实资产首包 264 KB / 6.4 秒（其中约 6 秒是会话索引解析），
  每组首屏最多 60 张；「再显示 60 张」连点三次各 1 毫秒、每次 60 张、零重复。
- ⚠️ 上文「98 + 85 + 296 + 5347 = 5826」是当日早些时候的快照；分类数字会随
  资产增减与归属变化而变，**总和始终等于 total**。本次实测
  **98 + 87 + 295 + 5346 = 5826**。
- **检查**：全量 **210/210**（E6 改为新契约、新增 E7 真实数据回归）；
  `node --check` 通过；scan.js CRLF 729→744、裸 LF 0 / 双 CR 0；
  四处 `host/scan.js` sha1 一致（`040ba2f8…`）。
- 🔴 改的是 Host：`host/scan.js`，**必须彻底退出重开 DSH**，Ctrl+R 不够。
  回退点 `G:\DSH回退备份\2026-11-15-pre全局当前对话组\`。

### 阶段 3：助手知道你正在看哪张图
- **点开大图就记一笔**：查看器打开、左右切图、查看原图时，把这张图的文件名、
  完整路径、分类、所属对话、主遮罩同步给后台。关闭查看器**不清空**，回头问仍然答得上来。
- **单独一份临时状态** `~/.dsh/dsh-gallery-context.json`：和判定标记、手动标签、
  待处理反馈分开存。删了只是「助手不知道刚看了哪张」，不影响任何资产与标记。
  两套 DSH（桌面 / 命令行）解析到同一份文件，所以命令行那套也能答。
- **新增只读工具 `gallery_context`**：问「我刚看的那张」「这张图在哪」，助手直接报出
  完整绝对路径与关联主遮罩，不用重新报文件名。参数为空，不占对话篇幅。
- **双击把图片本体也放进输入框**：文字草稿写成功后，再合成一次只含图片、
  不含文字的粘贴事件。2026-11-15 老板真机实测「文字 + 图片」都在，此路已验证通过；
  整段仍全程异常兜住，失败就只是「没附图」，文字草稿与双击老行为完全不受影响。
- **红线不变**：只写草稿、绝不自动发送；新工具只读，不写资产、不写反馈。

### 全局资产：数字对不上 / 显示不全 / 加载卡（2026-11-15 老板手验发现）
- **数字口径**：全局分组视图下，顶部「60 / 5826 条」和四个分类数字原来只统计
  最新一页的 60 张，下面渲染的却是全库 5826 张按对话分组 —— 两批数据。
  现改为：顶部显示「共 5826 条 · 31 个对话」，分类数字汇总各组全量计数，
  与组标题小标签加总严格一致（当时实测 98 + 85 + 296 + 5347 = 5826；
  分类数字是快照，会随资产与归属变动，最新实测见上方 2026-11-15 追加节）。
- **显示范围**：后端原来每组只回传 120 条明细，历史组 5347 张里 5227 张
  永远翻不到。现改为全量明细算一次、留在服务端缓存，首次响应只带每组 60 张，
  前端点「再显示 60 张」用新接口 `groupMore` 取下一批，能一路翻到底。
- **加载体积**（老板明确要求别卡）：一次给全会让响应涨到 2.15 MB，而插件
  旧注释记过「1.3 MB 就会卡」。改成按需后首次响应 **264 KB**，下一批命中
  后台缓存约 **1 ms**、不用重扫盘；界面一次只画 60 张卡。
- **零红线**：新接口只读分组明细，不写资产、不改标记、不自动发送；
  「当前对话」等非分组视图的「x / y 条」保持不变。
- **检查**：全量 **209/209**（新增 8 条分组回归、修正 3 条按旧行为写死的断言）；
  前端两条、行尾、四处副本指纹、宿主说明书校验全过；
  本机真跑 list + groupMore 端到端通过（264 KB / 60 张 / 下一批 60 张零重复）。
### 阶段 4：把说明书和文档对齐到真实行为
- README 顶部版本状态改为「线上 0.16.6 / 本机 0.17.0 开发版（阶段 1–3，未发布）」。
- README 删掉「拖图自动带上绝对路径」这句过时说法：拖放通道会清洗 `:` `\` `|`，
  现在要用完整路径请双击卡片写进输入框。
- README 与 `dsh-gallery-api` 说明书都写明：主路是模型直接调用的只读工具，
  浏览器里的 seam / skill 脚本只作兜底。
- 助手说明书补上 `dsh-gallery-context.json` 与「我刚看的那张」触发词。
- 「只看已确认的」那个筛法在阶段 2 已彻底移除；改标记 / 改标签的通道照常可用。

### 阶段 3 补强：打开原图也能报出配套主遮罩（2026-11-15 真机发现并修复）
- **真缺陷**：登记里只给「蒙版图自己」记了来源，原图这一侧没有关联；
  前端双击 / 拖图靠两张反查表补上了，但「助手查刚看的图」和「列资产」没走这条，
  主遮罩一直报空 —— 与阶段 2「两边信息一致」的承诺相冲突。
- **新增 `buildLinkedMaskIndex()`**（`host/frames.js`，纯只读）：按登记反查
  「原图 / 彩色填充预览图 → 主遮罩」，同一原图多张遮罩取最近登记的一张，
  口径与前端 `dragMaskBySource` / `dragMaskByOverlay` 完全一致。
- **三处接线**：`setContext`（打开大图）、`gallery_find`（列资产）、
  前端同步状态，全部复用同一张反查表；不新增存储、不改登记、不改红线。
- **真机实证（老板 2026-11-15 生成 `agnes_1K_test` 多边形蒙版后）**：
  原图行报出 `G:\DSH产出\agnes_1K_test_遮罩_x42-y48-w18-h15-多边形.png`，
  命令行门只调 `gallery_context` 就报出「图 + 主遮罩」成对完整路径，两条都核对过文件真实存在。
- **双击带图片已真机通过**：老板实测双击一张卡片，输入框里「文字 + 图片」都在，
  此前「未经端到端实证」的保留说法作废。
### 检查
- 全量自动检查 **209/209**；新增 10 条阶段 3 回归 + 5 条主遮罩反查 + 8 条分组回归；
  宿主说明书校验器两个工具都通过；四处副本逐文件指纹一致。
- 命令行门真跑：模型主动调用 `gallery_context`，原样报出文件名与完整路径。
- 老板已重开一次并真机验过阶段 3；**补强又改了后台 + 前端**，
  （当时记录，已作废，见下方最新状态）命令行那套（独立进程）已即时生效并验完。

- **最新状态（2026-11-15 15:05 复核，以此为准）**：全量自动检查 **210/210**；
  老板 14:39 已彻底重开并真机复验，运行中的后台是修好的版本，桌面那套**无需再重开**；
  全局资产顶部「共 5826 条 · 31 个对话」，置顶「当前对话」组 4 张与「当前对话」视图逐张一致；
  阶段 1–4 全部收工；阶段 5 经老板拍板暂缓，代码零改动。
## v0.17.0 · 阶段 2（本机定版，未发布）

### 改动
- **拿掉「只看已确认的」这个筛法**：它从装上起就没有任何操作会往里写「已确认」，点它等于没点。
  界面、清单接口、助手说明书里的相关字样一并清掉；**改标记 / 改标签的通道完全不受影响**。
- **搜图更聪明**：关键词除了文件名和路径，也能命中对话标题、扩展名、遮罩关联名与来源路径。
- **最像的排前面**：有关键词时按命中位置加权排序（文件名最重），同分再按时间；没关键词仍按时间。
- **分组明细补齐信息**：遮罩关联、手动改标签标记、对话编号与标题，和双击写进输入框拿到的是同一套。
- **助手不再自称「全部」**：说明与返回文案都写清「一次默认最多 20 条，要更多请调大 limit」。
- 下面历史版本条目里提到的「已确认 / confirmed」都是旧记录，现已全部作废；`dsh-gallery-marks.json` 里的判定标记与 `dsh-gallery-labels.json` 里的手动标签**照常可用**。

## v0.17.0 — 2026-11-14

### 新增
- **会话标题吸顶**：全局资产下往下滚动时，当前会话的标题钉在面板顶部，
  随时可点它折叠；下一个会话滚上来时自动把它顶走（原生推挤效果）。
- **双击卡片 = 写进输入框**：双击任意资产卡片，把「文件名 + 绝对路径 + 主遮罩」
  直接写进对话框输入框（草稿，**不自动发送**）。原先要「右键 → 带路径复制 → 粘贴」三步，
  现在一次双击到位。
- **右键菜单「带路径复制」改为「写进输入框」**：同上，少一步粘贴。
  写不进输入框时自动退回剪贴板并提示。
- **结果提示浮层**：写完输入框后面板底部弹一条轻提示（2.6 秒自动消失）。

### 改动
- **单击打开大图延迟 220ms**：为双击让路。第二次点击会取消计时器，
  大图不会「闪一下又关掉」。双击时大图**从未打开**。
- 资产分类边框（定稿绿 / 过程橙 / 输入灰蓝）不再穿透到吸顶的会话标题上。

### 修复
- 当前对话视图下双击与右键「写进输入框」无效（内部函数被放在了仅全局视图才进的分支里）。
- 音视频卡片同样支持双击与「写进输入框」。

### 说明
- **只写草稿，绝不自动发送** —— 发送永远由人自己按。
- 拖拽仍会把图片本体带进消息，但**路径不随拖拽传递**：
  DSH 的拖放通道会把文件名里的 `:` `\` `|` 清洗成 `_`，
  Windows 绝对路径传过去必然残缺。需要路径请用双击或右键菜单。

# 更新日志

本项目遵循[语义化版本](https://semver.org/lang/zh-CN/)。

## [0.16.5] - 2026-11-13

**主题：修「同一张图框两处，只记住最后一条」；分类显隐改成图片 / 文件 / 音视频各记各的。**

> 老板 23:37 提的两件事，都在真实使用里撞到的。

- **修复：一张图的多处框选批注互相覆盖，只剩最后一条**（根因）。
  - `dsh-gallery-feedback.json` 的键是 `relPath`，一条记录只放得下一处 `region`。前端原先每框一处就写一条记录，后写的把先写的覆盖掉——图上一共框了三处，Agent 只拿到最后一条，前两处凭空消失。
  - 修法：落盘改成**整组存**（记录里带 `annotations: [{ id, note, region, markedAt }]`），Host 读取时再展开成「一处理解一条 item」。这样 Agent 拿到的条数与人在图上框的处数一致，编号也与前端草稿里的 `Annotation N` 对得上。
  - `region` 字段仍保留（存最后一条），只读 `region` 的老逻辑不会变空。
  - 前端为此引入 `annotationsRef`：`setAnnotations` 的 updater 是异步的，写完要立刻拿「加上这一条之后」的完整数组去落盘，读 state 会读到旧值。
  - 删批注、清空反馈篮、撤销标记都会**整组回写**，不会把已删的那条留在待处理里。

- **修复：一条判定与一张图上的批注会互相冲掉**（顺带，同一个根因）。
  - 先「改标签」再框批注，批注记录会把判定冲掉；反过来框完批注再改标签，批注又没了。
  - 现在批注写入时**保留该图已有的非 `annotate` action**；改标签 / 编辑判定时**带上该图已有的批注数组**。
  - Host 展开时按「先判定行、后批注行」输出，与前端草稿顺序一致。

- **改进：分类显隐开关按资产类型分开记**（老板原话：「文件一般只需要看终稿，过程稿没啥用，但是隐藏了过程稿、素材，再切回图片时，图片的过程稿和素材也被隐藏了，得来回点击筛选」）。
  - 原来一份 `categoryFilter` 三类共用，现在 `image / file / media` 各存一份，互不牵连。
  - 「只记本次使用、不持久化」这条不变：重开面板仍从全显示开始（用户忘了自己关过哪类，会以为文件丢了）。

- **测试**：`tests/asset-console.test.mjs` 新增 4 条 —— 同图三条批注落盘后能原样读出（含区域不串、同图条目连续、草稿 4 条 Annotation）、判定 + 批注共存不互相覆盖、前端不许退回「一条一批注」的旧写法、筛选按 kind 分桶。全量 **28 文件 / 171 用例全过**。
  - 踩坑记录：草稿开头那句说明里本身含 `Annotation 1：`、`Annotation 2：` 两个示例，数草稿条数时必须只匹配**行首**，否则会多出 2 条。

- **边界**：一张图上的批注上限仍是 50 条（与契约一致）；跨会话读取只读落盘那份，内存里刚删未落盘的中间态拉不到。

## [0.16.4] - 2026-11-13

**主题：双向资产台（A + B 档）—— Agent 能主动拉资产与待处理反馈，人一眼看到「有几条没处理」。**

> 决策依据：采纳 **A（Agent 主动拉）+ B（台面角标提示）**，**不做 C（插件自动推送）**。
> 「发送永远由人点」这条底线不动。

- **A 档 · `seam.listAssets(filter)`**：按条件取资产，返回**结构化**列表而不是渲染文本——Agent 要能自己判断够不够用、拿 `absolute` 去改文件或喂工作流。
  - 走既有 `list` op，不新增扫描路径。返回 `{ schema, items, count, total }`，每项含 `relPath / absolute / name / category / confirmed / action / ext / size / mtime / sessionId / sessionTitle`。
  - **纯读**：不写文件、不发消息、不改台面状态。
- **A 档 · `seam.getPendingFeedback()`**：取待处理反馈，返回 `{ schema, items, count, draft }`。
  - `draft` 是**已渲染好的成稿文本**（复用 `feedback-text.js`），Agent 不必自己拼格式。
  - 🔴 **Agent 拉走 ≠ 人处理完**：这里不 ack、不清零。清零只发生在人点「生成草稿」或「清空反馈篮」时——否则 Agent 看一眼就把用户的意见吞了。
- **B 档 · 台面角标**：反馈篮入口正上方显示「N 条待处理」，`N > 0` 才出现，点它=打开反馈篮（不是自动拉给 Agent）。
  - 与按钮上的「反馈篮 · N 条」是两回事：按钮数字是**篮子里现在有几条**（持久），角标是**自上次处理完以来有几条新判定**（一次性）。人做完一轮后按钮仍显示条数，角标归零。
- **新增 `host/feedback.js` · 待处理反馈落盘** `dsh-gallery-feedback.json`：反馈原先只存在内存 `draftRef`，插件重启就丢；A 档要 Agent 能拉到，必须落盘。
  - **单独一个文件**（不与 marks / labels 合并）：反馈篮条目是**一次性消息**，标签与标记是**持久状态**，生命周期不同。混在一起就会重演「用户删一条反馈把定好的标签也撤了」的错。
  - 原子写（tmp → rename）+ 进程内写队列；同一路径再次判定**覆盖**而不攒多条矛盾记录。
- **新 op**：`setFeedback` / `setFeedbackBatch` / `getPendingFeedback` / `ackFeedback`。
- **修复：框选批注落盘时分类全变成 `unknown`**。`openViewer` 里有个「只保留查看器需要的字段」的白名单（v0.16.2 就有），只放行 `relPath / name / extension / width / height` —— Viewer 里的 `item` 因此**永远没有 `category`**，A 档写的 `item.category ?? 'unknown'` 只能兜底成 unknown。磁盘上两条裁剪批注的分类全丢（`frames.json` 里明明是 `input`）。
  - 修法：白名单补 `category` 与 `categoryManual`，并加注释写明「要给批注 / 遮罩加字段，先加到这里」。
  - 回归断言：`tests/asset-console.test.mjs` 新增「快照必须透传 category，且落盘端不许硬编码」。
  - 影响面：仅影响**新产生**的反馈记录；旧记录里的 `unknown` 需要重新框选一次才会更正。
- **修复：`host/http.js` 全文件 2009 行出现 `\r\r\n` 双 CR**。旧的「CRLF 与 LF 数量相等」校验查不出它（`\r\r\n` 里也含一个 `\r\n`），现在已整体修干净，校验口径也加严为「`\r\r\n` 必须为 0」。
- **测试**：新增 `tests/asset-console.test.mjs`（13 条）—— 真跑筛选（label / category / action / confirmed / ext / q / limit 与 AND 组合）、`listCache` 键必须带全部筛选维度、反馈落盘后重读仍在、`getPendingFeedback` 纯读（两次一致 + 文件字节不变）、ack/clear 语义、零自动发送红线。全量 **28 文件 / 165 用例全过**。
- **边界**：Agent 侧只能通过 `window.dshGallerySeam` 拿数据；插件不会主动推送、不会替你发送、不会替你 ack。

## [0.16.3] - 2026-11-13（未发布；修复内容已并入 0.16.4）

**主题：修 0.16.2 的「全局资产下单击放大图片失效」，并给放大页加 `Ctrl+C` 复制当前文件。**

> 老板 19:38 实测反馈：「在全局资产下，所有对话，单击放大图片失效」。
> 线上 0.16.2（19:30:59 发布，shasum `addb0c6d…`）带的就是这个回归，所以先做了 0.16.3 补丁版（未发布，内容已并入 0.16.4）。

- **修复：点任何对话组的图都打不开大图**（根因）。`cardFor` 定义在 `data.groups.map((group, gi) => {` **之前**，函数体里却引用 `group.title` / `group.files` —— 该作用域链上没有 `group` 这个绑定，点卡片进 `onOpen` 立刻 `ReferenceError: group is not defined`，查看器状态没机会更新，界面表现就是「点了没反应」。
  - 「当前对话」视图不走分组分支，所以只有**全局资产下的所有组**失效，与现象一致。
  - 修法：`cardFor(item, groupKey, listForViewer, groupMeta)` 显式把组对象传进来，`group.title → groupMeta?.title`、`group.files → groupMeta?.files ?? []`。
  - 为什么之前没测出来：`node --check` 只查语法（这是运行期作用域错误）；渲染冒烟只渲染不点击。现在 `tests/paste-target.test.mjs` 加了静态切片断言 —— `cardFor` 函数体里不许出现裸 `group.`。
- **新增：放大页 `Ctrl+C` / `Cmd+C` 复制当前文件**。剪贴板里是**文件本体**（不是画面截图），可直接粘到资源管理器、微信或别的对话；工具条另给一个「⧉ 复制」按钮，远程控制没有键盘也能用。
  - 有选中文本时让位浏览器默认复制，不抢你想复制的批注文字；输入框里由 `isTypingTarget` 先排除，文本照常输入。
  - 复用既有的 `copyAssets`：Host 解析绝对路径并写系统剪贴板，前端不拼路径，**零自动发送**。
- **测试**：新增 `tests/viewer-copy-file.test.mjs`（2 条）—— 静态契约 + vm 沙箱**真跑 keydown**（`useEffect` 立即执行以捕获 window 监听），验证 Ctrl+C / Cmd+C 触发、裸 `c` 不触发、有选中文本时既不复制也不 `preventDefault`。全量 **27 文件 / 152 用例全过**。

## [0.16.2] - 2026-11-13（已发布；本版回归已由 0.16.4 修复）

**主题：粘贴落到「鼠标所在的对话组」，不再一律塞进当前对话。**

> 老板 14:03 实测反馈：「在全局资产下，粘贴只在当前对话生效；在非当前对话的资产预览粘贴，并没有存到对应对话的位置，自动复制到当前对话资产里了」。

- **修复：粘贴/裁剪的落点固定用槽位的 sessionId**（根因）。全局视图里每个分组就是一次对话，但在别组的资产区按 Ctrl+V 仍落当前对话目录。
  - 前端新增落点解析 `pasteTargetSid()`：**查看器来源组 → 鼠标所在组 → 当前对话**，五处落盘（`pasteImage` / `pasteFile` / `pasteFiles` / `cropImage` / `cropMedia`）全部改走它。
  - 分组节点记 `data-gallery-group-title`，并在 `mouseenter` 写入落点；在组内空白处右键，粘贴菜单标题直接写「粘贴到「组名」」；离开面板即清空落点，不会粘到上次 hover 的组。
  - 查看器新增 `originSid` / `originTitle`：点开哪一组的图，裁剪产物就落回那一组；查看器是独立覆盖层，鼠标在其上时也接管 Ctrl+V。
  - 音视频播放器同理（`originSessionId`），选段产物落回素材所属对话。
- **修复：多产出根下目录拼错**。`resolveSessionDir` 原先只拿「相对第一个 root」的路径拼接，会话只用了 `G:/DSH任务文件` 时会在第一个根下造出空目录、资产凭空消失。现在 `resolveSessionScope` 一并返回 `sessionDirsAbs`（带真实根），Host 优先选**已存在**的目录。
- **修复：正/反斜杠混用导致 `isInside` 误判**。配置里常写 `G:/DSH产出`、落盘路径是 `G:\DSH产出`，纯字符串前缀比较会把它们判成不同路径 —— `rootOfAbs` 与 `resolveSessionDir` 一律先 `path.resolve` 归一。
- **修复：多根下 `relPath` 算错**。`pasteImage` / `pasteFile` / `pasteFiles` 原先一律用 `roots[0]` 算相对路径，落盘在第二个根时会算出 `../DSH任务文件/xxx`，登记与列表全对不上；改为按落盘位置找根（`rootOfAbs`）。
- 提示文案带上落点名：「已粘贴 N 个文件到「组名」」「已裁剪：xxx（已加入「组名」素材）」，不会再出现「粘到哪去了」说不清。
- 回归：新增 `tests/paste-target.test.mjs`（8 条，含真跑 `rootOfAbs` / `resolveSessionDir` 的多根与非存在目录分支）；真机 10/10（两个真实会话跨组粘贴，落盘目录、登记归属、全局归组全部正确）。全量 **26 文件 / 150 用例全过**。

## [0.16.1] - 2026-11-13（本机定版，未发布）

**主题：修「粘贴/裁剪的文件在全局资产下不显示」—— 文件其实落盘了，只是没登记归属，全掉进 5000+ 条的「未归类」池底部。**

> 老板 13:41 实测反馈：「裁剪和粘贴的文件，在全局资产下不显示」「全局资产下点击图片放大后裁切未生成裁切文件」。
> 用离线跑 Host 的 `list` 取证：**产物确实在磁盘上、也在接口返回里排第一**，但落在 `title=""` 的未归类组 —— 界面上等于没有。

- **修复：派生资产没有归属登记**（根因）。画廊全局视图按「会话日志里出现过的路径」分组，粘贴/裁剪产物不在任何会话日志里，因此既不属于任何对话、也不在当前对话目录的精确路径白名单内，只能落「未归类」。
  - 修法：`pasteImage` / `pasteFile` / `pasteFiles` / `cropImage` / `cropMedia` 五个 op 落盘成功后，统一登记到 `dsh-gallery-frames.json`（`kind: 'paste' | 'crop'`、`category: 'input'`、带 `sessionId`），与既有的视频截帧 / 遮罩共用同一份登记。同一份记录同时解决「归到当前对话组」和「自动标素材」两件事。
  - 登记失败**不回滚文件** —— 宁可归组不准，也不能让刚粘的素材凭空消失。
  - 附带修：`scan.js` 里登记条目的分类从硬编码 `intermediate` 改为读登记值，粘贴/裁剪现在标「素材」而不是混进过程稿；`frameOf`（"取自某视频第几帧"）只在真截帧时附加，否则粘贴的图会显示假来源。
- **修复：前端裁剪 / 选段没带 `sessionId`**。`cropImage` 与 `cropMedia` 的调用缺这个字段 → Host 拿到空串，登记时 `sessionId` 为空等于没登记，产物照样掉进未归类。已在两处补上（MediaPlayer 早就收到了 `sessionId` / `sessionTitle` / `sessionCreatedAt` 三个 prop，只是没用上）。
- **新增：Host 自动补齐会话标题 / 创建时间**（`sessionMetaOf`）。粘贴走 document 级监听、裁剪走播放器按钮，两处前端能拿到的上下文不同，容易漏传；现在按 `sessionId` 从会话日志（`session.v4.jsonl.zstd`）里自己读标题兜底，前端传了则优先。
  - 为省内存新增 `extractSessionTitleFast`：单个会话日志解压后实测 **390 万字符**，标题事件位置也不固定（本次在第 9.8 万字符处，既不在开头也不在末尾），所以不能截头尾、也不该 `split('\n')` 造十几万个小字符串。改为按 `session/title` 命中位置切片解析，语义与原实现一致（取最后一个标题），已有等价性测试钉住。
- **数据修复：回填 10 个旧产物**。v0.16.0 期间产生的粘贴/裁剪文件没有登记，写了个一次性脚本按「文件所在目录 ∈ 某会话用过的目录」确定归属（不猜、多会话命中取日志最新者）后补登记。剩 2 个音视频片段（`卖炭翁国风动画/06成片/`、`尺间/图书馆案例视频素材/`）因无任何会话用过其目录，保持未归类。
- **测试**：新增 `tests/derived-assets.test.mjs`（5 条）—— 五个 op 都登记、前端两处裁剪都带 `sessionId`、粘贴/裁剪端到端归当前对话组 + 标素材 + 不带假 `frameOf`、截帧行为回归不变、标题提取省内存版与原版等价。全量 **25 文件 / 142 用例全过**。

## [0.16.0] - 2026-11-13（本机定版，未发布）

**主题：把「素材进来」和「素材剪短」这两件事搬进产出台 —— 右键/ Ctrl+V 粘贴、图片带放大镜裁剪、音视频选段裁剪。**

> 三项都是老板 11-13 提的新需求。方案先调研后动手，选型为「自研零依赖 UI + 本机原生 ffmpeg 后端」：
> 裁剪框与放大镜任何现成库都不内置微信式圆形放大，且引入 npm 依赖会破坏本插件的零依赖打包；
> 音视频用本机 ffmpeg 流拷贝比 ffmpeg.wasm 快 20–30 倍、近无损、零上传（本机 `G:/Program Files/ffmpeg/bin/ffmpeg.exe` 已存在）。
> 全量回归 **16 个测试文件全过**（新增 `crop-media` / `paste-clipboard` / `derive` 三组）。

- **新增「粘贴素材」**：把鼠标放到产出台的资产区，`Ctrl+V` 直接粘贴剪贴板里的图片或文件；右键空白处也有「粘贴」一项（程序化读剪贴板，覆盖截图类图片）。图片以 PNG 落盘到**当前对话目录**，文件按真实路径复制进来，二者都自动被扫描归为「素材」。**零自动发送**，粘贴只入库。
  - 关键实现：`paste` 事件的 `clipboardData.items`；取真实路径必须走 `webUtils.getPathForFile(file)` —— **Electron 32 起已移除 `File.prototype.path`，而 DSH 宿主是 Electron 44**，只判 `file.path` 会让「从资源管理器复制的文件」全部落到「当图片读」分支然后失败。
  - 抢键防护：body 是不可聚焦的 div，`onPaste` 收不到事件，所以挂 document 级监听，并用「鼠标悬停在面板上 + 焦点不在 input/textarea/contenteditable」两道门控，对话输入框里的 Ctrl+V 完全不受影响。
  - 拿不到路径、MIME 又不是图片的（复制的 PDF / zip）不硬试，直接提示「请从资源管理器拖入画廊」。
- **新增「图片裁剪 + 微信式圆形放大镜」**：图片查看器工具条多一个 `✂ 裁剪`，进入后拖框（或拖四角手柄微调），光标旁跟一个 130px 圆形放大镜，**从全分辨率源图取 3× 局部像素**（不是糊的预览图）。确认后按框裁 PNG，落**源图同目录**，命名 `裁剪-<原名>_<时间戳>.png`，刷新后自动出现在当前对话并标「素材」。
  - 坐标系说明：裁剪框与放大镜都用 `getBoundingClientRect` 的**视口坐标**，所以覆盖层是 `position: fixed` 铺满视口 —— 用 `absolute` 会相对 stage 偏移，框就会画歪。
  - 进入裁剪后查看器自身的平移/点击关闭暂停，避免「拖框顺手把大图关了」。
  - 边界：框小于原图 2% 拒绝；导出 PNG 超 24 MB 拒绝（与既有遮罩/截帧同一套校验）。
- **新增「音视频选段裁剪」**：媒体播放器工具条多一个 `✂ 选段`，展开时间轴，拖入点/出点两个滑块，保存后 ffmpeg 切段落**源文件同目录**，命名 `裁剪-<原名>_<时间戳>.<原扩展名>`，自动标「素材」。视频、音频通用。
  - **播放跟随选段**（老板 11:56 实测反馈）：进入选段即把播放头移到**入点起播**，播到**出点自动暂停**（不再循环）；拖动端点或点轨道时画面跟着端点走，轨道上有白色播放头指示当前位置；按原生播放键时若播放头在选区外，也会先跳回入点。区间钳制逻辑抽成纯函数 `trimPlaybackDecision`，拖动期间不做钳制以免播放头被反复拽回。
  - 🔴 **保存片段报 HTTP 500 的硬坑（12:15 实测修复）**：原子写临时文件原名 `xxx.mp4.tmp-<pid>-<ts>`，**扩展名被吞** → ffmpeg 报 `Unable to choose an output format` → 视频音频同时失败。改为 `xxx.tmp-<pid>-<ts>.mp4`（命名抽成 `derive.tmpPathFor`），并新增端到端测试走「Host 临时命名 → 真 ffmpeg → rename → ffprobe」链路；原 `crop-media.test.mjs` 一直用干净的 `cut.mp4` 直调核心函数，没覆盖 Host 命名，才漏掉这个坑。同时 `callHost` 现在会把 Host 返回的 `error.message` 带进报错，不再只显示「HTTP 500」。
  - 后端策略（实测得出）：先 `-c copy` 流拷贝（近无损、秒级），再用 `ffprobe` 量真实时长，**偏差 > 0.5s 才重编码兜底**。原因是 `-c copy` 只能从关键帧起切：6 秒测试片切 1.5–4s，实测得到 0–4s（时长 4.0 而非 2.5），起点被拉回上一个关键帧。重编码按输出容器选编码器（mp4/mov → libx264+aac、webm → libvpx-vp9+opus、mp3 → libmp3lame、wav → pcm_s16le…），重编码失败则保留 copy 结果并标 `copy-keyframe`。
  - 后端核心抽到 `host/trim.js`（`cropMediaFile` / `reencodeArgs` / `probeDuration`），为的是能对**真 ffmpeg** 做集成测试 —— 上面那条关键帧行为只有真跑才暴露。
- **新增「单文件复制 / 批量选择后复制」**（老板 12:30 需求：跨对话资产调动与预处理）：
  - 单文件：卡片右键新增「📄 复制文件」，与原有「⧉ 复制路径」（纯文本）并列 —— 把**文件本体**写进系统剪贴板的文件列表，可直接粘到资源管理器、别的对话或预处理工具。
  - 批量：进入「批量选择」勾选多张 → 批量条新增「⧉ 复制所选文件 (N)」→ 一次写入全部文件。
  - 只把 roots 内**相对路径**交给 Host 的 `copyAssets` op，由 Host 用 `resolveSourceUnderRoots` 解析绝对路径，前端不拼路径、不改原文件、零自动发送。
- **粘贴补齐音视频与任意文件**（老板 12:31 反馈「目前只能粘贴图片」）：
  - 🔴 根因：Chromium 的 paste 事件对「资源管理器 Ctrl+C 的文件」**根本不给 File 对象**（文件只能来自拖放或 `<input type=file>`），原来只认 `image/*` 的链路永远粘不到音视频 / DWG / ZIP。
  - 解法：新增 `host/clipboard.js`，用 PowerShell 5.1 的 `Set-Clipboard -LiteralPath` / `Get-Clipboard -Format FileDropList` 读写系统剪贴板的 **CF_HDROP**（本机实证：3 个中文路径跨进程逐项读回）。命令走 `-EncodedCommand`（UTF-16LE base64），路径列表经 **UTF-8 临时文件**往返，绝不从 stdout 取中文（PowerShell 控制台默认 OEM/GBK 会乱码）。
  - 另一个坑：`Get-Clipboard | ForEach-Object` 会把整个 `List<PSObject>` 当**单个**管道对象、`[string]` 转换把多路径空格拼成一行 —— 必须先接住集合再 `foreach` 逐项展开。
  - `clipboardFiles` op 读文件列表（系统剪贴板为空时退回**带 10 分钟时效的插件内部剪贴板**，避免之后复制文本却幽灵粘贴旧资产），`pasteFiles` op 批量 copyFile 进当前对话目录（2GB 上限、重名 `名-n.ext` 自增、绝不覆盖已有文件、自动标「素材」）。
  - 前端 `onDocPaste` 改为**同步** `preventDefault`（后面读系统剪贴板是异步的，异步再拦就晚了），纯文本粘贴仍放行；`extractFromPasteEvent` 不再把「非图片且拿不到路径」的 Blob 塞进 images，否则会短路、兜底永远跑不到。
  - 🔴 **粘贴后必须刷新文件 mtime**：**Windows 的 `CopyFile` 会保留源文件 mtime**（Linux 不会）。不刷新的话，粘进来的旧素材在「全局」视图会被 `windowHours` 时间窗过滤掉、看着像没粘上（session 视图因走路径白名单仍可见，极易误判）。两处 `copyFile` 后统一 `fsp.utimes(abs, now, now)` —— 粘贴语义就是「现在进入本对话」。
- **新增 `host/derive.js`**：`makeDerivedName` / `bumpName` / `pngBufferFrom` / `tmpPathFor` 从 http.js 抽出来，粘图/裁图共用，可单测。
- **自检**：`node --check` 全过；**24 个测试文件 / 137 个用例全过**，其中 `tests/clipboard-system.test.mjs` 真机跑 PowerShell 剪贴板 + 真实临时目录批量落盘（含 `.mp4` / `.MP3` / `.dwg` / `.png`、重名不覆盖、坏路径单独报错、**源 mtime 设成 2020 年验证时间戳已刷新**），`tests/copy-paste-contract.test.mjs` 6 组钉死三个 op、同步拦截、纯文本放行与中英双语文案；另用真实 op 路由端到端跑通 `copyAssets`(200/count=2) → `clipboardFiles`(200/2 个中文名文件) → 错误分支 400。`hooks-tdz`（110 个依赖数组）+ `client-render-smoke`（5 个子组件）两条防线全过。**另做过一轮本机全面自检（真实 profile 配置 + 两个真实对话跨对话 + 真 ffmpeg + 真系统剪贴板，20/20 通过），详见验证报告第十六节。**
- **未做**：粘贴仅支持剪贴板已有内容（不做文件选择框）；复制的是**文件本体副本**，不移动、不删除原件；目录类 CF_HDROP 暂不递归复制；裁剪只支持矩形（多边形已用于遮罩）；音视频裁剪不做逐帧预览缩略图。

## [0.15.0] - 2026-11-12（本次发布）

**主题：框选批注 → ComfyUI 可用的遮罩（矩形 + 右键多边形），以及「把这张图交给 Agent」的元信息通道。**

> 本版把 0.14.5 – 0.14.9 四轮本机迭代合并发布：线上从 0.14.4 **直接升到 0.15.0**（0.14.5–0.14.9 从未发布，号段空过）。
> 发布材料：`G:/DSH产出/2026-11-12-releases-0.15.0/`。全量回归 **89/89**。
>
> 一句话：**在插件里画的选区，能直接当 ComfyUI 的遮罩用；画完的图拖进对话框，Agent 不用扫目录就知道是哪张、遮罩在哪。**

- **新增「导出遮罩」（矩形）**：图片查看器里每条矩形批注右侧多一个按钮，按框生成与原图同尺寸的 RGBA PNG —— 框内 `alpha=0`、框外 `255`、RGB 逐像素保留原图。依据是本机实证：`LoadImage` / `LoadImageGoohai` 的 MASK 输出都是 `1 - alpha/255`，等价于 `clipspace-painted-*` 涂鸦遮罩，不用改那两条工作流，也不必复刻 ComfyUI 画布交互。
- **落盘与归属**：新增 Host op `saveMask`，复用截帧那套（PNG 魔数、24 MB、roots 越界校验、tmp→rename 原子写、`listCache.clear()`），文件名带框坐标百分比；用 `kind:'mask'` 登记进 `dsh-gallery-frames.json`，刷新后仍挂在**当前对话资产**。
- **反馈闭环**：扫描侧透传 `maskOf.sourceRelPath`，反馈篮反查成「原图 → 遮罩」，条目上显示「已有遮罩」，草稿带「**遮罩来源**」一行（路径 + `alpha=0` / `1 - alpha/255` 编码说明）。**仍由人确认后手动发送**，零自动发送、插件零外部请求、批注仍只存内存。
- **边界**：矩形框与多边形两条路都可用；自由笔刷 / 橡皮 / 笔刷大小仍未做（按住右键多点闭合已覆盖自由笔刷的实际需求）。原图超 2400 万像素或导出 PNG 超 24 MB 直接拒绝。
- **自检**：新增 `tests/mask-export.test.mjs` 8 条（几何 clamp、alpha 二值与 mask 公式、文件名、Host 落盘安全、双端文案一致、红线、PNG 编码契约）；另做离线像素验收，确认 IMAGE 输出与源图 RGB **零差异**、mask 白区恰等于框内像素。

- **新增右键多点选区（4–20 点，实心多边形）**：标注态下**左键点两下 / 拖拽仍然是矩形批注（原样不动）**，**右键逐点落点、闭合即生成实心多边形遮罩**。顶点可左键拖动微调，`Backspace` 撤销上一点、`Escape` 清空、`Enter` 闭合；操作条实时显示点数 / bbox / 面积。归一化顶点在 Host 侧按原图全尺寸逐像素填充（多边形内 `alpha=0`、外 `255`，RGB 不动），`dsh-gallery-frames.json` 里记 `polygonPx` / `bboxPx` / `areaPx`。实测 64/64 测试通过，3 点与 12 点均落盘成功；12 点选区与原框 IoU 0.891，跑完 25 节点 Qwen 工作流与手工验收图**逐像素一致**。
- **新增纯色半透明填充预览**：操作条可切红 / 绿 / 蓝；另起一张独立画布只给选区叠 `rgba(色, 0.38)`、轮廓 `rgba(色, 0.7)`、导出线宽按图像尺寸自适应（约合缩放后 1.5 px），Host 同目录落盘 `<遮罩名>_<颜色>填充预览.png`，并**故意不登记为遮罩帧**（靠下面的「外部素材」规则自动出现在当前对话里并标「素材」）。**主 alpha 遮罩的 RGB / alpha 一个像素都没动**，实测与已验收遮罩逐像素相同；彩色预览是 RGB 合成图，**只用于目视核对，不能回填 `#369.image`**，反馈草稿里会写明这一点。
- **新增「外部素材」显示**：过去 `scope=session` 是精确相对路径白名单，别人往产出目录里拷的图、或不是本会话生成的图一律被挡在门外（实测目录 50+ 张只显示 3 张）。现在精确白名单未命中、但同目录下有本会话资产时，按「同目录」放行并标记 `externalAsset` → 自动归类为「素材」，手动标签仍优先、全局模式口径同步。实测当前对话 **3 → 41 张**。
- **修 bug（全局资产里当前对话组缺素材）**：`scope=session` 已修，但「全局资产」页走 `buildSessionIndex`，外部图没有会话归属 → `sessionId=null` → 掉进历史资产组，于是图例显示「素材 0 / 未归类 47」。现在全局模式也取同目录集合，无归属但同目录的图挂回当前对话组（组名优先会话索引、缺失时用 `frames.json` 的 `sessionTitle` 兜底）。实测当前对话组 **4 → 44 张**（素材 40 + 过程稿 4），与「当前对话」视图逐项一致，历史资产 5200 张未受影响。
- **新增拖图带元信息**：把产出台里的图拖进 DSH 对话框时，此前 DSH 只收到一个 UUID 文件名的缩略图，Agent 得扫整个目录去猜是哪张。现在在捕获阶段把图重编码为 PNG 并构造 `File([bytes], name)`，名字模板为 `产出台·<文件名> ｜ 路径=<绝对路径> ｜ 主遮罩=<对应遮罩文件名> ｜ 工作流请用主遮罩，预览仅供目视`；拖的是普通图（无遮罩关联）时就只带前两段。因为拖的是**彩色填充预览图本身没有遮罩登记**，客户端会用主遮罩帧的 `overlayRelPath` / `sourceRelPath` 反查补上第三、四段。实测在 DSH 里拖「拖到对话」按钮，输入框真的填进了带绝对路径的文本，Agent 不用扫目录；**零自动发送**，仍由人确认后发送。写不进去时退化为复制到剪贴板并提示。
- **修 bug（导出的主遮罩选区内 RGB 变黑）**：`putImageData → convertToBlob` 往返会因 canvas 预乘 alpha 把 `alpha=0` 区域的 RGB 清零（实测选区内 RGB 与原图平均差 147.39）。改为**直接从 `ImageData` 编 RGBA PNG、一次也不回写 canvas**（7 个纯函数，`CompressionStream` + stored 兜底），彩色预览仍走原画布。跨库（PIL）实测：64×48 里 768 个 `alpha=0` 像素 RGB 全部保留原值，**错误 0**。
- **自检（合计 89/89）**：`tests/drag-metadata.test.mjs`、`mask-export.test.mjs`、`polygon-mask.test.mjs`、`external-assets.test.mjs`、`mask-fill.test.mjs` 等全部通过；`client.js` 与安装目录 SHA1 一致；4 个 Host 文件同源。

## [0.14.4] - 2026-11-11（发布材料已备，交 DSH 推送）

**主题：批注框跟随图片缩放平移 + 标注态中键拖动平移。**

> 发布前线上 npm latest / tag 仍是 0.14.3；本版随 0.14.4 推送（npm + tag v0.14.4 + 补建 Release）。
> 推送后以线上实测为准，详见 [LOCAL-RELEASE.md](LOCAL-RELEASE.md) 与 `G:/DSH产出/2026-11-11-releases/给DSH的发布指令.md`。

- **修 bug（老板 22:49 反馈）**：批注 SVG 原先覆盖整个预览容器且不带变换，图片却是 `object-fit:contain` 居中后单独 `translate/scale` —— 两套坐标系，1:1 圈就可能错位、放大拖图后框完全不跟随。现在量出图片真实布局盒（`offsetLeft/Top/Width/Height`，`ResizeObserver` 跟随窗口与原图切换），SVG 贴着这个盒子并复用与 `<img>` 逐字相同的 `translate(pan) scale(zoom)` 与 120ms 过渡；`toNorm` 仍取变换后的 `getBoundingClientRect()`，所以放大后新圈的框也落在原图同一处。
- **弹窗不被拖走**：批注列表与说明编辑框留在无 transform 的 `dg-annotWrap`，不随图片放大 / 平移跑出视野。
- **标注态中键平移**（老板 23:15 需求，撤回上一版「画框 / 移动」按钮切换）：标注层 `onPointerDown` 过去对所有按键一律 `stopPropagation`，把中键吞掉，标注时挪不动图。现在中键(1) 放行给查看器原生拖拽平移（查看器本就支持中键 + 拦浏览器自动滚动），左键仍画框；平移进行中标注层不插手，已画框与图共用同一组 pan/zoom 自然跟随；中键拖动时光标切抓握，1:1 拖不动则不误导；标注按钮悬停提示中键用法。
- **自检**：语法全过、回归 **38/38**（`tests/annot-zoom.test.mjs` 5 条几何 + `tests/annot-middle-pan.test.mjs` 8 条中键路由 / 光标 / 边界 / CRLF）。

## [0.14.3] - 2026-11-10（已发布 22:03）

**主题：截帧自动归入当前对话资产 + 会话状态标注二次修复。**

> 基于 npm 0.14.1 发布包。线上 npm latest / tag / GitHub README 均已同步；包 SHA1 `91881fca…`。
> 详见 [LOCAL-RELEASE.md](LOCAL-RELEASE.md)。

- **视频截帧不再自选保存位置**：播放器「📷 截取当前帧」把 PNG 交给 Host 直接写到源视频同目录（画廊扫描范围内），不再弹系统保存框、不再落到「下载」目录。文件名 `<视频名>_帧_<HH-MM-SS-mmm>.png`，精确到毫秒；同一帧重截自动加 `-2`。
- **截帧挂回当前对话**：新增 `~/.dsh/dsh-gallery-frames.json` 登记（来源视频 / 帧时间 / 所属对话），扫描时把新图归到当前对话组、默认「过程稿」，刷新 / 重启仍在；全局与「当前对话」视图都可见。
- **反馈草稿带帧来源**：截帧卡片进反馈篮时显示「取自《视频》00-01-00-000 帧」，草稿正文追加 `帧来源：取自视频《…》…（第 N 毫秒）`，中英文都有。
- **会话状态标注二次修复**（老板 20:47 反馈）：带序号的旧会话（如 `Chief (2)`、`PluginResearcher (1)`）因宿主渐进渲染、行不在 DOM 被误标「已归档」并禁用「打开对话」。改为「实测成功 > 左侧列表可见（ID + 归一化标题）> 实测失败 > 宿主归档字段」四级裁决；所有非当前 / 非历史组**一律保留「打开对话」**，点得开自动撤标，点不开才标「无法重建对话」。
- **安全**：Host 写入校验 PNG 魔数、24 MB 上限、路径必须落在扫描目录内；原子写（tmp → rename）；删除文件时同步清登记。
- **修 bug（当前对话筛选点不动）**（老板 21:07 反馈）：「当前对话」走的是不分组渲染分支，直接渲染全量 `items`，点「定稿 / 素材 / 过程稿」只有按钮变色、卡片不动；「全局资产」分组分支有过滤所以可用。现在两个视图统一按顶部分类开关裁卡片，查看器左右切图也在可见集合内循环；头部「N / M 条」跟着变，全关掉时给「点上方标签可重新显示」的空态提示，筛选条仍在、能点回来。
- **去掉重复的「隐藏 / 显示中间产物」按钮**：分组头下那套开关与顶部「过程稿」开关功能重叠、状态还分两套，容易打架。组内按钮整块移除（连带 `showInterim` state 与 toggle），过程稿显隐只由顶部「过程稿」决定：开 → 所有组都显示，关 → 全部隐藏。分组操作区只保留「打开对话」。
- **自检**：语法全通过、回归 **25/25**（新增 `tests/filter-fix.test.mjs` 4 条静态断言）、Host 路由端到端实测（首次保存 / 重复帧 / 非法数据 / 越界 / 当前对话可见）全通过；临时目录验证，未触碰老板本机资产。

## [0.14.2] - 2026-11-10（本地候选，未发布）

**主题：判断收敛成两层 —— 砍表态层、放弃自动便条、把「改标签」接进反馈篮。**

> 基于 npm 0.14.1 发布包，只在本机安装验证；线上 npm / tag / 线上 README 未动。
> 详见 [LOCAL-RELEASE.md](LOCAL-RELEASE.md)。

- **放弃 `dsh-gallery-decision`**：与反馈篮共用一份数据源、两条送达通道，且自动便条绕过了「人工审核合并发送闸门」；从加载列表移除，源码留档。
- **下线表态定性层**：卡片 ✓/↩/◇、批量表态、顶部表态筛选、右键 6 个表态动作、结论角标全部移除；顶部只留 4 个原生标签开关。
- **新增手动调整标签**：卡片 / 右键 / 批量三个入口，弹窗三选一 + 可选调整方向 + 「同时加入反馈篮」可取消勾选。手动值落 `dsh-gallery-labels.json`，扫描阶段覆盖机器预判，刷新 / 重启不回退；可一键「恢复自动判定」。
- **标签与反馈分开存**：标签持久、反馈一次性，清空反馈篮不再撤销已定好的标签。
- **改标签的三条反馈语义**：过程稿→定稿「终止枚举，以此图为定稿」；定稿→其它「交付不合格 + 调整方向」；其它「调整产出标签 X → Y」。全程零自动发送。
- **修 bug（会话状态乱标）**：旧版按 `tables.workspaces[*].sessionIds` 缺项推断「会话已删除」，而本机该表只有 15 个会话、日志有 115 个，左侧正常开着的会话几乎全被误标。现在 Host 只认官方 `archivedSessionIds`，客户端再用左侧会话行做最终裁决——还开着的一律不贴标注、保留「打开对话」；真正打不开的由点击实测后标「无法重建对话」。
- 保留上一版三点：01 通过资产打开对话 / 02 归档标注 / 03 加载提速（索引缓存 + 请求缓存 + 超时兜底 + 刷新降频）。

## [0.14.1] - 2026-11-09

**主题：把「人的判断」补完整 —— 表态定性层 + 批注进反馈篮。**

> **minor 级**版本。0.14.0 的批注只画在图上、没有出口；这版补齐「定性」与「出口」两块。

### 语义分层（本版的核心）

明确拆成三层，各管一段，互不改写：

| 层 | 内容 | 存在哪 | 寿命 | 触发工作 |
|---|---|---|---|---|
| ① 机器标签 | 成稿 / 过程稿 / 素材 / 未归类 | 不存，扫描重算 | 5 秒 | 否 |
| ② 表态定性 | ✓ 已定稿 / ↩ 要重做 / ◇ 留档 | `dsh-gallery-marks.json` | 跨重启 | 否 |
| ③ 反馈指令 | 通过 / 重做 / 参照 + 圈选批注 | composer 草稿 | 这一轮 | 是 |

### ① 表态定型：人话压过机器猜测

- 新增三值表态 `deliver / revise / archive`（旧 `confirmed: true` 自动视为 `deliver`，**历史记录零迁移**）。
- **表态优先于标签**：一旦表态，该卡的有效分类即为结论，原阶段角标隐藏；顶部筛选按结论走。
- **修掉一个层级 bug**：原分组过滤仍按原始标签判「过程稿」，导致「关掉过程稿」会把已定稿的卡一起隐藏。现在按有效分类判。
- 卡片右上三个小圆钮（`✓` / `↩` / `◇`），再点同一个＝清除表态回到机器预判。
- 顶部筛选拆成两组：标签层（成稿·待定 / 素材 / 过程稿 / 未归类）+ 表态层（已定稿 / 要重做 / 留档）。

### ② 批量处置：补上预设目标

- **修掉批量入口死锁**：原代码只渲染多选框却从不调用 `setBatchMode(true)`，导致入口永远出不来。工具栏补按钮，可进可退。
- 批量条：`已选 N 个 · 批量设为` + 6 个动作（✓ 已定稿 / ↩ 要重做 / ◇ 留档 / 清除表态 / 清除标记 / 取消选择）。
- **批量模式下整卡可点**：点缩略图、文件名、空白处都等于选中/取消，**此时不打开大图**；退出批量后点卡片恢复放大。
- 勾选框保持 20×20（不放大，避免点不准感反而更强），位置挪到右上；批量模式下单张表态按钮收起，避免误点。

### ③ 批注：从「只能画」到「能说出去」

- **连续多处**：支持点两下（起点 → 终点）或按住拖拽；弹窗开着也能在图上继续圈，当前这处先自动存档。
- **修掉第二处画不出的 bug**：`beginEdit` 把草稿框写成 `{x,y,w,h}`，绘制层读的是 `{x0,y0,x1,y1}`，导致 `NaN%` 不渲染。
- **框线常显**：松手后黄色虚线框保留（原来一松手就清空，看着像没成功），带「待保存」角标与「再点一下定终点」提示。
- **输入框可用**：方向键、`o` / `0` / `-` 在输入框内只当文字，不再切图/缩放（`isTypingTarget` 收口）。
- **「保存并生效」可点**：改蓝底白字高对比；真凶是 `zoom>1` 时查看器捕获指针抢走弹窗点击，已在弹窗层拦截。
- **文字不再变巨字**：SVG 的 `viewBox 0 0 100 100` + `preserveAspectRatio: none` 把 `font-size` 放大成画面巨字，改为按容器实际尺寸绘制。
- **弹窗不再挡框**：编辑弹窗由居中改为贴底。
- **批注并入反馈篮**：保存即进篮（顶部计数 +1），黄底「批注」行显示编号、区域、原话，可逐条删除；生成草稿时逐条带出 `区域：左 30%、上 16%，宽 24%、高 18%（相对整张图）`。

### ④ 视觉修复

- **卡片边框不再压邻卡**：分类色框与确认绿框由子元素 `outline` 改为网格格伪元素绘制。原实现卡片宽 103px、网格格 168px，缩放时外扩越界。改后实测 5 张卡宽高与网格格完全相等、零重叠。
- **反馈篮条目布局**：名称与操作按钮不再挤在一行（右侧预留 34px）；「清空」按钮改警示红，与「生成草稿」区分。
- **命名统一**：反馈篮里 `finalize` 原显示「定为最终版」，改为「已定稿」，与卡片角标同名。

### 明确没做

- 批注**不落盘**（只在内存，刷新即清，属「这一轮要说的话」）
- 批注框不跟随缩放平移
- 按表态导出交付清单 / 驱动下一轮派单（终局形态的第 4 段）
- 自动 steer / cancel（独立包 `dsh-gallery-decision`，默认关）

### 验证

- `build --check` 3 产物逐字节一致 / `node --check` / `npm test` 5/5 / `check.sh` 17 PASS
- 表态层级真机验收全过：表态覆盖标签、隐藏过程稿不误伤定稿、三种表态往返、批量设目标、卡片与网格同尺寸零重叠
- 批注真机验收：连续两处可画、第二框按得下、保存后 2 条、双框编号正确、零控制台异常
- 批注进反馈篮：18/18 断言过（篮内条目、区域文案、草稿逐条、零自动发送、marks 逐字节还原）
- 批量点选：19/19 过（点图选中/取消、`viewer=0`、勾选尺寸、批量条生效、退出批量恢复放大）

---
## [0.14.0] - 2026-11-09

**主题：圈选批注（S3-b 方案 A）。**

> 这是 **minor 级**版本：新增一个能力面（图上框选 + 攒批进草稿），不是补丁。

### 做了什么

在图上圈一块 → 带位置 → 攒批 → **仍走现有决策草稿通道** → 人确认后发送 → Agent 按位置改文件。

- 查看器加「✎ 标注」开关；开启后拖拽画框
- 画完立刻弹出输入框写说明（可留空），存进批注列表
- 批注列表在左下角显示，可逐条删除
- 批注**不发送任何东西**：出口与决策草稿同一通道，仍是人点发送

### 坐标契约（先定契约，再落界面）

写进 `src/shared/protocol.js`，Host 与 Client 唯一真源：

| 项 | 值 |
|---|---|
| 坐标系 | **归一化 0–1**（相对图片宽高） |
| 形状 | `rect` / `arrow` / `text` |
| 字段 | `id, shape, x, y, w, h, note, frameMs` |
| 上限 | 每条说明 ≤ 500 字，每资产 ≤ 50 条 |

**为什么归一化而不写像素**：批注要落在「图片的某个位置」而不是「屏幕上某个像素」。
写像素值的话，换个窗口尺寸 / 换个缩放比例就全错了。用相对宽高的比例，
无论怎么缩放都能还原到同一块区域（已实测缩放不变性）。

### 与其他功能的关系

| 功能 | 语义 | 落盘吗 |
|---|---|---|
| 圈选批注 | 「指出哪儿不对」 | 否（本次要跟 Agent 说的话） |
| 确认态 | 「这张定了」 | 是（判断要留得住） |

两条路**互不改写**：批注过的卡默认仍属「待确认」。

### 明确没做

- 自动 steer / cancel（L2/L3）—— 仍归独立包 `dsh-gallery-decision`、默认关
- S3-c
- 大视频分档、产出活跃状态条、反馈篮独立入口（已有）、记录格式自检

### seam v1 不扩展

保持只读、不含发送。批注数据出口走与草稿同一通道，不新增对外接口。

### 验证

- 坐标契约 20 项断言全过（clamp / 越界裁剪 / 非法形状回落 / 说明截断 / 缩放不变性）
- 契约同时进 `host/protocol.js` 与 client bundle（唯一真源生效）
- 三项自检：`build --check` 逐字节一致 / `npm test` 5/5 / `check.sh --install` 18 PASS 0 SKIP

---
## [0.13.7] - 2026-11-09

**主题：开关合并 + 已确认锁住 + 批量处置（含清掉废稿）。**

### 3.1 顶部开关：分类筛选合并进图例

原来顶部四个色块只是**说明图例、不能点**；现在改成**可点显隐开关**：

```
最终交付·已确认 ｜ 最终交付·待确认 ｜ 输入素材 ｜ 中间产物 ｜ 未归类
```

- 彩色 = 显示，灰色 = 不显示；点一下即切换
- **只有「最终交付」拆两态**（已确认 / 待确认）；其余五种表态仍留在右键与反馈篮
- 「未归类」仍只在确实存在时出现
- 组内「显示中间产物」与顶部「中间产物」开关**状态同源**，不搞两套打架的开关
- 只记本次使用：重开面板 / 重启回全显示（避免「忘了关过哪一类，以为文件丢了」）

### 3.2 「已确认」＝ 定版真锁住

**根因（旧版为什么没真锁住）**：旧「定为最终版」只是一条表态，没写持久状态；
而分类是机器猜的、每 5 秒刷新会重算 —— 所以标记一刷新就被冲掉。

修法：**界面合并、数据分开**。

| 层 | 谁产的 | 存哪 | 会变吗 |
|---|---|---|---|
| 自动分类 | 机器猜 | 每次扫描重算 | **会变** |
| 确认态 | 人给的 | `dsh-gallery-marks.json` 的 `confirmed` 字段 | **留得住** |

- 确认态**绝不回写自动分类**（这是最容易踩的坑）
- 按路径键保留：同名文件被重写后确认态仍在
- 已确认卡片加绿色角标（与自动分色的边框区分开）
- 右键「定为最终版」与批量「确认」写同一个字段；「取消确认」退回待确认

### 3.3 批量处置：表态与删除分离

现有「不要这张」是**给 Agent 的一句话**（进反馈篮、写进草稿），不是本地清理。
若让它顺手删文件，草稿里那条就会指向已不存在的文件，Agent 收到的意见直接失效。
所以拆成三个动作：

| 动作 | 做什么 | 碰磁盘 |
|---|---|---|
| 不要这张 | 表态，进反馈篮、写草稿，卡片归「废稿」 | 不碰 |
| 确认 / 取消确认 / 清除标记 | 只改标记，一次原子写 | 不碰 |
| **清掉废稿（N）** | 批量删除标过「不要这张」的文件 | **碰，永久删除** |

- 卡片可多选（右上角勾选），选中后在顶部显示批量条「已选 N 个」
- 「清掉废稿」入口只在确实有废稿时出现
- 删除时同步清掉对应标记（反馈篮条目随 marks 状态自动消失）

### 3.4 删除废稿的安全闸门（逐条实现）

| 闸门 | 实现 |
|---|---|
| 先列清单 | `dryRun: true` 返回完整路径逐条展示，不允许「已选 N 个」一句带过 |
| 二次确认 | 前端确认框 + 服务端 `confirm: true` **双保险** |
| 清单一致性 | `digest`（路径排序后 sha1）校验「删的就是刚才看过的那批」，不符返回 409 |
| 每批上限 10 | 服务端硬拒绝，前端负责分批 |
| 明说不可恢复 | 确认框写明「永久删除，不进回收站，删除后无法恢复」 |
| 只删扫描产出 | 必须在 `roots` 内 + 必须是普通文件；越界返回 `outside-roots` |
| 不碰插件数据 | settings / marks 文件一律拒绝 |

### 新增 host op

- `marksBatch` —— 批量设/清标记，一次读改写 + 一次原子写（并发安全，实测 10 并发不丢）
- `deleteDiscarded` —— 删除废稿，带全套闸门

### 验证

- **marksBatch**：写入 / 读回 / 批量清除 / 10 并发不丢 / 零 tmp 残留 全部 PASS
- **deleteDiscarded 七道闸门**逐条实测 PASS（dryRun 不动盘、缺 confirm 400、
  digest 不符 409、超 10 个 400、越界拒绝、数据文件拒绝、正确 digest 真删且未涉及文件保留）
- 三项自检：`build --check` 逐字节一致 / `npm test` 5/5 / `check.sh --install` 18 PASS 0 SKIP

### 教训

**「界面合并」不等于「数据合并」。**
分类是机器猜的、会变；判断是人给的、必须留得住。
把它们写进同一个字段，下次扫描就把人的判断冲掉了 —— 这正是旧版「定为最终版」失效的根因。

---
## [0.13.6] - 2026-11-08

**主题：修「打开所在文件夹」一律指向「文档」（图片/文件/音视频三类全中）。**

### 现象

右键「打开所在文件夹」→ 资源管理器一律打开「文档」，
既不显示文件所在目录，也没有选中当前文件。老板连点 4 次留下 4 个标题为「文档」的窗口。

### 根因（argv 实证 + 真机对照）

旧实现（S1 时为了修中文路径而引入）：

```js
spawn('cmd.exe', ['/c','start','','explorer.exe', `/select,"${abs}"`])
```

**手写的双引号**经 Node spawn 的自动 quoting + `cmd start` 两层转义后
**残留在路径里** —— 用 receiver 记录最终 argv，收到的是：

```
/select,"G:\...\x.png"      ← 引号成了字面字符
/select,G:\...\x.png        ← 干净形式（不经 cmd、不手工加引号）
```

explorer 解析 `/select,"..."` 失败 → 回退打开默认位置「文档」。
与文件名/类型/是否含空格**无关**，所以图片、文件、音视频三类全部命中。

**决定性对照实验**（真机，看窗口标题）：

| 写法 | 「文档」窗口数 |
|---|---|
| 基线 | 4 |
| A 旧写法（cmd start + 手写引号） | **4 → 5（+1）** ← 复现 bug |
| B 新写法（直接 spawn，无引号） | **5 → 5（0）** ← 修复有效 |

### 次生问题（掩盖了故障）

旧代码只看 `cmd start` 退出码 0 就返回 `ok:true`。
而 **explorer 参数无效时 cmd 照样退出 0** —— 这是**假成功**，前端不报错，所以一直没被发现。

### 修法

1. **Windows select**：`spawn('explorer.exe', [`/select,${abs}`])`，
   **不再手工加引号、不经 cmd 中转**，交给 Node 自己处理空格与中文 quoting（argv 实测干净）。
2. **Windows play**：直接 `spawn(abs, [], { detached })` 用文件关联，同样不经 cmd。
3. **macOS**：`open -R <file>`（才能真正在 Finder 里选中文件，不是只打开目录）。
   **Linux**：`xdg-open <dirname>`（无通用「选中文件」协议）。
4. **返回体带 `absolute` / `basename` / `dirname` / `via` / `command` / `platform`** 便于排查。
5. **不再把退出码当「已定位到文件」的证据** —— 语义改为「命令已发出」，
   退出码只作附加信息回报。真正的验证靠真机看窗口。
6. **定位文件不再受大小限制**：reveal 传 `Number.MAX_SAFE_INTEGER` 给 `resolveReadable`，
   只校验存在 + isFile + 路径越界。之前用 `max(image, media)` 做 cap，
   **大音视频会被判 404「文件不存在或不可读」**。

### ⚠️ 二次修：`windowsHide: true` 会让 explorer 窗口不显示

改完 spawn 后做「清空所有 explorer 窗口 → 执行 → 看是否新开」的决定性验收，
发现**新写法根本没开窗**（窗口 0 → 0）。变量隔离测试定位到真凶：

| 配置 | 窗口 | 标题 |
|---|---|---|
| `detached:true, stdio:ignore, windowsHide:true` | **0 → 0** ❌ 不开窗 | — |
| `detached:true, stdio:ignore, windowsHide:false` | 0 → 1 ✅ | `2026-11-03-产出画廊插件` |
| `detached:true, stdio:ignore`（不设） | 0 → 1 ✅ | `2026-11-03-产出画廊插件` |

**`windowsHide: true` 会抑制 explorer 的窗口显示。**
reveal 的目的就是让用户看见窗口，隐藏它等于没做 —— 已全部去掉。

（这个坑是「改对了一半」：argv 干净了，但窗口被藏起来了，
如果没做「清空后看是否真开窗」的对照，会误判为已修好。）

### 最终真机验收（三类资产，清空窗口后逐个测）

| 资产 | 文件 | 窗口标题 |
|---|---|---|
| 文件（中文路径） | `dsh-gallery-结构方案裁定.md` | **`2026-11-03-产出画廊插件`** ✅ |
| 图片（空格+中文） | `cover-1x1-dark.png` | **`img`** ✅ |
| 音视频 | `tool_test_cut.mp4` | **`验收`** ✅ |

三个都是**目标目录名，没有一个是「文档」**。

### 探测结论：为什么没用 Electron shell.showItemInFolder

实证 `dsh-desktop-host/lib/index.js` L243-245：

```js
args: ["--expose-internals", process.argv[5]],
ELECTRON_RUN_AS_NODE: "1",
```

host 是 **`ELECTRON_RUN_AS_NODE=1` 的纯 Node 进程**，`require('electron')` 拿不到 `shell`。
（`shell.openExternal` 只在 Electron 主进程 `lib/main.js` 里用。）
→ 官方 API 不可用，走 spawn 路线。

### 验证

- 真机对照实验：「文档」窗口数 A +1 / B 0（如上表）
- 三条发布检查：`build --check` 逐字节一致 / `npm test` 5/5 / `check.sh --install` 18 PASS 0 SKIP
- v0.13.5 的 UI 修复（非模态 z-index 50 / 硬编码配色 / 独立入口 / 禁用原因文案）**未回退**

### 教训

**「命令发出去了」不等于「用户看到结果了」。**
旧代码拿退出码当成功证据，而 cmd/explorer 对无效参数也返回 0 —— 
假成功让这个 bug 活了整整 5 个版本（从 S1 到 v0.13.5）。
凡涉及「外部程序副作用」的操作，**验收必须看外部程序的可见结果**（窗口标题/文件选中），
不能只看自己的返回码。

---
## [0.13.5] - 2026-11-08

**主题：修反馈篮模态遮罩与低对比配色 + 独立入口。**

老板手动复核在步骤 2 就被挡住，后续全部无法验证。这是实现缺陷，不是操作问题。

### P0-1：遮罩改非模态（「无法添加第二张」的根因）

`.dg-feedbackLayer` 原来是 `z-index: 9999` + `inset: 0` + 55% 黑幕，
**全屏拦截所有点击** —— 面板一开，底下所有卡片都点不到，
`document.elementFromPoint(卡片中心)` 返回 `.dg-feedbackWarn`。

改为非模态浮层：
- `z-index` **9999 → 50**（必须低于 `.dg-ctxLayer` 的 60，否则右键菜单被盖住）
- `background: transparent`（去掉黑幕）、`pointer-events: none`（全屏层不拦截）
- 布局改 **右下角浮层**（`align-items/justify-content: flex-end` + `padding: 16px`）
- `.dg-feedback` 加 `pointer-events: auto`（只有面板本体拦截）+ `box-shadow` 代替黑幕做层次
- 尺寸收窄 `width: min(420px, 46vw)` / `max-height: 60vh`
- `aria-modal: true` → **false**（已非模态）

结果：面板外的区域点击穿透到底层卡片 → 可以继续右键标记第 2、3 张。

### P0-2：配色不再依赖宿主变量

**关键 CSS 陷阱**（真机实测）：宿主 `--dsw-alias-*` 变量**已定义但值为空字符串**，
而 `var(--x, fallback)` 在变量「已定义但为空」时**不会启用 fallback** → 整条声明作废 →
继承父级深色（实测 `color: rgb(15,17,21)`，与背景 `rgb(27,30,36)` 同为深色，几乎看不见）。

所以「给现有 `var()` 补 fallback」**是无效修复**，必须硬编码。已全部改为：
- 面板 `background: #1b1e24; color: #e8eaed; border: 1px solid rgba(255,255,255,.14)`
- 标题 `#f0f2f5`、条目/文件名 `#e8eaed`、次要文字 `#a9b1bd`
- `.dg-primaryBtn` 实色高对比：`#4a7cff` + `#ffffff`，hover `#5b88ff`
- **禁用态不再靠 opacity**：`opacity: 1` + `background: #3a4250` + `color: #c3cad6`（仍清晰可读）
- 顺手把 `.dg-btn` 基础样式（含 4 个空变量）一并改硬编码 —— 影响**全插件按钮**，
  不只是反馈篮（其它面板同样受益）

### P0-3：禁用原因看得见 + 独立入口

- `foreignItems > 0` 时，**按钮文案直接改成「含其他会话条目，无法生成」**，不再只靠悬停 title
- 空篮子时显示「还没有标记」
- 警告条改高对比（`#4a3618` 底 + `#ffd08a` 字 + `⚠` 图标）
- **新增独立入口**：右下角常驻「反馈篮 · N 条」toggle 按钮（`data-gallery-open-basket`），
  关闭后能直接重开，不必再标记一张卡

### 验证（离线 CSS/hit-test 复核）

- 27 项 CSS 断言全过：反馈篮内**零 `var(--dsw-alias-*)`**、z-index 层级正确、
  关键规则值（#1b1e24 / #e8eaed / #4a7cff / opacity:1）全部到位
- hit-test 推断：全屏层 `pointer-events: none` → 穿透；面板 `auto` → 拦截；
  `ctxLayer(60) > feedbackLayer(50)` → 右键菜单在反馈篮之上
- 三条发布检查：`build --check` 逐字节一致 / `npm test` 5/5 / `check.sh --install` 18 PASS 0 SKIP

### 未改动（硬约束）

运行时逻辑全部保持 v0.13.4：草稿写入 composer 的三条 DOM 路径、异步判据、幂等、
marks 原子写、seam v1、历史会话禁用判定 —— **一行未动**。

---
## [0.13.4] - 2026-11-08

**主题：修最后一处 —— 草稿从 2 份降到 1 份。**

### 根因：路径 1 内部的双事件（不是路径重复）

v0.13.3 的异步判据 + 短路已生效（真机 event 计数：`beforeinput=1, input=1, paste=0, execCommand=0`），
但草稿仍是 **2 份**（770 字 ≈ 385×2）。

**微探针钉死**：
- 单独 dispatch `beforeinput` → 等 160ms → state 6 字 ✅
- 随后单独 dispatch `input`（同样 data）→ 等 160ms → state **仍 6 字**（第二个被忽略）

→ **`beforeinput` 与 `input` 在同一同步块连发、中间没有 flush 时，
Lexical 在 flush 前把两次都排进更新队列，各插入一份。**
微探针中间等了 160ms，state 已 flush，所以第二个事件被忽略。

上一版 4 份 = 三条路径各插 + 双事件；这一版 2 份 = 单条路径的双事件。

### 修法

**路径 1 只 dispatch `beforeinput`，删掉紧随的 `input` 事件。**

真机实证：只发一次 beforeinput（完整 385 字草稿）+ 等 300ms
→ `draftLen=385`、`stateLen=385`、`"Annotation 1"` 恰好 2 次、`singleCopy=true`。

路径 2（paste）/ 路径 3（execCommand）/ 短路 / 幂等 / 异步判据全部保留。

### 两处加固

1. **幂等改用 `headProbe`（前 24 字）**，不再全串匹配
   —— 全串匹配在「草稿后跟了用户自己打的字」时会失效。
2. **`late-flush` 判据改严格**：必须「state 长度 ≈ `text.length`（±8）
   **且** 草稿头出现**恰 1 次**」。之前 `includes(probe)` 会让半份写入也通过（静默污染）。
   头出现 > 1 次时直接报 `duplicate-write-N` 失败。

### 验证：对照实验

离线模拟「同步块双事件被排队各插一份」的 Lexical 行为：

| 场景 | state | 出现次数 |
|---|---|---|
| A) 只发 `beforeinput`（修复后） | 28 字 / 草稿 28 字 | **1 次** ✅ |
| B) 加回 `input`（反向对照） | 56 字 / 草稿 28 字 | **2 次** ← 精确复现真机 bug |

对照成立 → 证明模拟真实复现了问题，且修复确实消除了重复。

### ⚠️ 验收计数口径（别按错的期望值误判成重复）

**单份草稿里 `Annotation N` 的正确出现次数**：

| 标记 | 单份正确次数 | 2 份时（bug） |
|---|---|---|
| `Annotation 1` | **2 次** | 4 次 |
| `Annotation 2` | **2 次** | 4 次 |
| `Annotation 3` | **1 次** | 2 次 |

**为什么 ann1 / ann2 是 2 次**：草稿开头那句说明
「请按 `Annotation 1：`、`Annotation 2：` … 逐条回应」
**本身就含 `Annotation 1` 和 `Annotation 2` 各一次**，再加上条目本身那次 = 2 次。
而 `Annotation 3` 只在条目里出现 = 1 次。

真机实测（v0.13.4）：全文 385 字 / `singleCopy=true` /
`ann1=2, ann2=2, ann3=1` —— **这是正确结果，不是重复**。

### 教训

**同一同步块内连发多个「插入」类事件，会被调度器合并/重复处理。**
写完一个事件后必须 `await` flush 再发下一个，或者干脆只发一个。
这类 bug 的特征是「判据显示成功，但结果是多份」——静默的数据污染，比失败更危险。

---

## [0.13.2] - 2026-11-08

**主题：改走「零 inject 纯 DOM」的 B 路线 —— A 方案（inject conversation.input）会导致 DSH 启动失败。**

### A 方案的致命问题（已废弃）

v0.13.1 在 `inject` 里加了 `'conversation.input'` + `'sessions'`。真机重启后：

```
Error: web boot: 1 entry did not activate
  dsh-gallery: pending (waiting for service: conversation.input)
    at app.asar/lib/main.js:12437:15
```

**页面永久停在「HARNESS Loading plugins…」，随后主进程退出、CDP 断开。**

原因：`conversation.input` 在 web boot 阶段**根本没就绪**，Cordis 插件一直 pending，
宿主判定启动失败。**声明式 inject 这条路在本机 0.2.1-rc.5 上不可用。**

同时源码实证（L19270 / L19278）：`renderSlot("conversation.input.left", {})` 和
`.right` 的 props **只传 `{}`**，不透传 `input` 对象 ——
所以即使不崩，零 inject 也拿不到这个服务。

### B 路线：零 inject 三路径纯 DOM

`inject` 回到 `['slots', 'locale', 'sidebarRightTabs', 'sidebarRight']`，
草稿写入改为三条 DOM 路径按序尝试：

| 顺序 | 路径 | 依据 |
|---|---|---|
| 1 | `beforeinput` + `input` 事件 | Lexical 注册了 `["beforeinput", ...]`（L6592） |
| 2 | 模拟 `paste`（`ClipboardEvent` + `DataTransfer`） | Lexical 注册了 `["paste", Pn]`（L6587），paste 有完整命令处理（L10559） |
| 3 | `document.execCommand('insertText')` | 已知**只改 DOM 不同步 Lexical state**，仅作最后兜底 |

**成功判据不是 `innerText`**（那会假通过），而是
`editor.getEditorState()` 内部 state 的真实文本增长 ——
editor 实例从 `el.__lexicalEditor` 取（Lexical 官方在 editable 元素上挂的，L11286）。

三条都失败才落剪贴板，notice 明确「未写入输入框」（`kind:'failed'`）。

**已实证不可用的路径**：
- `document.execCommand('insertText')` —— 只改 DOM，`selectAll+delete` 清不掉，说明 state 仍空（阿枢实测）
- `editor.update()` 构造节点 —— Lexical 已被压缩混淆，`$getRoot` / `$createParagraphNode` 标识符不存在
- CDP `Input.insertText` —— 是外部调试器通道，插件 bundle 内用不了

### 同时

- 清理 `src/src/` 冗余 23 个文件（`cp -r` 套娃造成，白名单不发布）
- 修正 `_s3a_fix_verify.txt` 里「7 个 src 分片 FAIL」与「35 文件 MATCH」的自报矛盾 ——
  FAIL 来自旧副本，清理后重核

### v0.13.2 后续修复：草稿被判据假阴性写成 4 份

**真机暴露的第二个坑**：`Lexical` 的 state 更新是**异步 flush**。
dispatch 事件后**立刻**读 `getEditorState()` 永远读到旧 state →
三条路径全部被同步判据判成"失败" → 后续路径依次再插一次 →
**草稿被写入 4 份**（真机实测 1524 字 ≈ 381×4，一发送就会发出 4 份重复内容）。

修法（7 项）：
1. **判据改异步**：每条路径 dispatch 后 `await` 一个宏任务（80ms）再读 state
2. **短路**：任一路径成功立即 `return`，不再继续后续路径
3. **删掉 `el.innerText.length > 0` 的兜底** —— 它是重复写入的直接推手，
   而且会把 DOM-only 误报成 composer 成功
4. **幂等**：写入前先等 flush 读当前 state，若已含目标文本直接返回 `already-present`
5. **via/detail 如实回报**真正生效那条（不再报 `execCommand-dom-only`）
6. 同步修 `_probe/dg-lexical-probe.js` 的判据（v4 加等待 + 每路径 reset + 新增 `testIdempotent()`）
7. 本文档补上「需等待异步 flush」

**验证**（离线模拟异步 flush）：
- `beforeinput+input` 判 ok=true、after=23（同步判据下会误判 false）
- 幂等测试：连续写 3 次 → 第 2/3 次跳过 → 最终出现 **1 次**

**教训**：**测 DOM/编辑器写入时，「写入后立刻读状态」这个判据本身是错的。**
组件可能用异步调度（React/Lexical/自研 scheduler 都常见），
必须 await 一个宏任务再读，否则会把成功判成失败并触发重复写入。

### 教训

**声明式 inject 不是「声明了就能用」**：服务未就绪时插件会 pending，
而宿主把 pending 当启动失败。**对 boot 阶段可能未就绪的服务，零 inject + 运行时探测更安全。**

---

## [0.13.1] - 2026-11-08

**主题：修 S3-a 真机验收发现的 3 个问题（主链路 composer 写不进 + 编辑死按钮 + seam 契约偏差）。**

### P0-1：草稿没进 composer，静默退到剪贴板

**现象**：真机点「生成决策草稿」后 composer `innerText` 长度 0，
反馈篮 notice 是「草稿已复制到剪贴板（输入框通道不可用）」；剪贴板确有内容。
**不是抛错进 catch，而是条件判断直接不成立** —— 零 console.warn。

**根因**（app.asar 实证）：
- `13-entry.js` 的 `inject` 只有 `slots / locale / sidebarRightTabs / sidebarRight`，
  **没有 `conversation.input`** → `ctx.get('conversation.input')` 返回 undefined
- 即便拿到，`for(actx)` 还要求 retained Session scope（L15797 会抛错）

**我之前的错误**：注释写着「官方通道已实证」，但那只读了 `actions.setDraft` 的定义，
没验证「插件能否拿到这个服务」。

**修法**：
- `inject` 加 `'conversation.input'` + `'sessions'`（都是公开 UI 服务，`agents` 仍不注入）
- 优先 `inputService.shell(sessionId).setDraft(text)` —— L15891 按 sessionId 直取 resident shell
- 退化 `inputService.for(ctx.sessions.scope(sessionId)).setDraft(text)` —— L17270 官方用法
- 两条都失败才落剪贴板，且 **notice 标明 kind='failed'**，明确写「未写入输入框」

### P0-2：反馈篮「编辑」是死按钮

**现象**：点击 `[data-gallery-feedback-edit]` 前后 DOM 零变化 ——
`onEdit` 只 `setEditingItem(it)`，全 src/client 没有任何消费方。

**后果**：`reason` / `changeOnly` / `keep` 用户填不了 →
草稿里「只改 X」「其余锁死」永远为空 →
**调研结论 4（生成图改稿最关键的一条）完全没落地**。

**修法**：在 `FeedbackBasket` 内实现编辑弹窗，三个字段：
- 理由（textarea）
- 只改（input，逗号/中文逗号/顿号/分号分隔 → 数组）
- 锁死（input，同上）

保存回调 `onEditSave(relPath, patch)` → `updateMark` 更新本地 state + 落盘 marks。
空数组不写进契约，避免草稿出现空的「只改：」。

### P0-3：seam 契约偏差 —— 卡片缺 data-gallery-relpath

**派单要求**卡片挂 `data-gallery-relpath` 兜底，实际只有 `data-gallery-card` / `data-gallery-file`，
`getSelection()` 只在查看器打开时读 `[data-gallery-viewer] [data-gallery-src-relpath]`。
→ 独立包 S3-c 拿不到「右键选中的卡片」。

**修法**：
- 三类卡片（`Card` / `FileCard` / `MediaCard`）全部补 `data-gallery-relpath`
- `getSelection()` 改多来源：查看器 → 最近右键卡片（`lastContextRelPath`）→ 焦点卡片
- 返回对象带 `source` 字段标明来源（`viewer` / `context-menu` / `focus`）

### 同时清理

- `dsh-gallery/src/src/`、已安装副本的 `src/src/`（18 + 54 个冗余文件，`cp -r` 套娃造成）
- 同步脚本改为**只覆盖文件不删目录**，避免再次套娃

### 教训

**「读到了 API 定义」≠「插件能拿到这个服务」。**
我之前只读了 `actions.setDraft` 的实现就断言「官方通道已实证」，
实际漏掉了 `inject` 声明和服务获取链路。真机一测就露。

**验收必须走完整链路**：inject → ctx.get → 调用 → 副作用可见（composer 里真有文本）。

---

## [0.13.0] - 2026-11-08

**主题：S3-a —— 结构化反馈契约 + 反馈篮 + 决策草稿送 composer（人确认）。**

调研结论见工作区报告《dsh-gallery-S3调研与线路.md》：需求不止「标记」，共 11 类；
本次做其中 5 类纯文本可表达、高频、零私有 API 的（判定 / 单维重做 / 选择性重生成 / 批量合并 / 流程控制）。

### 前置（不可跳）

- **原子写**：`dsh-gallery.json` 写盘改 `tmp → rename`，不再有半截文件。
- **marks 独立成文件** `dsh-gallery-marks.json`：主插件有两个写者（设置 + 标记），
  放同一文件会互相覆盖（A 读 → B 读 → A 写 → B 写，A 的改动被 B 的旧快照冲掉）。
  拆开后各管一份，配合原子写不会丢写。

### 反馈契约 v1（`src/shared/feedback-text.js`，双端复用）

```js
{ schema: 1, source: 'dsh-gallery', sessionId, status: 'draft|sent',
  items: [ { relPath, category, action, reason?, changeOnly[]?, keep[]?,
             preserve[]?, region?, params? } ], createdAt }
```

`action` 首版 6 个：`approve` / `reject` / `finalize` / `redo-one-dim` /
`regenerate-selected` / `set-reference`。

**渲染规则（调研结论 4）**：每条必须同时写「只改 X（changeOnly）」与「其余锁死（keep）」，
生成类工作流实证这样远好于「再改改」；逐条用 `Annotation N：` 编号，便于模型逐条回应
（参考 `dsh-quote-annotate-pro` 的契约）。末尾统一收口：「除明确要改的部分外，其余全部保持原样，不要整张重做」。

### UI

- 卡片右键 → **6 个标记动作** → 进**反馈篮**（自动编号、可删、可清空）。
- 「生成决策草稿」→ **写进 composer 草稿**，**由人确认后手动发送**。
- 连点合并成一条（一次生成只产出一条消息，不逐条发）。
- **历史会话卡片禁用提交**（条目归属会话 ≠ 当前会话时按钮 disabled）。
- 全局视图显式标「将发往会话：XXX」。

### 「送 composer」用的是哪条通道（实测结论）

**官方通道**（已读 `app.asar` 的 `dsh-client-ui-conversation/lib/client.js` L14951-14966 实证）：

```js
ctx.get('conversation.input').for(ctx).setDraft(text)
```

`setDraft` 只替换草稿文本、**不会发送**，正好满足「人确认闸门」。
`for(actx)` 要求 actx 有 session 绑定，拿不到时会抛错。

**兜底通道**：捕获异常后退化为「复制到剪贴板 + 提示用户粘贴」
（`dsh-quote-annotate-pro` 的零 inject 做法）。两条通道都不碰 `submit()`。

### seam v1

`window.dshGallerySeam = { version: 1, getSelection(), subscribe(fn), getMarks(), setMark(), getFeedbackDraft() }`
—— 窄接口，**不含发送能力**。卡片挂 `data-gallery-*` 属性作 DOM 兜底。

### Host 新增两个 op

- `getMarks` → 读 `dsh-gallery-marks.json`
- `marks` → 设 / 清一条（校验 action 在 `MARK_ACTIONS` 内，非法返回 400）

### 并发缺陷（自测中发现并修复）

首次自测 10 次并发 `setMark` 报 `EPERM`：tmp 名只用 `pid`，同进程并发写者共用同一 tmp 文件。
修法：tmp 名加 `pid + 时间戳36进制 + 随机串`，并加**进程内写队列**把「读-改-写」串起来。
修复后 10 次并发写 JSON 合法、条数正确（2 原有 + 10 新增一条不漏）、tmp 零残留。

### check.mjs

第 **17（seam schema 版本一致）**、**18（marks 原子写）** 从 SKIP 转为 PASS：
18 项全过、0 SKIP。

---

## [0.12.1] - 2026-11-08

**主题：修「面板内视频拖不动进度条」+ 两个回归。**

### 核心修复：面板内播放改用 blob URL

**现象**：`<video>` 能播（readyState=4、duration 正常、自动播放），
但 `seekable` 恒为 `[0,0]`，`currentTime` 设 3 后回 0 —— 进度条拖不动。
4 个视频（6.07s / 212.74s / 5.03s / 8.07s，含 127MB）全部复现。

**排查**：页面内 `fetch(v.src, {headers:{Range:'bytes=0-99'}})` 能拿到
`206 + Content-Range: bytes 0-99/1196868 + Accept-Ranges: bytes`
—— **Host 媒体路由完全正常**。

**真根因在 DSH 桌面宿主**（`app.asar` 的 `/lib/main.js` L8243-8255）：

```js
const WITHHELD_RESPONSE_HEADERS = [
  "set-cookie", "content-encoding",
  "content-length",     // ← 关键
  "transfer-encoding", ...
];
// forwardWebRequest() 转发 Host 响应时执行 outgoing.delete(name)
```

桌面宿主把 `content-length` 剥掉了。Chromium 收到**无总长度的流式响应**，
无法建立可 seek 区间 → `seekable = [0,0]`；但流式解码正常，所以**能播不能拖**。

**这是宿主代码，插件改不了。** 所以改用 blob：

```
POST /api/dsh-gallery {op:'raw'}  →  完整字节（走 /api 网关，不经 dsh-app 媒体管线）
URL.createObjectURL(blob)         →  <video src="blob:...">
```

blob 是**完整数据在内存**，Chromium 知道确切大小 → `seekable = [0, duration]`。

**实测结果**（真机 DOM 级验证）：
- `tool_test_cut.mp4`（1.1MB）：`seekable = [0, 6.071977]`，`currentTime` 设 3.04 停在 3.04 ✅
- `voice.mp3`：251ms 载入完成，`seekable = [0, 96.5]`，拖到 48.25 → 48.72 ✅
- 截帧在 blob 下 canvas 未被 taint，正常 ✅

### 两个回归（本轮发现并修复）

**P0-1：114 张视频缩略图全部丢失**

`src/client/06-media.js` 的 `makeFirstFrame()` 里 `video.src = url`，
但重构时把 `url` 的定义删掉了 → 每次卡片进视口抛
`unhandledrejection: ReferenceError: url is not defined`，缩略图全退化成 🎞 占位符。

修法：补回 `const url = mediaUrlOf(item.relPath, item.mtime)`（缩略图只取首帧、
不需要 seek，直链即可），并给 Promise 链补 `.catch()` 兜底。

**P0-2：127MB 大文件 raw 返回 404**

`host/http.js` 的 `raw` 分支调用 `resolveReadable(roots, path, opts)` **漏传第 4 个参数
`byteCap`**，于是回退到 `maxImageBytes`（默认 64MB），127MB 文件被 `stat.size > cap`
过滤掉 → 返回 null → 404。

对照 `media` 分支传的是 `resolved.maxMediaBytes`（默认 200MB），所以直链能播、raw 不能。

修法：raw 分支补传 `resolved.maxMediaBytes`。
**实测：127MB 文件 raw 从 404 变成 `200 + 132881875 字节`。**

**P0-3：failed 状态下底部仍显示「载入中」**

底部 meta 文案只区分 ready / 非 ready，没处理 failed。
改为三段：`已载入，可拖动进度条` / `载入失败` / `载入中`。

### 关于大文件策略（保留「全部 blob」，不加大小分档）

理由：
1. 加分档会让大文件**重新失去面板内拖动**，等于回到本次要修的问题；
2. 127MB 失败是 raw cap 的一行 bug，**不是 blob 策略的固有代价**；
3. 实测 7.8MB 文件与 96.5 秒音频都是 250ms ~ 秒级完成，中文路径也正常。

**先修 cap，再用实测数据谈分档**，不拍脑袋加分支。

---

## [0.12.0] - 2026-11-08

**主题：S2 结构重构 —— Client 拆成 13 个分片 + 独立 CSS + 协议单一真源。**
**零功能变化、零新增依赖，但新增一个零依赖构建步骤。**

### 做了什么

`client.js` 4213 行拆成 `src/client/` 下 13 个分片 + 1 个独立 CSS：

| 分片 | 行数 | 职责 |
|---|---|---|
| `00-head.js` | 68 | 包裹头 + 常量 + isImageItem/isVideoItem |
| `01-i18n.js` | 325 | 中英字典（152 个键 x 2 语言） |
| `02-util.js` | 175 | 格式化 / 图片压缩 / 并发限流 |
| `03-theme.js` | 6 | CSS 占位（构建时内联 styles.css） |
| `04-paths.js` | 49 | 路由与路径助手 |
| `05-ctxmenu.js` | 119 | ContextMenu + ConfirmDialog |
| `06-media.js` | 362 | MediaCard + MediaPlayer（含截帧） |
| `07-cards.js` | 193 | mediaUrlOf + FileCard + Card |
| `08-viewer.js` | 592 | TEXT_EXTS + Viewer（看图/原图） |
| `09-settings.js` | 255 | SettingsPanel |
| `10-body.js` | 754 | GalleryBody（主容器） |
| `11-chrome.js` | 208 | Pager + ScrollRail |
| `12-entry.js` | 108 | 标题/入口按钮 + 导出 |
| **`styles.css`** | **994 行** | 面板样式独立成真 `.css` 文件 |

### 新增：`src/shared/protocol.js` —— 协议单一真源

**这是 S2 最重要的一项。** 拆分前 `ROUTE` / `MEDIA_ROUTE` / 扩展名表在
`client.js` 和 `index.js` 里**各存一份**，改路由要改两处、漏一处就打不通。

现在由 `scripts/build.mjs` 同时做两件事：
- 把 `src/shared/protocol.js` 注入 client bundle（**剥掉 `export` 关键字**，
  因为 client 必须是单文件、无 ESM 语句）
- 生成 `host/protocol.js` 供 Host 侧 `import`

两边**不可能再漂移**，`check.mjs` 第 16 项专门盯这个。

### 构建器

`scripts/build.mjs` 从 S0 的 noop 版切到真拼接：

```bash
npm run build          # 生成 client.js + host/protocol.js
npm run build -- --check   # 只读比对，产物与源码漂移 → 退出码 1
```

**零依赖**：只用 `node:fs` / `node:path`，不引入 esbuild / vite / rollup。
只做字符串拼接 + 转义（CSS 里的反引号和 `${}` 会被转义，避免破坏模板字符串）。

### 兼容性

- 运行时产物仍是**单文件 client.js**（DSH 加载器硬约束）
- 首行仍是 `window.__ModuleLoader__.load({`（GENERATED 注释放在 factory 内，不影响外层解析）
- 功能等价性已验证：**186 个 CSS 选择器一个不缺、152 个字典键一个不缺、31 个函数一个不少**
- `package.json` `files` 加 `host/*.js`；`install.mjs` `REQUIRED` 加 `host/protocol.js`
- `.npmignore` 排除 `src/` 与 `scripts/`（源码不进 npm 包，产物才是运行时）

### 验证

- `./check.sh --install` **16 项全过**（含新启用的第 16 项：分片顺序 + shared 常量一致）
- 真实加载：2 条路由（media + ops）、图片 5495、媒体 134 —— 与拆分前**完全一致**
- 三处一致性：源码 / 已安装 / 开源仓库，`client.js` 与 `host/protocol.js` 哈希相同

### 踩到的坑（S2 实测暴露 3 个）

1. **GENERATED 注释放文件最外层有解析风险** —— 虽然前置注释理论上合法，
   但 DSH 加载器只认 `window.__ModuleLoader__.load` 调用，放最外层等于赌它容忍。
   **改放到 factory 内部，与原来结构一致，零风险。**

2. **CSS 内联必须转义** —— `styles.css` 里若有反引号或 `${}`，直接塞进模板字符串会破坏语法。
   构建器现在会转义 `\` / `` ` `` / `${`。

3. **⚠️ `VIDEO_EXTS` 从 Set 变成数组，两处 `.has()` 没跟着改（真机崩溃）**

   我为了把扩展名表收进 `src/shared/protocol.js` 单一真源，
   把原来的 `const VIDEO_EXTS_CLIENT = new Set([...])` 改成了
   `const VIDEO_EXTS = [...]`（数组）。

   **但有两处还在用 `.has()`**：
   - `client.js` 的 `10-body.js`：`VIDEO_EXTS_CLIENT.has(ext)` → 变量名已不存在 → **ReferenceError**
   - `host/scan.js`：`VIDEO_EXTS.has(ext)` → 数组没有 `.has()` → **TypeError**

   **后果**：点音视频栏时组件渲染抛错，整块面板消失（用户看到空白）；
   Host 侧 `mediaType` 判定全部失效，视频会被当音频。

   **教训**：把 `Set` 改成数组（或反向）是**破坏性变更**，
   `node --check` 和模块加载测试都**抓不到**——只有真正渲染组件、真正调扫描才会炸。
   今后改容器类型，必须同步 `grep` 全仓 `.has(` / `.includes(` 用法。



1. **GENERATED 注释放文件最外层有解析风险** —— 虽然前置注释理论上合法，
   但 DSH 加载器只认 `window.__ModuleLoader__.load` 调用，放最外层等于赌它容忍。
   **改放到 factory 内部，与原来结构一致，零风险。**
2. **CSS 内联必须转义** —— `styles.css` 里若有反引号或 `${}`，直接塞进模板字符串会破坏语法。
   构建器现在会转义 `\` / `` ` `` / `${`。

---

## [0.11.3] - 2026-11-08

**主题：S1 结构重构 —— Host 拆成 10 个模块。零功能变化、零构建步骤。**

### 做了什么

`index.js` 从 **1824 行** 减到 **34 行薄入口**，逻辑搬进 `host/`：

| 模块 | 行数 | 职责 |
|---|---|---|
| `host/constants.js` | 149 | 常量与默认值（ROUTE / DEFAULTS / 工具集 / 扩展名） |
| `host/fsutil.js` | 137 | 路径越界、读文件头、图片尺寸探测、参数归一化 |
| `host/settings.js` | 226 | 设置读写、根目录探测与校验、配置解析 |
| `host/session.js` | 193 | 会话日志读取（zstd 多帧拼接） |
| `host/classify.js` | 71 | 资产分类（最终 / 输入 / 中间） |
| `host/groups.js` | 93 | 按对话分组 |
| `host/scan.js` | 532 | 提取资产、扫描目录、分页 |
| `host/media.js` | 123 | HTTP Range、流式下发、MIME |
| `host/http.js` | 338 | JSON 响应 + 两条路由注册 |
| `host/session-index.js` | 188 | 会话索引（原根目录文件搬入，根级留 re-export） |

### 为什么 Host 不用构建

Host 是标准 Node ESM（`"type": "module"`），**原生支持相对 import**。
把 9 个模块拼回单文件要剥离 `import`/`export`、处理命名冲突、丢 source map、
Node 报错栈重新变成 `index.js:1234` —— **零收益、纯新增风险**。

所以：**Client 因「单 bundle 约束」必须拼；Host 因「标准 ESM」不用拼。**

### 兼容性

- 公开导出保持不变：`inject` / `apply` / `ROUTE` / `MEDIA_ROUTE` /
  `scanGallery` / `validateRootCandidate` / `writeSettingsFile` 全部照旧。
- 根级 `session-index.js` 改为 re-export，外部 `import './session-index.js'` 仍可用。
- `package.json` 的 `files` 加 `host/*.js`；`install.mjs` 的 `REQUIRED` 同步补 10 项。

### 验证

- `./check.sh --install` **15 项全过**（含临时 DSH_HOME 真实安装实测）
- 冒烟测试 **26 项全过**：图片 5495 / 媒体 134 / 分组 27 组，与拆分前完全一致
- 三处一致性：源码 / 已安装 / 开源仓库，`host/` 10 文件逐一哈希相同

### 踩到的两个坑

1. **静态语法检查抓不到缺失 import** —— `scan.js` 漏了 `buildSessionIndex` 的导入，
   `node --check` 通过，但真实 `import` 加载后 `scanGallery` 直接报 `ReferenceError`。
   **结论：拆分后必须跑真实加载测试，不能只看语法。**
2. **同步脚本会把改动覆盖回去** —— 我把 `host/*.js` 只加到了 open-source 的 `package.json`，
   随后同步脚本用源码目录的 `package.json` 覆盖了它，导致 `install --dry-run` 报「必需文件不在白名单」。
   **结论：多目录同步时，配置文件要最后改、且三处一起改。**

---

## [0.11.2] - 2026-11-08

**主题：调整开头表述的力度（纯文档）。**

### 改动

- **把「能力边界」警告改轻**。v0.11.1 里那段写得过重
  （「把结论回传给主线，还没有做」被当成夸大宣传的纠正），
  但实际定位是 **`0.x` 开发预览版**，核心能力（实时看见、当场校验、就地处置）
  确实已经可用，路线图也如实标了未实现项 —— 不构成夸大。
  改为一句中性的版本状态说明，并给路线图加锚点链接。
- 版本 badge 跟到 0.11.2。
- 修掉开头一处多余的空格（`>  **让你…` 里多了一个空格导致缩进不齐）。

### 说明

这一版没有代码改动。三次连续文档补丁（0.11.1 / 0.11.2）说明一件事：
**README 需要和版本号一起维护**，否则很容易出现
「推荐命令指向五天前的版本」「承诺的功能其实没做」这类问题。

---

## [0.11.1] - 2026-11-08

**主题：修 README 三处会坑到真实用户的问题（纯文档补丁，无代码改动）。**

### 修复

1. **「推荐安装」的锁版本命令指向 v0.4.0（严重）**
   README 里写着 `git+https://...#03c05fb324ae...`，那个 commit 是 **11-03 的 v0.4.0**。
   用户照着「推荐」装，装到的是**五天前的初版** —— 没有音视频、没有 Range、没有分类视图。
   已改为当前 `v0.11.0` 的 commit（`a0dfb00`），并补一句「更推荐直接用 npm，
   版本号跟着 latest 走，不用每次手工核对哈希」。

2. **安全章节过期，与实际实现不符**
   原文写「单一 `POST /api/dsh-gallery`，不暴露任意文件读取接口」，
   但 v0.11.0 确实新增了一条**独立的 GET/HEAD 媒体路由**。
   新增「媒体路由的安全边界」一节，把三道防护
   （只读 / 跨站拒绝 / 路径白名单）与「不经过网关认证」这个事实写清楚。

3. **宣传语跑在能力前面**
   开头说「任务进行中就能校验和干预」，但路线图里「交付物手动 pin」明确标着 ❌ 未实现 ——
   实际只能看 / 隐藏 / 删除 / 预览 / 截帧，**把判断回传给主线这一步还没做**。
   已改为「看到 + 当场校验」，并加「能力边界」提醒，
   区分「实时看见（已能用）」与「回传干预（下一步）」。

### 为什么值得单独发版

这三条都是**用户照着 README 操作会直接踩坑**的：
装错版本、对安全边界有错误预期、对功能范围有错误预期。
文档错误比代码 bug 更难自查 —— 代码有测试，文档没有。

---

## [0.11.0] - 2026-11-08

**主题：媒体播放换成真 HTTP Range —— 大视频也能拖进度条了。**

### 根本改动：路由 API 从 `connection.fetch` 换成 `webServer`

之前（0.10.x）的判断是「DSH 的 HTTP 通道不支持 206」，于是退而求其次：
≤60 MB 用 blob 播放（能拖但占内存）、>60 MB 引导用系统播放器。

**那个判断是错的** —— 不是 DSH 不支持 206，是**用错了 API**：

| API | 参数 | 206 支持 |
|---|---|---|
| `ctx.connection.fetch.register` | Web Fetch API（`Request`/`Response`） | ❌ 网关层不透传 |
| **`ctx.webServer.register`** | **Node 原生 `(req, res)`** | ✅ **完全支持** |

探针实测确认（12 项全过）：HEAD 200 / `bytes=0-1023` → 206 / 中段 → 206 /
后缀 `bytes=-1024` → 206。

### 结果对比

| | 0.10.7 | **0.11.0** |
|---|---|---|
| 127 MB 视频 | ❌ 只能外部打开 | ✅ **面板内直接播 + 拖进度条** |
| 拖进度条 | ✅ 仅 ≤60 MB | ✅ **任意大小** |
| 内存占用 | 等于文件大小（blob） | **恒定几 MB**（流式） |
| 点开的等待 | 等整个文件载入 | **立即开播**（只拉首段） |

### 安全（三道防护）

媒体路由独立注册、不经 `/api` 网关认证，所以必须自己防护：

1. **只读** —— GET / HEAD，其余 405
2. **跨站拒绝** —— `sec-fetch-site: cross-site` 或 origin/host 不匹配 → 403
3. **路径白名单** —— 必须落在扫描 `roots` 内，否则能读任意文件
4. 附带 `x-content-type-options: nosniff`

---

## [0.10.7] - 2026-11-08

统一更新音视频说明：`package.json` description、`locale` 中英双语 meta、
README 新增「音视频画廊」章节、版本 badge 0.7.2 → 0.10.7。

---

## [0.10.6] - 2026-11-08

### 修复

- **媒体文件 404**：`resolveReadable` 用**图片的 64 MB 上限**卡音视频，
  127 MB 视频被判「不可读」→ 前端收到 404，「打开所在文件夹」点了没反应。
  修法：`resolveReadable` 加 `byteCap` 参数，媒体传 `maxMediaBytes`(200 MB)。

---

## [0.10.5] - 2026-11-08

### 修复

- **「打开所在文件夹」点了没反应**：`spawn('explorer.exe', ['/select,<中文路径>'])`
  对**含中文的路径**会静默以退出码 1 失败。实测对比确认后改用
  `cmd /c start "" explorer.exe /select,"<path>"`，退出码 0，正常。
- 客户端把失败原因**显示出来**（以前是 `.catch(e => console.error(...))` 静默吞掉）。

---

## [0.10.4] - 2026-11-08

### 新增 / 修复

- 大文件提示加「📂 打开所在文件夹」按钮（与「▶ 用系统播放器打开」并列）。
- 修按钮显示为灰色不可点：原来的 `dg-btn` / `dg-primaryBtn` 在媒体弹层里
  没有对应样式，改成独立定义的 `.dg-mediaActBtn` / `.dg-mediaActPrimary`。

---

## [0.10.3] - 2026-11-08

### 修复 / 新增

- **播放器「浏览器无法解码该格式」**：GET 路由**缺 HEAD 方法** ——
  浏览器加载媒体前会先发 HEAD 探测，只给 GET 就被判为不可解码。
  同时补 `requestBody: 'buffered'`（与官方 `/api/file` 一致）。
- **Blob 分档播放**：≤60 MB 完整载入内存（能拖进度条），>60 MB 引导外部打开。
- **截取当前帧**：播放时一键把当前画面存成 PNG，文件名带时间码。
- 文件名高对比显示（原来用了未定义的 CSS 变量，显示很暗像没渲染）。

---

## [0.10.2] - 2026-11-08

**主题：修 v0.10.1 音视频画廊的两个渲染 bug。**

### 修复

- **音视频卡片被渲染成图片卡片**：全局资产模式走的是「按对话分组」的渲染路径
  （`cardFor`），而 v0.10.1 只在扁平网格路径里加了 media 分支，
  分组路径仍一律 `h(Card)`。表现：媒体卡片显示「无法加载」，点开是图片查看器。
- **视频全被当音频**：分组摘要（`buildGroups`）没带 `extension` / `mediaType` 字段，
  客户端 `VIDEO_EXTS_CLIENT.has(undefined)` 恒为 false，所以所有视频都判成音频、
  没有首帧缩略图。

### 说明

- 根因是「分组视图」与「扁平视图」是两套渲染路径，改一处不够。
- v0.10.1 的扩展名隔离本身是对的（图片 5495 / 文件 2112 / 音视频 134，互不重叠）。

---

## [0.10.1] - 2026-11-08

**主题：音视频画廊（第三个 kind）。**

### 新增

- **独立的「音视频」画廊**：`.mp4/.webm/.mov/.m4v/.mkv/.avi/.ogv` 视频和
  `.mp3/.wav/.m4a/.aac/.flac/.ogg/.oga/.opus/.wma` 音频，与图片、文件并列第三栏。
- **视频首帧缩略图**：浏览器解码后 canvas 抽帧，**进入视口才做**（IntersectionObserver 懒加载），
  避免一页几十个视频同时解码把面板卡死。抽帧失败/超时会显示占位图标而不是白块。
- **面板内播放**：点卡片弹层播放，视频 `<video controls>`、音频 `<audio controls>`，
  `Esc` 或点背景关闭。
- **新增 GET 直链 `?path=`（支持 HTTP Range）**：媒体元素不能发 POST，所以单独注册 GET 路由；
  Range 让播放器能拖进度条、只拉需要的片段，**不把几百 MB 整个读进内存**。
- **体积上限 200 MB**：超过不列进列表，避免点开就卡（可用 `maxMediaBytes` 调整）。

### 说明

- 音视频从「文件画廊」里排除，不再混在文档列表里。
- 仍然**零依赖、零网络**：播放走浏览器原生能力，不引入 ffmpeg 或任何后端转码。

---

## [0.9.1] - 2026-11-07

**主题：修「右键查看原图打开的仍是缩略图」。**

### 修复

- **右键「查看原图」进入后显示的仍是 1600px 预览图**：两个 `useEffect` 的执行顺序冲突。
  「换图时重置原图状态」的 effect 依赖 `item.relPath`，**组件首次挂载时也会执行一次**，
  把 `initialOriginal` 设置的初始 `originalMode=true` 立刻重置成 `false`。
  表现就是「原图其实已经加载了，但界面还停在预览图」。
  修法：给重置 effect 加 `lastRelPathRef` 守卫，只在 relPath 真正变化时才重置；
  另加一层响应，处理「查看器已显示时再次请求原图」的情况。

---

## [0.9.0] - 2026-11-07

**主题：原尺寸查看（看细节不再被 1600px 压缩限制）。**

### 新增

- **右键菜单「查看原图」**：图片卡片右键第一项，按原图像素打开查看器；
  只对图片出现，文件卡片不显示该项。
- **查看器内原图 / 预览切换**，三种入口：
  - 顶部「◎ 原图」按钮（远程控制无鼠标时的主要入口，够大够显眼）
  - 预览区**右键**切换
  - 快捷键 **`O`**
- **切换保留缩放与位置**：切到原图时 `zoom` / `pan` 不变，否则切过去跳回 1x 就没法对比。
- **按需加载 + 实时进度**：不预加载任何原图，只在要求时拉当前这一张；
  `fetchRaw` 改为流式读取并按 `Content-Length` 回报百分比进度。
- **失败可见可重试**：加载失败显示红条与原因，不会卡死在失败状态。

### 为什么需要

预览图压到 1600px，而实际产出常见 2400×7174 这类长图 —— 相当于丢掉约 4.5 倍细节，
放大后全是插值像素。按需加载保证几千张图也不会拖慢列表。

---

## [0.8.7] - 2026-11-06

### 改变

- 发布元数据补齐审计字段（`_npmVersion` / `_nodeVersion` / `gitHead`），
  与已收录插件的字段结构一致。

---

## [0.8.6] - 2026-11-06

### 修复

- **npm 上 `readme` 为空导致搜不到**：此前用手写 registry payload 发布，
  readme 放在顶层不被接受。改用 `pnpm pack` 生成标准包（含 `package/README.md`）后，
  顶层 `readme` 正确写入 9708 字符。

---

## [0.8.5] - 2026-11-06

### 改变

- 内部版本，为 0.8.6 的 readme 修复做准备。

---

## [0.8.4] - 2026-11-06

**主题：修「点哪张都跳出同一张图」。**

### 修复

- **分组视图下图片预览全部指向同一张**：分组卡片来自 `data.groups[i].files`，
  而查看器用的是当前页的扁平 `items`，两者是不同的集合、索引空间也不一样。
  早先的实现读 `opened.globalIndex`（这个字段从未被赋值），恒为 `undefined`，
  于是回退到 `0` —— 无论点哪张都打开第一张。
- **更深的问题**：`items` 只有当前页的 60 条，而分组明细共 487 条，
  超过 400 张图根本不在 `items` 里，只修索引映射仍会有大量图点不开。

### 改变

- 查看器改为**打开时记录所属列表快照**（`viewer.list`），不再依赖全局 `items`。
- 分组视图用**该组当前可见的文件**作为查看器列表：左右切图在本组内循环，
  不会跳到别的对话的图。
- 普通（非分组）视图仍用当前页 `items`，行为不变。

---

## [0.8.3] - 2026-11-06

**主题：中间产物的默认显隐按组区分。**

### 改变

- **当前对话组默认显示中间产物**：用户刚做完的事，过程图正是要看的东西，
  默认全部展示，可手动收起。
- **其他对话 / 历史资产仍默认隐藏中间产物**：避免别人的调试图淹没列表。
- 切换按钮文案改为明确的动作描述：「隐藏中间产物 N」/「显示中间产物 N」。

### 修复

- 组内没有中间产物时，切换按钮是死的（点了没有东西可显示）。现在只在
  该组确实存在中间产物时才显示按钮。

---

## [0.8.2] - 2026-11-06

**主题：资产分类修准 + 当前对话置顶。**

### 修复

- **分类误判**：「只被 `read_image` 看过」既可能是用户素材，也可能是脚本产出的图
  —— AI 两者都会打开看，光凭这个区分不了。结果大量生成的图被标成「输入」。
  现在加**时间**验证：`mtime` 必须早于会话开始，才算用户预先提供的素材。
  实测某会话：输入从 9 个（大多误判）降到 2 个（均为真实引用的旧文件）。
- **分类判据分叉**：子会话合并后会重新归类，但那段逻辑是复制品，改一处漏一处。
  现在统一收敛到 `classifyAsset()` 单入口。
- **分组无法手动收起**：原实现 `gi === 0` 每次渲染都强制展开第一组，用户收起后又被弹开。
  改为只在首次渲染展开一次。

### 新增

- **当前对话组置顶**：「全局资产」按时间倒序会把当前对话压到中间（对话可能很早创建、
  但一直在用）。现在当前对话永远第一，带蓝色徽标与强调边框，并默认展开。

### 说明

- 「最终」仍然只认 `present` 声明过的交付物。会话中生成但未交付的图归「中间」，不做猜测。

---

## [0.8.1] - 2026-11-06

**主题：修掉「只显示两组」的假象。**

### 修复

- **全局只显示两组/看不到历史**：历史组有近 5000 个文件，每组都返回全量明细，
  单次响应达 1.35 MB，前端解析渲染卡死。
  现在每组只返回前 120 条 + 完整总数，响应降到 137 KB（-90%）。
  截断时提示「仅显示最近 N 个，共 M 个」。
- **兜底分类错误**：查不到归属的文件原先兜底成 `input`，
  把 4995 个历史文件全标成「输入」。新增 `unknown`（未归类）类别，如实标注。

### 新增

- 图例新增「未归类」，仅在存在这类文件时显示。

---

## [0.8.0] - 2026-11-06

**主题：三色边框 + 按对话分组。**

### 新增

- **资产三分类**：最终（绿）/ 输入（灰蓝）/ 中间（橙），卡片边框 + 右上角标区分，
  顶部有图例。
- **全局资产按对话分组**：读取会话标题（`session/title` 事件）作为组名，
  可折叠，每组显示各类数量，组内默认隐藏中间产物（可一键展开）。
- **会话索引模块** `session-index.js`：扫描全部会话日志建立「文件 → 所属对话」映射，
  带缓存（冷启动 2.1s → 热启动 0.17s）。
- 扫描时间窗口默认改为 **365 天**（原先 24 小时，导致分组只剩当天产出）。

> ⚠️ 若在 `cordis.patch.yml` 里写死 `windowHours`，会覆盖代码默认值，
> 使分组只剩当天的产出。该配置项已从默认 patch 中移除并加注释说明。

---

## [0.7.2] - 2026-11-05

**主题：脚本产出的图也能「当前对话」可见。**

### 修复

- **中间图看不到的根因**：Python 等脚本生成的图，路径不在 `write` / `edit` 调用里，
  只出现在 `ops_bash` 命令文本中 —— 导致「全局资产」能看到、「当前对话」看不到。
  现在把 **`read_image` 打开过的图片**也计入产出（Agent 不会无缘无故看图）。
  该会话识别的产出路径从 14 条增至 42 条，当前对话从 3 张增至 5 张。

> 已知残留：如果脚本生成了图、但 Agent 从未打开看过，仍识别不到
> （要彻底覆盖需解析命令行输出参数，容易误判输入文件，本版未做）。

---

## [0.7.1] - 2026-11-04

**主题：多扫描目录 UI。**

### 新增

- 设置面板改成**目录列表**：每项显示 `✓`（存在）/`✗`（缺失标红），可逐个移除
- **添加目录**输入框 + 按钮，自动去重（大小写不敏感）
- 只剩 1 个目录时移除按钮自动隐藏

### 说明

- 新增 `addRoot` / `removeRoot` 两个 Host API
- 至少保留一个扫描目录，最后一个拒绝移除

---

## [0.7.0] - 2026-11-04

**主题：多目录 + 子智能体 + 路径匹配修复。** 解决「任务进行中产出不出现在当前对话」。

### 修复

三个缺陷叠加导致「当前对话 0 条」：

1. **产出写在扫描范围之外** —— DSH 每个会话有独立 cwd，产出可能落在
   `G:\DSH任务文件\xxx` 而不是 `G:\DSH产出`。现在支持**多扫描目录**（`roots` 数组）。
2. **文件直接在根目录下时匹配失败** —— 原逻辑只取「第一层目录」并要求至少两段路径。
   改为**精确相对路径集合**匹配。
3. **子智能体的产出不算** —— 子智能体是独立会话，它的 `write` 不记在主会话日志里。
   现在读取所有子会话日志（按 `parentSession` 判定）合并产出路径。

### 新增

- 配置支持 `roots: [...]`（旧的单个 `root` 仍兼容）
- `missingRoots` 返回缺失的目录，供 UI 标红

---

## [0.6.1] - 2026-11-04

**主题：右键管理与隐藏恢复。**

### 新增

- **右键菜单**（图片卡片与文件卡片通用）：
  - 隐藏（从列表移除，**文件仍在磁盘上**）
  - 打开所在文件夹
  - 复制路径
  - 删除文件（**二次确认** + Host 端 `confirm: true` 双保险）
- **设置面板新增「已隐藏 N 个 · 全部恢复」**：列出隐藏项（前 10 个），一键清空隐藏列表

### 说明

- 隐藏记录存在 `<DSH_HOME>/dsh-gallery.json` 的 `hidden` 数组，只存路径、不动文件
- 删除是唯一不可逆操作，做了三层保护：前端确认弹窗 → API 强制 `confirm` → 路径越界校验

---

## [0.5.3] - 2026-11-04

**主题：无鼠标可用。**

### 新增

- **列表页右侧滚动辅助列**：`▲` / `▼` 按钮 + 可点击轨道 + 滑块，与放大页共用同一套交互
- 列表很短不需要滚动时整列自动隐藏

### 修复

- 滑块高度未跟随缩略图异步加载：加 `ResizeObserver` 观察网格子元素，并补 4 次延时重测

---

## [0.5.2] - 2026-11-04

**主题：远程控制（无实体鼠标）可操作。**

### 新增

- **放大页右侧控制列改为按钮式**：`▲` / `▼` 每次移动 25% 可视范围，点轨道直接跳转
- **顶栏缩放按钮**：`－` / `＋` / `1:1`，不依赖滚轮
- **键盘快捷键**：`↑↓` 平移、`←→` 切图、`+/-` 缩放、`0` 复位

### 修复

- 滚轮缩放改为**以光标位置为中心**，避免放大后目标跑出视野

---

## [0.5.1] - 2026-11-04

**主题：放大预览的拖动条。**

### 新增

- 放大后右侧出现**竖向拖动条**，滑块高度随缩放倍率变化
- 支持**左键拖动平移**（保留中键拖动）
- 用 3px 位移阈值区分「拖动」与「单击退出」
- 顶栏显示当前缩放倍率徽标

---

## [0.5.0] - 2026-11-04

**主题：分页。**

### 新增

- 图片画廊与文件画廊**每页 60 条**，网格下方**常驻页码条**
- 显示「第 X–Y 条 · 共 N 条」与「还有 M 张」
- 页码点击切页，`‹` / `›` 上下页；页数多时折叠为 `1 … 5 6 7 … 20`
- 切换图片/文件或全局/当前对话时**自动回到第 1 页**
- 越界页钳制到末页，非法页码回到第 1 页

### 修复

- 「还有 N 张」原来只是不可点击的纯文字提示，现在改为真正的分页控件

---

## [0.4.0] - 2026-11-03

**主题：可发布版。** 让插件能装到别人的机器上，而不是只能在作者电脑上跑。

### 新增

- **产出根目录可配置**，三级优先：
  1. 面板内 ⚙ 设置（写入 `<DSH_HOME>/dsh-gallery.json`）—— **改完立即生效，无需重启**
  2. `cordis.patch.yml` 里显式配置的 `root`
  3. 自动探测：`~/DSH产出` → `~/Documents/DSH产出` → `~/Desktop/DSH产出` → `~/Downloads/DSH产出` → 遍历各盘符找 `<盘符>:\DSH产出`
- **设置面板**：齿轮按钮打开，输入目录 → 校验（绝对路径 / 存在 / 是目录）→ 保存
- **目录不存在时给出修改入口**：不再只报错，直接显示「修改产出根目录」按钮
- **一键安装脚本 `install.mjs`**：自动定位 DSH 主目录 → 选 profile → 复制 → 注册 bundle → 备份原配置
- 开源发布资料：`LICENSE`、`RELEASE.md`、`.gitignore`、`CONTRIBUTING.md`、issue 模板

### 改变

- 自动探测**不再写死任何盘符**：改为循环 A–Z 探测，装在哪个盘都能找到
- `locale/{zh,en}.json` 的 `meta.description` 去掉了写死的路径描述

### 修复

- `cordis.patch.yml` 顶层必须是数组（`- insert:`）。0.3.0 → 0.4.0 期间曾被误改成对象结构，
  导致 patch 加载失败、插件在面板里完全消失。

---

## [0.3.0] - 2026-11-03

**主题：分类与回位。** 解决「对话多了以后产出混在一起分不清」和「关掉预览回不到原位」。

### 新增

- **分类开关「全局资产 / 当前对话」**，通过解析 DSH 会话日志判定本对话产出
- **文件卡片视觉改版**：三段式布局（类型徽标 + 操作行 + 元信息），品牌色主按钮，网格自适应多列

### 修复

- **关闭文件预览后回到原缩略图位置**：tab 类型注册加 `keepMounted: true`，切 tab 不再卸载正文

---

## [0.2.0] - 2026-11-03

**主题：文件画廊。**

### 新增

- **文件画廊**：列文档 / 代码 / 数据 / 压缩包 / 链接 / 设计文件共 48 种扩展名，**不含图片**
- **点击卡片用 DSH 原生侧栏预览**（`dsh-resource://file/session/<id>/<path>` + `kind: 'text'`）
- **复制路径**、**在资源管理器定位**（`explorer.exe /select`）

---

## [0.1.0] - 2026-11-03

**主题：图片画廊基线。**

### 新增

- 右侧栏「产出台」tab，扫描产出目录最近 24 小时图片
- 缩略图：客户端 canvas 压到 200px，并发闸门 4，进入视口才加载
- 放大查看：滚轮缩放（最大 8×）、按住鼠标中键拖动平移
- **自动刷新**：每 5 秒轮询，查看大图时暂停
- 单击退出后**回到原来那张缩略图的精确位置**
- 三个入口：左侧栏脚部、对话输入框右侧、右侧栏「开始」页卡片
