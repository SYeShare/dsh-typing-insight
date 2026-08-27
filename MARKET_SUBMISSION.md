# DSH 社区市场提交材料（@sharelights/dsh-typing-insight）

> 用途：提交市场时逐字段复制。RC 定位：npm tag 为 next，尚未签名，需显著标注。

## 基本信息

- **插件名称**：typing-insight（输入记录与统计）
- **一句话描述（中）**：本地优先的输入记录与分析插件——键盘/文本统计、日/周报告、软件使用时长与实时态势，数据零上传、敏感信息脱敏、密码框零记录。
- **一句话描述（英）**：Local-first typing analytics & app usage tracker for DeepSeek Harness Desktop: daily/weekly reports, usage timeline, live dashboard; zero network, redacted storage, fail-closed password protection.
- **npm 包**：@sharelights/dsh-typing-insight（RC 安装：\`dsh plugin add @sharelights/dsh-typing-insight@next\`）
- **GitHub 仓库**：https://github.com/SYeShare/dsh-typing-insight
- **许可证**：MIT
- **支持范围**：Windows 10 20H2+ / 11 x64；DSH Desktop 当前版本
- **作者**：sushare

## 截图（待补充 2–4 张，面板 F5 后截取）

1. 「实时态势」卡（四轨图 + 健康矩阵）
2. 「软件使用时长」卡（饼图 + 明细）
3. 「记录范围」勾选清单 + 微信 4.1 不支持徽标
4. 「数据与隐私」卡（保留期/清除/路径）+ 首次授权卡

## 权限与隐私说明（市场条目必须包含）

- 使用**全局键盘钩子**：仅记录按键计数与时间戳；**不记录窗口标题、鼠标坐标、点击目标、滚轮轨迹、截图、剪贴板内容**；运行期**零网络请求**。
- 文本采集：仅保存"上屏后"新增文本段（UIA 读取焦点控件），输入法拼音组合不计入；**密码框 fail-closed 一律排除**（无法确认安全的控件按密码框处理）。
- 敏感信息落盘前脱敏：手机号/身份证/银行卡/邮箱自动掩码（含跨片段拼接识别）。
- **SQLite 当前未加密（明文存储）**：保护为内容级脱敏，非磁盘加密；默认保留 90 天（可配置，支持永久）。
- **微信 4.1.x（MMUI 封闭渲染）仅按键统计、不采集文字**（面板有徽标提示）；微信 3.9.x 文本可用（可选兼容，非推荐）。
- 全屏独占应用（游戏等）自动降级为仅按键（capture=keys-only 标记）。
- **首次安装需在面板确认授权后才会启动采集**；可随时暂停/一键清除/卸载。

## 安全与审计

- helper（typing-insight-uia.exe）SHA-256：\`bcf9748cca3f3cf38753741f93717895799136c0373764b919c1d745fd41bb1d\`（源码：native/uia/Program.cs，可复现构建）。
- **当前 helper 未做 Authenticode 签名** —— 本版本定位为 RC（next 标签），正式版将补充签名。
- RC 测试报告：https://github.com/SYeShare/dsh-typing-insight/blob/main/docs/RC-TEST-REPORT.md
- 已知限制与未实现清单：见仓库 RELEASE.md §7/§10（加密 FR-022、模型摘要、友好名、钩子自动重试等，均已文档化）。

## 命令一览（10 工具）

status / today / report / analyze / export / usage / pause / resume / clear / config
