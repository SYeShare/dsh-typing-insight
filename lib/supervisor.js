/**
 * Service supervisor (M0): lazily spawns the typing-insight-service child
 * process, performs the versioned JSON-RPC/JSONL hello handshake and answers
 * status requests. Never blocks the DSH event loop.
 */
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { randomBytes } from 'node:crypto'
import path from 'node:path'
import fs from 'node:fs'
import os from 'node:os'
import { fileURLToPath } from 'node:url'

const PROTOCOL_VERSION = '1.0'
const HELLO_TIMEOUT_MS = 5000
const STATUS_TIMEOUT_MS = 3000
const SHUTDOWN_GRACE_MS = 5000

const __dirname = path.dirname(fileURLToPath(import.meta.url))

export function createSupervisor(ctx) {
  // AD-010: 数据根目录 = <DSH_HOME>/data/typing-insight；桌面版 DSH_HOME 未注入时用 %USERPROFILE%\.dsh
  const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
  const dataDir = path.join(home, 'data', 'typing-insight')
  const serviceEntry = path.join(__dirname, 'service-main.js')

  let child = null
  let seq = 0
  const pending = new Map()
  let ready = false
  let state = 'not-started'
  let lastError = null
  const token = randomBytes(32).toString('hex')

  function ensureDir() {
    try { fs.mkdirSync(dataDir, { recursive: true }) } catch { /* best effort */ }
  }

  function handleLine(line) {
    let msg
    try { msg = JSON.parse(line) } catch { return }
    if (msg.id && pending.has(msg.id)) {
      const entry = pending.get(msg.id)
      clearTimeout(entry.timer)
      pending.delete(msg.id)
      entry.resolve(msg)
    } else if (msg.method === 'fault.raised' && msg.params) {
      lastError = msg.params.code || 'FAULT'
      state = 'faulted'
    }
  }

  function start() {
    if (child) return
    ensureDir()
    state = 'starting'
    ready = false
    child = spawn(process.execPath, [serviceEntry], {
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: '1',
        TYPING_INSIGHT_TOKEN: token,
        TYPING_INSIGHT_DATA_DIR: dataDir,
      },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    })
    const rl = createInterface({ input: child.stdout })
    rl.on('line', handleLine)
    child.stderr.on('data', (chunk) => {
      if (ctx && ctx.logger && ctx.logger.debug) {
        ctx.logger.debug('typing-insight service stderr: ' + String(chunk).slice(0, 300))
      }
    })
    child.on('exit', (code) => {
      ready = false
      child = null
      state = code === 0 ? 'stopped' : 'failed'
      lastError = state === 'failed' ? ('service exited code ' + code) : null
    })
  }

  function request(method, params, timeoutMs) {
    start()
    const id = String(++seq)
    const req = { jsonrpc: '2.0', id, method, params: params || {}, meta: { protocol: PROTOCOL_VERSION, deadlineMs: timeoutMs } }
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        pending.delete(id)
        resolve({ error: { code: 'TIMEOUT' } })
      }, timeoutMs)
      pending.set(id, { resolve, timer })
      try {
        child.stdin.write(JSON.stringify(req) + '\n')
      } catch {
        clearTimeout(timer)
        pending.delete(id)
        resolve({ error: { code: 'SERVICE_UNAVAILABLE' } })
      }
    })
  }

  async function handshakeIfNeeded() {
    if (!ready) await handshake()
    return ready
  }
  async function handshake() {
    const res = await request('hello', { token, version: '0.1.0' }, HELLO_TIMEOUT_MS)
    if (res && res.result && res.result.protocol === PROTOCOL_VERSION) {
      ready = true
      state = 'running'
    } else {
      ready = false
      state = 'failed'
      lastError = 'hello failed: ' + (res && res.error ? res.error.code : 'unknown')
    }
    return ready
  }

  return {
    dataDir,
    async status() {
      if (!ready) {
        if (!(await handshake())) {
          return {
            version: '0.1.0', state, captureEnabled: false, dataDir,
            protocol: PROTOCOL_VERSION, message: lastError || '服务不可用',
          }
        }
      }
      const res = await request('status.get', {}, STATUS_TIMEOUT_MS)
      const r = res && res.result ? res.result : {}
      const result = {
        version: '0.1.0',
        codeVersion: r.codeVersion || null,
        state: res && res.error ? 'degraded' : r.state || state,
        captureEnabled: Boolean(r.captureEnabled),
        hookActive: Boolean(r.hookActive),
        uiaOnline: Boolean(r.uiaOnline),
        gate: r.gate || null,
        paused: Boolean(r.paused),
        authorized: r.authorized !== false,
        retentionDays: typeof r.retentionDays === 'number' ? r.retentionDays : null,
        lastCleanupAt: r.lastCleanupAt || null,
        keysToday: typeof r.keysToday === 'number' ? r.keysToday : 0,
        keysOnlyToday: typeof r.keysOnlyToday === 'number' ? r.keysOnlyToday : 0,
        keysBuffered: typeof r.keysBuffered === 'number' ? r.keysBuffered : 0,
        keysDropped: typeof r.keysDropped === 'number' ? r.keysDropped : 0,
        lastCaptureAt: r.lastCaptureAt || null,
        hotkey: r.hotkey || 'none',
        keysByApp: r.keysByApp || {},
        textToday: typeof r.textToday === 'number' ? r.textToday : 0,
        redactionToday: typeof r.redactionToday === 'number' ? r.redactionToday : 0,
        todayStats: r.todayStats || null,
        usageToday: r.usageToday || null,
        dbSizeBytes: typeof r.dbSizeBytes === 'number' ? r.dbSizeBytes : 0,
        foreground: r.foreground || null,
        config: r.config || null,
        dataDir: r.dataDir || dataDir,
        protocol: PROTOCOL_VERSION,
        servicePid: r.pid != null ? r.pid : null,
      }
      if (res && res.error) result.message = 'status error: ' + res.error.code
      else if (r.message) result.message = r.message
      return result
    },
    async pause() {
      await handshakeIfNeeded()
      const res = await request('capture.pause', {}, STATUS_TIMEOUT_MS)
      return res && res.result ? res.result : { ok: false, error: res && res.error ? res.error.code : 'UNKNOWN' }
    },
    async resume() {
      await handshakeIfNeeded()
      const res = await request('capture.resume', {}, STATUS_TIMEOUT_MS)
      return res && res.result ? res.result : { ok: false, error: res && res.error ? res.error.code : 'UNKNOWN' }
    },
    async clear(date) {
      await handshakeIfNeeded()
      const res = await request('data.clear', date ? { date } : {}, 20000)
      if (res && res.error) return { error: res.error.code }
      return res && res.result ? res.result : { error: 'SERVICE_UNAVAILABLE' }
    },
    async maintenance() {
      await handshakeIfNeeded()
      const res = await request('maintenance.run', {}, STATUS_TIMEOUT_MS)
      if (res && res.error) return { error: res.error.code }
      return res && res.result ? res.result : { error: 'SERVICE_UNAVAILABLE' }
    },
    async situation(cursor, windowMinutes) {
      await handshakeIfNeeded()
      const res = await request('situation.live', { cursor: typeof cursor === 'number' ? cursor : 0, windowMinutes: [15, 30, 60].includes(Number(windowMinutes)) ? Number(windowMinutes) : 60 }, 8000)
      if (res && res.error) return { error: res.error.code }
      return res && res.result ? res.result : { error: 'SERVICE_UNAVAILABLE' }
    },
    async usageDay(date) {
      await handshakeIfNeeded()
      const res = await request('usage.day', date ? { date } : {}, 15000)
      if (res && res.error) return { error: res.error.code }
      return res && res.result ? res.result : { error: 'SERVICE_UNAVAILABLE' }
    },
    async applyConfig(cfg) {
      await handshakeIfNeeded()
      const res = await request('config.apply', { config: cfg }, STATUS_TIMEOUT_MS)
      return res && res.result ? res.result : { ok: false, error: res && res.error ? res.error.code : 'UNKNOWN' }
    },
    async getConfig() {
      await handshakeIfNeeded()
      const res = await request('config.get', {}, STATUS_TIMEOUT_MS)
      return res && res.result ? res.result : null
    },
    async dayStats(date) {
      await handshakeIfNeeded()
      const res = await request('stats.day', { date }, 10000)
      if (res && res.error) return { error: res.error.code }
      return res && res.result ? res.result : { error: 'SERVICE_UNAVAILABLE' }
    },
    async weekReport(offset) {
      await handshakeIfNeeded()
      const res = await request('report.week', { offset: offset || 0 }, 30000)
      if (res && res.error) return { error: res.error.code }
      return res && res.result ? res.result : { error: 'SERVICE_UNAVAILABLE' }
    },
    async runAnalysis(arg) {
      await handshakeIfNeeded()
      const res = await request('analysis.run', { date: arg && arg.date, }, 60000)
      if (res && res.error) return { error: res.error.code }
      return res && res.result ? res.result : { error: 'SERVICE_UNAVAILABLE' }
    },
    async appsList() {
      await handshakeIfNeeded()
      const res = await request('apps.list', {}, STATUS_TIMEOUT_MS)
      if (res && res.error) return { error: res.error.code }
      return res && res.result ? res.result : { error: 'SERVICE_UNAVAILABLE' }
    },
    async runExport(date, format) {
      await handshakeIfNeeded()
      const res = await request('export.run', { date, format: format || 'md' }, 60000)
      if (res && res.error) return { error: res.error.code }
      return res && res.result ? res.result : { error: 'SERVICE_UNAVAILABLE' }
    },
    shutdown() {
      if (!child) return
      try {
        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 'shutdown', method: 'shutdown', params: {} }) + '\n')
      } catch { /* ignore */ }
      const t = setTimeout(() => { try { child.kill() } catch { /* ignore */ } }, SHUTDOWN_GRACE_MS)
      if (t.unref) t.unref()
    },
  }
}
