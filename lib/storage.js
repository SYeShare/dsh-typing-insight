/**
 * storage.js — DD-021/AD-010：catalog.sqlite + days/YYYY/YYYY-MM-DD.sqlite
 * 单写者（service），WAL，批量事务。
 */
import Database from '../vendor/better-sqlite3/lib/index.js'
import path from 'node:path'
import fs from 'node:fs'

const CATALOG_DDL = [
  'CREATE TABLE IF NOT EXISTS schema_migrations (scope TEXT NOT NULL, version INTEGER NOT NULL, checksum TEXT NOT NULL, applied_at_utc_ms INTEGER NOT NULL, PRIMARY KEY (scope, version))',
  'CREATE TABLE IF NOT EXISTS app_registry (app_key TEXT PRIMARY KEY, process_name TEXT NOT NULL, exe_path TEXT, friendly_name TEXT NOT NULL, identity_strength TEXT NOT NULL DEFAULT ' + "'weak'" + ', uia_capability TEXT NOT NULL DEFAULT ' + "'unknown'" + ', first_seen_utc_ms INTEGER NOT NULL, last_seen_utc_ms INTEGER NOT NULL, icon_cache_key TEXT)',
  'CREATE INDEX IF NOT EXISTS idx_app_registry_last_seen ON app_registry(last_seen_utc_ms DESC)',
  'CREATE TABLE IF NOT EXISTS daily_stats (local_date TEXT NOT NULL, app_key TEXT NOT NULL, input_units INTEGER NOT NULL DEFAULT 0, cjk_chars INTEGER NOT NULL DEFAULT 0, latin_words INTEGER NOT NULL DEFAULT 0, key_count INTEGER NOT NULL DEFAULT 0, active_seconds INTEGER NOT NULL DEFAULT 0, text_record_count INTEGER NOT NULL DEFAULT 0, redaction_count INTEGER NOT NULL DEFAULT 0, keys_only_count INTEGER NOT NULL DEFAULT 0, stats_version INTEGER NOT NULL DEFAULT 1, updated_at_utc_ms INTEGER NOT NULL, PRIMARY KEY (local_date, app_key))',
  'CREATE INDEX IF NOT EXISTS idx_daily_stats_date ON daily_stats(local_date DESC)',
  'CREATE TABLE IF NOT EXISTS service_state (k TEXT PRIMARY KEY, v TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS app_usage_segments (id INTEGER PRIMARY KEY AUTOINCREMENT, local_date TEXT NOT NULL, app_key TEXT, kind TEXT NOT NULL, policy TEXT NOT NULL DEFAULT ' + "'standard'" + ', confidence TEXT NOT NULL DEFAULT ' + "'ok'" + ', start_utc_ms INTEGER NOT NULL, end_utc_ms INTEGER NOT NULL, active_ms INTEGER NOT NULL DEFAULT 0, strong_ms INTEGER NOT NULL DEFAULT 0, interaction_count INTEGER NOT NULL DEFAULT 0)',
  'CREATE INDEX IF NOT EXISTS idx_usage_date ON app_usage_segments(local_date DESC)',
  'CREATE INDEX IF NOT EXISTS idx_usage_app ON app_usage_segments(app_key)',
]

const DAY_DDL = [
  'CREATE TABLE IF NOT EXISTS key_events (id INTEGER PRIMARY KEY AUTOINCREMENT, event_uuid TEXT NOT NULL UNIQUE, ts_utc_ms INTEGER NOT NULL, tz_offset_min INTEGER NOT NULL DEFAULT 480, event_type INTEGER NOT NULL, key_code INTEGER NOT NULL, modifiers INTEGER NOT NULL DEFAULT 0, is_repeat INTEGER NOT NULL DEFAULT 0, app_key TEXT NOT NULL, capture_mode INTEGER NOT NULL DEFAULT 1, active_segment_id TEXT NOT NULL, config_version INTEGER NOT NULL DEFAULT 1)',
  'CREATE INDEX IF NOT EXISTS idx_key_ts ON key_events(ts_utc_ms)',
  'CREATE TABLE IF NOT EXISTS text_records (id INTEGER PRIMARY KEY AUTOINCREMENT, commit_uuid TEXT NOT NULL UNIQUE, ts_start_utc_ms INTEGER NOT NULL, ts_end_utc_ms INTEGER NOT NULL, tz_offset_min INTEGER NOT NULL DEFAULT 480, app_key TEXT NOT NULL, control_id_hash TEXT NOT NULL, text_plain TEXT, text_cipher BLOB, nonce BLOB, auth_tag BLOB, key_version INTEGER, input_units INTEGER NOT NULL DEFAULT 0, cjk_chars INTEGER NOT NULL DEFAULT 0, latin_words INTEGER NOT NULL DEFAULT 0, source INTEGER NOT NULL DEFAULT 1, confidence INTEGER NOT NULL DEFAULT 1, redaction_count INTEGER NOT NULL DEFAULT 0, redaction_flags INTEGER NOT NULL DEFAULT 0, active_segment_id TEXT NOT NULL, CHECK ((text_plain IS NULL) != (text_cipher IS NULL)))',
  'CREATE INDEX IF NOT EXISTS idx_text_ts ON text_records(ts_end_utc_ms)',
  'CREATE TABLE IF NOT EXISTS capture_gaps (id INTEGER PRIMARY KEY AUTOINCREMENT, start_utc_ms INTEGER NOT NULL, end_utc_ms INTEGER NOT NULL, component TEXT NOT NULL, reason_code TEXT NOT NULL, app_key TEXT, dropped_key_count INTEGER NOT NULL DEFAULT 0, dropped_text_count INTEGER NOT NULL DEFAULT 0)',
]

export function countUnits(text) {
  let cjk = 0
  let latin = 0
  const s = String(text || '')
  const words = s.match(/[A-Za-z0-9]+(?:[''-][A-Za-z0-9]+)*/g)
  if (words) latin = words.length
  for (const ch of s) {
    const c = ch.codePointAt(0)
    if (c >= 0x4e00 && c <= 0x9fff) cjk++
  }
  return { cjk, latin, units: cjk + latin }
}

export function localDateKey(tsUtcMs, tzOffsetMin) {
  const d = new Date(tsUtcMs + (tzOffsetMin || 480) * 60000)
  return d.toISOString().slice(0, 10)
}

export class Storage {
  constructor(dataDir, opts) {
    opts = opts || {}
    this.dataDir = dataDir
    this.tzOffsetMin = opts.tzOffsetMin != null ? opts.tzOffsetMin : -new Date().getTimezoneOffset()
    fs.mkdirSync(dataDir, { recursive: true })
    fs.mkdirSync(path.join(dataDir, 'days'), { recursive: true })
    this.catalog = new Database(path.join(dataDir, 'catalog.sqlite'))
    this.catalog.pragma('journal_mode = WAL')
    this.catalog.pragma('synchronous = NORMAL')
    this.catalog.pragma('busy_timeout = 1000')
    for (const ddl of CATALOG_DDL) this.catalog.exec(ddl)
    this.day = null
    this.dayDate = null
    this.openDay(new Date())
  }

  openDay(date) {
    const key = localDateKey(date.getTime(), this.tzOffsetMin)
    if (this.day && this.dayDate === key) return
    if (this.day) this.day.close()
    const year = key.slice(0, 4)
    const dir = path.join(this.dataDir, 'days', year)
    fs.mkdirSync(dir, { recursive: true })
    const db = new Database(path.join(dir, key + '.sqlite'))
    db.pragma('journal_mode = WAL')
    db.pragma('synchronous = NORMAL')
    db.pragma('busy_timeout = 1000')
    for (const ddl of DAY_DDL) db.exec(ddl)
    this.day = db
    this.dayDate = key
  }

  currentDayKey() { return this.dayDate }

  rollDayIfNeeded(tsUtcMs) {
    const key = localDateKey(tsUtcMs, this.tzOffsetMin)
    if (key !== this.dayDate) this.openDay(new Date(tsUtcMs + this.tzOffsetMin * 60000))
  }

  appendKeyEvents(rows) {
    if (!rows || !rows.length) return 0
    this.rollDayIfNeeded(rows[0].ts_utc_ms)
    const ins = this.day.prepare('INSERT OR IGNORE INTO key_events (event_uuid, ts_utc_ms, tz_offset_min, event_type, key_code, modifiers, is_repeat, app_key, capture_mode, active_segment_id, config_version) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
    const tx = this.day.transaction((batch) => {
      for (const r of batch) ins.run(r.event_uuid, r.ts_utc_ms, this.tzOffsetMin, r.event_type, r.key_code, r.modifiers, r.is_repeat ? 1 : 0, r.app_key, r.capture_mode, r.active_segment_id, r.config_version || 1)
    })
    tx(rows)
    this.upsertKeyStats(rows)
    return rows.length
  }

  // 回裁上一条记录的 carry 尾段（脱敏命中跨片段时防重复计数；空则删行）
  trimLastTextTail(controlIdHash, suffix) {
    if (!controlIdHash || !suffix) return false
    try {
      const row = this.day.prepare('SELECT id, app_key, ts_end_utc_ms, text_plain, input_units, cjk_chars, latin_words, redaction_count FROM text_records WHERE control_id_hash = ? ORDER BY id DESC LIMIT 1').get(controlIdHash)
      if (!row || !row.text_plain || !String(row.text_plain).endsWith(suffix)) return false
      const newText = String(row.text_plain).slice(0, -suffix.length)
      const date = localDateKey(row.ts_end_utc_ms, this.tzOffsetMin)
      const dec = (u, cjk, latin, texts, rd) => {
        this.catalog.prepare('UPDATE daily_stats SET input_units = MAX(0, input_units - ?), cjk_chars = MAX(0, cjk_chars - ?), latin_words = MAX(0, latin_words - ?), text_record_count = MAX(0, text_record_count - ?), redaction_count = MAX(0, redaction_count - ?) WHERE local_date = ? AND app_key = ?').run(u, cjk, latin, texts, rd, date, row.app_key)
      }
      if (!newText) {
        this.day.prepare('DELETE FROM text_records WHERE id = ?').run(row.id)
        dec(row.input_units, row.cjk_chars, row.latin_words, 1, row.redaction_count)
      } else {
        const u = countUnits(newText)
        this.day.prepare('UPDATE text_records SET text_plain = ?, input_units = ?, cjk_chars = ?, latin_words = ? WHERE id = ?').run(newText, u.units, u.cjk, u.latin, row.id)
        dec(row.input_units - u.units, row.cjk_chars - u.cjk, row.latin_words - u.latin, 0, 0)
      }
      return true
    } catch { return false }
  }

  appendTextRecords(rows) {
    if (!rows || !rows.length) return 0
    this.rollDayIfNeeded(rows[0].ts_end_utc_ms)
    const ins = this.day.prepare('INSERT OR IGNORE INTO text_records (commit_uuid, ts_start_utc_ms, ts_end_utc_ms, tz_offset_min, app_key, control_id_hash, text_plain, text_cipher, nonce, auth_tag, key_version, input_units, cjk_chars, latin_words, source, confidence, redaction_count, redaction_flags, active_segment_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
    const tx = this.day.transaction((batch) => {
      for (const r of batch) ins.run(r.commit_uuid, r.ts_start_utc_ms, r.ts_end_utc_ms, this.tzOffsetMin, r.app_key, r.control_id_hash, r.text_plain, null, null, null, null, r.input_units, r.cjk_chars, r.latin_words, r.source, r.confidence, r.redaction_count, r.redaction_flags, r.active_segment_id)
    })
    tx(rows)
    this.upsertStats(rows)
    return rows.length
  }

  upsertKeyStats(rows) {
    const byApp = new Map()
    for (const r of rows) {
      const date = localDateKey(r.ts_utc_ms, this.tzOffsetMin)
      const k = date + '|' + r.app_key
      const m = byApp.get(k) || { keys: 0, keysOnly: 0, ts: r.ts_utc_ms }
      m.keys++
      if (r.capture_mode === 2) m.keysOnly++
      if (r.ts_utc_ms > m.ts) m.ts = r.ts_utc_ms
      byApp.set(k, m)
    }
    const upsert = this.catalog.prepare('INSERT INTO daily_stats (local_date, app_key, key_count, keys_only_count, updated_at_utc_ms) VALUES (?,?,?,?,?) ON CONFLICT(local_date, app_key) DO UPDATE SET key_count = key_count + excluded.key_count, keys_only_count = keys_only_count + excluded.keys_only_count, updated_at_utc_ms = excluded.updated_at_utc_ms')
    for (const [k, m] of byApp) {
      const parts = k.split('|')
      upsert.run(parts[0], parts[1], m.keys, m.keysOnly, m.ts)
    }
  }

  upsertStats(rows) {
    const byApp = new Map()
    for (const r of rows) {
      const date = localDateKey(r.ts_end_utc_ms, this.tzOffsetMin)
      const k = date + '|' + r.app_key
      const m = byApp.get(k) || { units: 0, cjk: 0, latin: 0, texts: 0, redactions: 0, ts: r.ts_end_utc_ms }
      m.units += r.input_units; m.cjk += r.cjk_chars; m.latin += r.latin_words; m.texts += 1; m.redactions += r.redaction_count
      if (r.ts_end_utc_ms > m.ts) m.ts = r.ts_end_utc_ms
      byApp.set(k, m)
    }
    const upsert = this.catalog.prepare('INSERT INTO daily_stats (local_date, app_key, input_units, cjk_chars, latin_words, text_record_count, redaction_count, updated_at_utc_ms) VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(local_date, app_key) DO UPDATE SET input_units = input_units + excluded.input_units, cjk_chars = cjk_chars + excluded.cjk_chars, latin_words = latin_words + excluded.latin_words, text_record_count = text_record_count + excluded.text_record_count, redaction_count = redaction_count + excluded.redaction_count, updated_at_utc_ms = excluded.updated_at_utc_ms')
    for (const [k, m] of byApp) {
      const parts = k.split('|')
      upsert.run(parts[0], parts[1], m.units, m.cjk, m.latin, m.texts, m.redactions, m.ts)
    }
  }

  getTodayStats() {
    const date = this.currentDayKey()
    const rows = this.catalog.prepare('SELECT * FROM daily_stats WHERE local_date = ?').all(date)
    let units = 0, keys = 0, texts = 0, redactions = 0
    for (const r of rows) { units += r.input_units; keys += r.key_count; texts += r.text_record_count; redactions += r.redaction_count }
    return { date, inputUnits: units, keyCount: keys, textRecords: texts, redactionCount: redactions, apps: rows.length }
  }

  dbSizeBytes() {
    let total = 0
    try {
      total += fs.statSync(path.join(this.dataDir, 'catalog.sqlite')).size
      const dir = path.join(this.dataDir, 'days')
      for (const y of fs.readdirSync(dir)) {
        const ydir = path.join(dir, y)
        if (!fs.statSync(ydir).isDirectory()) continue
        for (const f of fs.readdirSync(ydir)) total += fs.statSync(path.join(ydir, f)).size
      }
    } catch { /* ignore */ }
    return total
  }

  listDayKeys() {
    const keys = []
    try {
      const root = path.join(this.dataDir, 'days')
      for (const y of fs.readdirSync(root)) {
        const ydir = path.join(root, y)
        if (!fs.statSync(ydir).isDirectory()) continue
        for (const f of fs.readdirSync(ydir)) {
          const m = /^(\d{4}-\d{2}-\d{2})\.sqlite$/.exec(f)
          if (m) keys.push(m[1])
        }
      }
    } catch { /* ignore */ }
    return keys.sort()
  }

  deleteDayShard(dateKey) {
    const year = dateKey.slice(0, 4)
    const dir = path.join(this.dataDir, 'days', year)
    let removed = 0
    const wasOpen = this.dayDate === dateKey
    if (wasOpen) { try { this.day.close() } catch { /* ignore */ } this.day = null; this.dayDate = null }
    for (const suf of ['.sqlite', '.sqlite-wal', '.sqlite-shm']) {
      try { fs.unlinkSync(path.join(dir, dateKey + suf)); removed++ } catch { /* ignore */ }
    }
    try { this.catalog.prepare('DELETE FROM daily_stats WHERE local_date = ?').run(dateKey) } catch { /* ignore */ }
    try { this.catalog.prepare('DELETE FROM app_usage_segments WHERE local_date = ?').run(dateKey) } catch { /* ignore */ }
    if (wasOpen) this.openDay(new Date())
    return removed
  }

  clearRange(dateKeys) {
    let files = 0
    for (const dk of dateKeys) files += this.deleteDayShard(dk)
    return { days: dateKeys.length, files }
  }

  clearAll() {
    const keys = this.listDayKeys()
    try { if (this.day) this.day.close() } catch { /* ignore */ }
    this.day = null
    this.dayDate = null
    try { this.catalog.prepare('DELETE FROM daily_stats').run() } catch { /* ignore */ }
    try { this.catalog.prepare('DELETE FROM app_usage_segments').run() } catch { /* ignore */ }
    let files = 0
    try {
      const root = path.join(this.dataDir, 'days')
      for (const y of fs.readdirSync(root)) {
        const ydir = path.join(root, y)
        if (!fs.statSync(ydir).isDirectory()) continue
        for (const f of fs.readdirSync(ydir)) {
          if (/\.sqlite(-wal|-shm)?$/.test(f)) { try { fs.unlinkSync(path.join(ydir, f)); files++ } catch { /* ignore */ } }
        }
      }
    } catch { /* ignore */ }
    this.openDay(new Date())
    return { days: keys.length, files }
  }

  cleanupOld(retentionDays) {
    if (!retentionDays || retentionDays <= 0) return { days: 0, files: 0 }
    const cutoff = localDateKey(Date.now() - retentionDays * 86400000, this.tzOffsetMin)
    const stale = this.listDayKeys().filter((k) => k < cutoff)
    const res = this.clearRange(stale)
    try { this.catalog.prepare('DELETE FROM app_usage_segments WHERE local_date < ?').run(cutoff) } catch { /* ignore */ }
    return res
  }

  writeUsageSegment(seg) {
    this.catalog.prepare('INSERT INTO app_usage_segments (local_date, app_key, kind, policy, confidence, start_utc_ms, end_utc_ms, active_ms, strong_ms, interaction_count) VALUES (?,?,?,?,?,?,?,?,?,?)')
      .run(seg.local_date, seg.app_key, seg.kind, seg.policy, seg.confidence, seg.start_utc_ms, seg.end_utc_ms, seg.active_ms, seg.strong_ms, seg.interaction_count)
  }

  usageSegmentsFor(dateKey) {
    return this.catalog.prepare('SELECT * FROM app_usage_segments WHERE local_date = ? ORDER BY start_utc_ms').all(dateKey)
  }

  usageTotalsFor(dateKey) {
    const rows = this.catalog.prepare('SELECT app_key, kind, sum(end_utc_ms - start_utc_ms) fg_ms, sum(active_ms) a_ms, sum(strong_ms) s_ms, sum(interaction_count) it, count(*) n FROM app_usage_segments WHERE local_date = ? GROUP BY app_key, kind').all(dateKey)
    let foregroundMs = 0, foregroundActiveMs = 0, strongMs = 0, unknownMs = 0
    const apps = new Map()
    for (const r of rows) {
      if (r.app_key === null) { unknownMs += r.fg_ms; continue }
      const m = apps.get(r.app_key) || { appKey: r.app_key, foregroundMs: 0, foregroundActiveMs: 0, strongMs: 0, interactions: 0, segments: 0 }
      m.foregroundMs += r.fg_ms; m.foregroundActiveMs += r.a_ms; m.strongMs += r.s_ms; m.interactions += r.it; m.segments += r.n
      apps.set(r.app_key, m)
    }
    for (const a of apps.values()) { foregroundMs += a.foregroundMs; foregroundActiveMs += a.foregroundActiveMs; strongMs += a.strongMs }
    return {
      date: dateKey, foregroundMs, foregroundActiveMs, strongMs, unknownMs,
      apps: Array.from(apps.values()).sort((x, y) => y.foregroundActiveMs - x.foregroundActiveMs),
    }
  }

  upsertAppRegistry(appKey, processName, exePath) {
    if (!appKey || !processName || /^pid-\d+$/i.test(String(processName))) return
    const now = Date.now()
    this.catalog.prepare('INSERT INTO app_registry (app_key, process_name, exe_path, friendly_name, identity_strength, first_seen_utc_ms, last_seen_utc_ms) VALUES (?,?,?,?,?,?,?) ON CONFLICT(app_key) DO UPDATE SET last_seen_utc_ms = excluded.last_seen_utc_ms').run(appKey, processName, exePath, processName, exePath ? 'strong' : 'weak', now, now)
  }

  setState(k, v) {
    this.catalog.prepare('INSERT INTO service_state (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').run(k, String(v))
  }
  getState(k) {
    const r = this.catalog.prepare('SELECT v FROM service_state WHERE k = ?').get(k)
    return r ? r.v : null
  }

  close() {
    try { if (this.day) this.day.close() } catch { /* ignore */ }
    try { this.catalog.close() } catch { /* ignore */ }
  }
}

