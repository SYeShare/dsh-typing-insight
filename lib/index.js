/**
 * typing-insight — DSH host plugin entry (M3/M4).
 * Tools: typing_status / typing_pause / typing_resume / typing_config /
 *        typing_today / typing_report / typing_analyze / typing_export
 */
import { defineTool } from '@deepseek-ai/dsh-tools'
import { createSupervisor } from './supervisor.js'

export const name = 'typing-insight'
export const inject = ['tools', 'webServer']

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = ''
    req.on('data', (chunk) => { data += chunk; if (data.length > 1024 * 1024) { reject(new Error('body too large')); req.destroy() } })
    req.on('end', () => { try { resolve(data ? JSON.parse(data) : {}) } catch (e) { reject(e) } })
    req.on('error', reject)
  })
}

const VERSION = '0.1.0'

function renderStatus(value) {
  const s = value || {}
  const lines = [
    'typing-insight ' + VERSION + ' (code ' + (s.codeVersion || '?') + ') — 状态: ' + (s.state || 'unknown'),
    '采集服务: ' + (s.servicePid ? 'running (pid ' + s.servicePid + ')' : '未运行'),
    '键盘钩子: ' + (s.hookActive ? 'active' : 'inactive') + '，UIA 辅助: ' + (s.uiaOnline ? 'online' : 'offline') + '，密码门: ' + (s.gate || '?'),
    '持久化: ' + (s.captureEnabled ? '已启用' : '未启用'),
    '暂停: ' + (s.paused ? '是' : '否'),
    '今日: 按键 ' + (s.keysToday || 0) + '，字数 ' + (s.textToday || 0) + '，脱敏 ' + (s.redactionToday || 0),
    '数据库: ' + (Math.round((s.dbSizeBytes || 0) / 1024)) + ' KB @ ' + (s.dataDir || 'n/a'),
  ]
  const app = s.foreground
  if (app && app.pid) lines.push('当前前台: pid=' + app.pid + ' ' + (app.path || 'n/a'))
  const byApp = s.keysByApp || {}
  const appLines = Object.keys(byApp).slice(0, 10).map((k) => '  ' + k + ': ' + byApp[k])
  if (appLines.length) lines.push('按键分布:', ...appLines)
  if (s.message) lines.push('说明: ' + s.message)
  return lines.join(String.fromCharCode(10))
}

function renderUsage(value) {
  const u = value && value.usage ? value.usage : value || {}
  if (u.error) return [{ type: 'text', text: '查询失败: ' + u.error }]
  if (!u.date) return [{ type: 'text', text: '暂无时长数据' }]
  const mm = (ms) => Math.round((ms || 0) / 60000 * 10) / 10
  const lines = [
    '# 软件使用时长 ' + u.date,
    '- 前台: ' + mm(u.foregroundMs) + ' 分钟 · 前台活跃: ' + mm(u.foregroundActiveMs) + ' 分钟 · 强交互: ' + mm(u.strongMs) + ' 分钟 · 未知缺口: ' + mm(u.unknownMs) + ' 分钟',
    '- 应用（前台 / 前台活跃 / 强交互，分钟）:',
  ]
  for (const a of ((u.apps || []).slice(0, 12))) lines.push('  - ' + a.name + ': ' + mm(a.foregroundMs) + ' / ' + mm(a.foregroundActiveMs) + ' / ' + mm(a.strongMs))
  lines.push('注意：前台活跃时长为"前台且非 AFK"的估算，不等同于实际工作产出；未知缺口不归属任何应用。')
  return [{ type: 'text', text: lines.join('\n') }]
}

function renderDay(value) {
  const v = value && value.stats ? value.stats : value || {}
  if (v.error) return '查询失败: ' + v.error
  const lines = [
    '# 输入统计 ' + (v.date || ''),
    '- 总字数(input units): ' + (v.inputUnits || 0) + '（汉字 ' + (v.cjkChars || 0) + ' + 英文词 ' + (v.latinWords || 0) + '）',
    '- 按键数: ' + (v.keyCount || 0) + '，文本记录: ' + (v.textRecords || 0) + '，脱敏命中: ' + (v.redactionCount || 0),
    '- 活跃时长: ' + (v.activeMinutes || 0) + ' 分钟' + (v.speed != null ? '，速度约 ' + v.speed + ' 字/分钟' : ''),
  ]
  if (v.apps && v.apps.length) {
    lines.push('', '## 应用分布', '| 应用 | 字数 | 按键 | 文本条数 |', '| --- | --- | --- | --- |')
    for (const a of v.apps.slice(0, 12)) lines.push('| ' + a.name + ' | ' + a.units + ' | ' + a.keys + ' | ' + a.texts + ' |')
  }
  if (v.hours && v.hours.length) {
    lines.push('', '## 活跃时段')
    for (const h of v.hours) lines.push('- ' + h.hour + ':00 — 按键 ' + h.keys + '，字数 ' + h.units)
  }
  return lines.join(String.fromCharCode(10))
}

function renderWeek(value) {
  const v = value && value.report ? value.report : value || {}
  if (v.error) return '查询失败: ' + v.error
  const lines = [
    '# 输入周报 ' + (v.range ? v.range.start + ' ~ ' + v.range.end : ''),
    '- 7 日总计: 字数 ' + (v.totals ? v.totals.inputUnits : 0) + '，按键 ' + (v.totals ? v.totals.keyCount : 0) + '，文本 ' + (v.totals ? v.totals.textRecords : 0),
    '', '## 每日趋势',
  ]
  for (const t of v.trend || []) lines.push('- ' + t.date + ': 字数 ' + t.inputUnits + '，按键 ' + t.keyCount)
  if (v.topApps && v.topApps.length) {
    lines.push('', '## Top 应用')
    for (const a of v.topApps) lines.push('- ' + a.name + ': 字数 ' + a.units + '，按键 ' + a.keys)
  }
  if (v.keywords && v.keywords.length) lines.push('', '## 关键词', v.keywords.map((k) => k.word + '(' + k.count + ')').join('、'))
  if (v.summary) lines.push('', '## 内容摘要', v.summary)
  return lines.join(String.fromCharCode(10))
}

function renderAnalysis(value) {
  const v = value && value.analysis ? value.analysis : value || {}
  if (v.error) return '分析失败: ' + v.error
  const lines = ['# 输入内容分析（' + (v.dates ? v.dates.join(',') : '') + '，文档 ' + (v.documentCount || 0) + ' 篇，' + (v.provider === 'local' ? '本地分析' : v.provider) + '）']
  if (v.keywords && v.keywords.length) lines.push('', '## 关键词', v.keywords.slice(0, 20).map((k) => k.word + '(' + k.count + ')').join('、'))
  if (v.topics && v.topics.length) {
    lines.push('', '## 主题')
    v.topics.forEach((t, i) => {
      lines.push((i + 1) + '. **' + t.label + '**（' + (t.keywords || []).join('、') + '，占比 ' + Math.round((t.weight || 0) * 100) + '%）')
      for (const s of t.samples || []) lines.push('   - ' + s)
    })
  }
  if (v.summary) lines.push('', '## 摘要', v.summary)
  return lines.join(String.fromCharCode(10))
}

export function apply(ctx) {
  const supervisor = createSupervisor(ctx)
  ctx.on('dispose', () => { supervisor.shutdown() })

  // Web API：设置面板使用（POST /typing/api {method, params}）
  try {
    const webServer = ctx.get('webServer')
    if (webServer && typeof webServer.register === 'function') {
      webServer.register({
        kind: 'exact',
        path: '/typing/api',
        handler: async (req, res) => {
          const sendJson = (obj) => {
            try {
              res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
              res.end(JSON.stringify(obj))
            } catch { /* ignore */ }
          }
          try {
            const body = await readBody(req)
            const method = body && body.method
            const params = (body && body.params) || {}
            let result
            if (method === 'status') result = await supervisor.status()
            else if (method === 'pause') result = await supervisor.pause()
            else if (method === 'resume') result = await supervisor.resume()
            else if (method === 'getConfig') result = await supervisor.getConfig()
            else if (method === 'applyConfig') result = await supervisor.applyConfig(params.config || {})
            else if (method === 'appsList') result = await supervisor.appsList()
            else if (method === 'dayStats') result = await supervisor.dayStats(params.date)
            else if (method === 'weekReport') result = await supervisor.weekReport(params.offset || 0)
            else if (method === 'runAnalysis') result = await supervisor.runAnalysis({ date: params.date })
            else if (method === 'runExport') result = await supervisor.runExport(params.date, params.format || 'md')
            else if (method === 'clear') result = await supervisor.clear(params.date || null)
            else if (method === 'maintenance') result = await supervisor.maintenance()
            else if (method === 'usageDay') result = await supervisor.usageDay(params.date || null)
            else if (method === 'situation') result = await supervisor.situation(params.cursor, params.windowMinutes)
            else { sendJson({ ok: false, error: 'INVALID_ARGUMENT: unknown method ' + method }); return }
            sendJson({ ok: true, result })
          } catch (err) {
            sendJson({ ok: false, error: String(err && err.message ? err.message : err) })
          }
        },
      })
    }
  } catch { /* webServer 不可用时设置面板仅显示说明 */ }

  ctx.tools.register(defineTool({
    name: 'typing_status',
    description:
      'Query the typing-insight plugin status: service state, capture on/off, keyboard hook and UIA helper state, ' +
      'password gate, today key/text counts, database size and data directory. This plugin records and analyzes ' +
      'local keyboard/text input (password fields excluded, sensitive data redacted, local-only). ' +
      'Use when the user asks about input recording, typing statistics or the typing plugin.',
    parameters: {},
    output: { schema: { type: 'object', additionalProperties: true }, render: (_a, v) => [{ type: 'text', text: renderStatus(v) }] },
    execute: async () => {
      try { return await supervisor.status() } catch (err) {
        return { version: VERSION, state: 'failed', captureEnabled: false, dataDir: supervisor.dataDir, message: '服务查询失败: ' + String(err && err.message ? err.message : err) }
      }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'typing_pause',
    description: 'Pause typing-insight capture (stops keyboard hook, foreground tracking and UIA helper). Use when the user asks to pause input recording.',
    parameters: {},
    output: { schema: { type: 'object', additionalProperties: true }, render: (_a, v) => [{ type: 'text', text: v && v.ok ? '已暂停输入记录。' : ('暂停失败: ' + (v && v.error || 'unknown')) }] },
    execute: async () => {
      try { return await supervisor.pause() } catch (err) { return { ok: false, error: String(err && err.message ? err.message : err) } }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'typing_resume',
    description: 'Resume typing-insight capture. Use when the user asks to resume input recording.',
    parameters: {},
    output: { schema: { type: 'object', additionalProperties: true }, render: (_a, v) => [{ type: 'text', text: v && v.ok ? '已恢复输入记录（钩子: ' + (v.hookActive ? 'active' : 'inactive') + '）。' : ('恢复失败: ' + (v && v.error || 'unknown')) }] },
    execute: async () => {
      try { return await supervisor.resume() } catch (err) { return { ok: false, error: String(err && err.message ? err.message : err) } }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'typing_config',
    description:
      'Get or patch the typing-insight capture config. action=get returns the current config; action=set applies a full config object: ' +
      '{ enabled: boolean, paused: boolean, scope: { mode: "whitelist"|"blacklist", rules: [{ id, matchType: "path"|"process", pattern, action: "allow"|"deny" }] } }. ' +
      'Whitelist mode records only apps whose rule action=allow; blacklist mode records all except action=deny. ' +
      'Example to allow Visual Studio: set mode whitelist, rules [{ id:"vs", matchType:"process", pattern:"devenv.exe", action:"allow" }].',
    parameters: {
      action: { type: 'string', required: true, description: '"get" 或 "set"' },
      config: { type: 'object', additionalProperties: true, description: 'action=set 时必填的完整配置对象（JSON 对象）' },
    },
    output: { schema: { type: 'object', additionalProperties: true }, render: (_a, v) => [{ type: 'text', text: JSON.stringify(v, null, 2) }] },
    execute: async (args) => {
      try {
        if (args.action === 'get') { const got = await supervisor.getConfig(); return got || { ok: false, error: 'SERVICE_UNAVAILABLE' } }
        if (args.action === 'set') {
          if (!args.config || typeof args.config !== 'object') return { ok: false, error: 'INVALID_ARGUMENT: config object required' }
          return await supervisor.applyConfig(args.config)
        }
        return { ok: false, error: 'INVALID_ARGUMENT: action must be get|set' }
      } catch (err) { return { ok: false, error: String(err && err.message ? err.message : err) } }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'typing_clear',
    description:
      'Clear typing-insight recorded data (destructive and unrecoverable; ask the user to confirm before calling). ' +
      'With date (YYYY-MM-DD) clears only that day; without date clears ALL days. Clears key events, text records and daily stats; ' +
      'the discovered-app list and settings are kept. Requires confirm: true to execute.',
    parameters: {
      date: { type: 'string', description: 'YYYY-MM-DD；缺省清除全部日期' },
      confirm: { type: 'boolean', required: true, description: '必须为 true 才会执行（数据不可恢复）' },
    },
    output: { schema: { type: 'object', additionalProperties: true }, render: (_a, v) => [{ type: 'text', text: v && v.ok ? ('已清除 ' + (v.days || 0) + ' 天记录（删除文件 ' + (v.files || 0) + ' 个），应用清单与设置保留。') : ('清除失败: ' + (v && v.error || 'unknown')) }] },
    execute: async (args) => {
      if (args && args.confirm !== true) return { ok: false, error: 'CONFIRM_REQUIRED', message: '清除不可恢复，请与用户确认后重试（confirm: true）' }
      try { return await supervisor.clear(args && typeof args.date === 'string' ? args.date : null) } catch (err) { return { ok: false, error: String(err && err.message ? err.message : err) } }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'typing_usage',
    description:
      'Show typing-insight software usage durations for a date: per-app foreground / foreground-active / strong-interaction seconds, plus unknown gap seconds. ' +
      'Foreground-active (foreground AND not AFK AND session unlocked AND tracker healthy) is the default core metric and is an estimate, NOT actual work time. ' +
      'Use when the user asks about software usage time or per-app activity duration.',
    parameters: {
      date: { type: 'string', description: '日期 YYYY-MM-DD，默认今天' },
    },
    output: { schema: { type: 'object', additionalProperties: true }, render: (_a, v) => renderUsage(v) },
    execute: async (args) => {
      try { return await supervisor.usageDay(args && args.date ? args.date : undefined) } catch (err) { return { error: String(err && err.message ? err.message : err) } }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'typing_today',
    description:
      'Show the typing-insight daily input statistics for a date: total units (CJK chars + latin words), key count, text record count, ' +
      'redaction hits, active minutes, speed, per-app distribution and hourly distribution. Use when the user asks about daily typing stats or wants daily report data.',
    parameters: {
      date: { type: 'string', description: '日期 YYYY-MM-DD，默认今天' },
    },
    output: { schema: { type: 'object', additionalProperties: true }, render: (_a, v) => [{ type: 'text', text: renderDay(v) }] },
    execute: async (args) => {
      try { return await supervisor.dayStats(args && args.date ? args.date : undefined) } catch (err) { return { error: String(err && err.message ? err.message : err) } }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'typing_report',
    description:
      'Show the typing-insight weekly report: 7-day trend, totals, top apps, keywords and a local extractive summary. ' +
      'Use when the user asks for a weekly typing report or material for their work weekly report.',
    parameters: {
      offset: { type: 'number', description: '周偏移（0=含今天的最近 7 天，-1=上一周），默认 0' },
    },
    output: { schema: { type: 'object', additionalProperties: true }, render: (_a, v) => [{ type: 'text', text: renderWeek(v) }] },
    execute: async (args) => {
      try { return await supervisor.weekReport(args && args.offset ? args.offset : 0) } catch (err) { return { error: String(err && err.message ? err.message : err) } }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'typing_analyze',
    description:
      'Analyze recorded typing content for a date (or all): keyword extraction, topic clustering (up to 5 topics with representative samples) ' +
      'and a local extractive summary. All analysis runs locally on redacted text. Use when the user wants to organize/summarize what they typed.',
    parameters: {
      date: { type: 'string', description: '日期 YYYY-MM-DD，或 "all"（保留期内全部），默认今天' },
    },
    output: { schema: { type: 'object', additionalProperties: true }, render: (_a, v) => [{ type: 'text', text: renderAnalysis(v) }] },
    execute: async (args) => {
      try { return await supervisor.runAnalysis(args && args.date ? { date: args.date } : {}) } catch (err) { return { error: String(err && err.message ? err.message : err) } }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'typing_export',
    description:
      'Export the daily typing report (stats + keywords + topics + summary) to a file: Markdown (default), JSON or CSV. ' +
      'Returns the file path, size and SHA-256. Use when the user wants to save the daily report for their work log.',
    parameters: {
      date: { type: 'string', required: true, description: '日期 YYYY-MM-DD' },
      format: { type: 'string', description: 'md | json | csv，默认 md' },
    },
    output: { schema: { type: 'object', additionalProperties: true }, render: (_a, v) => [{ type: 'text', text: v && v.ok ? ('已导出: ' + v.path + '（' + v.size + ' bytes, sha256 ' + v.sha256.slice(0, 16) + '…）') : ('导出失败: ' + (v && v.error || 'unknown')) }] },
    execute: async (args) => {
      try { return await supervisor.runExport(args.date, args.format || 'md') } catch (err) { return { ok: false, error: String(err && err.message ? err.message : err) } }
    },
  }))
}
