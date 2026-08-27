# Changelog

## 1.0.0-rc.1（2026-08-27）

- 输入采集：全局键盘钩子 + UIA 文本 diff（含中文输入法、64KB 大文本尾部窗口、组合态过滤）
- 隐私：密码框 fail-closed、手机号/身份证/银行卡/邮箱落盘前脱敏（含跨片段 carry 语义）、零网络出口
- 统计与分析：日统计、周报、jieba 关键词/TF-IDF、主题聚类、本地抽取式摘要、日报导出（md/json/csv）
- 软件前台活跃时长：前台/前台活跃/强交互三类口径 + 未知缺口（DD-043 ActivityClock）
- 实时态势面板：5 秒桶双轨图、采集状态轨、健康矩阵（AD-027 首增量）
- 设置面板：勾选式记录范围、白/黑名单、保留期、数据清除、快捷键预设、微信 4.1 不支持徽标
- 命令集：typing_status/today/report/analyze/export/pause/resume/clear/usage/config（10 工具）
- 已知限制：微信 4.1.x 仅按键统计；SQLite 明文存储（FR-022 加密未实现）；helper 未签名（rc/beta 定位）

## 0.x（内部开发）

- 0.1.0–0.2.0：M0–M4 里程碑开发（骨架/采集/文本/统计分析/面板），见 docs/REVIEW.md 开发日志。
