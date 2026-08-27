/**
 * export.js — DD-019 导出：Markdown / JSON / CSV 渲染。
 */
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'

export function renderMarkdown(dto) {
  const d = dto || {}
  const lines = []
  lines.push('# 输入记录日报 ' + (d.date || ''))
  lines.push('')
  lines.push('- 生成时间: ' + (d.generatedAt || ''))
  lines.push('- 总字数(input units): ' + (d.inputUnits || 0) + '（汉字 ' + (d.cjkChars || 0) + ' + 英文词 ' + (d.latinWords || 0) + '）')
  lines.push('- 按键数: ' + (d.keyCount || 0))
  lines.push('- 文本记录数: ' + (d.textRecords || 0) + '，脱敏命中: ' + (d.redactionCount || 0))
  if (d.speed != null) lines.push('- 输入速度: ' + d.speed + ' 字/分钟')
  lines.push('')
  if (d.apps && d.apps.length) {
    lines.push('## 应用分布')
    lines.push('')
    lines.push('| 应用 | 字数 | 按键数 | 文本条数 |')
    lines.push('| --- | --- | --- | --- |')
    for (const a of d.apps) lines.push('| ' + (a.name || a.appKey || '?') + ' | ' + a.units + ' | ' + a.keys + ' | ' + a.texts + ' |')
    lines.push('')
  }
  if (d.hours && d.hours.length) {
    lines.push('## 活跃时段')
    lines.push('')
    lines.push('| 小时 | 按键 | 字数 |')
    lines.push('| --- | --- | --- |')
    for (const h of d.hours) lines.push('| ' + h.hour + ':00 | ' + h.keys + ' | ' + h.units + ' |')
    lines.push('')
  }
  if (d.keywords && d.keywords.length) {
    lines.push('## 关键词')
    lines.push('')
    lines.push(d.keywords.map((k) => k.word + '(' + k.count + ')').join('、'))
    lines.push('')
  }
  if (d.topics && d.topics.length) {
    lines.push('## 主题')
    lines.push('')
    d.topics.forEach((t, i) => {
      lines.push((i + 1) + '. **' + t.label + '**（关键词: ' + (t.keywords || []).join('、') + '）')
      for (const s of t.samples || []) lines.push('   - ' + s)
    })
    lines.push('')
  }
  if (d.summary) {
    lines.push('## 内容摘要')
    lines.push('')
    lines.push(d.summary)
    lines.push('')
  }
  lines.push('---')
  lines.push('*由 typing-insight 插件生成；所有文本已脱敏，仅本地存储。*')
  return lines.join(String.fromCharCode(10))
}

export function renderJson(dto) {
  return JSON.stringify(dto, null, 2)
}

export function renderCsv(dto) {
  const rows = []
  rows.push(['section', 'key', 'value', 'app', 'date', 'hour'].join(','))
  const esc = (v) => { const s = String(v == null ? '' : v); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s }
  rows.push(['stats', 'input_units', dto.inputUnits, '', dto.date, ''].map(esc).join(','))
  rows.push(['stats', 'cjk_chars', dto.cjkChars, '', dto.date, ''].map(esc).join(','))
  rows.push(['stats', 'latin_words', dto.latinWords, '', dto.date, ''].map(esc).join(','))
  rows.push(['stats', 'key_count', dto.keyCount, '', dto.date, ''].map(esc).join(','))
  rows.push(['stats', 'text_records', dto.textRecords, '', dto.date, ''].map(esc).join(','))
  rows.push(['stats', 'redaction_count', dto.redactionCount, '', dto.date, ''].map(esc).join(','))
  for (const a of dto.apps || []) rows.push(['app', a.name, a.units, a.appKey, dto.date, ''].map(esc).join(','))
  for (const h of dto.hours || []) rows.push(['hour', h.hour, h.units, '', dto.date, h.hour].map(esc).join(','))
  return rows.join(String.fromCharCode(13,10))
}

export function writeAtomic(dir, filename, content) {
  fs.mkdirSync(dir, { recursive: true })
  const tmp = path.join(dir, '.' + filename + '.' + Date.now() + '.tmp')
  fs.writeFileSync(tmp, content, 'utf8')
  let target = path.join(dir, filename)
  if (fs.existsSync(target)) target = path.join(dir, filename.replace(/(.[^.]+)$/, '-' + Date.now() + '$1'))
  fs.renameSync(tmp, target)
  const sha = createHash('sha256').update(content).digest('hex')
  return { path: target, size: Buffer.byteLength(content, 'utf8'), sha256: sha }
}
