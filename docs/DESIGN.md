# typing-insight 详细设计文档

- 文档版本：v1.0
- 对应产品版本：`typing-insight 0.1.0`
- 架构依据：`ARCHITECTURE.md` v1.0
- 需求基线：`D:\Doc\输入记录与分析插件-需求文档.md` v1.0（2026-08-25）
- 目标环境：DeepSeek Harness（DSH）Desktop，Windows 10 20H2+/Windows 11 x64
- 状态：待评审

## 1. 目的、范围与设计标记

本文给出可直接指导开发、审查和测试的模块、协议、算法、数据、配置、命令、UI、异常、安全和验证设计。首版仅支持 Windows x64；不实现云同步、剪贴板采集、图片/语音采集、击键生物识别或隐蔽运行。（FR-012、NFR-005、NFR-007、NFR-008）

详细设计决策使用 `DD-nnn` 编号。每项决策均显式关联需求编号；其下字段和处理规则继承该关联。普通说明不增加需求范围。

### 1.1 第 12 节十项交付覆盖

| 条目 | 详细设计章节 |
| --- | --- |
| 1. 总体架构、通信、生命周期 | §3、§4 |
| 2. 模块分解 | §5 |
| 3. 中文输入与 report 时序 | §6 |
| 4. 数据模型、索引、迁移、清理 | §7 |
| 5. 配置 JSON Schema 与同步 | §8 |
| 6. 命令、返回格式、设置 UI | §9、§10 |
| 7. 错误、自愈、日志 | §12 |
| 8. 单元、集成、手工验收 | §13 |
| 9. 安全评审 | §11 |
| 10. 技术选型与备选 | §14 |

## 2. 需求解释与已关闭的开放问题

### DD-001：需求冲突按隐私优先处理（FR-002、FR-012、FR-013、NFR-001、NFR-002）

当“降级记录按键”和“无法确认当前控件不是密码框”冲突时，采用 fail-closed：不记录文本，也不记录按键。只有 UIA 已确认 `IsPassword=false`、但 TextPattern 不可用时，才允许 `keys-only`。关闭脱敏开关时，系统进入 `keys-only`，不存在“把未脱敏文本写入数据库”的支持模式。

### DD-002：快捷键默认不绑定（FR-014、FR-041、NFR-008）

首版默认只提供 `/typing pause|resume` 和设置页总开关。用户可在设置页主动配置全局快捷键；冲突或注册失败只影响快捷键，不影响命令和 UI。

### DD-003：模型摘要默认关闭并按路由授权（FR-032、NFR-001、NFR-008）

关键词、主题和抽取式摘要完全本地运行。`analysis.modelSummary.enabled=false` 为默认值；用户开启后，如果 DSH 不能证明所选路由为本地，执行每次模型摘要前显示外发说明和确认。拒绝后仍返回本地分析结果。

### DD-004：导出目录按工作区解析（FR-033、FR-041、NFR-002）

默认导出目录为 `<当前 DSH 工作区>/typing-reports/`；无活动工作区或工作区不可写时回退到 `%USERPROFILE%\Documents\typing-reports\`。用户设置的目录必须规范化为绝对路径并在首次使用时确认。不会硬编码仅本机有效的 `D:\Doc`。

## 3. 实现视图

### 3.1 包结构（FR-040、FR-041、FR-051、NFR-005、NFR-006）

```text
typing-insight/
├─ package.json
├─ cordis.patch.yml
├─ src/
│  ├─ host/
│  │  ├─ index.ts
│  │  ├─ supervisor.ts
│  │  ├─ commands.ts
│  │  ├─ settings.ts
│  │  ├─ client-rpc.ts
│  │  └─ model-summary.ts
│  ├─ service/
│  │  ├─ main.ts
│  │  ├─ capture/
│  │  ├─ storage/
│  │  ├─ analysis/
│  │  ├─ export/
│  │  └─ ipc/
│  ├─ client/
│  │  ├─ index.tsx
│  │  ├─ settings-page.tsx
│  │  └─ components/
│  └─ shared/
│     ├─ config-schema.ts
│     ├─ dto.ts
│     ├─ errors.ts
│     └─ protocol.ts
├─ native/win32-x64/typing-insight-uia.exe
├─ migrations/catalog/
├─ migrations/day/
├─ dictionaries/
├─ templates/report.md
└─ tests/
```

### 3.2 DSH 插件清单（FR-040、FR-041、NFR-005、NFR-008）

`package.json` 使用标准 DSH bundle/client 声明。准确的 peer 版本在实现时锁定到目标 DSH Desktop 发布版，不使用宽泛的 `*`。

```json
{
  "name": "typing-insight",
  "version": "0.1.0",
  "type": "module",
  "main": "./lib/host/index.js",
  "exports": {
    ".": "./lib/host/index.js",
    "./client": "./lib/client/index.js",
    "./cordis.patch.yml": "./cordis.patch.yml"
  },
  "dsh": {
    "bundle": { "patch": "./cordis.patch.yml" },
    "client": {
      "inject": [
        "@deepseek-ai/dsh-client-runtime",
        "@deepseek-ai/dsh-client-locale",
        "@deepseek-ai/dsh-client-ui-settings"
      ],
      "platform": "web"
    }
  },
  "os": ["win32"],
  "cpu": ["x64"]
}
```

### DD-005：Host 插件保持薄层（FR-040～FR-042、FR-050、NFR-004、NFR-006）

Host 不实现采集、脱敏或数据库逻辑。它只依赖抽象的 `CollectorProcessPort`，使命令和 UI 在 service 重启期间能返回 `SERVICE_UNAVAILABLE` 或缓存状态，而不是阻塞 DSH 事件循环。

## 4. IPC 协议与生命周期

### 4.1 Host ↔ service 协议（FR-014、FR-030～FR-034、FR-040～FR-042、FR-050、NFR-004）

### DD-006：协议使用版本化 JSON-RPC 2.0（FR-040、FR-050、NFR-004、NFR-006）

协议版本首版为 `1.0`。每行一条 UTF-8 JSON；stdout 只允许协议消息，stderr 只允许无内容诊断。请求示例：

```json
{"jsonrpc":"2.0","id":"01J...","method":"status.get","params":{},"meta":{"protocol":"1.0","deadlineMs":3000}}
```

响应示例：

```json
{"jsonrpc":"2.0","id":"01J...","result":{"state":"running","todayUnits":1234,"lastCaptureAt":"2026-08-25T09:30:00.123+08:00"}}
```

公开方法如下：

| 方法 | 方向 | 超时 | 对应需求 |
| --- | --- | --- | --- |
| `hello` | 双向 | 3s | FR-050、NFR-005 |
| `config.apply` | Host→service | 3s | FR-001、FR-013、FR-014、FR-021、FR-022、FR-034、FR-041 |
| `capture.pause/resume` | Host→service | 3s | FR-014 |
| `status.get` | Host→service | 3s | FR-042、FR-050 |
| `apps.discover/list` | Host→service | 5s | FR-003、FR-041 |
| `stats.day` | Host→service | 10s | FR-030 |
| `report.week` | Host→service | 20s | FR-031 |
| `usage.range` | Host→service | 10s | FR-034 |
| `analysis.run` | Host→service | 120s | FR-032 |
| `export.run` | Host→service | 120s | FR-033 |
| `records.clear` | Host→service | 120s | FR-014、NFR-002 |
| `encryption.unlock` | Host→service | 30s | FR-022 |
| `shutdown` | Host→service | 5s | FR-050 |
| `status.changed` | service→Host notification | — | FR-042、FR-050 |
| `apps.changed` | service→Host notification | — | FR-003、FR-041 |
| `fault.raised` | service→Host notification | — | FR-050、FR-051 |

稳定错误码：`INVALID_ARGUMENT`、`CONFIRMATION_REQUIRED`、`SERVICE_UNAVAILABLE`、`CAPTURE_PAUSED`、`PASSWORD_STATE_UNKNOWN`、`DATABASE_LOCKED`、`ENCRYPTION_LOCKED`、`PATH_DENIED`、`NOT_FOUND`、`TIMEOUT`、`INTERNAL`。错误响应不得附带原始文本。（NFR-001、NFR-006）

### 4.2 service ↔ UIA helper 协议（FR-002、FR-011、FR-012、FR-050、NFR-001）

### DD-007：UIA 快照以控件和序号幂等（FR-002、FR-011、FR-050）

`controlId` 是 UIA RuntimeId、PID 和 HWND 的进程内哈希；`seq` 在 helper 生命周期内单调递增。service 只接受比该控件最近序号大的快照，helper 重启后由新的 `instanceId` 区分。

```json
{
  "v": 1,
  "type": "text.snapshot",
  "instanceId": "8d...",
  "seq": 132,
  "tsUtcMs": 1787621400123,
  "pid": 4210,
  "hwnd": "0x0002039A",
  "controlId": "sha256:...",
  "isPassword": false,
  "textPattern": "text-edit",
  "composition": "committed",
  "selectionStart": 218,
  "selectionEnd": 218,
  "textWindowStart": 0,
  "text": "受限长度的当前控件文本"
}
```

`isPassword=true` 时 helper 必须省略 `text`；service 收到后立即清除该控件所有基线和待提交缓冲。`isPassword=null` 表示无法确认，按密码框处理。（FR-002、NFR-001）

### 4.3 生命周期状态（FR-014、FR-022、FR-050、FR-051、NFR-004）

### DD-008：只有全部隐私门就绪才进入 running（FR-002、FR-014、FR-050、NFR-001）

1. Host 加载 settings，验证并生成 `configVersion`。
2. Host 以绝对路径、无 shell 方式启动 service，完成令牌和版本握手。
3. service 打开 catalog，执行迁移并创建/打开当日分片。
4. 若开启加密但未解锁，进入 `locked`，不启动文本采集。
5. service 启动 UIA helper；必须先取得可靠的 password gate 能力。
6. service 安装键盘 hook，订阅前台变化，应用配置快照。
7. 所有步骤成功后发布 `running`；配置要求暂停则发布 `paused`。

切换日期时先打开并迁移新分片，再原子切换写入目标，最后 checkpoint 并关闭旧分片。系统休眠/唤醒后重新校准单调时间与墙钟，不把休眠时间计为活跃时间。（FR-020、FR-030、NFR-004）

## 5. 模块详细设计

### 5.1 Host 模块（FR-040～FR-042、FR-050、FR-051、NFR-006）

| 类/接口 | 关键方法 | 说明 |
| --- | --- | --- |
| `TypingInsightPlugin` | `start()`, `dispose()` | Cordis 生命周期入口 |
| `ServiceSupervisor` | `spawn()`, `request()`, `restart()`, `shutdown()` | 子进程、心跳、退避、熔断 |
| `TypingCommandRouter` | `execute(argv, context)` | 子命令解析和确认 |
| `TypingSettingsService` | `get()`, `patch()`, `validate()` | DSH settings 适配和版本提交 |
| `TypingClientRpc` | `getViewModel()`, `updateConfig()`, `subscribeStatus()` | Renderer DTO 边界 |
| `DshSummaryProvider` | `classifyRoute()`, `summarize()` | 用户授权后的 DSH 模型调用 |

### 5.2 采集模块（FR-001～FR-003、FR-010、FR-012、FR-014、FR-034、FR-050、NFR-003）

### DD-009：键盘回调只做 O(1) 入队（FR-010、NFR-003、NFR-004）

hook 回调记录 `performance.now()`、墙钟毫秒、事件类型、键码、扫描码、修饰键位图、重复标记和当时 HWND/PID 快照，然后写入有界环形队列。进程解析、UIA 调用、数据库 I/O、日志和正则均不得在 hook 回调中执行。

按键统计规则：只统计 `keydown`；排除纯修饰键，系统自动重复按独立按键计数；`keyup` 仍可存储用于诊断。密码框和未授权应用不产生任何 `key_events` 行。（FR-002、FR-010、FR-030）

### DD-010：前台应用使用路径稳定键匹配（FR-001、FR-003、FR-010）

`ForegroundTracker` 使用 Win32 前台窗口事件和 PID 解析进程路径，规范化大小写、长路径和符号链接后计算 `appKey`。缓存键为 `(pid, processStartTime)`，防止 PID 重用。路径不可读时回退为 `process:<lowercase-name>`，状态中标为 `identity=weak`。

范围判定：

```text
if masterEnabled=false or paused=true       => deny
if passwordState != confirmed-not-password => deny
if mode=whitelist                           => allow only matched rule action=allow
if mode=blacklist                           => allow unless matched rule action=deny
```

规则优先级为精确路径 > 发布者/产品规则（未来）> 进程名；同级冲突时 `deny` 优先。配置版本和判定结果随事件记录，便于解释即时切换边界。（FR-001、FR-014）

### DD-011：应用发现不自动授权（FR-003、NFR-001、NFR-008）

每 30 秒和设置页打开时扫描当前用户可见进程，提取进程名、规范化路径、产品友好名和可选图标。发现项写 `app_registry`，但在白名单模式下默认不选中；用户明确勾选后才采集。图标只用于 UI 缓存，不写入事件表。

### 5.3 UIA、IME、diff 与脱敏（FR-002、FR-011～FR-013、NFR-001、NFR-003）

### DD-012：UIA 使用事件驱动优先、750ms 轮询兜底（FR-011、NFR-003、NFR-005）

helper 优先订阅焦点和文本变化事件；不支持事件的控件在存在合格键盘活动时以 750ms 轮询，空闲 5 秒后停止轮询。单次 UIA 调用超时 250ms，连续 3 次超时将该控件标记为 `keys-only` 30 秒后重试。控件快照限制为光标邻域 64 KiB，首次聚焦仅建立基线，绝不把已有文档当成新输入。

### DD-013：IME commit 采用多信号判定（FR-011、NFR-005）

判定优先级：

1. UIA `TextEditPattern`/conversion target 可用时，候选范围存在即 `composing`，范围消失后的稳定变化为 `committed`。
2. Win32 IMM32 能返回 composition string 时，以 `GCS_COMPSTR` 是否为空和 composition start/end 消息判定。
3. 两者均不可用时，使用保守稳定窗口：文本变化后 150ms 未继续变化、存在同控件合格按键活动、且不是导航/粘贴/程序更新，才标为低置信度 commit。

拼音候选态不生成 `text_records`。焦点离开时若仍无法确认 commit，丢弃待定文本并记录无内容诊断计数。（FR-011、NFR-001）

### DD-014：diff 仅提取由输入关联的新增中段（FR-011、FR-012、NFR-001）

对已归一化为 NFC 和 `\n` 的前后快照计算最长公共前缀和后缀。新快照中间段为候选新增文本；旧中间段只表示删除/替换，不落盘。候选必须在同一 `controlId` 上与最近 2 秒内的合格键盘活动关联。

- `Ctrl+V`、`Shift+Insert` 或无键盘关联的大段变化标记 `paste-or-programmatic`，只保留按键计数，不保存文字，以满足剪贴板内容范围外约束。
- 自动补全接受键产生的新增文本允许记录，但标记 `source=uia-diff-completion`。
- 删除、光标移动、格式变化不产生文本记录。
- 发生全文重排、快照截断边界变化或候选超过 16 KiB 时丢弃文本并降级，不尝试保存整个控件。

### DD-015：脱敏使用延迟提交和跨片段检测（FR-013、NFR-001、NFR-002）

每个控件维护最多 256 个字符、最长 2 秒的内存待提交窗口，解决手机号/邮箱跨多个 commit 的情况。焦点切换、句末或超时触发处理；正则与校验器依次识别：

| 类型 | 检测规则 | 替换形式 |
| --- | --- | --- |
| 中国大陆手机号 | `1[3-9]` 开头 11 位，数字边界 | `[已脱敏:手机号]` |
| 身份证号 | 18 位格式、出生日期和校验位 | `[已脱敏:身份证]` |
| 银行卡 | 13～19 位，允许空格/短横线，Luhn 校验 | `[已脱敏:银行卡]` |
| 邮箱 | 受限长度 local/domain 语法 | `[已脱敏:邮箱]` |

单条文本先脱敏再计算可展示摘要；统计同时保存 `redaction_count` 和规则位图，不保存命中值。配置 `redaction.enabled=false` 时文本采集转为 `keys-only`；密码门永远不可关闭。（FR-002、FR-013、NFR-001）

### 5.4 存储、统计和分析服务（FR-020～FR-022、FR-030～FR-034、NFR-003、NFR-006、NFR-007）

| 接口 | 关键方法 | 可替换实现 |
| --- | --- | --- |
| `CaptureRepository` | `appendKeys`, `appendText`, `recordGap` | SQLite daily shard |
| `ActivityClock` | `observeForeground`, `observeIdle`, `observeSession`, `heartbeat` | WinEvent/AFK 活动时钟 |
| `UsageRepository` | `appendSegment`, `getUsageRange`, `upsertUsageDerived` | SQLite daily shard + catalog 聚合 |
| `StatsRepository` | `getDay`, `getRange`, `upsertDerived` | catalog SQLite |
| `TextSource` | `streamDay`, `streamRange` | 普通/解密流 |
| `Tokenizer` | `tokens(text)` | `@node-rs/jieba` / `segmentit` |
| `TopicAnalyzer` | `analyze(documents, maxTopics)` | TF-IDF 聚类 |
| `SummaryProvider` | `summarize(material, options)` | 本地抽取 / DSH 模型 |
| `ReportExporter` | `render(dto, format)` | md/json/csv |

### DD-016：统计口径固定且版本化（FR-030、FR-031、NFR-004）

- `input_units = CJK 字符数 + 英文/数字词元数`；空白、纯标点和脱敏占位符不计字数。
- `key_count` 为合格的非修饰键 `keydown` 数。
- 同一应用相邻事件间隔不超过 60 秒属于同一活跃段；活跃时长为段内跨度，单事件段按 5 秒计，按日最多计 24 小时。
- `speed = input_units / active_minutes`；活跃时间不足 10 秒时显示 `n/a`。
- 小时分布按事件发生时的本地日期和小时归档，同时保留 UTC 时间和时区偏移，应对 DST/时区变化。
- 派生表携带 `stats_version`；口径变更时可从日分片重算，不静默混用版本。

### DD-017：主题分析以应用和活跃段构造文档（FR-032、NFR-003、NFR-007）

将同一应用、同一活跃段内的已脱敏文本拼为分析文档；过短文本合并，单文档最多 4,000 字符。执行分词、停用词过滤、TF-IDF 后，在 `k=1..min(5, sqrt(n))` 中按轮廓系数选择主题数；数据不足时只返回关键词和单主题。代表性片段仅在命令结果中从当次内存选取，catalog 默认只存其 HMAC 哈希和脱敏后的短标签。

### DD-018：模型只接收最小化材料（FR-032、NFR-001、NFR-002）

模型输入由主题关键词、每主题最多 3 个已脱敏代表句和统计汇总构成，总计最多 30,000 字符；不发送按键事件、应用路径、窗口标题或未命中主题的完整文本。输出限制 100～300 中文字，返回前再次运行脱敏器。用户取消授权、路由失败或输出不合规则回退本地摘要。

### 5.5 导出模块（FR-033、NFR-001、NFR-002）

### DD-019：导出使用 DTO 模板和原子写入（FR-033、NFR-002）

文件名为 `typing-report-YYYY-MM-DD.{md|json|csv}`。先在目标目录创建同卷随机临时文件，写入、刷新并关闭后原子重命名；已存在时默认添加 `-HHmmss`，除非用户显式确认覆盖。路径经过规范化，不允许设备路径、ADS、保留文件名或目录穿越。

Markdown 包含日期、总字数、输入速度、按键数、应用分布、小时分布、主题、摘要和隐私说明。JSON 输出版本化 DTO；CSV 使用 UTF-8 BOM，输出 `section,key,value,app,date,hour` 的长表结构，避免多张表语义不明。任何格式都只使用已脱敏内容。（FR-033、NFR-001）

### 5.6 跨平台和算法扩展点（NFR-006、NFR-007）

### DD-020：平台差异只存在于适配器（NFR-005、NFR-006、NFR-007）

核心域只依赖 `KeyboardSource`、`ForegroundSource`、`TextCommitSource`、`CaptureRepository`、`Tokenizer`、`SummaryProvider`。Windows 实现位于 `adapters/win32`；未来 macOS/Linux 必须新建适配器，不在核心策略中增加平台分支。首版在非 Windows 平台激活时返回明确的不支持状态。

## 6. 关键时序

### 6.1 一次中文输入（FR-001、FR-002、FR-010～FR-013、FR-020、NFR-001）

假设用户在已勾选的 Edge 普通文本框中用拼音输入“项目进度”，时序如下：

1. `keyboard-hook` 捕获 `xiangmujindu` 的 keydown/keyup，只做内存入队。（FR-010、NFR-003）
2. `foreground-tracker` 将 HWND 映射为 Edge `appKey`；`scope-policy` 确认主开关开启且白名单命中。（FR-001、FR-010）
3. UIA helper 确认焦点控件 `IsPassword=false`，读取首次快照作为基线。（FR-002、FR-011）
4. 输入法组合期间 helper 报告 conversion target/IMM composition，service 不产生文本记录。（FR-011）
5. 用户选词后 composition 结束；helper 发出稳定快照，`uia-client` 计算新增中段“项目进度”。（FR-011）
6. `event-correlator` 确认该变化与同控件 2 秒内按键相关，且不是粘贴或程序化更新。（FR-011、FR-012）
7. `redactor` 把文本放入跨片段窗口，执行必需的敏感信息规则；本例无命中。（FR-013、NFR-001）
8. `text-dao` 与关联按键批次写入当日日分片；事务成功后推进提交序号。（FR-020、NFR-004）
9. 增量统计器更新内存计数，并异步 upsert `daily_stats/hourly_stats`；UI 状态收到今日字数变化。（FR-030、FR-042）

失败分支：若步骤 3 为密码框或未知，步骤 1 的暂存键盘事件立即丢弃；若步骤 5 的 TextPattern 不可用但 `IsPassword=false`，仅保存 `keys-only`。（FR-002、FR-012、NFR-001）

### 6.2 `/typing report`（FR-031、FR-032、FR-040、NFR-001、NFR-004）

1. `command-adapter` 将缺省 `weekOffset` 解析为 0，得到含今天的最近 7 个本地自然日。（FR-031、FR-040）
2. Host 请求 `report.week`；service 验证范围并读取 catalog 的 7 日统计。（FR-031）
3. 对分析版本缺失或过期的日期，service 流式读取对应日分片并运行本地关键词/主题分析。（FR-032、NFR-003）
4. `stats-engine` 生成每日趋势、总计、Top 应用和主题小结。（FR-031）
5. 默认使用本地抽取式摘要；若模型摘要已开启，Host 执行路由判断和当次授权，再发送最小化材料。（FR-032、NFR-001）
6. service/Host 组装 `ReportDto v1`，命令适配器渲染稳定 Markdown/表格并附警告。（FR-031、FR-040）

## 7. 数据模型

### 7.1 分片原则（FR-020、FR-021、NFR-004）

### DD-021：采用一个 catalog 和每日事件库（FR-020、FR-021、FR-030、FR-031）

`catalog.sqlite` 存跨日和派生数据；`days/YYYY/YYYY-MM-DD.sqlite` 存当天原始事件/脱敏文本。所有数据库由 service 单写，使用 WAL。日期以事件当时本地日期确定，行内仍保存 UTC 毫秒和时区偏移。

### 7.2 catalog 表结构（FR-001、FR-003、FR-021、FR-030～FR-034、FR-042、FR-050）

#### `schema_migrations`

| 字段 | 类型 | 约束/说明 |
| --- | --- | --- |
| `scope` | TEXT | `catalog` 或 `day` |
| `version` | INTEGER | 迁移版本 |
| `checksum` | TEXT | 脚本 SHA-256 |
| `applied_at_utc_ms` | INTEGER | 应用时间 |
| 主键 | | `(scope, version)` |

#### `app_registry`

| 字段 | 类型 | 约束/说明 |
| --- | --- | --- |
| `app_key` | TEXT | PK，规范化路径哈希或弱进程键 |
| `process_name` | TEXT | 非空 |
| `exe_path` | TEXT | 可空；本地配置用途，不进入日志/模型 |
| `friendly_name` | TEXT | 非空 |
| `identity_strength` | TEXT | `strong|weak` |
| `uia_capability` | TEXT | `unknown|text|keys-only|blocked` |
| `first_seen_utc_ms` | INTEGER | 非空 |
| `last_seen_utc_ms` | INTEGER | 非空 |
| `icon_cache_key` | TEXT | 可空 |

索引：`idx_app_registry_last_seen(last_seen_utc_ms DESC)`、`idx_app_registry_process(process_name)`。（FR-003、FR-041）

#### `daily_stats`

| 字段 | 类型 | 约束/说明 |
| --- | --- | --- |
| `local_date` | TEXT | `YYYY-MM-DD` |
| `app_key` | TEXT | 空串表示全局汇总 |
| `input_units` | INTEGER | >=0 |
| `cjk_chars` | INTEGER | >=0 |
| `latin_words` | INTEGER | >=0 |
| `key_count` | INTEGER | >=0 |
| `active_seconds` | INTEGER | >=0；保留为 FR-030 的“输入事件连续段时长”，不得改写语义 |
| `foreground_seconds` | INTEGER | >=0；应用作为前台窗口的总时长 |
| `foreground_active_seconds` | INTEGER | >=0；排除 AFK/锁屏/缺口后的前台活跃时长 |
| `strong_interaction_seconds` | INTEGER | >=0；短窗口内持续有输入信号的时长 |
| `text_record_count` | INTEGER | >=0 |
| `redaction_count` | INTEGER | >=0 |
| `keys_only_count` | INTEGER | >=0 |
| `stats_version` | INTEGER | 非空 |
| `updated_at_utc_ms` | INTEGER | 非空 |
| 主键 | | `(local_date, app_key)` |

索引：`idx_daily_stats_date(local_date DESC)`、`idx_daily_stats_units(local_date, input_units DESC)`、`idx_daily_stats_usage(local_date, foreground_active_seconds DESC)`。（FR-030、FR-031、FR-034、NFR-004）

#### `hourly_stats`

主键 `(local_date, local_hour, app_key)`；字段为 `input_units`、`key_count`、`active_seconds`、`foreground_seconds`、`foreground_active_seconds`、`strong_interaction_seconds`、`stats_version`。`local_hour` 取 0～23。（FR-030、FR-034）

#### `topics`

| 字段 | 类型 | 约束/说明 |
| --- | --- | --- |
| `local_date` | TEXT | 日期 |
| `topic_id` | INTEGER | 0～4 |
| `label` | TEXT/BLOB | 已脱敏；加密模式为密文 |
| `keywords_json` | TEXT/BLOB | 已脱敏数组；加密模式为密文 |
| `sample_hashes_json` | TEXT | HMAC 哈希数组，不存代表原文 |
| `document_count` | INTEGER | >=1 |
| `weight` | REAL | 0～1 |
| `analysis_version` | INTEGER | 非空 |
| `created_at_utc_ms` | INTEGER | 非空 |
| 主键 | | `(local_date, topic_id, analysis_version)` |

#### `day_analysis`

主键 `(local_date, analysis_version)`；保存 `local_summary`、可选 `model_summary`、`summary_provider_class(local|remote|none)`、`input_fingerprint`、`created_at`。摘要列遵从加密设置。（FR-032、NFR-001）

#### `export_jobs`

字段：`id TEXT PK`、`local_date`、`format`、`path`、`status(pending|done|failed)`、`error_code`、`created_at_utc_ms`、`completed_at_utc_ms`。不保存导出内容。（FR-033、FR-051）

#### `service_state`

键值表，仅允许固定键：`last_cleanup_date`、`last_clean_shutdown`、`last_day_shard`、`config_version`、`stats_version`、`analysis_version`。用户配置不以此表为事实源。（FR-021、FR-042、FR-050）

#### `derived_watermarks`

字段：`local_date`、`stats_version`、`last_key_id`、`last_text_id`、`updated_at_utc_ms`；主键 `(local_date, stats_version)`。派生统计只在推进该水位后视为最新，崩溃后可从水位继续或整日重算。（FR-030、FR-031、FR-050、NFR-004）

#### `encryption_keys`

字段：`local_date TEXT`、`key_version INTEGER`、`wrapped_dek BLOB`、`wrap_nonce BLOB`、`wrap_tag BLOB`、`created_at_utc_ms`；主键 `(local_date,key_version)`。只在加密模式使用。（FR-022、NFR-002）

#### `encryption_meta`

单行表，字段为 `id=1`、`kdf=argon2id`、`salt`、`memory_kib`、`iterations`、`parallelism`、`active_key_version` 和 `key_check_cipher/nonce/tag`。它只保存派生参数和认证校验密文，不保存用户口令、KEK 或明文 DEK。（FR-022、NFR-002）

### 7.3 每日分片表结构（FR-010～FR-013、FR-020、NFR-004）

#### `key_events`

| 字段 | 类型 | 约束/说明 |
| --- | --- | --- |
| `id` | INTEGER | PK AUTOINCREMENT |
| `event_uuid` | TEXT | UNIQUE，重试幂等 |
| `ts_utc_ms` | INTEGER | 非空 |
| `tz_offset_min` | INTEGER | 非空 |
| `mono_seq` | INTEGER | service 内单调序号 |
| `event_type` | INTEGER | `1=down,2=up` |
| `key_code` | INTEGER | 非空 |
| `scan_code` | INTEGER | 可空 |
| `modifiers` | INTEGER | 位图 |
| `is_repeat` | INTEGER | 0/1 |
| `app_key` | TEXT | 非空 |
| `window_title_hash` | BLOB | HMAC-SHA-256，可空 |
| `control_id_hash` | BLOB | 可空 |
| `capture_mode` | INTEGER | `1=text,2=keys-only` |
| `active_segment_id` | TEXT | 非空 |
| `config_version` | INTEGER | 判定时版本 |

索引：`idx_key_ts(ts_utc_ms)`、`idx_key_app_ts(app_key,ts_utc_ms)`、`idx_key_segment(active_segment_id)`。（FR-010、FR-030、NFR-004）

#### `text_records`

| 字段 | 类型 | 约束/说明 |
| --- | --- | --- |
| `id` | INTEGER | PK AUTOINCREMENT |
| `commit_uuid` | TEXT | UNIQUE，幂等提交 |
| `ts_start_utc_ms` | INTEGER | 关联输入起点 |
| `ts_end_utc_ms` | INTEGER | commit 时间 |
| `tz_offset_min` | INTEGER | 非空 |
| `app_key` | TEXT | 非空 |
| `window_title_hash` | BLOB | HMAC，可空 |
| `control_id_hash` | BLOB | 非空 |
| `text_plain` | TEXT | 非加密模式的已脱敏文本；加密模式为 NULL |
| `text_cipher` | BLOB | 加密模式密文，否则 NULL |
| `nonce` | BLOB | AES-GCM 96-bit nonce |
| `auth_tag` | BLOB | AES-GCM tag |
| `key_version` | INTEGER | 加密模式使用 |
| `input_units` | INTEGER | >=0 |
| `cjk_chars` | INTEGER | >=0 |
| `latin_words` | INTEGER | >=0 |
| `source` | INTEGER | `uia-diff|completion` 枚举 |
| `confidence` | INTEGER | `high|low` 枚举 |
| `redaction_count` | INTEGER | >=0 |
| `redaction_flags` | INTEGER | 规则位图 |
| `active_segment_id` | TEXT | 非空 |

检查约束确保 `text_plain` 与 `text_cipher` 恰有一个非空。索引：`idx_text_ts(ts_end_utc_ms)`、`idx_text_app_ts(app_key,ts_end_utc_ms)`、`idx_text_segment(active_segment_id)`。（FR-011、FR-013、FR-020、FR-030）

#### `capture_gaps`

字段：`id`、`start_utc_ms`、`end_utc_ms`、`component`、`reason_code`、`app_key`、`dropped_key_count`、`dropped_text_count`。不保存内容，用于状态和诊断。（FR-012、FR-050、FR-051）

#### `app_usage_segments`

存于每日分片，字段为：`id INTEGER PK`、`segment_uuid TEXT UNIQUE`、`app_key TEXT`、`start_utc_ms INTEGER`、`end_utc_ms INTEGER`、`state(active|idle|locked|unknown)`、`policy(standard|foreground|excluded)`、`foreground_seconds INTEGER`、`foreground_active_seconds INTEGER`、`strong_interaction_seconds INTEGER`、`interaction_count INTEGER`、`source(foreground-event+idle-heartbeat|poll-fallback)`、`confidence(high|degraded)`。检查约束要求 `end_utc_ms > start_utc_ms` 且各时长非负、不超过区间长度。索引：`idx_usage_ts(start_utc_ms,end_utc_ms)`、`idx_usage_app_ts(app_key,start_utc_ms)`。（FR-034、NFR-001、NFR-004）

该表不保存窗口标题、鼠标坐标、点击目标、滚轮轨迹、键码或文本。相邻同应用、同状态、同策略且间隔不超过一个心跳周期的段可在事务内合并；跨日必须在本地午夜切段，便于日统计和保留清理。（FR-020、FR-021、FR-034、NFR-001）

### 7.4 标题与控件哈希（FR-010、NFR-001）

### DD-022：窗口标题从不明文存储（FR-010、NFR-001、NFR-002）

使用安装时生成的 256-bit 本地哈希密钥计算 `HMAC-SHA-256(normalizedTitle)`；控件 ID 同理。哈希密钥存于 Windows DPAPI 当前用户作用域。该哈希只用于同一安装内分组，不进入导出或模型材料。

### 7.5 事务与幂等（FR-020、FR-050、NFR-004）

### DD-023：事件提交与派生统计通过水位最终一致（FR-020、FR-030、FR-050、NFR-004）

批次先在当日日分片的一个 `BEGIN IMMEDIATE` 事务中插入事件和文本；`event_uuid/commit_uuid` 保证 service 在不确定提交结果后重放不会重复。日分片提交成功后，统计器按最大 `key_events.id/text_records.id` 幂等更新 catalog 并推进 `derived_watermarks`。跨数据库不假设原子提交；catalog 更新失败时，下次从水位续算或整日重建。事件事务失败时保留已脱敏的有界内存批次并退避重试；超过 10,000 条时按背压策略降级并写 `capture_gaps`。

### 7.6 迁移策略（FR-020、NFR-004、NFR-005、NFR-006）

### DD-024：迁移向前、事务化、按分片惰性执行（FR-020、NFR-004、NFR-006）

- catalog 启动时按版本顺序执行 `migrations/catalog/Vnnn__*.sql`，每步校验 SHA-256 并单事务提交。
- 当日分片创建时使用最新 schema；历史分片在首次读取时执行 `day` 迁移。
- 迁移前执行 WAL checkpoint 和完整性检查；失败时保留原文件、把系统置为 `faulted`，不自动降级覆盖。
- 不支持应用版本降级后写入更高 schema；降级版本只能报告 `SCHEMA_TOO_NEW`。
- 涉及表重建时在同一数据库中创建 `_new` 表、复制、校验行数、交换和提交；不生成含明文的外部备份。

### 7.7 保留、清理与 clear（FR-014、FR-021、NFR-002、NFR-004）

### DD-025：每天 03:15 和启动补偿清理（FR-021、NFR-003、NFR-004）

保留期允许 `7|30|90|365|forever`，默认 90。每天本地时间 03:15 执行一次；若错过，在下次启动且距上次成功超过 24 小时时补偿。清理先从 catalog 删除派生数据和 wrapped key，再 checkpoint/关闭目标日分片，最后删除 `.sqlite/.wal/.shm`。正在分析或导出的分片取得读租约，清理等待最多 60 秒后延后。

`/typing clear YYYY-MM-DD` 清一个日期；省略日期等价于 `all`，必须二次确认并显示范围/文件数。清理完成后无法通过插件恢复。非加密模式执行 `secure_delete=ON`、checkpoint 与删除，但 SSD 取证级恢复不作绝对承诺；加密模式通过先销毁该日 wrapped DEK 实现密码学删除。（FR-014、FR-022、NFR-002）

### 7.8 加密设计（FR-022、NFR-002）

### DD-026：每日日密钥 + AES-256-GCM（FR-022、NFR-002、NFR-006）

- 用户口令通过 Argon2id 派生 256-bit KEK：内存 64 MiB、迭代 3、并行度 1、随机 16-byte salt；参数随 keyring 保存并可升级。
- 每日创建随机 256-bit DEK；用 KEK + AES-256-GCM 包裹，存入 `encryption_keys`。
- 每条文本、主题和摘要使用 DEK、唯一 12-byte nonce 加密；AAD 为 `db-id|table|pk|date|schema-version|key-version`。
- 口令和 KEK 不落盘；KEK/DEK 只在 service 内存存在，锁定或退出时覆盖缓冲。
- 启用/关闭加密是长任务：暂停文本采集，逐日事务迁移，支持断点；失败保持原模式并报告，不留下同时包含明密文的已提交行。
- 用户忘记口令无法恢复，UI 在启用前必须确认并建议保存恢复信息；本插件不提供后门。

## 8. 配置模型

### 8.1 配置事实源（FR-001、FR-013、FR-014、FR-021、FR-022、FR-034、FR-041）

### DD-027：使用 DSH settings 的 `typing-insight` 命名空间（FR-041、NFR-006）

配置由 Host 通过 DSH settings API 持久化；service 不直接读写 `settings.yaml`。Host 每次提交完整快照并递增 `configVersion`，service 全量校验后原子应用。配置文件示例：

```yaml
typing-insight:
  enabled: true
  paused: false
  scope:
    mode: whitelist
    rules: []
  capture:
    recordKeyEvents: true
    redaction:
      enabled: true
      replacementStyle: tagged
    uia:
      fallbackPollMs: 750
  usageTracking:
    enabled: true
    idleTimeoutSeconds: 180
    heartbeatSeconds: 5
    strongInteractionWindowSeconds: 30
    perAppPolicies: []
  retention:
    days: 90
    cleanupLocalTime: "03:15"
  encryption:
    enabled: false
  analysis:
    maxTopics: 5
    summaryLength: 200
    modelSummary:
      enabled: false
      route: null
      confirmRemoteEachRun: true
  export:
    directory: null
  hotkey:
    pauseResume: null
  diagnostics:
    logLevel: info
```

### 8.2 JSON Schema（FR-001、FR-013、FR-014、FR-021、FR-022、FR-034、FR-041）

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$id": "typing-insight.config.v1",
  "type": "object",
  "additionalProperties": false,
  "required": ["enabled", "paused", "scope", "capture", "usageTracking", "retention", "encryption", "analysis", "export", "hotkey", "diagnostics"],
  "properties": {
    "enabled": { "type": "boolean", "default": true },
    "paused": { "type": "boolean", "default": false },
    "scope": {
      "type": "object",
      "additionalProperties": false,
      "required": ["mode", "rules"],
      "properties": {
        "mode": { "enum": ["whitelist", "blacklist"], "default": "whitelist" },
        "rules": {
          "type": "array",
          "maxItems": 1000,
          "items": {
            "type": "object",
            "additionalProperties": false,
            "required": ["id", "matchType", "pattern", "action"],
            "properties": {
              "id": { "type": "string", "minLength": 1, "maxLength": 64 },
              "matchType": { "enum": ["path", "process"] },
              "pattern": { "type": "string", "minLength": 1, "maxLength": 1024 },
              "action": { "enum": ["allow", "deny"] },
              "friendlyName": { "type": ["string", "null"], "maxLength": 128 }
            }
          }
        }
      }
    },
    "capture": {
      "type": "object",
      "additionalProperties": false,
      "required": ["recordKeyEvents", "redaction", "uia"],
      "properties": {
        "recordKeyEvents": { "type": "boolean", "default": true },
        "redaction": {
          "type": "object",
          "additionalProperties": false,
          "required": ["enabled", "replacementStyle"],
          "properties": {
            "enabled": { "type": "boolean", "default": true },
            "replacementStyle": { "enum": ["tagged", "generic"], "default": "tagged" }
          }
        },
        "uia": {
          "type": "object",
          "additionalProperties": false,
          "required": ["fallbackPollMs"],
          "properties": {
            "fallbackPollMs": { "type": "integer", "minimum": 500, "maximum": 2000, "default": 750 }
          }
        }
      }
    },
    "usageTracking": {
      "type": "object",
      "additionalProperties": false,
      "required": ["enabled", "idleTimeoutSeconds", "heartbeatSeconds", "strongInteractionWindowSeconds", "perAppPolicies"],
      "properties": {
        "enabled": { "type": "boolean", "default": true },
        "idleTimeoutSeconds": { "enum": [60, 180, 300], "default": 180 },
        "heartbeatSeconds": { "const": 5, "default": 5 },
        "strongInteractionWindowSeconds": { "type": "integer", "minimum": 10, "maximum": 60, "default": 30 },
        "perAppPolicies": {
          "type": "array",
          "maxItems": 1000,
          "items": {
            "type": "object",
            "additionalProperties": false,
            "required": ["appKey", "policy"],
            "properties": {
              "appKey": { "type": "string", "minLength": 1, "maxLength": 512 },
              "policy": { "enum": ["standard", "foreground", "excluded"] }
            }
          }
        }
      }
    },
    "retention": {
      "type": "object",
      "additionalProperties": false,
      "required": ["days", "cleanupLocalTime"],
      "properties": {
        "days": { "enum": [7, 30, 90, 365, "forever"], "default": 90 },
        "cleanupLocalTime": { "type": "string", "pattern": "^(?:[01]\\d|2[0-3]):[0-5]\\d$", "default": "03:15" }
      }
    },
    "encryption": {
      "type": "object",
      "additionalProperties": false,
      "required": ["enabled"],
      "properties": { "enabled": { "type": "boolean", "default": false } }
    },
    "analysis": {
      "type": "object",
      "additionalProperties": false,
      "required": ["maxTopics", "summaryLength", "modelSummary"],
      "properties": {
        "maxTopics": { "type": "integer", "minimum": 1, "maximum": 5, "default": 5 },
        "summaryLength": { "type": "integer", "minimum": 100, "maximum": 300, "default": 200 },
        "modelSummary": {
          "type": "object",
          "additionalProperties": false,
          "required": ["enabled", "route", "confirmRemoteEachRun"],
          "properties": {
            "enabled": { "type": "boolean", "default": false },
            "route": { "type": ["string", "null"], "maxLength": 256, "default": null },
            "confirmRemoteEachRun": { "const": true, "default": true }
          }
        }
      }
    },
    "export": {
      "type": "object",
      "additionalProperties": false,
      "required": ["directory"],
      "properties": { "directory": { "type": ["string", "null"], "maxLength": 2048, "default": null } }
    },
    "hotkey": {
      "type": "object",
      "additionalProperties": false,
      "required": ["pauseResume"],
      "properties": { "pauseResume": { "type": ["string", "null"], "maxLength": 64, "default": null } }
    },
    "diagnostics": {
      "type": "object",
      "additionalProperties": false,
      "required": ["logLevel"],
      "properties": { "logLevel": { "enum": ["error", "warn", "info", "debug"], "default": "info" } }
    }
  }
}
```

### 8.3 勾选清单和模式切换（FR-001、FR-003、FR-041、NFR-001）

### DD-028：UI 明示黑白名单勾选语义（FR-001、NFR-008）

- 白名单页签文案：“仅记录勾选应用”；勾选生成 `action=allow`。
- 黑名单页签文案：“记录除勾选应用外的全部应用”；勾选生成 `action=deny`。
- 切换模式不自动反转或删除现有规则；UI 展示预览并要求确认，然后按目标模式迁移规则动作。
- “全部应用”总开关映射 `enabled`，关闭立即应用；密码框排除不在 UI 中提供关闭项。
- 手工路径使用系统文件选择器；规范化后显示友好名，原路径仅在本地 settings 和应用注册表存在。

### 8.4 配置原子同步（FR-001、FR-014、FR-041、FR-042）

### DD-029：设置提交必须收到 service ACK 才显示已生效（FR-001、FR-041）

UI 发送带 `baseVersion` 的 patch；Host 校验并使用 DSH settings 原子持久化，生成新版本后调用 `config.apply`。service 验证全部字段并清除不再允许应用的待提交文本，返回 `appliedVersion`。版本冲突返回最新 ViewModel，由 UI 提示重新加载。若 service 不可用，配置仍保存但 UI 显示“已保存，采集器恢复后生效”，不得误报即时生效。

## 9. 命令接口

### 9.1 通用解析和响应（FR-040、NFR-006）

### DD-030：所有命令返回版本化 DTO、稳定人类视图和可加载 Schema（FR-030～FR-034、FR-040、FR-050、NFR-004、NFR-006）

统一响应：

```ts
interface CommandResult<T> {
  schemaVersion: 1
  command: string
  generatedAt: string       // ISO 8601，带本地时区
  status: 'ok' | 'partial' | 'error'
  data?: T
  warnings: Array<{ code: string; message: string }>
  error?: { code: string; message: string; retryable: boolean }
}
```

日期只接受严格 `YYYY-MM-DD`，并验证实际日历日期。未知选项、额外参数、超长路径或越界数字返回 `INVALID_ARGUMENT`。命令结果默认不展示逐条输入原文。（FR-040、NFR-001）

所有通过 `defineTool` 注册的参数和输出 Schema，凡出现 `type: 'object'`，均必须在同一对象节点显式声明 `additionalProperties: true` 或 `additionalProperties: false`，包括嵌套对象。固定 DTO 默认使用 `false` 并完整列出 `properties`；确需接受任意配置键的开放对象才使用 `true`。不得依赖 JSON Schema 或 DSH SDK 的隐式默认值。（FR-040、FR-050、NFR-006）

工具注册属于 Host 启动路径：Schema 在提交、打包和安装前必须通过静态遍历检查，并在目标 DSH Desktop 版本执行“加载插件 → 枚举全部工具 → 调用最小参数 → 完整退出 → 冷启动重载”的烟测。任一工具注册失败均阻止发布，避免单个 Schema 错误导致 DSH 插件树加载失败。（FR-040、FR-050、NFR-004）

### 9.2 `/typing today [日期]`（FR-030、FR-040）

- 日期缺省为本地今天；未来日期拒绝。
- 输出：总 input units、CJK 字符、英文词、速度、按键数、活跃分钟、按应用分布和 0～23 小时分布。
- 数据缺口或 keys-only 比例 >20% 时返回 `partial` 并显示原因。
- 应用表按 input units 降序，最多 20 行，其余合并为“其他”。

### 9.3 `/typing report [周偏移]`（FR-031、FR-040）

- 偏移缺省 `0`；允许 `-52..0`。`0` 表示含今天的最近 7 天，`-1` 表示紧邻之前的 7 天。
- 输出每日趋势、7 日总计、Top 10 应用、主题小结和摘要；无数据日仍保留 0 值行。
- 模型摘要是否执行遵从 DD-003/018。

### 9.4 `/typing analyze 日期|all`（FR-032、FR-040）

- 单日严格日期；`all` 分析保留期内全部日期，执行前必须确认预计日期数和文本量。
- 单日输出最多 20 个关键词、最多 5 个主题、每主题最多 3 个已脱敏代表句和 100～300 字摘要。
- 结果带 `analysisVersion`、是否使用模型、模型路由类别和脱敏命中总数，不暴露具体命中值。

### 9.5 `/typing export 日期 [md|json|csv]`（FR-033、FR-040）

- 日期必填；格式默认 `md`。
- 先确保统计和本地主题结果存在，再按 DD-019 原子导出。
- 返回规范化绝对路径、文件大小、SHA-256、格式和生成时间。

### 9.6 `/typing pause`、`/typing resume`（FR-014、FR-040、FR-042）

命令幂等。pause 在 ACK 前不返回成功；service 停 hook、清除待提交原始文本、排空已脱敏队列并更新状态。resume 重新执行 UIA/password gate 和 hook 健康检查后才进入 running。暂停状态持久化，重启后保持暂停。（FR-014）

### 9.7 `/typing clear [日期]`（FR-014、FR-040、NFR-002）

缺省等价 `all`。第一阶段仅返回清除计划与一次性确认 token；用户确认后第二阶段执行。token 绑定范围、配置版本、过期时间 5 分钟且仅用一次。成功返回删除日期、文件数、逻辑行数和是否采用密码学删除；该操作没有 undo。（FR-014、NFR-002）

### 9.8 `/typing status`、`/typing config`（FR-040～FR-042、FR-050）

status 输出：插件/协议版本、状态、暂停原因、hook/UIA/DB/分析组件健康、今日字数、数据库大小、最近采集时间、最近清理、重启次数、降级应用数和当前加密锁定状态。config 打开设置面板；若 Renderer 不支持打开面板，则返回设置摘要和操作指引。

### 9.9 已核实的 DSH 插件 SDK 事实（评审补充，2026-08-25）

以下机制已对照本机 DSH Desktop 11.x 与已装插件（dsh-find-plugin 0.3.7、@feiyang666/dsh-usage-plugin 1.9.1）核实，实现必须据此执行：

1. **清单格式**：package.json 的 `dsh.bundle.patch` + `dsh.client` 结构与 §3.2 一致（已验证）。
2. **cordis.patch.yml 内容**（DESIGN 未给出，此处补全）：
   ```yaml
   # dsh bundle patch: inserts this plugin into a profile's layer stack.
   - insert:
       - id: typing-insight
         name: 'typing-insight'
   ```
3. **工具注册**：对话内命令通过 `@deepseek-ai/dsh-tools` 的 `defineTool` 注册：插件入口导出 `name`、`inject=['tools']`、`apply(ctx)`，在 apply 中调用 `ctx.tools.register(defineTool({ name, description, parameters, output: { schema, render }, execute }))`。工具名使用 snake_case（如 `typing_status`）；§9 的 `/typing …` 为用户交互习惯，实际按子命令参数映射到独立工具（首版建议：`typing_status`、`typing_today`、`typing_report`、`typing_analyze`、`typing_export`、`typing_pause`、`typing_resume`、`typing_clear`）。
4. **peerDependencies**：`@deepseek-ai/cordis`、`@deepseek-ai/dsh-tools`（版本区间参照 dsh-find-plugin）；这些包由 DSH 运行时解析，插件包内不得捆绑。
5. **服务子进程启动**：Host 运行于 DSH Desktop（Electron）主进程，启动 Node 子进程需设置 `ELECTRON_RUN_AS_NODE=1` 并以 `process.execPath` 作为可执行文件（与 dsh CLI 的实现一致）；supervisor 必须显式传递最小环境变量（AD-006）。
6. **插件安装**：`dsh plugin add <path|pkg>`（转发 pnpm add 到 profile 目录）；本地开发用 `file:` 路径安装；Host 侧插件在 DSH 主机重载后生效。
7. **对象 Schema 强制项**：DSH Desktop 2.0.2 实测会拒绝未显式声明 `additionalProperties` 的对象节点。例如 `typing_config.parameters.config` 为开放配置对象时必须写为 `{ type: 'object', additionalProperties: true, ... }`。此错误发生在 Host 插件注册阶段，可使整个插件树加载失败；实现和测试按 DD-030 执行。（FR-040、FR-050、NFR-004、NFR-006）

## 10. Web UI 设计

### 10.1 页面组件（FR-001、FR-003、FR-014、FR-041、FR-042、NFR-008）

| 组件 | 内容 | 需求 |
| --- | --- | --- |
| `CaptureStatusBanner` | running/paused/degraded/faulted/locked，暂停/恢复按钮 | FR-014、FR-042 |
| `ApplicationScopePanel` | 白/黑名单模式、全部应用开关、搜索、运行中应用、手工添加 | FR-001、FR-003 |
| `PrivacyPanel` | 密码框强制排除说明、脱敏开关及关闭后 keys-only 提示 | FR-002、FR-013、NFR-001 |
| `StoragePanel` | 数据目录、库大小、保留期、加密、清除 | FR-014、FR-021、FR-022、FR-041 |
| `AnalysisPanel` | 主题数、摘要长度、模型摘要开关/路由告知 | FR-032、FR-041 |
| `HotkeyPanel` | 可选快捷键录入、冲突验证；默认空 | FR-014、FR-041 |
| `DiagnosticsPanel` | 组件状态、最近采集、错误码、重试按钮 | FR-042、FR-050、FR-051 |

### 10.2 ViewModel（FR-003、FR-041、FR-042）

```ts
interface SettingsViewModel {
  configVersion: number
  config: TypingInsightConfig
  status: CollectorStatusDto
  apps: Array<{
    appKey: string
    processName: string
    friendlyName: string
    exePath: string | null
    running: boolean
    selected: boolean
    uiaCapability: 'unknown' | 'text' | 'keys-only' | 'blocked'
    lastSeenAt: string
  }>
  storage: { dataDirectory: string; bytes: number; oldestDate: string | null; newestDate: string | null }
  capabilities: { encryption: boolean; hotkey: boolean; modelRoutes: string[] }
}
```

### 10.3 状态流（FR-001、FR-014、FR-041、FR-042）

### DD-031：UI 采用 server-confirmed 状态（FR-001、FR-014、FR-041）

UI 可以乐观显示“正在应用”，但只有 Host 保存成功且 service 返回相同版本后才显示“已生效”。状态 notification 丢失时每 10 秒低频刷新；页面隐藏后停止轮询。暂停横幅不可被普通设置折叠，避免用户忘记采集状态。（FR-014、FR-042）

### 10.4 敏感操作交互（FR-014、FR-022、NFR-002、NFR-008）

清除、关闭脱敏、启用/关闭加密、切换到黑名单、授权远程模型均使用说明影响范围的确认对话框。口令字段禁止自动填充和日志记录；加密迁移显示进度且期间文本采集暂停。所有确认均由 Host 生成一次性 token，Renderer 不能伪造已确认状态。

### 10.5 状态一致性（FR-042、FR-050）

“最近一次采集时间”取最近成功提交的合格事件，而不是 hook 回调时间；“数据库大小”包含 catalog、日分片、WAL/SHM；“采集器运行”要求 hook、password gate 和 DB 写入均健康。UI 与 `/typing status` 使用同一 `CollectorStatusDto`，避免口径分叉。

### 10.6 可视化信息架构（FR-030～FR-034、FR-041、FR-042、FR-050、NFR-008）

### DD-042：采用“实时态势—今日—趋势—洞察—设置/诊断”五层信息架构（FR-030～FR-034、FR-041、FR-042、FR-050、NFR-001、NFR-003、NFR-004、NFR-006、NFR-008）

首版继续使用已核实可用的 `settings.section` 注入点，在一个 `DashboardShell` 内以页签分层；不得在未核实 DSH Client 路由/菜单扩展 API 前自行注册独立路由。以后若 DSH 提供稳定的页面插槽，`DashboardShell` 可原样迁移，设置页只保留状态、暂停/恢复和打开仪表盘入口。（FR-041、FR-042、NFR-006）

| 页签 | 用户问题 | 核心组件 | 更新策略 |
| --- | --- | --- | --- |
| 实时态势 | 现在是否在安全、正常地记录？输入强度怎样？ | 状态横幅、四轨态势图、实时 KPI、健康矩阵 | 页面可见时 2 秒增量刷新 |
| 今日 | 今天输入了多少、软件活跃时间集中在哪里？ | 今日 KPI、24 小时强度、应用占比、输入/软件活跃段 | 30 秒或 `dataVersion` 变化时刷新 |
| 趋势 | 最近 7/30/90 天输入和软件活跃时长是否有变化？ | 趋势线、7×24 热力、日历热力、同期对比 | 切换范围或日数据版本变化时刷新 |
| 洞察 | 主要主题和关键词是什么？ | 关键词、主题卡、主题趋势、摘要 | 用户触发或分析版本变化时刷新 |
| 设置/诊断 | 记录范围是否正确，故障如何恢复？ | 范围、隐私、存储、分析、组件健康、故障时间线 | 状态 5 秒；配置仅提交后刷新 |

推荐布局：

```text
┌ 采集状态 running | 当前：VS Code | 安全门：正常 | [暂停] [刷新] ┐
├ 今日字数 ─ 按键数 ─ 活跃分钟 ─ 当前字/分钟 ─ 丢弃/缺口 ───────┤
├ 实时态势（最近 60 分钟，统一时间轴）──────────────────────────┤
│ 采集状态  █正常█████隐私保护██正常████ keys-only ███         │
│ 前台应用  VS Code ───── Edge ───── 微信 ───── VS Code          │
│ 输入速率  字/分钟折线 + 键/分钟柱形                            │
│ 质量事件  脱敏命中◆  丢弃×  重启▲  数据缺口▧                   │
├ 今日应用占比 ─────────────── 今日 24 小时强度 ─────────────────┤
└ 组件健康：Hook | UIA | 密码门 | DB | 队列 | 最近成功提交 ──────┘
```

窄屏按上述顺序单列；宽屏使用 12 列网格。所有颜色同时提供文本、图标或纹理，图表提供键盘可达 tooltip 和数据表替代视图。状态色固定为：正常绿色、`keys-only` 蓝色、暂停/隐私保护琥珀色、排除/空闲灰色、降级/故障红色；脱敏命中使用紫色且不得表达为故障。（FR-042、FR-050、NFR-008）

### 10.7 实时态势图的数据语义（FR-002、FR-012～FR-014、FR-030、FR-034、FR-042、FR-050、NFR-001、NFR-003）

四条轨道共享同一 UTC 时间轴，并在 Renderer 按事件时区显示。不得把“按键数”和“输入单位数”相加后作为唯一指标；二者量纲不同，分别绘制并在 tooltip 中给出原值。前台应用轨道只显示友好名/进程名，不显示完整路径和窗口标题；密码门为 `password/unknown` 时统一显示“隐私保护中”，隐藏应用身份。（FR-002、NFR-001）

实时数据由 service 内存中的 5 秒桶和合并后的状态段产生，默认窗口 60 分钟、最多 720 个桶；service 重启后可从当日日分片索引回填最近 60 分钟的聚合值，但不能重建仅存在内存中的瞬时队列深度。UI 只通过游标请求增量，Host 不转发原始按键或文本。（FR-020、FR-042、NFR-001、NFR-003、NFR-004）

```ts
interface LiveSituationDto {
  schemaVersion: 1
  generatedAtUtcMs: number
  cursor: string
  window: { startUtcMs: number; endUtcMs: number; bucketSeconds: 5 }
  current: {
    state: 'running' | 'idle' | 'paused' | 'protected' | 'excluded' | 'keys-only' | 'degraded' | 'faulted'
    reasonCode: string | null
    appKey: string | null
    appName: string | null
    sinceUtcMs: number
    lastCommittedAtUtcMs: number | null
  }
  buckets: Array<{
    startUtcMs: number
    keyCount: number
    inputUnits: number
    textCommitCount: number
    redactionCount: number
    droppedKeyCount: number
    droppedTextCount: number
  }>
  stateSegments: Array<{ startUtcMs: number; endUtcMs: number; state: string; reasonCode: string | null }>
  appSegments: Array<{ startUtcMs: number; endUtcMs: number; appKey: string; appName: string; captureMode: 'text' | 'keys-only' | 'excluded' | 'protected' }>
  health: {
    hook: 'ok' | 'down' | 'degraded'
    uia: 'ok' | 'down' | 'degraded'
    passwordGate: 'ok' | 'password' | 'unknown'
    database: 'ok' | 'busy' | 'error'
    queueDepth: number
    queueCapacity: number
    writeLatencyP95Ms: number | null
    restartCount: number
    gapCount: number
  }
  dataVersion: { status: number; day: number; analysis: number }
}
```

新增 RPC/Host API：`situation.live(cursor, windowMinutes)`、`stats.range(from, to, granularity)`、`usage.range(from, to, granularity)`、`diagnostics.get(from, to)`、`analysis.history(from, to)`。所有对象 Schema 遵循 DD-030，响应设置数量上限；`windowMinutes` 首版只允许 `15|30|60`，趋势只允许 `7|30|90` 天。（FR-030～FR-034、FR-040、FR-042、FR-050、NFR-003、NFR-006）

### 10.8 需要补充的显示数据（FR-030～FR-034、FR-042、FR-050、NFR-001、NFR-004）

| 数据组 | 字段/口径 | 用途 | 是否已存在 |
| --- | --- | --- | --- |
| 当前采集态 | state、reason、currentApp、captureMode、stateSince、lastCommit | 顶栏与状态轨 | 部分存在，需补状态起点/原因/最近提交 |
| 实时吞吐 | 5 秒桶的 keys、inputUnits、commits | 实时速率轨 | 需新增内存聚合 |
| 隐私与质量 | redactions、drops、capture gaps、restarts | 事件标记与可靠性 KPI | 部分有累计值，需时间化 |
| 组件健康 | hook/UIA/gate/DB、queue depth/capacity、write P95 | 健康矩阵 | 部分存在，需补队列和写延迟 |
| 今日对比 | 今日值、近 7 日同时间均值、差值百分比 | KPI 趋势箭头 | 需新增基线查询 |
| 7×24 热力 | weekday×hour 的 units/keys/activeMinutes | 找出高峰时段 | 已有小时原始数据，需范围聚合 |
| 日历热力 | date、units、activeMinutes、level | 90 天连续性 | 需 `stats.range` |
| 活跃段 | start/end、app、mode、units/keys | 今日时间线和应用切换 | 可由事件索引派生，需段合并接口 |
| 软件时长 | foregroundSeconds、foregroundActiveSeconds、strongInteractionSeconds、idle/locked/unknown | 应用时长排行、时间线和趋势 | 需 FR-034 活动时钟与分段表 |
| 主题趋势 | date、topic label、weight、documentCount | 观察主题变化 | 当前仅单次分析，需版本化历史 |
| 数据完整性 | newestEvent、oldestDate、gapCount、dbBytes、retentionDue | 诊断/存储页 | 部分存在，需统一 DTO |

界面禁止显示或返回：原始按键序列、未脱敏文本片段、密码框所属应用/窗口、窗口标题、完整前台路径、敏感规则命中值。关键词、主题和摘要沿用已脱敏数据，并提供“一键隐藏内容洞察”，隐藏后仪表盘仍显示纯计数。（FR-002、FR-013、NFR-001、NFR-002、NFR-008）

### 10.9 前端实现与刷新策略（FR-041、FR-042、FR-050、NFR-003、NFR-004、NFR-006）

`DashboardShell` 下拆分 `LiveSituationPanel`、`TodayPanel`、`TrendPanel`、`InsightPanel`、`SettingsDiagnosticsPanel`；图表通过 `ChartAdapter` 与数据 DTO 解耦。第一增量优先沿用本地 CSS/SVG/Canvas，避免立即改变当前 `ModuleLoader + React.createElement` 交付链；当交互缩放、7×24/日历热力和大范围趋势需要统一图表能力时，可在验证 DSH Client 打包后引入本地、按需构建的 Apache ECharts，禁止 CDN 和运行时网络加载。（FR-020、FR-041、NFR-001、NFR-003、NFR-006）

页面可见时实时态势每 2 秒拉取增量，状态每 5 秒兜底，今日统计每 30 秒或 `day dataVersion` 变化时刷新；页面隐藏即停止实时轮询。分析结果只在用户触发或 `analysis dataVersion` 变化时读取，实时刷新不得调用 `analysis.run`。请求超过前一次轮询周期时不并发叠加，连续 3 次失败进入退避并显示“数据延迟”，不得把旧值伪装为实时值。（FR-032、FR-042、FR-050、NFR-003、NFR-004）

### 10.10 开源界面借鉴与许可证边界（NFR-005、NFR-006、NFR-008）

| 项目 | 建议借鉴内容 | 使用边界 |
| --- | --- | --- |
| [ActivityWatch / aw-webui](https://github.com/ActivityWatch/aw-webui) | 本地优先的活动 Dashboard、应用/类别时间线、日期范围和 drill-down | MPL-2.0；优先借鉴信息架构，复制源码需履行文件级许可证义务 |
| [Wakapi](https://github.com/muety/wakapi) | 紧凑的个人统计层级、周报、按应用/类别拆分、API 与视图分离 | MIT；可参考 DTO 和组件组织，但本插件不引入其服务端 |
| [Grafana](https://github.com/grafana/grafana) | KPI 卡、统一时间选择器、State Timeline、状态历史与诊断 drill-down | AGPL-3.0；仅作交互/视觉参考，不复制代码或样式资产 |
| [Apache ECharts](https://github.com/apache/echarts) | 折线、柱形、heatmap、calendar、tooltip、dataZoom 和无障碍能力 | Apache-2.0；若采用必须本地按需打包并记录 NOTICE/版本 |
| [react-activity-calendar](https://github.com/grubersjoe/react-activity-calendar) | 90 天日历热力、暗色主题、tooltip、键盘事件和本地化 | MIT；DSH ModuleLoader 兼容性验证通过后才直接依赖，否则复刻数据语义而非源码 |

ActivityWatch 的假数据项目 [aw-fakedata](https://github.com/ActivityWatch/aw-fakedata) 可借鉴“生成可重复的跨应用活动数据”思路，为本插件增加不含真实文本的 UI fixture；fixture 应覆盖零数据、密集输入、长空闲、跨日、暂停、密码保护、`keys-only`、丢弃和组件重启。（FR-050、NFR-004、NFR-006）

### 10.11 软件前台活跃时长设计（FR-003、FR-010、FR-034、FR-041、FR-042、NFR-001、NFR-003、NFR-004、NFR-006、NFR-008）

### DD-043：用前台事件、AFK、会话状态和心跳共同计算软件时长（FR-003、FR-010、FR-034、FR-041、FR-042、NFR-001、NFR-003、NFR-004、NFR-006、NFR-008）

核心口径：

```text
前台活跃时长 = foreground(app) ∩ session-unlocked ∩ idle-age < threshold ∩ tracker-healthy
```

不得使用“按键数/点击数 × 固定系数”估算时间。Windows 采集优先扩展现有 .NET helper：以 `SetWinEventHook(EVENT_SYSTEM_FOREGROUND)` 接收前台窗口变化，以 `GetLastInputInfo` 获取当前会话最后一次键盘或鼠标输入时间，以 WTS 会话通知接收锁屏/解锁；每 5 秒发送一次仅含 appKey、状态和计数的活动心跳。当前 PowerShell 2Hz 前台轮询降为兼容性兜底，兜底段标记 `confidence=degraded`。不新增鼠标 hook。（FR-003、FR-010、FR-034、NFR-001、NFR-003、NFR-005）

[Microsoft GetLastInputInfo](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-getlastinputinfo) 明确该 API 用于当前会话空闲检测；[EVENT_SYSTEM_FOREGROUND](https://learn.microsoft.com/en-us/windows/win32/winauto/event-constants#event_system_foreground) 提供前台窗口切换事件；[WTSRegisterSessionNotification](https://learn.microsoft.com/en-us/windows/win32/api/wtsapi32/nf-wtsapi32-wtsregistersessionnotification) 提供会话变化通知。ActivityWatch 也将 window watcher 与 AFK watcher 分离并以 heartbeat 合并；其默认配置为 180 秒 AFK、5 秒轮询，可作为本插件默认值依据。（FR-034、NFR-005、NFR-006）

状态机规则：

1. 前台事件到达时，按事件时间关闭旧应用段并开启新应用段；回调只入队，进程解析异步完成。
2. `idleAge < idleTimeout` 且会话未锁定时为 `active`；首次跨过阈值时，活跃段结束时间回裁为 `lastInputAt + idleTimeout`，而不是当前心跳时间。
3. 锁屏、休眠或 DSH/service 退出立即结束可计时段；恢复后新开段，不跨缺口补时。
4. 相邻心跳间隔超过 `max(15s, heartbeatSeconds×3)` 时，中间标记 `unknown/gap`；不得归属给任一应用。
5. `GetLastInputInfo` tick 值非单调或回绕时丢弃本次变化并触发一次系统时间重采样；持续异常进入降级轮询并告警。
6. 强交互时长只在最近 30 秒内观察到输入信号时累加；信号包括系统最后输入 tick 变化，不保存输入类型或内容。
7. 多显示器只统计当前 Windows foreground app；并排可见但未前台的应用不计入前台时长。

三种展示指标必须并列解释：`foregroundSeconds` 表示应用位于前台；`foregroundActiveSeconds` 排除 AFK、锁屏和未知缺口，作为默认核心指标；`strongInteractionSeconds` 表示高输入密度，不能解释为工作产出。视频、会议、演示等应用可显式选择 `foreground` 策略；默认 `standard` 使用 180 秒 AFK；桌面、锁屏和用户排除应用使用 `excluded`。（FR-034、NFR-008）

配置扩展：

```ts
usageTracking: {
  enabled: true,
  idleTimeoutSeconds: 180,       // enum: 60 | 180 | 300
  heartbeatSeconds: 5,           // 首版固定，不在普通 UI 开放
  strongInteractionWindowSeconds: 30,
  perAppPolicies: Array<{
    appKey: string
    policy: 'standard' | 'foreground' | 'excluded'
  }>
}
```

新增 `usage.range(from,to,granularity)` RPC，并在 `stats.day`、`report.week`、`LiveSituationDto` 中增加三类时长和 `unknownSeconds`。界面显示今日总活跃时长、应用活跃时长排行、应用/AFK/锁屏时间线、7/30/90 天趋势、7×24 活跃热力，以及“输入单位/活跃小时”辅助比率；不得命名为生产率或绩效。（FR-030、FR-031、FR-034、FR-040～FR-042、NFR-008）

## 11. 安全与隐私详细设计

### 11.1 密码框零记录路径（FR-002、NFR-001、NFR-002）

### DD-032：密码状态是采集许可前置条件（FR-002、NFR-001）

1. helper 先报告焦点和 `IsPassword`，service 才允许该控件事件离开暂存区。
2. 新焦点到确认之间的键盘事件只在 500ms 有界内存暂存；确认密码/未知即覆盖并丢弃。
3. helper 绝不读取或发送密码框文本；service 收到密码状态后清空同控件 UIA 基线、diff、redaction 窗口和键盘暂存。
4. UIA helper 失联时全局文本和按键采集均暂停，直到 password gate 恢复。
5. 日志只记录 `PASSWORD_FIELD_BLOCKED` 计数，不记录应用标题、键或文本。

### 11.2 脱敏覆盖与验证（FR-013、NFR-001、NFR-002）

脱敏器使用属性测试生成边界、分隔符、跨片段、Unicode、误匹配和校验位样本。每个规则维护召回率基准集；发布门要求已定义敏感类型测试集召回率 100%，并记录可接受的误报。所有导出和模型输出再次脱敏，形成写库前、外发前、导出前三重检查。（FR-013、NFR-001）

### 11.3 网络零出口（FR-020、FR-032、NFR-001）

service/helper 包不得依赖 HTTP 客户端，不读取代理变量，不创建 socket；Windows 防火墙测试规则阻止其网络且功能测试仍须通过。依赖安装网络不属于运行期。模型摘要由 Host 经 DSH 现有模型端口执行，并受 DD-003/018；默认合规测试中保持禁用。

### 11.4 加密与密钥管理（FR-022、NFR-002）

采用 DD-026。认证失败统一返回 `INVALID_PASSPHRASE`，不区分口令或文件损坏细节；连续 5 次失败后退避。导出文件不自动继承数据库加密，导出确认页必须告知输出为已脱敏但普通文件。密钥轮换生成新 key version，后台按日迁移；旧 key 在所有行验证后销毁。

### 11.5 最小权限和供应链（FR-010、FR-011、NFR-002、NFR-008）

插件不申请管理员权限；无法读取提升权限应用时降级并告警。原生 exe、词典和迁移脚本都有随包 checksum；helper 启动前校验。锁文件固定依赖版本，发布生成 SBOM，原生二进制进行恶意软件扫描和签名；README 明示键盘钩子用途和 Defender 放行步骤。（FR-050、NFR-008）

### 11.6 安全评审清单（FR-002、FR-013、FR-014、FR-020、FR-022、FR-032、NFR-001、NFR-002）

- [ ] 密码/未知控件路径是否在 hook 暂存、UIA、队列、日志、DB、dump 各层 fail-closed。
- [ ] 跨 commit、跨控件、Unicode 和分隔符敏感信息是否在落盘前处理。
- [ ] redaction disabled 是否只进入 keys-only，而非写原文。
- [ ] service/helper 是否零监听、零主动连接，词典/二进制是否无运行时下载。
- [ ] 模型材料是否已脱敏、限长、去路径/标题，并得到所需授权。
- [ ] clear token 是否防重放，WAL/SHM、派生表和 wrapped key 是否同时清理。
- [ ] AES-GCM nonce 是否唯一，AAD 是否绑定行和 schema，口令/KEK 是否零落盘。
- [ ] Renderer 是否只接收 DTO，是否无法直接访问文件和原始文本流。

## 12. 错误处理、自愈与日志

### 12.1 异常分类（FR-012、FR-050、FR-051、NFR-004）

| 类别 | 事件码示例 | 状态 | 处理 |
| --- | --- | --- | --- |
| 输入事件异常 | `CAPTURE_EVENT_DROPPED` | running/partial | 单条丢弃、计数、限频 |
| UIA 控件异常 | `UIA_TEXT_UNAVAILABLE` | degraded per app | keys-only（仅已确认非密码） |
| UIA helper 退出 | `UIA_PROCESS_EXITED` | degraded/paused | 1/2/5/10/30s 重启；期间 fail-closed |
| hook 失效 | `HOOK_HEALTH_FAILED` | degraded | 重装 hook；失败升级 service restart |
| DB 暂时错误 | `DB_BUSY` | degraded | 退避和有界队列 |
| DB 完整性错误 | `DB_CORRUPT` | faulted | 停止写入，保留证据，要求人工处理 |
| service 崩溃 | `SERVICE_EXITED` | restarting | Host 重启和恢复未完成事务 |
| 高频崩溃 | `SERVICE_CIRCUIT_OPEN` | faulted | 10 分钟 5 次后停止自动重启 |
| 隐私门异常 | `PASSWORD_GATE_UNKNOWN` | paused | 立即停止所有采集 |

### DD-033：自愈有预算且状态可见（FR-050、FR-042、NFR-004）

重试使用带 20% 抖动的 1/2/5/10/30 秒指数退避；成功稳定运行 10 分钟后清零预算。每次重试更新 status 和无内容日志。熔断后 `/typing status` 提供最后错误码和 `/typing resume`/“重试采集器”入口，但不会无限循环消耗 CPU。

### 12.2 hook 健康检查（FR-050、NFR-003、NFR-004）

hook 模块每 30 秒报告线程存活、队列深度和最后回调时间。没有键盘活动不能判断故障；当 OS 前台输入测试信号/内部 hook 状态明确异常时才重装。不得注入伪造按键做健康检查。（FR-010、NFR-008）

### 12.3 UIA 隔离和超时（FR-012、FR-050）

单调用 250ms；控件 3 次超时后冷却 30s；helper 15s 无心跳则终止并重启。UIA 故障不影响已经确认非密码控件的 keys-only 统计；全局 password gate 不可用则暂停全部采集。（FR-002、FR-012）

### 12.4 数据库恢复（FR-020、FR-050、NFR-004）

非正常退出后启动执行 `wal_checkpoint(PASSIVE)` 和 `quick_check`。当日分片损坏时隔离为只读故障，不创建同名空库覆盖；系统可为新日期继续运行，但损坏日期查询返回 `partial`。catalog 损坏属于 L4，停止采集等待恢复工具，避免丢失范围和安全配置。

### 12.5 日志规范（FR-051、NFR-001、NFR-006）

### DD-034：日志是结构化无内容事件（FR-051、NFR-001）

```json
{
  "ts":"2026-08-25T09:30:00.123+08:00",
  "level":"warn",
  "component":"uia-client",
  "event":"UIA_TEXT_UNAVAILABLE",
  "correlationId":"01J...",
  "appKey":"sha256:...",
  "count":1,
  "durationMs":251,
  "errorClass":"TimeoutError"
}
```

禁止字段：`text`、`keySequence`、`windowTitle`、`prompt`、`modelInput`、`modelOutput`、完整 `exePath`、口令/密钥。错误堆栈在写入前清除参数值和用户路径。采用 DSH 滚动日志体系；service stderr 由 Host 解析后写入，默认 info，debug 仍不得记录内容。（FR-051、NFR-001）

## 13. 测试与验收策略

### 13.1 单元测试（FR-001、FR-002、FR-011、FR-013、FR-030～FR-034、NFR-006）

| 测试组 | 重点 |
| --- | --- |
| `scope-policy` | 白/黑名单、路径优先、deny 优先、配置版本竞态、暂停 |
| `password-gate` | true/false/null、焦点切换、helper 失联、暂存覆盖 |
| `text-diff` | 插入、替换、删除、光标移动、截断、IME、多字 commit、粘贴排除 |
| `redactor` | 四类敏感数据、校验位、跨片段、Unicode、误报、二次脱敏 |
| `stats-engine` | 中英计数、活跃段、速度、小时时区、keys-only |
| `tokenizer/topics` | 中文/中英混合、停用词、小样本、最多 5 主题、确定性 |
| `exporter` | 三格式、转义、原子写、路径验证、无明文泄漏 |
| `config` | JSON Schema 边界、默认值、未知字段、版本冲突 |
| `tool-schema` | 递归遍历全部参数/输出对象节点；`additionalProperties` 缺失必须失败，固定 DTO 未关闭必须失败，开放配置对象显式 `true` 才通过 |
| `encryption` | Argon2 参数、nonce 唯一、AAD、认证失败、轮换、clear 密钥销毁 |

### 13.2 集成测试（FR-010～FR-014、FR-020、FR-040、FR-050、NFR-004）

### DD-035：采集核心可用 fake adapter 确定性重放（NFR-006、NFR-007）

测试使用 `FakeKeyboardSource`、`FakeForegroundSource`、`FakeTextCommitSource` 和临时数据库，按虚拟时钟重放中文、英文、应用切换、密码焦点、UIA 超时、服务崩溃和配置热更新。验证 IPC DTO、数据库行、派生统计、状态和日志事件，不依赖真实键盘。

集成场景至少包括：

- Host/service/helper 握手版本不匹配与令牌错误。（FR-050、NFR-002）
- 在目标 DSH Desktop 版本加载全部工具并冷启动重载；任一对象 Schema 缺少显式 `additionalProperties` 时测试必须在安装前失败。（FR-040、FR-050、NFR-004、NFR-006）
- 配置从允许切换到拒绝时，旧版本待提交文本被清空。（FR-001、NFR-001）
- 事务提交后模拟断线并重放，UUID 不重复。（FR-020、FR-050）
- UIA helper 退出后 keys-only/全暂停分支符合 password gate 状态。（FR-002、FR-012、FR-050）
- 100 次快速 pause/resume 无竞态落盘。（FR-014）
- 迁移中断后原库可重试且无半迁移状态。（FR-020、NFR-004）

### 13.3 Windows 端到端测试（FR-002、FR-010～FR-012、NFR-005）

提供受控测试程序，包含普通 TextBox、PasswordBox、RichEdit、UIA 不可用自绘框、IME 组合状态和程序化文本更新按钮。另在 Edge/Chrome、VS2022、VS Code、Word、记事本、微信/QQ 当前受支持版本执行烟测。提升权限应用记录为兼容性限制并验证安全降级。

### 13.4 需求验收矩阵（全部 FR）

| 测试 ID | 需求 | 验收方法 |
| --- | --- | --- |
| AT-001 | FR-001 | 白/黑名单勾选后立即输入；检查允许/拒绝边界和重启持久化 |
| AT-002 | FR-002 | 浏览器、测试 PasswordBox 输入已知字符串；全库、WAL、日志、导出扫描零命中 |
| AT-003 | FR-003 | 启动主要应用；设置页显示进程、路径、友好名并可勾选 |
| AT-010 | FR-010 | 多应用按键；核对 keydown/up、修饰键、时间、appKey 和未授权零记录 |
| AT-011 | FR-011 | Edge/记事本/微信输入中英文与 IME；只出现最终上屏文本 |
| AT-012 | FR-012 | VS、浏览器、自绘控件；验证 text/keys-only 与无崩溃 |
| AT-013 | FR-013 | 输入手机号、身份证、银行卡、邮箱及跨片段样本；库和导出无明文 |
| AT-014 | FR-014 | pause/resume、总开关、可选快捷键、按日/全部 clear 和确认 token |
| AT-020 | FR-020 | 断网运行全部本地功能；检查每日分片和进程网络连接为零 |
| AT-021 | FR-021 | 构造 8 天前数据并设 7 天；触发计划/补偿清理后消失 |
| AT-022 | FR-022 | 启用加密、重启锁定、解锁、直接扫描数据库无文本、错误口令失败 |
| AT-030 | FR-030 | 固定数据集核对字数、速度、按键、应用和小时分布 |
| AT-031 | FR-031 | 7 日数据集生成趋势、总计、Top 应用和主题小结 |
| AT-032 | FR-032 | 中文/中英数据生成关键词、1～5 主题和摘要；远程路由必须确认 |
| AT-033 | FR-033 | 三格式导出可打开、字段完整、路径安全、全内容再脱敏 |
| AT-034 | FR-034 | 受控切换两个应用并构造输入、180 秒 AFK、锁屏、休眠和 20 秒心跳缺口；核对三类时长、unknown 段、误差 ≤5 秒，并扫描 DB/API/日志无鼠标坐标、点击目标、标题和新增原始鼠标事件 |
| AT-040 | FR-040 | 对每个子命令执行正常、边界和错误参数；快照比较稳定格式；全部工具 Schema 静态校验并在目标 DSH 完成注册与冷启动重载 |
| AT-041 | FR-041 | 修改每项设置，验证 ACK 后即时生效和重启持久化 |
| AT-042 | FR-042 | UI 与 status 的状态、今日字数、库大小、最近采集完全一致 |
| AT-050 | FR-050 | 杀 helper/service、制造 UIA 超时和 hook 错误；验证退避、自愈、熔断 |
| AT-051 | FR-051 | 触发各级故障；日志可定位且敏感内容/路径扫描零命中 |

### 13.5 非功能验证（全部 NFR）

| 测试 ID | 需求 | 通过标准 |
| --- | --- | --- |
| NFT-001 | NFR-001 | 密码样本在包括 UIA IPC 在内的全链路零出现；其他敏感样本在 DB、WAL、日志、导出、临时文件中零明文；默认无网络 |
| NFT-002 | NFR-002 | 加密认证、clear 无 undo、安装确认和包 checksum 通过 |
| NFT-003 | NFR-003 | 1 小时典型输入常驻 CPU 均值 <1%，service+helper 增量内存 <150MB，输入无可感卡顿 |
| NFT-004 | NFR-004 | 24 小时 soak 无持续增长；100,000 事件单日查询 P95 <1s；崩溃自动恢复 |
| NFT-005 | NFR-005 | Windows 10 20H2+/11 x64 及目标应用矩阵通过或有明确 keys-only 标记 |
| NFT-006 | NFR-006 | 核心模块不依赖 Win32/DSH 具体实现；单元覆盖率行/分支 ≥80%/75% |
| NFT-007 | NFR-007 | fake 平台采集器和第二 SummaryProvider 可无修改核心代码接入 |
| NFT-008 | NFR-008 | 安装、托盘/设置状态、暂停提示、README 隐私声明与非隐藏运行人工审查通过 |

### 13.6 性能数据集和监控（NFR-003、NFR-004）

基准机规格、Windows/DSH/插件版本必须随结果记录。100,000 事件数据集包含 20,000 条文本、10 个应用、24 小时分布和 5% 脱敏命中。采集基准记录 hook 回调 P99、队列深度、批事务耗时、UIA 调用 P95/P99、内存斜率和查询 P95。1 小时验收之外，发布前运行 24 小时 soak。

## 14. 技术选型结论与备选

### DD-036：UIA 采用 C#/.NET 8 self-contained + FlaUI UIA3（FR-002、FR-011、FR-012、NFR-003、NFR-005）

采用方案能稳定处理 COM apartment、UIA 事件和 `IsPassword`，并将卡死/崩溃隔离。PowerShell 仅用于人工诊断；Node FFI 因复杂度与进程安全不采用。helper 为 Windows x64 单文件，不要求用户另装 .NET。

### DD-037：键盘钩子采用 `uiohook-napi`，保留 C# `WH_KEYBOARD_LL` 备选（FR-010、FR-050、NFR-005）

优先使用经目标 Node/DSH 验证的预编译 N-API 产物并运行于 service。若 ABI/Defender 验证不通过，M1 前切换为 helper 内实现 Win32 hook，IPC 数据结构不变。禁止用户机器运行时编译原生模块。

### DD-038：SQLite 采用 `better-sqlite3`（FR-020、FR-021、NFR-003、NFR-004）

单写者 service 与同步事务模型匹配，批处理性能和迁移简单。备选 `sqlite3` 只在目标 ABI 无预编译包时采用。存储拓扑为 catalog + 每日分片，不使用单库动态日表。

### DD-039：分词采用 `@node-rs/jieba`，纯 JS `segmentit` 兜底（FR-032、NFR-003、NFR-005、NFR-007）

两者实现同一 `Tokenizer`。发布固定词典与停用词版本，禁止运行时下载。关键词用 TF-IDF，主题用本地向量聚类，默认摘要用 TextRank 式抽取算法；模型摘要只是可选 provider。

### DD-040：加密采用 Node crypto AES-256-GCM + Argon2id（FR-022、NFR-002、NFR-006）

不采用 SQLCipher，避免额外原生 SQLite 分支和整库不可索引。Argon2id 优先使用审核过的 Windows x64 预编译实现；若不可用，不降级到弱 KDF，而是把加密功能标为不可用并在 status/UI 明示。

### 14.1 选型验证门（FR-010、FR-011、FR-020、FR-022、NFR-005）

在进入 M1 前必须固定目标 DSH Desktop/Node 版本，并完成 `uiohook-napi`、`better-sqlite3`、`@node-rs/jieba`、Argon2 实现和 .NET helper 的 Windows x64 加载烟测；未通过的选型按上述备选切换并更新 AD/DD 决策记录。

## 15. 实施顺序、交付与退出标准

### DD-041：按隐私门优先的里程碑实施（FR-001、FR-002、FR-010、FR-011、FR-013、FR-020、NFR-001）

| 里程碑 | 实现范围 | 退出标准 |
| --- | --- | --- |
| M0 | 插件骨架、IPC、settings、status、日志框架 | 安装/卸载、状态和进程监督可用；全部对象 Schema 显式声明 `additionalProperties`；目标 DSH 冷启动重载通过；无采集 |
| M1 | UIA password gate、hook、前台应用、范围、暂停 | FR-001/002/010/014 自动化通过后才允许写事件 |
| M2 | IME/diff、脱敏、每日 SQLite、清理、加密骨架 | FR-011/012/013/020 和 NFT-001 通过 |
| M3 | 日/周统计和三格式导出 | FR-030/031/033 与 100k 查询门通过 |
| M4 | 关键词、主题、本地/可选模型摘要、完整 UI、自愈 | FR-032/041/042/050/051 和 24h soak 通过 |
| M5 | 软件前台活跃时长、AFK/锁屏、应用时长时间线与态势增强 | FR-034/042、AT-034 和 24h 时长守恒检查通过 |

发布物包括 npm 包、README、隐私声明、安装/卸载/清除说明、SBOM、原生文件校验清单、迁移脚本、默认词典、自动化测试报告和 Windows 应用兼容矩阵。（FR-040、FR-051、NFR-002、NFR-005、NFR-008）

## 16. 全部需求到详细设计决策追踪

| 需求 | 主要 DD 决策/章节 |
| --- | --- |
| FR-001 | DD-009～DD-011、DD-027～DD-029；§5.2、§8、§10 |
| FR-002 | DD-001、DD-007、DD-008、DD-012、DD-032；§6.1、§11.1 |
| FR-003 | DD-010、DD-011、DD-028；§5.2、§8.3、§10 |
| FR-010 | DD-009、DD-010、DD-021、DD-037；§5.2、§7.3 |
| FR-011 | DD-012～DD-014、DD-036；§5.3、§6.1 |
| FR-012 | DD-001、DD-012、DD-014；§5.3、§12 |
| FR-013 | DD-001、DD-015、DD-027；§5.3、§11.2 |
| FR-014 | DD-002、DD-008、DD-025、DD-029；§9.6、§9.7、§10 |
| FR-020 | DD-021、DD-023、DD-024、DD-038；§7、§11.3 |
| FR-021 | DD-021、DD-025、DD-027；§7.7、§8 |
| FR-022 | DD-026、DD-027、DD-040；§7.8、§11.4 |
| FR-030 | DD-016、DD-021、DD-030、DD-042；§5.4、§9.2、§10 |
| FR-031 | DD-016、DD-017、DD-030、DD-042；§6.2、§9.3、§10 |
| FR-032 | DD-003、DD-017、DD-018、DD-039、DD-042；§5.4、§9.4、§10、§11.3 |
| FR-033 | DD-004、DD-019、DD-030；§5.5、§9.5 |
| FR-034 | DD-042、DD-043；§7.2～§7.3、§10.6～§10.11、§13 |
| FR-040 | DD-005、DD-006、DD-030；§3、§9、§13 |
| FR-041 | DD-027～DD-031、DD-042、DD-043；§8、§10 |
| FR-042 | DD-005、DD-029、DD-031、DD-033、DD-042、DD-043；§9.8、§10 |
| FR-050 | DD-005～DD-009、DD-023、DD-030、DD-033、DD-042；§4、§9～§10、§12～§13 |
| FR-051 | DD-034；§12.5 |
| NFR-001 | DD-001、DD-003、DD-007、DD-015、DD-018、DD-022、DD-032、DD-042、DD-043；§10～§11 |
| NFR-002 | DD-019、DD-022、DD-025、DD-026、DD-040；§7.8、§11 |
| NFR-003 | DD-009、DD-012、DD-016、DD-037～DD-039、DD-042、DD-043；§10、§13.5～§13.6 |
| NFR-004 | DD-005、DD-008、DD-009、DD-016、DD-021、DD-023～DD-025、DD-030、DD-033、DD-038、DD-042、DD-043；§9～§10、§12～§13 |
| NFR-005 | DD-020、DD-036～DD-040、DD-043；§10.11、§13.3、§14 |
| NFR-006 | DD-005、DD-020、DD-024、DD-026、DD-030、DD-034～DD-040、DD-042、DD-043；§5、§9～§10、§13 |
| NFR-007 | DD-017、DD-020、DD-035、DD-039；§5.6、§14 |
| NFR-008 | DD-002、DD-003、DD-011、DD-028、DD-042、DD-043；§10、§11.5、§15 |
