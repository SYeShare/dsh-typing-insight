# typing-insight 架构设计文档

- 文档版本：v1.0
- 对应产品版本：`typing-insight 0.1.0`
- 需求基线：`D:\Doc\输入记录与分析插件-需求文档.md` v1.0（2026-08-25）
- 目标环境：DeepSeek Harness（DSH）Desktop，Windows 10 20H2+/Windows 11 x64
- 状态：待评审

## 1. 文档目的与需求追踪规则

本文定义 `typing-insight` 的系统边界、进程模型、核心组件、通信方式、部署方式、质量属性和关键技术选型。详细表结构、协议字段、算法、命令输出和测试用例见 `DESIGN.md`。

本文中的架构决策统一使用 `AD-nnn` 编号。每项决策都在标题或表格的“需求依据”列标注一个或多个 `FR-*`、`NFR-*`；其下的实现约束继承该需求映射。未带需求编号的文字仅为解释，不构成新增产品范围。

### 1.1 第 12 节十项内容覆盖

| 第 12 节条目 | ARCHITECTURE.md 位置 | DESIGN.md 位置 |
| --- | --- | --- |
| 1. 总体架构图、边界、IPC、生命周期 | §3、§4、§5、§8 | §3、§4 |
| 2. 模块分解 | §6 | §5 |
| 3. 中文输入与 report 时序 | §5 | §6 |
| 4. 数据模型、索引、迁移、清理 | §7 | §7 |
| 5. 配置模型与同步 | §4.3、§7 | §8 |
| 6. 命令与 UI 接口 | §6.1、§6.5 | §9、§10 |
| 7. 错误处理与日志 | §9 | §12 |
| 8. 测试策略 | §10 | §13 |
| 9. 安全评审点 | §11 | §11 |
| 10. 技术选型结论 | §12 | §14 |

## 2. 架构目标与约束

### AD-001：本地优先、显式可见、最小权限（FR-001、FR-002、FR-014、FR-020、FR-042、NFR-001、NFR-002、NFR-008）

系统仅在当前登录用户会话中运行，不申请管理员权限，不注册系统服务，不隐藏窗口或状态。原始文本只在内存中的采集管线短暂停留；经过密码框判定、范围过滤和脱敏后才允许进入数据库。插件自身不创建互联网连接。

### AD-002：采集故障不得拖垮 DSH（FR-012、FR-050、NFR-004、NFR-006）

包含原生键盘钩子的采集与存储服务运行在独立子进程中，C# UIA 运行在第二个独立子进程中。DSH Host 插件只负责注册命令、桥接 UI、监督子进程和显示状态。原生模块崩溃、UIA 卡死或数据库故障不能直接使 DSH 主进程崩溃。

### AD-003：单写者和端口适配器（FR-020、FR-050、NFR-004、NFR-006、NFR-007）

SQLite 由采集服务独占写入；DSH Host、Web UI 和 UIA 辅助进程均不得直接打开数据库。平台采集、分析器、存储、模型摘要均通过稳定接口连接，便于未来替换 Windows 采集器或分析算法。

### AD-004：默认合规模式（FR-013、FR-032、NFR-001、NFR-008）

首版默认启用脱敏、禁用任何可能调用云端模型的摘要能力。关键词、主题聚类和抽取式摘要始终可在本地完成。只有用户显式开启模型摘要，并在无法证明模型路由为本地时对当次调用确认后，DSH Host 才可把已脱敏、已裁剪的材料交给 DSH 模型接口。

## 3. 系统上下文与总体架构

### 3.1 系统上下文（FR-001、FR-011、FR-030～FR-034、FR-040、FR-041、NFR-001）

```mermaid
flowchart LR
    U[本机用户] -->|键盘输入| APP[前台应用]
    U -->|命令与配置| DSH[DSH Desktop]
    APP -->|低级键盘事件 / UIA 文本变化| TI[typing-insight]
    DSH <-->|命令结果 / 设置状态| TI
    TI -->|本地文件| EXP[Markdown / JSON / CSV]
    TI -.仅显式授权的摘要请求.-> MODEL[DSH 模型路由]
    TI -->|本地持久化| DATA[DSH 数据目录]
```

### 3.2 进程与通信边界（FR-010、FR-011、FR-020、FR-040、FR-041、FR-050、NFR-003、NFR-004、NFR-006）

```mermaid
flowchart TB
    subgraph P1[进程 1：DSH Desktop Host / Electron 主进程]
      HP[typing-insight Host 插件\n命令注册 / Web RPC / Supervisor]
      DM[DSH 模型接口]
      LOG[DSH 日志适配器]
    end

    subgraph P2[进程 2：typing-insight-service\nNode 25 x64]
      KH[keyboard-hook]
      FT[foreground-tracker]
      UC[uia-client]
      RD[redactor]
      ST[storage / DAO]
      AN[stats / topics / extractive summarizer]
      SCH[retention / health scheduler]
    end

    subgraph P3[进程 3：typing-insight-uia.exe\n.NET 8 x64 self-contained]
      UIA[FlaUI / UIA3\n焦点、IsPassword、TextPattern]
    end

    subgraph P4[DSH Web Renderer 沙箱进程]
      UI[typing-insight Client 插件\n设置页 / 状态组件]
    end

    subgraph FS[本地数据边界]
      CAT[(catalog.sqlite)]
      DAY[(每日 SQLite 分片)]
      CFG[settings.yaml 中插件命名空间]
      OUT[typing-reports/]
    end

    HP <-->|JSON-RPC 2.0 / JSONL stdio| KH
    UC <-->|版本化 JSONL stdio| P3
    UI <-->|DSH 既有 Client↔Host RPC| HP
    ST --> CAT
    ST --> DAY
    HP --> CFG
    AN -.显式授权.-> DM
    HP --> LOG
    AN --> OUT
```

### AD-005：三进程运行模型（FR-010、FR-011、FR-012、FR-050、NFR-003、NFR-004）

| 进程 | 所有者 | 权限与职责 | 禁止事项 |
| --- | --- | --- | --- |
| DSH Host | DSH Desktop | 插件生命周期、命令、设置 RPC、状态聚合、模型适配、子进程监督 | 不加载 `uiohook-napi`；不接触未脱敏文本；不直接打开 SQLite |
| `typing-insight-service` | Host 的受控子进程 | 全局键盘钩子、范围判断、关联/去重、脱敏、存储、统计与本地分析 | 不监听 TCP；不访问网络；不弹 UI |
| `typing-insight-uia.exe` | service 的受控子进程 | UIA 焦点控件读取、`IsPassword` 判定、稳定文本快照 | 不落盘；不访问网络；不保存历史文本；不直接写日志明文 |
| DSH Renderer | DSH | 设置和状态展示 | 无 Node 集成；不接触数据库文件；不接收原始文本流 |

## 4. 进程间通信与生命周期

### AD-006：Host 与 service 使用 JSON-RPC/JSONL stdio（FR-014、FR-030～FR-034、FR-040～FR-042、FR-050、NFR-002、NFR-004）

- Host 使用无 shell 的参数数组启动 service，继承最小环境变量，并传入一次性 256-bit 会话令牌。
- stdin/stdout 每行一个 UTF-8 JSON-RPC 2.0 消息；换行由 JSON 转义，不允许任意控制台输出污染 stdout。诊断只写 stderr，并由 Host 脱敏后接入 DSH 日志。
- 首条消息必须为 `hello`，同时校验协议版本、插件版本、父进程 PID、会话令牌和能力列表。
- 单消息上限 1 MiB；批量导出使用文件句柄/路径响应，不在 IPC 中传输完整文件。
- 请求有 `id`、`method`、`params`、`deadlineMs`；响应使用标准 `result` 或稳定错误码。状态变化使用 notification。
- 心跳周期 5 秒，连续 3 次未响应视为失联。

### AD-007：service 与 UIA helper 使用专用 JSONL stdio（FR-002、FR-011、FR-012、FR-050、NFR-001、NFR-003）

- service 启动固定随包分发的 `typing-insight-uia.exe`，禁用 shell 查找，校验文件 SHA-256。
- 命令包括 `hello`、`watch.start`、`watch.stop`、`snapshot.request`、`shutdown`；事件包括 `focus.changed`、`text.snapshot`、`password.changed`、`health`、`fault`。
- 快照包含控件运行时 ID、进程 ID、窗口句柄、`isPassword`、文本片段、选区/光标信息、单调序号和时间戳；不得包含窗口标题明文。
- 辅助进程仅保留当前控件基线与最多 64 KiB 的光标邻域，不保留跨焦点历史。stderr 严禁输出快照内容。

### AD-008：有序启动、暂停和退出（FR-014、FR-020、FR-050、NFR-004）

```mermaid
stateDiagram-v2
    [*] --> Starting
    Starting --> Locked: 加密开启且未解锁
    Starting --> Paused: 配置为暂停
    Starting --> Running: 配置、DB、hook、UIA 就绪
    Locked --> Running: 用户解锁
    Running --> Paused: pause / 总开关关闭
    Paused --> Running: resume
    Running --> Degraded: UIA 或 hook 局部故障
    Degraded --> Running: 自愈成功
    Degraded --> Faulted: 超过重试预算
    Running --> Stopping: DSH 退出/重启/卸载
    Paused --> Stopping
    Locked --> Stopping
    Faulted --> Stopping
    Stopping --> [*]
```

启动顺序固定为：读取并验证配置 → 打开/迁移 catalog 与当日分片 → 启动 UIA helper 并握手 → 安装键盘钩子 → 发布 `ready`。任一步失败时不进入采集态。退出顺序固定为：停止接收新事件 → 卸载 hook → 停止 UIA → 排空内存队列 → 提交事务并 checkpoint → 关闭 DB → 回复 `shutdown.complete`；5 秒未完成由 Host 强制终止并记录告警。

### AD-009：配置采用版本化快照同步（FR-001、FR-013、FR-014、FR-021、FR-022、FR-034、FR-041、FR-042、NFR-006）

DSH settings 是用户配置的事实源，service 维护只读内存快照。Host 在启动时发送完整 `config.apply(version, snapshot)`；设置提交成功后递增版本并再次发送完整快照。service 原子校验后替换，不接受旧版本，避免部分字段更新导致短暂的隐私策略失效。应用发现结果由 service 上报，Host 合并显示但不自动改变用户选择。

## 5. 关键运行时数据流

### 5.1 中文输入主链路（FR-001、FR-002、FR-010～FR-013、FR-020、NFR-001、NFR-003）

```mermaid
sequenceDiagram
    participant User as 用户/输入法
    participant Hook as keyboard-hook
    participant Scope as foreground + scope
    participant UIA as C# UIA helper
    participant Diff as uia-client/diff
    participant Redact as redactor
    participant DB as 每日 SQLite

    User->>Hook: keydown/keyup（拼音过程）
    Hook->>Scope: hwnd、pid、key、modifier、ts
    Scope->>Scope: 主开关 + 黑白名单 + password gate
    Scope->>DB: 合格的按键事件（批量）
    UIA-->>Diff: 稳定文本快照 seq=N
    Diff->>Diff: 控件基线 + 前后缀 diff + 输入关联
    alt 密码框或范围不允许
      Diff->>Diff: 丢弃文本并清空基线
    else 组合态尚未稳定
      Diff->>Diff: 仅更新候选态，不产出记录
    else commit 后新增文本
      Diff->>Redact: 内存文本片段 + 跨片段尾缓冲
      Redact->>Redact: 手机/证件/银行卡/邮箱脱敏
      Redact->>DB: 仅脱敏后的 text_record
      DB-->>Diff: transaction committed
    end
```

### 5.2 `/typing report` 主链路（FR-031、FR-032、FR-040、NFR-001、NFR-004）

```mermaid
sequenceDiagram
    participant U as 用户
    participant C as DSH command adapter
    participant S as typing-insight-service
    participant DB as catalog + 7 个日分片
    participant A as stats/topics
    participant M as DSH model adapter

    U->>C: /typing report [weekOffset]
    C->>C: 参数和日期范围校验
    C->>S: report.generate(range, options)
    S->>DB: 读取每日统计和已有主题
    DB-->>S: 聚合数据
    S->>A: 缺失项本地增量分析
    A-->>S: 趋势、Top 应用、主题小结
    opt 用户开启模型摘要且本次授权
      C->>M: 已脱敏、限长的主题材料
      M-->>C: 模型摘要
    end
    S-->>C: 版本化 Report DTO
    C-->>U: DSH 结构化表格/文本
```

## 6. 逻辑模块分解

### 6.1 DSH Host 插件（FR-040、FR-041、FR-042、FR-050、FR-051、NFR-006）

| 模块 | 职责 | 公开边界 |
| --- | --- | --- |
| `plugin-entry` | 注册 Cordis 生命周期、依赖注入和插件版本 | DSH Host 插件入口 |
| `service-supervisor` | 启停、心跳、退避、熔断和退出排空 | `CollectorProcessPort` |
| `command-adapter` | `/typing` 子命令解析、确认、DTO 渲染 | DSH commands |
| `settings-adapter` | 配置 schema、持久化、版本快照 | DSH settings |
| `client-rpc-adapter` | 设置页查询/修改/状态订阅 | DSH 既有 Client↔Host RPC |
| `model-summary-adapter` | 仅在授权后调用 DSH 模型 | `SummaryProvider` |
| `log-adapter` | 结构化且脱敏的 DSH 日志 | DSH logger |

### 6.2 采集域（FR-001～FR-003、FR-010～FR-014、FR-034、FR-050、NFR-003、NFR-007）

| 模块 | 职责 |
| --- | --- |
| `keyboard-hook` | 捕获键码、按下/释放、修饰键、重复标记和高精度时间 |
| `foreground-tracker` | HWND→PID→进程信息缓存，检测焦点与控件变化 |
| `scope-policy` | 主开关、暂停、黑白名单、路径/进程规则、密码强制门禁 |
| `uia-client` | 管理 helper、稳定快照、文本 diff、IME commit 判断、粘贴排除 |
| `event-correlator` | 将键盘事件和 UIA commit 按控件/时间窗口关联，防重复 |
| `redactor` | 跨片段敏感信息检测、掩码和命中计数 |
| `capture-buffer` | 有界队列、批量提交、背压与丢弃计数 |
| `activity-clock` | 合并前台事件、AFK 心跳、锁屏/休眠和缺口，生成三类软件时长段 |

### 6.3 存储域（FR-020～FR-022、NFR-002、NFR-004、NFR-006）

| 模块 | 职责 |
| --- | --- |
| `database-manager` | catalog/每日分片创建、连接、WAL、事务、迁移 |
| `event-dao` / `text-dao` | 批量写入和按日流式读取 |
| `registry-dao` / `config-state-dao` | 应用发现、内部状态和清理游标 |
| `stats-dao` / `topics-dao` | 派生结果、版本和失效标记 |
| `retention-job` | 到期分片清理、WAL checkpoint、审计计数 |
| `encryption-service` | AES-GCM、Argon2id、密钥解锁与轮换 |

### 6.4 分析与聚合域（FR-030～FR-034、NFR-003、NFR-006、NFR-007）

| 模块 | 职责 |
| --- | --- |
| `stats-engine` | 字数、按键数、活跃分钟、速度、应用/小时聚合 |
| `tokenizer` | 中文分词、英文归一化、停用词过滤 |
| `keyword-extractor` | TF-IDF/词频与关键词权重 |
| `topic-clusterer` | 文档向量、聚类、代表句和最多 5 个主题 |
| `extractive-summarizer` | 默认本地摘要 |
| `summary-port` | 可替换的 DSH 模型摘要端口 |
| `exporter` | Markdown/JSON/CSV 模板、路径安全和原子写入 |

### 6.5 Client UI（FR-001、FR-003、FR-014、FR-041、FR-042、NFR-008）

设置页由应用范围、隐私与安全、存储、分析、运行状态五个面板组成。UI 只使用 DTO 和 RPC；即时生效由“提交设置 → Host 持久化 → service 接受新版本 → UI 收到 applied 状态”闭环保证。暂停状态在页面顶栏持续显示，并复用 Desktop 可见状态入口；首版不默认绑定全局快捷键。

### AD-027：仪表盘使用聚合读模型和分频增量刷新（FR-030～FR-034、FR-041、FR-042、FR-050、NFR-001、NFR-003、NFR-004、NFR-006、NFR-008）

实时态势、今日、趋势、洞察和诊断共用版本化 Dashboard DTO，不允许 Renderer 查询 SQLite 或接收原始键盘/文本事件。service 维护最近 60 分钟的 5 秒聚合环形缓冲和合并状态段，Host 只做鉴权、参数限界和 DTO 转发；跨日趋势由统计读模型提供。实时、状态、日统计和分析采用不同刷新频率，避免为了实时状态重复执行 SQLite 全日扫描或分词分析。

当前已验证的 `settings.section` 是首版承载面；独立仪表盘路由作为 DSH Client API 核实后的可选部署形态，不改变 DTO 与组件边界。图表通过 `ChartAdapter` 隔离，首增量使用本地 CSS/SVG/Canvas；如引入 ECharts，必须本地按需打包、无 CDN、无运行时下载，并通过客户端包体、内存和暗色/窄屏验收。

```text
keyboard/UIA ──> capture pipeline ──> 5s LiveRingBuffer ─┐
                         │                               ├─> DashboardReadModel ─> Host API ─> DashboardShell
                         └─> day SQLite ─> range stats ──┘
                                  diagnostics/gaps ──────┘
```

### AD-028：软件时长采用前台事件 + AFK 心跳 + 会话门的活动时钟（FR-003、FR-010、FR-030、FR-031、FR-034、FR-041、FR-042、NFR-001、NFR-003～NFR-006、NFR-008）

前台时长和输入统计是两条独立数据流：输入事件继续服务 FR-010/030；软件时长由 Windows 前台窗口事件确定归属，以当前会话最后输入时间判定 AFK，以锁屏/解锁通知作为硬边界，再由 5 秒心跳形成可合并区间。不得从按键数或鼠标事件数反推时间，也不得为时长功能新增鼠标低级钩子。

Windows 实现优先扩展现有 .NET helper，通过 `SetWinEventHook(EVENT_SYSTEM_FOREGROUND)`、`GetLastInputInfo` 和 WTS session notification 发出最小化 `activity.heartbeat`；PowerShell 前台轮询仅作降级备选。service 内的 `ActivityClock` 使用单调时间累计、UTC 时间落段，将跨心跳缺口标为 `unknown`，并把 `app_usage_segments` 与按日聚合交给 SQLite 单写者。Renderer 只读取三类时长及状态段，不接收窗口标题、鼠标坐标、点击目标或原始输入信号。

```text
WinEvent foreground ─┐
GetLastInputInfo ─────┼─> .NET activity observer ─JSONL─> ActivityClock ─> app_usage_segments
WTS lock/unlock ──────┘                                  │
                                                        └─> daily/hourly usage aggregates ─> DashboardReadModel
```

对外必须区分 `foregroundSeconds`、`foregroundActiveSeconds` 和 `strongInteractionSeconds`；默认展示第二项，并明确其仍是“前台且非 AFK”的估算，不等同于实际工作产出。应用策略 `standard|foreground|excluded` 属于 DSH settings 的版本化配置，由 AD-009 同步。（FR-034、FR-041、NFR-008）

## 7. 数据与配置架构

### AD-010：catalog + 每日 SQLite 分片（FR-020、FR-021、FR-030、FR-031、NFR-004）

数据根目录为 DSH home 下的 `data/typing-insight/`。`catalog.sqlite` 保存应用注册表、派生统计、主题、导出作业、内部状态与迁移记录；`days/YYYY/YYYY-MM-DD.sqlite` 保存当天键盘事件与文本记录。该方案满足按天分区、按日删除、7 日周报查询和故障隔离，避免动态创建数百张同构表。

```text
<DSH_HOME>/data/typing-insight/
├─ catalog.sqlite
├─ catalog.sqlite-wal / catalog.sqlite-shm
├─ days/2026/2026-08-25.sqlite
└─ tmp/                          # 仅同卷原子导出临时文件，不放原始文本
```

### AD-011：SQLite 单写者、WAL 和批处理（FR-010、FR-020、NFR-003、NFR-004）

每日分片启用 WAL、`foreign_keys=ON`、`busy_timeout=1000`。事件以最多 100 条或 250 ms 为一个事务；队列上限 10,000 条。达到背压阈值后先降级为聚合按键计数，再丢弃可重建的诊断事件，绝不把未脱敏文本写临时文件。

### AD-012：配置事实源与内部状态分离（FR-001、FR-013、FR-014、FR-021、FR-022、FR-041）

用户可编辑配置存于 DSH `settings.yaml` 的 `typing-insight` 命名空间；应用自动发现、最近健康状态、清理游标等内部状态存于 catalog。应用规则同时带稳定 `appKey=SHA-256(normalized exe path)`，进程名只作显示与回退匹配。

## 8. 部署与发布架构

### AD-013：npm 插件包 + 平台资源包（FR-040、FR-041、NFR-005、NFR-008）

```text
typing-insight/
├─ package.json                  # dsh.bundle + dsh.client，版本 0.1.0
├─ cordis.patch.yml
├─ lib/host/                     # DSH Host 入口
├─ lib/service/                  # Node 子进程入口
├─ lib/client/                   # Web UI 入口
├─ native/win32-x64/
│  ├─ typing-insight-uia.exe     # .NET 8 self-contained
│  └─ checksums.json
├─ migrations/catalog/
├─ migrations/day/
├─ templates/report.md
├─ README.md
└─ LICENSE
```

安装时允许 npm 获取包和经过审核的预编译依赖；运行时不下载二进制、模型、分词词典或更新。包声明 DSH 兼容范围和 Windows x64 平台，安装/卸载文档必须说明采集范围、数据位置、暂停、清除和卸载不自动删除数据的策略。

### AD-014：宿主与原生兼容性启动门（FR-010、FR-011、FR-040、FR-050、NFR-004、NFR-005、NFR-006）

启动门分为两个阶段。构建/安装前先静态校验全部 `defineTool` 参数与输出 Schema：每个 `type: 'object'` 节点必须显式声明布尔值 `additionalProperties`，固定 DTO 默认关闭扩展，开放配置映射才允许设为 `true`；校验失败不得安装或启用插件。首次激活时再执行只读运行环境自检：操作系统/架构、DSH/Node 版本、`uiohook-napi` N-API 加载、UIA helper 校验与启动、数据库写权限。任何运行环境 P0 自检失败均保持 `faulted/paused`，通过 `/typing status` 给出可操作原因，不进行部分文本采集。（FR-040、FR-050、NFR-006）

由于工具 Schema 在 Host 插件注册阶段解析，兼容性验证必须在发布前于目标 DSH Desktop profile 完成冷启动，而不能只运行 service 冒烟测试。加载、工具枚举或冷启动重载任一步失败，均不得把插件写入默认启用的发布 profile。开发 profile 应保留可逆恢复路径：从 `dsh.profile.bundles` 临时禁用 `typing-insight`，修复后再启用；不得要求删除整个 DSH profile 或用户数据。（FR-040、FR-050、NFR-004）

## 9. 可靠性、错误处理与可观测性

### AD-015：分层自愈与熔断（FR-012、FR-050、FR-051、NFR-004）

| 故障级别 | 示例 | 行为 |
| --- | --- | --- |
| L1 单事件 | UIA 单次超时、单条 diff 无法解释 | 跳过该文本，按键保留为 `keys-only`，限频日志 |
| L2 单组件 | UIA helper 退出、hook 暂时失效 | 组件退避重启；UIA 故障不停止 hook |
| L3 service | 原生模块崩溃、数据库不可写 | Host 按 1/2/5/10/30 秒重启，保持告警 |
| L4 持续故障 | 10 分钟内 5 次 service 失败 | 熔断为 `faulted`，停止采集，等待用户重试 |
| L5 数据安全 | 密码状态不确定、脱敏器异常、加密未解锁 | fail closed：文本不进入队列；必要时全部暂停 |

### AD-016：无明文的结构化日志（FR-051、NFR-001、NFR-006）

日志字段包括时间、级别、组件、事件码、插件/协议版本、错误类别、计数、耗时和关联 ID；不得包含控件文本、按键串、窗口标题、完整命令输入、导出内容或模型提示。应用路径默认只记 `appKey` 和进程名。重复故障按事件码限频。脱敏只记录规则类型与命中次数。

## 10. 验证架构

### AD-017：可替换端口 + 分层测试（FR-002、FR-010～FR-013、FR-020、FR-030～FR-034、FR-050、NFR-003～NFR-007）

- 单元测试使用内存事件和临时 SQLite，覆盖策略、diff、脱敏、统计、分词、聚类、配置校验和导出模板。
- 集成测试以 fake keyboard/UIA adapter 重放确定性事件，验证 IPC、背压、迁移、崩溃恢复和配置热更新；Host 测试递归校验全部工具对象 Schema，并在目标 DSH profile 执行注册和冷启动重载。
- Windows 端到端测试使用专用测试窗体（普通文本框、密码框、IME 输入框）和真实 helper/hook。
- 性能测试覆盖 100,000 事件/日、7 日周报、1 小时 soak 和故障注入。
- 网络验证在 Windows Firewall/WFP 抓包和代理拒绝环境中进行；只有显式模型摘要用例允许观察到 DSH 自身的模型路由流量。

## 11. 安全架构与威胁边界

### AD-018：四道隐私门（FR-001、FR-002、FR-013、FR-020、NFR-001、NFR-002）

文本落盘前按固定顺序执行：`运行总开关/暂停` → `应用范围` → `UIA IsPassword（不可关闭）` → `跨片段脱敏`。任何门的状态未知都按拒绝文本处理。键盘事件是否保留遵从最严格策略：密码框默认连按键计数也不记录。

### AD-019：应用层 AES-256-GCM 可选加密（FR-022、NFR-002）

选择应用层 AES-256-GCM，不选择 SQLCipher。每条敏感列使用唯一 96-bit nonce 和包含表、主键、日期、schema 版本的 AAD；随机数据密钥由用户口令经 Argon2id 派生的 KEK 包裹。插件不保存口令；重启后未解锁时保持文本采集暂停。统计计数等非敏感派生值可明文保存。详细参数与轮换见 `DESIGN.md`。

### AD-020：零出口由能力约束和验证共同保证（FR-020、FR-032、NFR-001）

service 与 UIA helper 不引入 HTTP 客户端，不监听端口，不接受代理配置；依赖与词典随包发布。可选模型摘要只能经 DSH Host 的 `SummaryProvider` 端口执行，默认关闭并留下本地审计元数据（不含内容）。因此抓包时，插件进程应无外发连接；若用户授权远程 DSH 模型，流量归属于明确的模型调用并在 UI 中先告知。

### 11.1 明确的威胁模型边界（NFR-001、NFR-002、NFR-008）

- 覆盖：插件自身数据库、日志、导出和临时文件；普通本机攻击者直接读取这些文件；误操作和第三方应用切换。
- 不承诺：已取得当前用户/管理员权限的恶意软件、内核键盘记录器、内存取证、Windows pagefile/休眠文件、目标应用自身的历史记录。
- “清除不可恢复”指插件层面不可撤销并尽最大努力清理 WAL；SSD 的物理块不可验证擦除。需要取证级不可恢复时必须启用加密并通过销毁数据密钥实现密码学删除。

## 12. 技术选型结论

### AD-021：UIA 选用 .NET 8 + FlaUI UIA3 辅助进程（FR-002、FR-011、FR-012、NFR-003、NFR-005、NFR-006）

| 方案 | 结论 | 理由/代价 |
| --- | --- | --- |
| C#/.NET 8 + FlaUI，stdio IPC | **采用** | UIA 支持和异常隔离最好；可单文件自包含；代价是包体增大和双进程协议维护 |
| PowerShell UIAutomation | 备选/诊断 | 无额外编译，但轮询延迟、CPU 和稳定性不满足常驻采集 |
| Node FFI 直接调用 UIAutomationCore | 不采用 | ABI、COM apartment、回调生命周期和崩溃隔离成本过高 |

### AD-022：SQLite 选用 `better-sqlite3`（FR-020、FR-021、NFR-003、NFR-004、NFR-005）

同步 API 与“单独 service 单写者”模型一致，事务和 WAL 行为成熟，查询性能满足 100,000 事件/日。发布包固定 Windows x64 预编译产物并在安装/激活自检中验证 ABI；若 DSH Node ABI 不兼容，备选为 `sqlite3` 异步绑定，而不是运行时编译。

### AD-023：键盘钩子选用 `uiohook-napi`（FR-010、FR-050、NFR-003、NFR-005）

采用 Windows x64 预编译 N-API 包，并隔离在 service 子进程。备选为 C# helper 同时实现 `WH_KEYBOARD_LL`；仅当目标 DSH/Node 版本没有可验证的预编译产物时切换备选，避免用户机器现场编译。

### AD-024：中文处理优先选用 `@node-rs/jieba`、以纯 JS `segmentit` 兜底（FR-032、NFR-003、NFR-005、NFR-007）

优先采用 `@node-rs/jieba` 的 Windows x64 预编译 N-API 版本以获得分词性能；激活自检失败时使用纯 JS `segmentit`，保证断网可用。词典随包固定版本，不运行时下载。算法经 `Tokenizer` 接口隔离。

### AD-025：加密选用应用层 AES-GCM（FR-022、NFR-002、NFR-006）

相比 SQLCipher，应用层方案无需维护非标准 SQLite 原生构建，可只加密文本、关键词、摘要和代表片段，并保持非敏感统计可索引。代价是无法对加密文本执行 SQL 搜索，分析时需要在 service 内按日流式解密；首版可接受。

### AD-026：主题分析采用本地 TF-IDF + 余弦相似度聚类，摘要采用可插拔端口（FR-032、NFR-001、NFR-007）

首版本地主题使用分词、TF-IDF 和确定性层次/球面 k-means 聚类，主题数由轮廓系数在 1～5 中选择；默认摘要为 TextRank 式抽取摘要。DSH 模型是可选实现，受显式授权控制，不自带模型下载。

## 13. 架构决策与全部需求追踪矩阵

| 需求 | 主要架构决策 | 详细设计落点 |
| --- | --- | --- |
| FR-001 | AD-001、AD-009、AD-012、AD-018 | DESIGN §5.2、§8、§10 |
| FR-002 | AD-001、AD-007、AD-018、AD-021 | DESIGN §5.2、§6.1、§11 |
| FR-003 | AD-009、AD-012、AD-028 | DESIGN §5.2、§8.3、§10 |
| FR-010 | AD-002、AD-005、AD-011、AD-023、AD-028 | DESIGN §5.2、§6.1、§7、§10.11 |
| FR-011 | AD-005、AD-007、AD-021 | DESIGN §5.3、§6.1 |
| FR-012 | AD-002、AD-015、AD-021 | DESIGN §5.2、§12 |
| FR-013 | AD-004、AD-009、AD-018 | DESIGN §5.3、§8、§11 |
| FR-014 | AD-001、AD-006、AD-008、AD-009 | DESIGN §8、§9、§10 |
| FR-020 | AD-003、AD-010、AD-011、AD-020、AD-022 | DESIGN §7、§11 |
| FR-021 | AD-010、AD-012 | DESIGN §7.7、§8 |
| FR-022 | AD-012、AD-019、AD-025 | DESIGN §7.8、§11.4 |
| FR-030 | AD-006、AD-010、AD-026～AD-028 | DESIGN §5.4、§9、§10 |
| FR-031 | AD-006、AD-010、AD-026～AD-028 | DESIGN §6.2、§9、§10 |
| FR-032 | AD-004、AD-020、AD-024、AD-026、AD-027 | DESIGN §5.4、§10、§11、§14 |
| FR-033 | AD-006、AD-010 | DESIGN §5.4、§9.7 |
| FR-034 | AD-006、AD-009、AD-010、AD-012、AD-017、AD-027、AD-028 | DESIGN §4、§7、§8、§10.6～§10.11、§13 |
| FR-040 | AD-006、AD-013、AD-014 | DESIGN §9、§13 |
| FR-041 | AD-009、AD-012、AD-013、AD-027、AD-028 | DESIGN §8、§10 |
| FR-042 | AD-005、AD-009、AD-015、AD-027、AD-028 | DESIGN §9.8、§10 |
| FR-050 | AD-002、AD-005～AD-008、AD-014、AD-015、AD-027 | DESIGN §4、§10、§12 |
| FR-051 | AD-015、AD-016 | DESIGN §12.5 |
| NFR-001 | AD-001、AD-004、AD-018、AD-020、AD-027、AD-028 | DESIGN §10、§11 |
| NFR-002 | AD-001、AD-006、AD-019、AD-025 | DESIGN §7.8、§11 |
| NFR-003 | AD-005、AD-007、AD-011、AD-021～AD-024、AD-027、AD-028 | DESIGN §5、§10、§13.5 |
| NFR-004 | AD-002、AD-003、AD-008、AD-010、AD-011、AD-014、AD-015、AD-017、AD-027、AD-028 | DESIGN §7、§9、§10、§12、§13 |
| NFR-005 | AD-013、AD-014、AD-021～AD-024、AD-028 | DESIGN §10.11、§13、§14 |
| NFR-006 | AD-002、AD-003、AD-014、AD-016、AD-017、AD-025、AD-027、AD-028 | DESIGN §5、§9、§10、§13 |
| NFR-007 | AD-003、AD-024、AD-026 | DESIGN §5.6、§14 |
| NFR-008 | AD-001、AD-004、AD-013、AD-027、AD-028 | DESIGN §10、§11、§15 |

## 14. 架构验收门

以下条件全部满足后，架构设计才可进入实现：

1. UIA helper 原型能在 Edge、记事本、微信测试窗口中识别普通输入与 `IsPassword`，且密码快照不离开 helper。（FR-002、FR-011、NFR-001）
2. `uiohook-napi` 和 `better-sqlite3` 的 Windows x64 预编译产物在目标 DSH/Node 版本通过加载烟测。（FR-010、FR-020、NFR-005）
3. service 断网运行，进程网络连接监测为零；模型摘要关闭时完整功能可用。（FR-020、FR-032、NFR-001）
4. 100,000 事件数据集的单日查询 P95 < 1 秒，常驻 CPU/内存达到 NFR 指标。（NFR-003、NFR-004）
5. 密码框、跨片段敏感信息、配置切换竞态和崩溃恢复的自动化测试通过。（FR-001、FR-002、FR-013、FR-050）
6. 全部 `defineTool` 对象 Schema 已显式声明 `additionalProperties`，并在目标 DSH Desktop profile 完成工具枚举和至少一次完整冷启动重载；故意移除该字段的负向用例在安装前被测试拦截。（FR-040、FR-050、NFR-004、NFR-006）
7. 实时态势 fixture 覆盖正常、空闲、暂停、隐私保护、排除、`keys-only`、降级、丢弃和重启；60 分钟窗口持续刷新时 Renderer 无持续内存增长，且网络响应中不出现原始按键、文本、窗口标题或完整路径。（FR-002、FR-042、FR-050、NFR-001、NFR-003、NFR-004）
8. 软件时长受控测试覆盖应用切换、180 秒 AFK、锁屏、休眠、心跳缺口和输入 tick 非单调；三类时长守恒、单段边界误差不超过 5 秒，`unknown` 不归属应用，数据库/API/日志中不存在鼠标坐标、点击目标、窗口标题或新增原始鼠标事件。（FR-034、NFR-001、NFR-004、NFR-005）
