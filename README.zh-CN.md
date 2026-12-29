# <img src="docs/icon.png" alt="" width="48"> TokenFjord（鲸湾）

[English](README.md) · Orca 桌面版 · Windows、macOS、Linux · 1.0.6

哪一天的 Token 用量突然增加了？哪个项目、Bot 或模型贡献最多？鲸湾读取本机计量记录，按 Orca 身份归属用量，估算对应的 API 费用（美元）。支持简体中文和英文。「自动」优先采用 Orca 语言，宿主未提供时采用浏览器语言。在顶部选择「中文」或「English」即可保存本机偏好，两个入口在打开时读取。系统日期选择器可能沿用操作系统语言。

![宽版显示七天用量、输入输出分项、模型排行与项目费用](docs/overview-zh.png)

*所有截图均在本机浏览器预览中使用插件界面渲染，项目、Bot 和计量事件均为虚构数据。*

## 从 GitHub 安装

需要桌面版 **Orca 1.4.321 或更高版本**，使用本机默认配置。读取逻辑针对 1.4.321 的数据库结构，Orca 或 Agent 升级后统计范围可能变化。请在「设置 → 插件」开启插件功能，并确认宿主机可使用 Orca CLI 和 Git。无需构建、安装依赖或填写 API 密钥。

1.0.6 的权限和计价保持不变。

1.0.5 适配了 macOS 和 Linux，并修复了含 `::` 的 POSIX 路径的用量归属问题。测试套件在 Windows 上实际运行。macOS 和 Linux 仅用合成配置模拟验证，尚未在这两个系统的桌面环境实测。

在 Linux 的 Orca 终端外，请将所有示例中的 `orca` 换成 `orca-ide`。系统的 `orca` 命令可能启动 GNOME 读屏器。

**批准前请先查看 [Worker 源码](worker.mjs)和下文的访问范围。** 在 Orca 终端中运行

```sh
orca plugin install bearbrick/orca-tokenfjord@v1.0.6 --json
```

首次安装通常返回 `approval_required`（退出码 3）。核对仓库、提交、发布者 `bearbrick`、界面入口和权限。确认信任后，原样运行 `error.data.command` 给出的带批准指纹的命令。Orca 会固定到本次解析的提交。从版本标签安装后，更新命令会跟随最新版本标签。同仓库且授权未变的更新可能直接执行新代码，请先审阅变更。

**1.0.6 相比 1.0.4 未新增权限。** 从早于 1.0.4 的版本升级时，需批准 `openUsage` 命令及「今日」状态栏绑定。两个入口均通过 Orca 官方 CLI 在本机打开当前安装的统计面板。需要更新或卸载时，按需选择下面一条命令。

```sh
orca plugin update bearbrick.tokenfjord --json
orca plugin uninstall bearbrick.tokenfjord --json
```

从 Git 安装的身份是 `bearbrick.tokenfjord`，检查本地文件夹时显示 `local.tokenfjord`。建议只选一种安装方式。各身份独立保存数据，不从其他身份自动导入语言、分组、补价或统计起点。缓存还按模块路径隔离。宽版使用独立的 `.tokenfjord` 扩展名。

## 怎样查看用量

标题旁显示安装包清单中的版本。桌面底部右侧的「今日」统计本机当天全部已归属成员 的 Token，遵守「统计起点」，不受看板临时筛选影响。悬停可查准确数量、范围及截至时间。默认模式下首次使用日缺失、快照过期、扫描失败或等待今日快照时显示「待定」，确认没有用量时显示 0。「自动」模式下，Worker 启动时先采用系统语言，打开视图后跟随 Orca 语言。

- **快速查看**　打开工作区后，单击「今日」图标或文字，也可聚焦后按回车或空格。右侧栏会打开 **TokenFjord**。首次扫描可能较慢，默认显示含今天在内的最近七个本地自然日。只要 Orca 仍保留隐藏页面，返回时就会沿用原有筛选。也可点击右侧栏的鲸尾图标，或运行 `orca plugin open bearbrick.tokenfjord --panel usage --json` 打开市场版。
- **查找用量高峰**　在标签栏选择「+ → TokenFjord · Wide / 宽版」。宽版在未命名编辑器中打开，无需保存文件。点击柱形查看当天，再点模型或成员排行缩小范围。「明细」列出计量事件，「重置」恢复默认筛选。
- **每日使用量**　打开「隐藏无用量日」，只隐藏当前筛选下 Token 用量为零的日期。有 Token 的免费日和未计价日仍会显示。开关首次默认关闭，之后沿用本地保存的选择。
- **合并查看相关工作**　点「新建文件夹」将项目、Orca 工作区和 Bot 放在一起。「管理分组」中移动成员会一并重算历史，删除文件夹会保留成员与用量。所有文件夹加「未分组」等于已归属总量。切换到「仅 Orca 工作树」可排除文件夹工作区和非工作树 Bot 的用量。

| 侧栏筛选 Agent | 分组和费率 |
| --- | --- |
| ![中文侧栏展开 Agent 菜单，英文侧栏选中 DeepSeek](docs/sidebar.png) | ![分组中的三个成员与不同模型的 API 费率](docs/folders.png) |

## 分享年度卡片

在侧栏或宽版点击分享图标，默认显示「鲸跃峡湾」。选择「像素派对」即可查看模型占比和分时用量。起点取本机当年元旦和已设统计起点中较晚的一天，截止到已完成的快照。卡片忽略临时筛选，仅使用现有账本中已归属的正用量。会话按 Agent 和原生会话标识去重。超过 62 天改用月趋势。并列峰值和最长连用取最早的一次。只显示精确匹配内置公开型号的前三名，其余合并。卡片不含费用、项目、Bot 名称、会话标识或日志。

「保存 PNG」会打开 Orca 桌面保存框，导出 1600 × 1000 图片。预览和保存都在本机完成。如需公开链接，先核对选中的卡片，点「通过 Orca 公开分享」，再确认发布到 Orca Artifacts。任何持链接的人都能查看和转发。关闭窗口不能中止已确认的发布。若结果不明，请先检查 Orca 工件，避免重复发布。可用 `orca artifacts list --json` 查询、`orca artifacts delete <id> --json` 撤销链接。已保存的副本无法收回。

## 统计口径

**Agent** 表示计量来源，**模型** 表示事件中记录的具体型号。同一个来源可以使用多种模型。

| Agent | 本机计量依据 | 计价范围 |
| --- | --- | --- |
| Codex | 活跃及归档的 rollout JSONL，含 Zstandard 压缩文件 | 部分 GPT 型号。对累计用量求差分、排除重复回放，仅为能核实的请求用量计价。 |
| Claude | Claude Code 项目 JSONL | 部分 Claude 型号，含缓存读取和时长明确的缓存写入。 |
| Gemini | Antigravity CLI 会话数据库，内部标识为 `AGY` | Gemini 4 Neon、Hydrogen 及可识别的 Claude 型号。未接入独立 Gemini CLI。 |
| OpenCode | 两种受支持的 SQLite 结构中的助手消息 | 优先使用消息中有效的正数金额，否则按明确的提供方与型号匹配内置费率或本地补价。 |
| DeepSeek | [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（dsh/ACP），必须匹配本机 Orca 原生会话 | 部分官方路由按当前 API 等效价估算，符合条件的缺价记录可补价。 |

**DeepSeek 覆盖范围**　独立 Harness 使用 DeepSeek 入口。通过 OpenCode 调用 DeepSeek 的记录仍归 OpenCode。读取器按 dsh 0.3.0-rc.3 的格式实现，在 `~/.dsh/sessions` 下查找 `session.v4.jsonl` 及其 `.zstd` 多帧压缩版。读取结算用量，必要时取最后一个流式用量样本，独立重试和带用量的压缩摘要分别计入。没有型号证据的重试保留为「模型未知」。可选的 `.segments/sessions.sqlite` v2/v3 只取已同步且可匹配事件的 `llm_calls` v1 派生行，缺少派生计数的尝试可能不计。排除分叉继承历史，按原生会话 ID 和事件序号跨存储去重后，同一轮同一步的更新替换上一笔结算。只有匹配的重试开始事件才保留前一笔，缺少重试依据时不另计。冲突、旧格式、缺少时间、分项不完整或归属不明会降低覆盖率。展开「来源覆盖」可查看筛选前的本机文件、计量会话和相关提示。

**DeepSeek 费用**　采用 2026 年 12 月 27 日的 [API 价格快照](https://api-docs.deepseek.com/quick_start/pricing/)。仅在提供方为 `deepseek-official` 或 `deepseek-account`、缓存分项清楚且无缓存写入时套用。每百万 Token 按未缓存输入 / 缓存读 / 输出顺序，`deepseek-flash`（含文档列出的旧别名 `deepseek-v4-flash` 和 `deepseek-v4-flash-vision-exp`）低谷为 0.15 / 0.003 / 0.60 美元，`deepseek-v4-pro` 低谷为 0.66 / 0.022 / 1.98 美元。峰时为低谷两倍。以事件结算时间为准，周一至周五 UTC [01:00,04:00) 和 [06:00,10:00) 为峰时，排除中国公休日（[2026 年](https://www.gov.cn/zhengce/zhengceku/202511/content_7047091.htm)、[2027 年](https://www.gov.cn/zhengce/content/202611/content_7085101.htm)），周末一律按低谷。日历覆盖之外的潜在峰时和缓存写入事件不套用内置价。缓存读写无法拆分时只保留总量。结算时间可能与请求开始时间不同，等效价可能与历史价格和账户扣款不同，搜索、OCR 等非 Token 费用不在估算范围内。

**Orca 文件夹工作区**　没有项目或现存 Bot 时，可通过原生会话句柄定位本机文件夹工作区。成员键由本机主机和完整工作区 ID 组成，要求本机配置中有唯一的宿主创建记录。带 Bot 上下文标记的会话还须有仅代表用户本人的明确记录，并排除 Bot 与派工冲突。只归到工作区，不推断先前的 Bot 身份。工作区改名后保留分组，「仅 Orca 工作树」排除此类成员。打开或刷新时会重新核对缓存事件归属。

**来源覆盖**　DeepSeek 单列去重后有计量但无唯一归属的笔数和 Token，只受统计起点和日期范围影响。其他筛选不改变此项。这些事件不进入总量、费用、分组、明细、今日底栏或年度卡片。无计量提示另列在筛选前扫描概况中。上下文估算和缺少事件日期的累计汇总不计入。无版本文件名 `session.jsonl` 及 `.zst`、`.zstd` 压缩变体仍须通过 v4 校验。中间穿插其他步骤的重放也跨日期和文件合并。

**归属依据**　优先通过原生会话 ID 关联本机工作区、项目和 Bot 会话。派工 Worker 有明确项目时归到自己的项目。除 dsh 外，缺少直接映射时只接受唯一且完全匹配的本机根目录。同名或仅路径前缀一致不足以确认归属。macOS 和 Linux 保留路径大小写，仅有拼写不同的路径时可能漏计。Windows 盘符和 UNC 路径继续忽略大小写。仅在远端登记的会话不会按本机路径归属。证据缺失或冲突、日志已删除、仅在远端发生的活动都可能造成缺口。在 Orca 外使用相同本机根目录的活动也可能被计入。

**统计起点**　在侧栏或宽版的筛选区下方点「统计起点」，选择模式后点「保存」。点「取消」或按 Esc 放弃更改。两个视图同步使用这项本机偏好，重开、重置筛选、刷新和全量重建均会保留。

- **自首次使用 Orca 起**（默认）沿用 `localSince.v1` 保存的本地零点。未保存时，根据本机 `orca-stats.json` 的 `aggregates.firstEventAt` 确定首次事件所在日，在扫描成功时保存。两者都缺失时暂停汇总，可检查 Orca 原生统计后刷新，也可直接选择另两种模式。
- **全部历史记录** 包含安装前可读取且能可靠归属的用量。配合「全部时间」可查看完整的可用历史。
- **自定义起始日期** 按本机自然日统计，包含所选当天，可早于首次使用日。选择全部历史或自定义日期都会保留原首次日期。

「生效范围」显示起点与最近 7、30、90 天、「全部时间」或「自选日期」的交集。结束日早于起点时没有结果。扫描先对完整历史做差分、去重和归属判断，切换起点无需重扫。汇总、图表、榜单、费率和明细共用该范围。「来源覆盖」分别列出当前筛选命中的会话与 Token，以及筛选前的扫描概况。

**费用估算**　总 Token = 输入（含缓存读写）＋ 输出（含可识别的推理），无需再加缓存和推理。[内置费率](pricing.mjs)采用 Orca 1.4.321 与 [Google AI Studio](https://aistudio.google.com/docs/pricing) 的价格快照。价格会变化，订阅、折扣与实际账单也可能有差异。「未计价」表示保留 Token 但金额未知，`*` 仅表示已知小计。可在「费率 → 补价」按每百万 Token 的美元价格填写未缓存输入、缓存读、输出、缓存写四项。保存后只重算同一来源、提供方和型号下可补价的历史缺口。

## 权限和本地数据

**可信 Worker（`trusted-worker`）以当前操作系统账户的权限运行。** Orca 的两项授权为 `workspace:read`（查询项目及工作区清单）和 `storage:own`（保存语言、分组、补价、起点和每日图表的开关选择）。这些授权不会限制 Node 进程直接访问文件的能力。用量统计和预览均可离线使用。

- **打开统计面板**　1.0.4 引入了工作区命令和底栏绑定。触发其中任一入口时，Worker 调用宿主内置 CLI 在本机打开当前安装的 `usage` 面板，不传递用量或文件。
- **CLI 可用性**　Worker 使用宿主提供的启动器或内置入口，不在 PATH 中搜索 Orca。Linux 使用当前配置目录下的官方启动脚本或官方 `orca-ide` 路径。缺少 CLI 时可点击鲸尾打开侧栏，本机统计、预览和 PNG 导出均不依赖 CLI。
- **公开分享**　仅在明确确认公开分享后，CLI 才以当前 Orca 账号发布只含卡片的自包含 HTML，受设备与团队策略限制。命令结束后 Worker 清理临时文件。发布记录由 Orca 管理。宿主未提供启动器时仍可保存 PNG。

- **后台活动**　启用插件后，即使两个视图均关闭，Orca 仍会保持 Worker 运行。启动时扫描，约每五分钟检查本机变化，到本机午夜或休眠错过刷新后重新检查。后台与面板共用扫描队列，复用未变化的数据并跳过不必要的缓存写入。状态栏读数十分钟后过期。连续三次扫描或缓存失败会暂停自动重试，可在面板点「刷新」。停用插件即可停止后台活动。
- 优先采用宿主注入的 `ORCA_USER_DATA_PATH`。Windows 默认使用 `%APPDATA%\orca`，macOS 使用 `~/Library/Application Support/orca`，Linux 使用 `$XDG_CONFIG_HOME/orca` 或 `~/.config/orca`。读取本机统计文件，以只读方式查询 `profiles/local-default/profile-state.db`、`orchestration.db` 和 `agent-session-domain.db` 中的身份依据。检查用户目录下的 `.codex`、`.claude`、`.gemini/antigravity-cli`、`.local/share/opencode`、`.dsh/sessions` 和 Orca 托管账户下受支持的计量目录。自定义路径仅在 Worker 实际收到对应变量时生效。[Orca 1.4.321 的 Worker 环境变量白名单](https://github.com/stablyai/orca/blob/c1a350d99a4b432f682ab13b661423512e06d585/src/main/plugins/workers/parent-process/plugin-worker-env.ts#L50-L119)未包含 `DSH_HOME`、`CODEX_HOME`、`CLAUDE_CONFIG_DIR`、`XDG_DATA_HOME` 和 `OPENCODE_DB`。仅在终端设置 `DSH_HOME` 不会改变桌面插件的读取路径。宿主透传该变量时只接受绝对路径。无需读取凭据文件。详见[来源发现](scan.mjs)和[身份匹配](identity.mjs)。
- JSONL 记录可能包含对话，解析时会经过内存。Worker 不在索引里保存消息正文，也不将正文发给面板。实际界面中的名称、ID、模型和金额仍可能敏感。
- Worker 在 Orca 数据目录下的 `plugins-data/tokenfjord/<模块摘要>/usage-v1.bin` 保存压缩索引。子目录名由模块 URL 计算，移动副本后可能重新扫描。索引包含时间、模型或提供方标签、计数、计价依据、读取位置和标识摘要。摘要没有加密作用，请将缓存视作私有数据。
- 「刷新」复用未变化的计量数据，变化的 dsh 日志会从头重读以核对分叉和重试。「重建统计」经确认后会重读本机全部用量日志并重建计量缓存，保留分组、设置和原始日志。扫描失败时可能仍显示上次快照，请检查数据截至时间。如需清除残留缓存，请先停止 Worker，只删除对应目录中的 `usage-v1.bin` 和可能存在的 `usage-v1.bin.next`。

## 验证源码

Worker 依赖 `node:sqlite`，读取压缩日志还需要 Zstandard 支持。使用 Node.js 24.4 或更高版本和 Orca CLI，在仓库根目录运行

```sh
orca plugin validate . --json
orca plugin inspect . --json
orca plugin check . --json
orca plugin test . --json
node --test
```

检查与测试可执行本地代码，请先审阅源码。测试使用合成数据和临时存储。HTML 编辑器只做静态检查。安装后可在两个入口选择相同日期和筛选条件，比对汇总值，再切换 Agent 确认模型选项随之变化。

[MIT 许可证](LICENSE) · [第三方参考与许可声明](NOTICE)
