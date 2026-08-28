/**
 * typing-insight-service (M2): 全局键盘钩子 + 前台跟踪 + 范围过滤 + UIA 密码门 +
 * 文本 diff + 脱敏 + SQLite 落盘（catalog + 每日分片）。
 * 隐私门顺序（AD-018）：总开关/暂停 → 应用范围 → UIA IsPassword → 脱敏。
 */
import { createInterface } from 'node:readline'
import { createRequire } from 'node:module'
import { spawn, spawnSync } from 'node:child_process'
import { randomBytes, createHash } from 'node:crypto'
import path from 'node:path'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { redactText, tailCarry } from './redactor.js'
import { stripPinyin } from './pinyin.js'
import { extractAdded, isPasteSuspect } from './diff.js'
import { createActivityClock, localDayKeyOf } from './activity.js'
import { Storage, countUnits } from './storage.js'
import { analyzeDocs, extractiveSummary } from './analysis.js'
import { renderMarkdown, renderJson, renderCsv, writeAtomic } from './export.js'

const require = createRequire(import.meta.url)
const NL = String.fromCharCode(10)
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const VENDOR = path.join(__dirname, '..', 'vendor')

const PROTOCOL_VERSION = '1.0'
const CODE_VERSION = '1.0.0-rc.3'
const TOKEN = process.env.TYPING_INSIGHT_TOKEN || ''
const DATA_DIR = process.env.TYPING_INSIGHT_DATA_DIR || ''
const UIA_EXE = process.env.TYPING_INSIGHT_UIA_EXE || path.join(__dirname, '..', 'native', 'win32-x64', 'typing-insight-uia.exe')
const DEBUG = process.env.TYPING_INSIGHT_DEBUG === '1'
const UIA_DISABLED = process.env.TYPING_INSIGHT_UIA_DISABLED === '1'
const BUFFER_MAX = 10000

const MODIFIER_KEYCODES = new Set([29, 42, 54, 56, 91, 92, 93, 97, 100, 125, 126, 127, 128, 129])
const instanceId = randomBytes(16).toString('hex')
const startedAt = new Date()

let authed = false
let shuttingDown = false

// ---- 配置 ----
let config = { enabled: true, paused: false, authorized: false, scope: { mode: 'whitelist', rules: [] }, analysis: { maxTopics: 5, summaryLength: 200 }, export: { directory: null }, retentionDays: 90, usageTracking: { enabled: true, idleTimeoutSeconds: 180, heartbeatSeconds: 5, strongInteractionWindowSeconds: 30, perAppPolicies: [] }, hotkey: 'none' }
const HOTKEY_PRESETS = {
  none: null,
  'ctrl-alt-shift-p': { mods: ['ctrl', 'alt', 'shift'], keycode: 25 },
  'ctrl-alt-shift-l': { mods: ['ctrl', 'alt', 'shift'], keycode: 38 },
}
function configPath() { return path.join(DATA_DIR, 'config.json') }
function loadConfig() {
  try {
    const parsed = JSON.parse(fs.readFileSync(configPath(), 'utf-8'))
    if (parsed && typeof parsed === 'object') {
      config = {
        enabled: parsed.enabled !== false,
        paused: Boolean(parsed.paused),
        scope: { mode: parsed.scope && parsed.scope.mode === 'blacklist' ? 'blacklist' : 'whitelist', rules: Array.isArray(parsed.scope && parsed.scope.rules) ? parsed.scope.rules : [] },
        analysis: { maxTopics: parsed.analysis && typeof parsed.analysis.maxTopics === 'number' ? parsed.analysis.maxTopics : 5, summaryLength: parsed.analysis && typeof parsed.analysis.summaryLength === 'number' ? parsed.analysis.summaryLength : 200 },
        export: { directory: parsed.export && typeof parsed.export.directory === 'string' ? parsed.export.directory : null },
        retentionDays: [7, 30, 90, 365, 0].includes(Number(parsed.retentionDays)) ? Number(parsed.retentionDays) : 90,
        usageTracking: mergeUsageTracking(parsed.usageTracking),
        hotkey: typeof parsed.hotkey === 'string' && HOTKEY_PRESETS[parsed.hotkey] ? parsed.hotkey : 'none',
        authorized: parsed.authorized !== false,
      }
    }
  } catch { /* 默认值 */ }
}
function mergeUsageTracking(u) {
  const d = { enabled: true, idleTimeoutSeconds: 180, heartbeatSeconds: 5, strongInteractionWindowSeconds: 30, perAppPolicies: [] }
  if (!u || typeof u !== 'object') return d
  return {
    enabled: u.enabled !== false,
    idleTimeoutSeconds: [60, 180, 300].includes(Number(u.idleTimeoutSeconds)) ? Number(u.idleTimeoutSeconds) : 180,
    heartbeatSeconds: 5,
    strongInteractionWindowSeconds: typeof u.strongInteractionWindowSeconds === 'number' && u.strongInteractionWindowSeconds > 0 ? u.strongInteractionWindowSeconds : 30,
    perAppPolicies: Array.isArray(u.perAppPolicies) ? u.perAppPolicies.filter((p) => p && p.appKey && ['standard', 'foreground', 'excluded'].includes(p.policy)) : [],
  }
}
function saveConfig() {
  try { fs.mkdirSync(DATA_DIR, { recursive: true }) } catch { /* ignore */ }
  try { fs.writeFileSync(configPath(), JSON.stringify(config, null, 2)) } catch { /* ignore */ }
}

// ---- 范围策略（DD-010）----
function normPath(p) { return String(p || '').toLowerCase().replace(/\\/g, '/') }
function appKeyOf(p) { return p ? ('sha256:' + createHash('sha256').update(normPath(p)).digest('hex').slice(0, 32)) : null }
function matchRule(rule, app) {
  const pattern = String(rule.pattern || '').toLowerCase()
  if (!pattern) return null
  if (rule.matchType === 'path') return normPath(app.path) === pattern ? rule : null
  if (rule.matchType === 'process') return String(app.processName || '').toLowerCase() === pattern ? rule : null
  return null
}
function scopeAllows(app) {
  if (!config.enabled || config.paused) return false
  if (!app || !app.path) return false
  let decision = null
  for (const rule of config.scope.rules) {
    const r = matchRule(rule, app)
    if (!r) continue
    if (decision === null) decision = r
    else if (decision.matchType !== r.matchType) { if (r.matchType === 'path' && decision.matchType === 'process') decision = r }
    else if (decision.action === 'allow' && r.action === 'deny') decision = r
  }
  if (config.scope.mode === 'whitelist') return Boolean(decision && decision.action === 'allow')
  return !(decision && decision.action === 'deny')
}

// ---- pid → 应用信息缓存 ----
const pidCache = new Map()
const textUnsupportedByApp = new Map() // appKey -> { reason, windowClass, since }
const unsupportedVersionCache = new Map() // processName(lower) -> reason|null
// 文本采集支持性判定：优先焦点实证（Qt 类名 + ime 源），微信系按文件版本判定（>=4 为 MMUI 封闭渲染）
function unsupportedReasonFor(app) {
  if (!app) return null
  if (app.appKey && textUnsupportedByApp.has(app.appKey)) return textUnsupportedByApp.get(app.appKey).reason
  const pn = String(app.processName || '').toLowerCase()
  if (pn !== 'weixin.exe' && pn !== 'wechat.exe') return null
  if (unsupportedVersionCache.has(pn)) return unsupportedVersionCache.get(pn)
  let reason = null
  try {
    const ps = "Add-Type -Namespace TiWin32 -Name N3 -MemberDefinition '[DllImport(\"user32.dll\")] public static extern IntPtr GetForegroundWindow();'; $i = Get-Item -LiteralPath '" + String(app.path || '').replace(/'/g, "''") + "' -ErrorAction SilentlyContinue; if ($i) { Write-Output $i.VersionInfo.FileVersion }"
    const res = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', ps], { encoding: 'utf8', windowsHide: true, timeout: 5000 })
    const v = String(res.stdout || '').trim()
    const m = /^(\d+)/.exec(v)
    reason = m && parseInt(m[1], 10) >= 4 ? 'unsupported_mmui_text' : null
  } catch { reason = null }
  unsupportedVersionCache.set(pn, reason)
  return reason
}
function appInfoForPid(pid) {
  if (!pid) return null
  const hit = pidCache.get(pid)
  if (hit) return hit
  let info = null
  try {
    const ps = "Add-Type -Namespace TiWin32 -Name N2 -MemberDefinition '[DllImport(\"user32.dll\")] public static extern IntPtr GetForegroundWindow();'; $p = Get-Process -Id " + pid + " -ErrorAction SilentlyContinue; if ($p) { Write-Output $p.Path }"
    const res = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', ps], { encoding: 'utf8', windowsHide: true, timeout: 4000 })
    const p = String(res.stdout || '').trim().split(String.fromCharCode(10)).map((s2) => s2.trim()).pop()
    if (p && /^[A-Za-z]:/.test(p)) info = { path: p, processName: path.basename(p), appKey: appKeyOf(p) }
  } catch { /* ignore */ }
  if (!info) info = { path: null, processName: 'pid-' + pid, appKey: null }
  pidCache.set(pid, info)
  return info
}

// ---- 前台跟踪（PowerShell 2Hz）----
let fgChild = null
let fg = { hwnd: 0, pid: 0, path: null, appKey: null, processName: null, updatedAt: 0 }
const FG_SCRIPT = "Add-Type -Namespace TiWin32 -Name Native -MemberDefinition '[DllImport(\"user32.dll\")] public static extern IntPtr GetForegroundWindow(); [DllImport(\"user32.dll\")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid); [DllImport(\"user32.dll\")] public static extern bool GetWindowRect(IntPtr h, out RECT r); [DllImport(\"user32.dll\")] public static extern IntPtr MonitorFromWindow(IntPtr h, uint f); [DllImport(\"user32.dll\")] public static extern bool GetMonitorInfoW(IntPtr h, ref MONITORINFO mi); [DllImport(\"user32.dll\", EntryPoint=\"GetWindowLongPtrW\")] public static extern IntPtr GetWindowLongPtr(IntPtr h, int i); public struct RECT { public int l, t, r, b; } public struct MONITORINFO { public int cbSize; public RECT rcMonitor; public RECT rcWork; public int dwFlags; } public static bool IsFullscreenExclusive(IntPtr h) { if (h == IntPtr.Zero) return false; RECT r; if (!GetWindowRect(h, out r)) return false; var mi = new MONITORINFO(); mi.cbSize = System.Runtime.InteropServices.Marshal.SizeOf(typeof(MONITORINFO)); IntPtr mon = MonitorFromWindow(h, 2); if (mon == IntPtr.Zero || !GetMonitorInfoW(mon, ref mi)) return false; if (r.l != mi.rcMonitor.l || r.t != mi.rcMonitor.t || r.r != mi.rcMonitor.r || r.b != mi.rcMonitor.b) return false; long st = GetWindowLongPtr(h, -16).ToInt64(); return (st & 0x00C00000) == 0; }'; $cache = @{}; while ($true) { $h = [TiWin32.Native]::GetForegroundWindow(); $pid0 = 0; [TiWin32.Native]::GetWindowThreadProcessId($h, [ref]$pid0) | Out-Null; if ($h -eq [IntPtr]::Zero) { [Console]::Out.WriteLine('{\"hwnd\":0,\"pid\":0,\"path\":null,\"fullscreen\":false}') } else { if (-not $cache.ContainsKey($pid0)) { $proc = Get-Process -Id $pid0 -ErrorAction SilentlyContinue; $cache[$pid0] = if ($proc) { $proc.Path } else { $null } }; $p = $cache[$pid0]; $fs = [TiWin32.Native]::IsFullscreenExclusive($h); $j = '{\"hwnd\":' + $h.ToInt64() + ',\"pid\":' + $pid0 + ',\"path\":' + (ConvertTo-Json $p -Compress) + ',\"fullscreen\":' + ($fs ? 'true' : 'false') + '}'; [Console]::Out.WriteLine($j) }; Start-Sleep -Milliseconds 500 }"
function startForegroundTracker() {
  if (fgChild) return
  try {
    fgChild = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', FG_SCRIPT], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true })
    const rl = createInterface({ input: fgChild.stdout })
    rl.on('line', (line) => {
      try {
        const m = JSON.parse(line)
        const info = m.path ? { path: m.path, processName: path.basename(m.path), appKey: appKeyOf(m.path) } : null
        fg = { hwnd: m.hwnd || 0, pid: m.pid || 0, path: info ? info.path : null, appKey: info ? info.appKey : null, processName: info ? info.processName : null, updatedAt: Date.now() }
        fgFullscreen = m.fullscreen === true
        situationPushCurrent()
        if (info && m.pid) pidCache.set(m.pid, info)
      } catch { /* ignore */ }
    })
    fgChild.on('exit', () => { fgChild = null })
  } catch { fgChild = null }
}
function stopForegroundTracker() { try { if (fgChild) fgChild.kill() } catch { /* ignore */ } fgChild = null }

// ---- 键盘钩子 ----
let hook = null
let hookActive = false
let hookError = null
const stagedKeys = []
let keysToday = 0
let keysOnlyToday = 0
let fgFullscreen = false
let keysDropped = 0
const keysByApp = new Map()
const segments = new Map()
function segmentFor(appKey, ts) {
  let s = segments.get(appKey)
  if (!s || ts - s.lastTs > 60000) { s = { id: randomBytes(8).toString('hex'), lastTs: ts }; segments.set(appKey, s) }
  s.lastTs = ts
  return s.id
}
function startHook() {
  if (hookActive) return
  try {
    if (!hook) {
      const mod = require(path.join(VENDOR, 'uiohook-napi', 'dist', 'index.js'))
      hook = mod.uIOhook
      hook.on('keydown', (e) => { try { onKey(e) } catch { /* never throw */ } })
    }
    hook.start()
    hookActive = true
    hookError = null
  } catch (err) {
    hookActive = false
    hookError = String(err && err.message ? err.message : err)
  }
}
function stopHook() { try { if (hookActive && hook) hook.stop() } catch { /* ignore */ } hookActive = false }
let lastHotkeyToggleAt = 0
function matchMods(e, mods) {
  const want = { ctrl: mods.includes('ctrl'), alt: mods.includes('alt'), shift: mods.includes('shift'), meta: mods.includes('meta') }
  return Boolean(e.ctrlKey) === want.ctrl && Boolean(e.altKey) === want.alt && Boolean(e.shiftKey) === want.shift && Boolean(e.metaKey) === want.meta
}
function togglePauseByHotkey() {
  config.paused = !config.paused
  saveConfig()
  situationPushCurrent()
  if (config.paused) {
    // 软暂停：钩子保留以监听恢复热键；前台/UIA 与文本门关闭
    stopForegroundTracker(); stopUia(); setGate('unknown', null); dropStagedKeys()
  } else {
    if (config.enabled) { startForegroundTracker(); startUia() }
  }
}
let activityFgApp = null
function keyDrop(reason) {
  if (!DEBUG) return
  try { fs.appendFileSync(path.join(DATA_DIR, 'key-drop.log'), JSON.stringify({ ts: Date.now(), reason, gate: gate.state, fg: fg.path, actFg: activityFgApp && activityFgApp.path }) + String.fromCharCode(10)) } catch { /* ignore */ }
}
function onKey(e) {
  if (!e.isRepeat) {
    const preset = HOTKEY_PRESETS[config.hotkey] || null
    if (preset && e.keycode === preset.keycode && matchMods(e, preset.mods)) {
      const now = Date.now()
      if (now - lastHotkeyToggleAt > 800) { lastHotkeyToggleAt = now; togglePauseByHotkey() }
      return
    }
  }
  if (config.paused) { keyDrop('paused'); return } // 软暂停期间仅监听恢复热键
  if (MODIFIER_KEYCODES.has(e.keycode)) return
  const app = (activityFgApp && activityFgApp.path) ? activityFgApp : { path: fg.path, processName: fg.processName }
  if (!scopeAllows(app)) { keyDrop('scope'); return }
  if (gate.state !== 'ok') { keyDrop('gate'); return } // 密码门 fail-closed
  keysToday++
  usageInteractions++
  const sb0 = situationBucketFor(Date.now())
  if (sb0) sb0.keyCount++
  const appKey = (activityFgApp && activityFgApp.appKey) || fg.appKey || 'unknown'
  const keysOnly = fgFullscreen || !(currentControl && currentControl.hasText)
  if (keysOnly) keysOnlyToday++
  keysByApp.set(appKey, (keysByApp.get(appKey) || 0) + 1)
  recentKeys.push({ ts: Date.now(), appKey, keycode: e.keycode })
  if (recentKeys.length > 500) recentKeys.splice(0, recentKeys.length - 500)
  stagedKeys.push({
    event_uuid: randomBytes(12).toString('hex'),
    ts_utc_ms: Date.now(), event_type: 1, key_code: e.keycode, modifiers: 0, is_repeat: 0,
    app_key: appKey, capture_mode: keysOnly ? 2 : 1,
    active_segment_id: segmentFor(appKey, Date.now()),
  })
  if (stagedKeys.length > BUFFER_MAX) { stagedKeys.splice(0, stagedKeys.length - BUFFER_MAX); keysDropped++; const sbd = situationBucketFor(Date.now()); if (sbd) sbd.droppedKeyCount++ }
}
let lastCaptureAt = null
function markCapture(ts) {
  if (!ts) return
  if (!lastCaptureAt || ts > lastCaptureAt) {
    lastCaptureAt = ts
    try { if (storage) storage.setState('last_capture_utc_ms', String(ts)) } catch { /* ignore */ }
  }
}
function flushStagedKeys() {
  if (!stagedKeys.length || !storage) return
  const batch = stagedKeys.splice(0, stagedKeys.length)
  try {
    const n = storage.appendKeyEvents(batch)
    if (n > 0) markCapture(batch[batch.length - 1].ts_utc_ms)
  } catch { stagedKeys.unshift.apply(stagedKeys, batch) }
}
function dropStagedKeys() { stagedKeys.length = 0 }

// ---- UIA 辅助进程 ----
let uiaChild = null
let uiaOnline = false
let uiaFault = null
let uiaRetryAt = 0
let gate = { state: 'unknown', controlId: null, since: Date.now() }
let uiaSnapCount = 0
let lastUiaHealth = null
let currentControl = null
const baseline = new Map()
const carryTail = new Map()
const recentKeys = []
let textToday = 0
let redactionToday = 0
let debugInject = false

function setGate(state, controlId) {
  gate = { state, controlId: controlId || null, since: Date.now() }
  if (state !== 'ok') dropStagedKeys()
  situationPushCurrent()
}
function startUia() {
  if (UIA_DISABLED || uiaChild) return
  try {
    const child = spawn(UIA_EXE, [], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    child.on('error', () => { if (uiaChild === child) { uiaChild = null; uiaOnline = false; setGate('unknown', null); uiaRetryAt = Date.now() + 5000 } })
    uiaChild = child
    const rl = createInterface({ input: child.stdout })
    rl.on('line', (line) => {
      let msg
      try { msg = JSON.parse(line) } catch { return }
      if (msg.id) { if (uiaChild === child) { uiaOnline = true; uiaFault = null } return }
      if (uiaChild === child) handleUiaEvent(msg)
    })
    // 竞态防护：只有仍是当前子进程时才重置状态
    child.on('exit', () => {
      if (uiaChild !== child) return
      uiaChild = null; uiaOnline = false; setGate('unknown', null); uiaRetryAt = Date.now() + 5000
    })
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'hello', params: {} }) + NL)
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'watch.start', params: {} }) + NL)
  } catch (err) {
    uiaFault = String(err && err.message ? err.message : err)
  }
}
function handleUiaEvent(msg) {
  const p = msg.params || {}
  if (msg.method === 'focus.changed') {
    try {
      fs.writeFileSync(path.join(DATA_DIR, 'uia-focus.json'), JSON.stringify(p))
      const logPath = path.join(DATA_DIR, 'uia-focus.log')
      const line = JSON.stringify({ ts: p.tsUtcMs, pid: p.pid, textSource: p.textSource, textPattern: p.textPattern, isPassword: p.isPassword, windowClass: p.windowClass || null }) + String.fromCharCode(10)
      fs.appendFileSync(logPath, line)
      const st2 = fs.statSync(logPath)
      if (st2.size > 200000) { const tail = fs.readFileSync(logPath, 'utf8').slice(-100000); fs.writeFileSync(logPath, tail) }
    } catch { /* ignore */ }
    const isPwd = p.isPassword
    if (isPwd !== false) {
      setGate('blocked', p.controlId)
      currentControl = { controlId: p.controlId, hasText: false, appInfo: null, isPassword: isPwd }
      baseline.delete(p.controlId)
      carryTail.delete(p.controlId)
      return
    }
    currentControl = { controlId: p.controlId, hasText: p.textPattern === 'available' && p.textSource !== 'ime', appInfo: appInfoForPid(p.windowPid || p.pid), isPassword: false }
    situationPushCurrent()
    if (p.textSource === 'ime' && String(p.windowClass || '').indexOf('Qt') === 0 && currentControl.appInfo && currentControl.appInfo.appKey) {
      textUnsupportedByApp.set(currentControl.appInfo.appKey, { reason: 'unsupported_mmui_text', windowClass: p.windowClass, since: Date.now() })
    }
    if (currentControl.appInfo && storage) storage.upsertAppRegistry(currentControl.appInfo.appKey, currentControl.appInfo.processName, currentControl.appInfo.path)
    setGate('ok', p.controlId)
    return
  }
  if (msg.method === 'password.changed') {
    if (p.state === 'password') { setGate('blocked', p.controlId); baseline.delete(p.controlId); carryTail.delete(p.controlId) }
    return
  }
  if (msg.method === 'text.snapshot') {
    uiaSnapCount++
    if (DEBUG) {
      try {
        fs.appendFileSync(path.join(DATA_DIR, 'uia-snap.log'), JSON.stringify({ ts: Date.now(), pid: p.pid, controlId: p.controlId, source: p.textPattern, composition: p.composition, windowStart: p.textWindowStart, selStart: p.selectionStart, selEnd: p.selectionEnd, debugReads: p.debugReads, text: p.text }) + String.fromCharCode(10))
      } catch { /* ignore */ }
    }
    onSnapshot(p); return
  }
  if (msg.method === 'health') {
    lastUiaHealth = p
    lastHealth = p
    lastHealthTs = Date.now()
    if (p.fgFullscreen === true || p.fgFullscreen === false) { fgFullscreen = p.fgFullscreen; situationPushCurrent() }
    if (p.fgPid) {
      const hap = appInfoForPid(p.fgPid)
      if (hap && hap.appKey && (!activityFgApp || activityFgApp.appKey !== hap.appKey)) activityFgApp = hap
    }
    try { fs.writeFileSync(path.join(DATA_DIR, 'uia-health.json'), JSON.stringify(p)) } catch { /* ignore */ }
    return
  }
  if (msg.method === 'activity.foreground') {
    try {
      if (p.fullscreen === true || p.fullscreen === false) fgFullscreen = p.fullscreen
      const app = appInfoForPid(p.pid)
      if (app && app.appKey) {
        activityFgApp = app
        if (activityClock && config.usageTracking && config.usageTracking.enabled !== false) activityClock.foreground(app.appKey, Date.now(), 'ok')
      }
    } catch { /* ignore */ }
    return
  }
  if (msg.method === 'activity.session') {
    try { if (activityClock) activityClock.session(Boolean(p.locked), Date.now()) } catch { /* ignore */ }
    return
  }
  if (msg.method === 'fault') { uiaFault = p.code || 'FAULT' }
}
function traceSnap(reason, extra) {
  try {
    const line = JSON.stringify({ ts: Date.now(), reason, controlId: (currentControl && currentControl.controlId) || null, extra: extra || null }) + String.fromCharCode(10)
    const tp = path.join(DATA_DIR, 'uia-trace.log')
    fs.appendFileSync(tp, line)
    const st2 = fs.statSync(tp)
    if (st2.size > 200000) fs.writeFileSync(tp, fs.readFileSync(tp, 'utf8').slice(-100000))
  } catch { /* ignore */ }
}
function onSnapshot(p) {
  if (!storage) { traceSnap('no-storage'); return }
  if (config.paused) { traceSnap('paused'); return }
  if (gate.state !== 'ok' || !currentControl) { traceSnap('gate', gate.state); return }
  if (p.controlId !== currentControl.controlId) { traceSnap('ctrl-mismatch', p.controlId); return }
  if (p.isPassword === true) { traceSnap('password'); return }
  const app = currentControl.appInfo
  if (!app || !app.path) { traceSnap('no-app'); return }
  if (!scopeAllows(app)) { traceSnap('scope-deny', app.processName); return }
  if (fgFullscreen) { traceSnap('fullscreen-keys-only'); return }
  if (p.composition === 'composing' && p.textPattern !== 'ime') { traceSnap('composing'); baseline.set(p.controlId, p.text); return }
  let prev = baseline.has(p.controlId) ? baseline.get(p.controlId) : null
  if (prev === null && !debugInject) {
    // 首快照吞文本竞态：控件刚发现时若近期有同应用按键且文本非空，按刚输入的内容 diff，而不是整段吞进 baseline
    const hotKeys = recentKeys.filter((k) => k.appKey === app.appKey)
    const hot = hotKeys.length > 0 && Date.now() - hotKeys[hotKeys.length - 1].ts <= 5000
    if (hot && p.text) { prev = ''; traceSnap('baseline-hot', { keys: hotKeys.length, textLen: p.text.length }) }
    else { baseline.set(p.controlId, p.text); traceSnap('no-added', 'baseline'); return }
  }
  baseline.set(p.controlId, p.text)
  const d = extractAdded(prev, p.text)
  if (!d.added) { traceSnap('no-added', d.kind); return }
  // 拼音组合态过滤（TSF 应用如 Chromium/Codex 的组合过程会在控件中短暂出现 pinyin 字母串）
  if (looksLikePinyinComposition(d.added)) { traceSnap('pinyin-drop'); return }
  const appKeys = recentKeys.filter((k) => k.appKey === app.appKey)
  if (!debugInject && isPasteSuspect(d.added, { count: appKeys.length, lastTs: appKeys.length ? appKeys[appKeys.length - 1].ts : 0 })) { traceSnap('paste-suspect', { keys: appKeys.length, app: app.path, appKey: app.appKey, lastKeyApp: recentKeys.length ? recentKeys[recentKeys.length - 1].appKey : null }); return }
  const carry = carryTail.get(p.controlId) || ''
  const rFull = redactText(carry + d.added)
  let stored = rFull.text
  let red = rFull
  let trimCarry = false
  if (carry) {
    const rAdded = redactText(d.added)
    if (rFull.count > rAdded.count) {
      // carry 参与了跨片段脱敏命中：存储脱敏后全文，并回裁上一条记录中的 carry 尾段（防重复计数）
      stored = rFull.text
      red = rFull
      trimCarry = true
    } else {
      // carry 与脱敏无关：只存新增部分，carry 不重复入库
      stored = rAdded.text
      red = rAdded
    }
  }
  // 拼音残留清理（紧邻中文/孤立的非词表拉丁串判为拼音；英文与代码标识符保留）
  const cleaned = stripPinyin(stored)
  const units = countUnits(cleaned.text)
  const cidHash = createHash('sha256').update(p.controlId).digest('hex').slice(0, 32)
  if (trimCarry) storage.trimLastTextTail(cidHash, carry)
  carryTail.set(p.controlId, tailCarry(cleaned.text, ''))
  if (units.units === 0 && red.count === 0) return
  const n2 = storage.appendTextRecords([{
    commit_uuid: randomBytes(12).toString('hex'),
    ts_start_utc_ms: p.tsUtcMs - 500, ts_end_utc_ms: p.tsUtcMs,
    app_key: app.appKey, control_id_hash: cidHash,
    text_plain: cleaned.text,
    input_units: units.units, cjk_chars: units.cjk, latin_words: units.latin,
    source: 1, confidence: p.composition === 'committed' ? 2 : 1,
    redaction_count: red.count, redaction_flags: red.flags,
    active_segment_id: segmentFor(app.appKey, Date.now()),
  }])
  if (n2 > 0) markCapture(p.tsUtcMs)
  const sbt = situationBucketFor(p.tsUtcMs)
  if (sbt) { sbt.inputUnits += units.units; sbt.textCommitCount++; sbt.redactionCount += red.count }
  situationBump()
  textToday += units.units
  redactionToday += red.count
}
function stopUia() {
  const child = uiaChild
  uiaChild = null
  uiaOnline = false
  if (!child) return
  try { child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 99, method: 'shutdown', params: {} }) + NL) } catch { /* ignore */ }
  // 延迟 kill 只针对本次停掉的子进程，避免误杀 resume 后新启动的 helper
  const t = setTimeout(() => { try { child.kill() } catch { /* ignore */ } }, 2000)
  if (t.unref) t.unref()
}

// ---- 存储 ----
let storage = null
let lastCleanupAt = null
function runRetention() {
  if (!storage) return { days: 0, files: 0 }
  try {
    const r = storage.cleanupOld(config.retentionDays)
    lastCleanupAt = Date.now()
    return r
  } catch (err) {
    console.error('retention cleanup failed:', String(err && err.message ? err.message : err))
    return { days: 0, files: 0, error: String(err && err.message ? err.message : err) }
  }
}
let activityClock = null
let lastHealthTs = 0
let lastHealth = null
let usageInteractions = 0
function usageWithOpen(dateKey) {
  const totals = storage.usageTotalsFor(dateKey)
  if (!activityClock || !storage) return totals
  const openSeg = activityClock.snapshot(Date.now())
  if (!openSeg || localDayKeyOf(openSeg.start_utc_ms) !== dateKey) return totals
  const fgMs = openSeg.end_utc_ms - openSeg.start_utc_ms
  let found = false
  for (const a of totals.apps) {
    if (a.appKey === openSeg.app_key) {
      a.foregroundMs += fgMs; a.foregroundActiveMs += openSeg.active_ms; a.strongMs += openSeg.strong_ms
      a.interactions += openSeg.interaction_count; a.segments += 1
      found = true
      break
    }
  }
  if (!found) totals.apps.push({ appKey: openSeg.app_key, foregroundMs: fgMs, foregroundActiveMs: openSeg.active_ms, strongMs: openSeg.strong_ms, interactions: openSeg.interaction_count, segments: 1 })
  totals.foregroundMs += fgMs; totals.foregroundActiveMs += openSeg.active_ms; totals.strongMs += openSeg.strong_ms
  totals.apps.sort((x, y) => y.foregroundActiveMs - x.foregroundActiveMs)
  totals.apps = totals.apps.map((a) => ({ ...a, name: appNameOf(a.appKey) }))
  return totals
}
function initActivity() {
  activityClock = null
  if (!storage) return
  activityClock = createActivityClock({
    store: { writeUsageSegment: (s) => { storage.writeUsageSegment(s); markCapture(s.end_utc_ms) }, setState: (k, v) => storage.setState(k, v) },
    heartbeatMs: 5000,
  })
  activityClock.configure(config.usageTracking)
  try {
    const lastStr = storage.getState('activity_last_utc_ms')
    const last = lastStr ? Number(lastStr) : 0
    const now = Date.now()
    if (last > 0 && now - last > Math.max(15000, 15000)) {
      storage.writeUsageSegment({ app_key: null, kind: 'gap', policy: 'none', confidence: 'degraded', start_utc_ms: last, end_utc_ms: now, active_ms: 0, strong_ms: 0, interaction_count: 0, local_date: localDayKeyOf(now) })
    }
  } catch { /* ignore */ }
}
function openStorage() { try { storage = new Storage(DATA_DIR) } catch { storage = null } }
function closeStorage() { try { if (storage) storage.close() } catch { /* ignore */ } storage = null }

// 拼音组合文本识别：仅含小写字母与撇号的片段（如 jie'xia'lai）视为组合过程，不计入
function looksLikePinyinComposition(text) {
  const s = String(text || '')
  if (s.length > 64) return false
  if (!/[a-z]/.test(s)) return false
  if (s.indexOf(String.fromCharCode(39)) >= 0) return true // 含撇号
  // 纯小写字母串且无空格/标点（拼音候选过程）
  return /^[a-z]{2,}$/.test(s.trim())
}

// ---- M3/M4：统计、分析、导出 ----
function dayDbPath(dateKey) {
  return path.join(DATA_DIR, 'days', dateKey.slice(0, 4), dateKey + '.sqlite')
}
function appNameOf(appKey) {
  try {
    if (!storage) return appKey
    const r = storage.catalog.prepare('SELECT friendly_name, process_name FROM app_registry WHERE app_key = ?').get(appKey)
    return r ? (r.friendly_name || r.process_name) : appKey
  } catch { return appKey }
}
function dayStatsFor(dateKey) {
  let db
  try {
    const Database2 = require(path.join(VENDOR, 'better-sqlite3', 'lib', 'index.js'))
    db = new Database2(dayDbPath(dateKey), { readonly: true })
  } catch { return null }
  try {
    const keyRows = db.prepare('SELECT app_key, count(*) c, min(ts_utc_ms) mn, max(ts_utc_ms) mx FROM key_events GROUP BY app_key').all()
    const keyOnlyRows = db.prepare('SELECT app_key, count(*) c FROM key_events WHERE capture_mode = 2 GROUP BY app_key').all()
    const textRows = db.prepare('SELECT app_key, sum(input_units) units, sum(cjk_chars) cjk, sum(latin_words) latin, count(*) c, sum(redaction_count) rd FROM text_records GROUP BY app_key').all()
    const keyTs = db.prepare('SELECT ts_utc_ms, app_key FROM key_events ORDER BY ts_utc_ms').all()
    const textTs = db.prepare('SELECT ts_end_utc_ms, input_units, app_key FROM text_records ORDER BY ts_end_utc_ms').all()
    const hourKeys = new Map()
    const hourUnits = new Map()
    const TZ = 480 * 60000
    for (const r of keyTs) {
      const h = new Date(r.ts_utc_ms + TZ).getUTCHours()
      hourKeys.set(h, (hourKeys.get(h) || 0) + 1)
    }
    for (const r of textTs) {
      const h = new Date(r.ts_end_utc_ms + TZ).getUTCHours()
      hourUnits.set(h, (hourUnits.get(h) || 0) + r.input_units)
    }
    // 活跃时长：同应用相邻按键间隔 <= 60s 的连续段时长之和
    const byAppTs = new Map()
    for (const r of keyTs) {
      const arr = byAppTs.get(r.app_key) || []
      arr.push(r.ts_utc_ms)
      byAppTs.set(r.app_key, arr)
    }
    let activeSeconds = 0
    for (const [, arr] of byAppTs) {
      let segStart = arr[0], prev = arr[0]
      for (let i = 1; i < arr.length; i++) {
        if (arr[i] - prev > 60000) { activeSeconds += Math.max(5, Math.floor((prev - segStart) / 1000)); segStart = arr[i] }
        prev = arr[i]
      }
      activeSeconds += Math.max(5, Math.floor((prev - segStart) / 1000))
    }
    const appMap = new Map()
    for (const r of keyRows) appMap.set(r.app_key, { appKey: r.app_key, name: appNameOf(r.app_key), keys: r.c, keysOnly: 0, texts: 0, units: 0, cjk: 0, latin: 0, redactions: 0 })
    for (const r of keyOnlyRows) {
      const a = appMap.get(r.app_key) || { appKey: r.app_key, name: appNameOf(r.app_key), keys: 0, keysOnly: 0, texts: 0, units: 0, cjk: 0, latin: 0, redactions: 0 }
      a.keysOnly = r.c
      appMap.set(r.app_key, a)
    }
    for (const r of textRows) {
      const a = appMap.get(r.app_key) || { appKey: r.app_key, name: appNameOf(r.app_key), keys: 0, keysOnly: 0, texts: 0, units: 0, cjk: 0, latin: 0, redactions: 0 }
      a.texts = r.c; a.units = r.units || 0; a.cjk = r.cjk || 0; a.latin = r.latin || 0; a.redactions = r.rd || 0
      appMap.set(r.app_key, a)
    }
    let keyCount = 0, keysOnly = 0, units = 0, cjk = 0, latin = 0, texts = 0, redactions = 0
    for (const a of appMap.values()) { keyCount += a.keys; keysOnly += a.keysOnly; units += a.units; cjk += a.cjk; latin += a.latin; texts += a.texts; redactions += a.redactions }
    const hours = []
    for (let h = 0; h < 24; h++) {
      const k = hourKeys.get(h) || 0, u = hourUnits.get(h) || 0
      if (k || u) hours.push({ hour: h, keys: k, units: u })
    }
    const activeMinutes = Math.round(activeSeconds / 60)
    return {
      date: dateKey, inputUnits: units, cjkChars: cjk, latinWords: latin, keyCount, keysOnly, textRecords: texts, redactionCount: redactions,
      activeMinutes, speed: activeMinutes > 0 ? Math.round(units / activeMinutes) : null,
      apps: Array.from(appMap.values()).sort((a, b) => b.units - a.units),
      hours,
    }
  } finally {
    try { db.close() } catch { /* ignore */ }
  }
}
function textsForRange(dateKeys, capPerDay) {
  const Database2 = require(path.join(VENDOR, 'better-sqlite3', 'lib', 'index.js'))
  const out = []
  for (const dk of dateKeys) {
    let db
    try { db = new Database2(dayDbPath(dk), { readonly: true }) } catch { continue }
    try {
      const rows = db.prepare('SELECT text_plain, app_key, input_units FROM text_records ORDER BY ts_end_utc_ms').all()
      let budget = capPerDay || 20000
      const byApp = new Map()
      for (const r of rows) {
        if (budget <= 0) break
        budget -= r.input_units
        const key = r.app_key
        const arr = byApp.get(key) || []
        arr.push(r.text_plain)
        byApp.set(key, arr)
      }
      for (const [appKey, parts] of byApp) out.push({ id: dk + '|' + appKey, text: parts.join('。'), appName: appNameOf(appKey) })
    } finally { try { db.close() } catch { /* ignore */ } }
  }
  return out
}
function dateKeysFor(daysBack) {
  const keys = []
  const TZ = 480 * 60000
  for (let i = daysBack - 1; i >= 0; i--) {
    keys.push(new Date(Date.now() + TZ - i * 86400000).toISOString().slice(0, 10))
  }
  return keys
}
function buildDayDto(dateKey, withAnalysis) {
  const stats = dayStatsFor(dateKey)
  if (!stats) return null
  if (!withAnalysis) return stats
  const docs = textsForRange([dateKey], 30000)
  const ana = analyzeDocs(docs, { maxTopics: config.analysis.maxTopics })
  const joined = docs.map((d) => d.text).join('。')
  const summary = extractiveSummary(joined, config.analysis.summaryLength)
  return { ...stats, keywords: ana.keywords, topics: ana.topics, summary }
}
function exportDirOf() {
  const dir = config.export.directory || path.join(DATA_DIR, 'reports')
  return path.resolve(dir)
}

// ---- RPC ----
function send(msg) { process.stdout.write(JSON.stringify(msg) + NL) }
function reply(id, result) { send({ jsonrpc: '2.0', id, result }) }
function replyError(id, code, message) { send({ jsonrpc: '2.0', id, error: { code, message: message || code } }) }

const handlers = {
  hello({ id, params }) {
    if (TOKEN && params && params.token === TOKEN) {
      authed = true
      try { fs.mkdirSync(DATA_DIR, { recursive: true }) } catch { /* ignore */ }
      loadConfig()
      openStorage()
      runRetention()
      const lc = storage.getState('last_capture_utc_ms')
      if (lc) lastCaptureAt = Number(lc) || null
      bootCount = Number(storage.getState('restart_count') || 0) + 1
      storage.setState('restart_count', String(bootCount))
      situationBackfill()
      initActivity()
      if (config.enabled && !config.paused && config.authorized) { startForegroundTracker(); startHook(); startUia() }
      reply(id, { protocol: PROTOCOL_VERSION, codeVersion: CODE_VERSION, instanceId, version: '0.1.0', pid: process.pid, dataDir: DATA_DIR })
    } else replyError(id, 'UNAUTHORIZED')
  },
  'status.get'({ id }) {
    if (!authed) return replyError(id, 'UNAUTHORIZED')
    const stats = storage ? storage.getTodayStats() : null
    const out = {
      state: config.authorized === false ? 'unauthorized' : (hookError ? 'degraded' : 'running'),
      authorized: config.authorized,
      captureEnabled: true,
      codeVersion: CODE_VERSION,
      hookActive, hookError,
      uiaOnline, uiaFault,
      gate: gate.state,
      uiaSnapCount,
      uiaHealth: lastUiaHealth,
      paused: config.paused,
      keysToday, keysOnlyToday, keysDropped,
      lastCaptureAt: lastCaptureAt || null,
      hotkey: config.hotkey,
      keysByApp: Object.fromEntries(keysByApp),
      textToday, redactionToday,
      todayStats: stats,
      usageToday: storage ? usageWithOpen(storage.currentDayKey()) : null,
      dbSizeBytes: storage ? storage.dbSizeBytes() : 0,
      foreground: { pid: fg.pid, path: fg.path, appKey: fg.appKey },
      config: { enabled: config.enabled, mode: config.scope.mode, ruleCount: config.scope.rules.length, retentionDays: config.retentionDays },
      retentionDays: config.retentionDays,
      lastCleanupAt: lastCleanupAt || null,
      protocol: PROTOCOL_VERSION,
      instanceId, pid: process.pid, dataDir: DATA_DIR,
      startedAt: startedAt.toISOString(),
    }
    if (hookError) out.message = 'hook error: ' + hookError
    reply(id, out)
  },
  'config.get'({ id }) { if (!authed) return replyError(id, 'UNAUTHORIZED'); reply(id, { config }) },
  'config.apply'({ id, params }) {
    if (!authed) return replyError(id, 'UNAUTHORIZED')
    if (!params || typeof params.config !== 'object' || params.config === null) return replyError(id, 'INVALID_ARGUMENT', 'config object required')
    const c = params.config
    config = {
      enabled: c.enabled !== false,
      paused: Boolean(c.paused),
      scope: { mode: c.scope && c.scope.mode === 'blacklist' ? 'blacklist' : 'whitelist', rules: Array.isArray(c.scope && c.scope.rules) ? c.scope.rules : config.scope.rules },
      analysis: { maxTopics: c.analysis && typeof c.analysis.maxTopics === 'number' ? c.analysis.maxTopics : config.analysis.maxTopics, summaryLength: c.analysis && typeof c.analysis.summaryLength === 'number' ? c.analysis.summaryLength : config.analysis.summaryLength },
      export: { directory: c.export && typeof c.export.directory === 'string' ? c.export.directory : config.export.directory },
      retentionDays: [7, 30, 90, 365, 0].includes(Number(c.retentionDays)) ? Number(c.retentionDays) : config.retentionDays,
      usageTracking: mergeUsageTracking(c.usageTracking),
      hotkey: typeof c.hotkey === 'string' && HOTKEY_PRESETS[c.hotkey] ? c.hotkey : config.hotkey,
      authorized: typeof c.authorized === 'boolean' ? c.authorized : config.authorized,
    }
    saveConfig()
    runRetention()
    if (activityClock) activityClock.configure(config.usageTracking)
    if (config.enabled && !config.paused && config.authorized) { startForegroundTracker(); startHook(); startUia() }
    else { stopHook(); stopForegroundTracker(); stopUia(); setGate('unknown', null) }
    reply(id, { ok: true, config })
  },
  'capture.pause'({ id }) {
    if (!authed) return replyError(id, 'UNAUTHORIZED')
    config.paused = true; saveConfig()
    situationPushCurrent()
    stopHook(); stopForegroundTracker(); stopUia(); setGate('unknown', null)
    reply(id, { ok: true, paused: true })
  },
  'capture.resume'({ id }) {
    if (!authed) return replyError(id, 'UNAUTHORIZED')
    config.paused = false; saveConfig()
    situationPushCurrent()
    if (config.enabled && config.authorized) { startForegroundTracker(); startHook(); startUia() }
    reply(id, { ok: true, paused: false, hookActive })
  },
  'debug.snapshot'({ id, params }) {
    if (!DEBUG) return replyError(id, 'NOT_FOUND')
    if (!authed) return replyError(id, 'UNAUTHORIZED')
    debugInject = true
    const appPath = params.appPath || 'C:/fake/debug-app.exe'
    const appInfo = { path: appPath, processName: path.basename(appPath), appKey: appKeyOf(appPath) }
    pidCache.set(params.pid || 999999, appInfo)
    currentControl = { controlId: params.controlId || 'debug-ctrl', hasText: true, appInfo, isPassword: false }
    setGate('ok', currentControl.controlId)
    if (params.composition === 'composing') { baseline.set(currentControl.controlId, params.text); reply(id, { ok: true, record: false }); return }
    onSnapshot({ controlId: currentControl.controlId, tsUtcMs: Date.now(), isPassword: false, composition: params.composition || 'committed', text: params.text })
    reply(id, { ok: true, record: true })
  },
  'stats.day'({ id, params }) {
    if (!authed) return replyError(id, 'UNAUTHORIZED')
    const date = params && typeof params.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(params.date) ? params.date : storage.currentDayKey()
    const stats = dayStatsFor(date)
    if (!stats) return replyError(id, 'NOT_FOUND', 'no data for ' + date)
    reply(id, { stats, usage: storage ? storage.usageTotalsFor(date) : null })
  },
  'report.week'({ id, params }) {
    if (!authed) return replyError(id, 'UNAUTHORIZED')
    let offset = 0
    if (params && typeof params.offset === 'number') offset = Math.max(-52, Math.min(0, Math.trunc(params.offset)))
    const keys = dateKeysFor(7 + (-offset) * 7)
    const weekKeys = offset === 0 ? keys.slice(keys.length - 7) : keys.slice(0, 7)
    const trend = []
    let totalUnits = 0, totalKeys = 0, totalTexts = 0
    const appAgg = new Map()
    for (const dk of weekKeys) {
      const s = dayStatsFor(dk)
      if (!s) { trend.push({ date: dk, inputUnits: 0, keyCount: 0, textRecords: 0 }); continue }
      trend.push({ date: s.date, inputUnits: s.inputUnits, keyCount: s.keyCount, textRecords: s.textRecords })
      totalUnits += s.inputUnits; totalKeys += s.keyCount; totalTexts += s.textRecords
      for (const a of s.apps) {
        const m = appAgg.get(a.appKey) || { appKey: a.appKey, name: a.name, units: 0, keys: 0, texts: 0 }
        m.units += a.units; m.keys += a.keys; m.texts += a.texts
        appAgg.set(a.appKey, m)
      }
    }
    const docs = textsForRange(weekKeys, 12000)
    const ana = analyzeDocs(docs, { maxTopics: config.analysis.maxTopics })
    const summary = extractiveSummary(docs.map((d) => d.text).join('。'), config.analysis.summaryLength)
    const usageTotal = { foregroundMs: 0, foregroundActiveMs: 0, strongMs: 0, unknownMs: 0 }
    const usageAgg = new Map()
    for (const dk of weekKeys) {
      const u = storage ? storage.usageTotalsFor(dk) : null
      if (!u) continue
      usageTotal.foregroundMs += u.foregroundMs; usageTotal.foregroundActiveMs += u.foregroundActiveMs
      usageTotal.strongMs += u.strongMs; usageTotal.unknownMs += u.unknownMs
      for (const a of u.apps) {
        const m = usageAgg.get(a.appKey) || { appKey: a.appKey, name: appNameOf(a.appKey), foregroundMs: 0, foregroundActiveMs: 0, strongMs: 0 }
        m.foregroundMs += a.foregroundMs; m.foregroundActiveMs += a.foregroundActiveMs; m.strongMs += a.strongMs
        usageAgg.set(a.appKey, m)
      }
    }
    reply(id, {
      report: {
        range: { start: weekKeys[0], end: weekKeys[weekKeys.length - 1], offset },
        trend, totals: { inputUnits: totalUnits, keyCount: totalKeys, textRecords: totalTexts },
        usage: usageTotal,
        usageApps: Array.from(usageAgg.values()).sort((a, b) => b.foregroundActiveMs - a.foregroundActiveMs).slice(0, 10),
        topApps: Array.from(appAgg.values()).sort((a, b) => b.units - a.units).slice(0, 10),
        keywords: ana.keywords, topics: ana.topics, summary,
      },
    })
  },
  'analysis.run'({ id, params }) {
    if (!authed) return replyError(id, 'UNAUTHORIZED')
    let keys
    if (params && params.date === 'all') {
      // 保留期内已有分片（最多 90 天）
      const root = path.join(DATA_DIR, 'days')
      keys = []
      try {
        for (const y of fs.readdirSync(root)) {
          const ydir = path.join(root, y)
          if (!fs.statSync(ydir).isDirectory()) continue
          for (const f of fs.readdirSync(ydir)) {
            const m = /^(\d{4}-\d{2}-\d{2})\.sqlite$/.exec(f)
            if (m) keys.push(m[1])
          }
        }
      } catch { /* ignore */ }
      keys.sort()
      keys = keys.slice(-30)
    } else if (params && typeof params.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(params.date)) {
      keys = [params.date]
    } else {
      keys = [storage.currentDayKey()]
    }
    const docs = textsForRange(keys, 20000)
    const ana = analyzeDocs(docs, { maxTopics: config.analysis.maxTopics })
    const summary = extractiveSummary(docs.map((d) => d.text).join('。'), config.analysis.summaryLength)
    reply(id, { analysis: { dates: keys, documentCount: docs.length, keywords: ana.keywords, topics: ana.topics, summary, provider: 'local' } })
  },
  'export.run'({ id, params }) {
    if (!authed) return replyError(id, 'UNAUTHORIZED')
    const date = params && typeof params.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(params.date) ? params.date : storage.currentDayKey()
    const format = params && params.format === 'json' ? 'json' : params && params.format === 'csv' ? 'csv' : 'md'
    const dto = buildDayDto(date, true)
    if (!dto) return replyError(id, 'NOT_FOUND', 'no data for ' + date)
    const out = { ...dto, generatedAt: new Date().toISOString(), provider: 'local' }
    const dir = exportDirOf()
    let content, ext
    if (format === 'json') { content = renderJson(out); ext = 'json' }
    else if (format === 'csv') { content = renderCsv(out); ext = 'csv' }
    else { content = renderMarkdown(out); ext = 'md' }
    try {
      const w = writeAtomic(dir, 'typing-report-' + date + '.' + ext, content)
      reply(id, { ok: true, format, ...w })
    } catch (err) {
      replyError(id, 'INTERNAL', 'export failed: ' + String(err && err.message ? err.message : err))
    }
  },
  'apps.list'({ id }) {
    if (!authed) return replyError(id, 'UNAUTHORIZED')
    try {
      const rows = storage.catalog.prepare("SELECT app_key, process_name, exe_path, friendly_name, identity_strength, uia_capability, last_seen_utc_ms FROM app_registry WHERE app_key IS NOT NULL AND process_name NOT LIKE 'pid-%' ORDER BY last_seen_utc_ms DESC LIMIT 200").all()
      const rules = config.scope.rules
      let dayDb = null
      try { dayDb = new (require(path.join(VENDOR, 'better-sqlite3', 'lib', 'index.js')))(dayDbPath(storage.currentDayKey()), { readonly: true }) } catch { /* ignore */ }
      const list = rows.map((r) => {
        const rule = rules.find((x) => x.matchType === 'process' && x.pattern.toLowerCase() === String(r.process_name || '').toLowerCase())
        const row = { appKey: r.app_key, processName: r.process_name, exePath: r.exe_path, friendlyName: r.friendly_name, lastSeenUtcMs: r.last_seen_utc_ms, selected: Boolean(rule), keysToday: 0, keysOnlyToday: 0, textsToday: 0, textUnsupportedReason: null }
        row.textUnsupportedReason = unsupportedReasonFor({ appKey: r.app_key, processName: r.process_name, path: r.exe_path })
        if (dayDb) {
          try {
            row.keysToday = dayDb.prepare('SELECT count(*) c FROM key_events WHERE app_key=?').get(r.app_key).c
            row.keysOnlyToday = dayDb.prepare('SELECT count(*) c FROM key_events WHERE app_key=? AND capture_mode=2').get(r.app_key).c
            row.textsToday = dayDb.prepare('SELECT count(*) c FROM text_records WHERE app_key=?').get(r.app_key).c
          } catch { /* ignore */ }
        }
        return row
      })
      if (dayDb) { try { dayDb.close() } catch { /* ignore */ } }
      reply(id, { apps: list, mode: config.scope.mode, lastCaptureAt: lastCaptureAt || null })
    } catch (err) {
      replyError(id, 'INTERNAL', String(err && err.message ? err.message : err))
    }
  },
  'data.clear'({ id, params }) {
    if (!authed) return replyError(id, 'UNAUTHORIZED')
    try {
      let res
      if (params && typeof params.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(params.date)) {
        res = storage.clearRange([params.date])
      } else {
        res = storage.clearAll()
      }
      reply(id, { ok: true, days: res.days, files: res.files, retentionDays: config.retentionDays })
    } catch (err) {
      replyError(id, 'INTERNAL', String(err && err.message ? err.message : err))
    }
  },
  'maintenance.run'({ id }) {
    if (!authed) return replyError(id, 'UNAUTHORIZED')
    reply(id, { ok: true, ...runRetention() })
  },
  'usage.day'({ id, params }) {
    if (!authed) return replyError(id, 'UNAUTHORIZED')
    try {
      const date = params && typeof params.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(params.date) ? params.date : storage.currentDayKey()
      const totals = date === storage.currentDayKey() ? usageWithOpen(date) : storage.usageTotalsFor(date)
      const segs = storage.usageSegmentsFor(date)
      if (date === storage.currentDayKey() && activityClock) {
        const openSeg = activityClock.snapshot(Date.now())
        if (openSeg && localDayKeyOf(openSeg.start_utc_ms) === date) segs.push({ app_key: openSeg.app_key, kind: 'foreground', policy: openSeg.policy, confidence: openSeg.confidence, start_utc_ms: openSeg.start_utc_ms, end_utc_ms: openSeg.end_utc_ms, active_ms: openSeg.active_ms, strong_ms: openSeg.strong_ms, interaction_count: openSeg.interaction_count, local_date: date })
      }
      reply(id, {
        usage: {
          date,
          foregroundMs: totals.foregroundMs, foregroundActiveMs: totals.foregroundActiveMs,
          strongMs: totals.strongMs, unknownMs: totals.unknownMs,
          apps: totals.apps.map((a) => ({ ...a, name: appNameOf(a.appKey) })),
          segments: segs.map((s) => ({ appKey: s.app_key, kind: s.kind, policy: s.policy, confidence: s.confidence, startUtcMs: s.start_utc_ms, endUtcMs: s.end_utc_ms, activeMs: s.active_ms, strongMs: s.strong_ms, interactions: s.interaction_count })),
        },
      })
    } catch (err) { replyError(id, 'INTERNAL', String(err && err.message ? err.message : err)) }
  },
  'situation.live'({ id, params }) {
    if (!authed) return replyError(id, 'UNAUTHORIZED')
    const wm = [15, 30, 60].includes(Number(params && params.windowMinutes)) ? Number(params.windowMinutes) : 60
    const cursor = params && typeof params.cursor === 'number' ? params.cursor : 0
    const now = Date.now()
    const windowStart = now - wm * 60000
    const buckets = situationBuckets.filter((b) => b.startUtcMs >= windowStart && b.startUtcMs > cursor).slice(-720)
    let appSegments = []
    let gapCount = 0
    try {
      const dk = storage.currentDayKey()
      const rows = storage.usageSegmentsFor(dk).filter((s) => s.end_utc_ms >= windowStart)
      const openSeg = activityClock ? activityClock.snapshot(now) : null
      if (openSeg && openSeg.start_utc_ms >= windowStart) rows.push(openSeg)
      appSegments = rows.map((s) => ({
        startUtcMs: s.start_utc_ms, endUtcMs: s.end_utc_ms,
        appKey: s.app_key, appName: s.app_key ? appNameOf(s.app_key) : null,
        captureMode: s.app_key && textUnsupportedByApp.has(s.app_key) ? 'keys-only' : (s.kind === 'gap' ? 'excluded' : 'text'),
      }))
      gapCount = storage.catalog.prepare('SELECT count(*) c FROM app_usage_segments WHERE local_date = ? AND app_key IS NULL').get(dk).c
    } catch { /* ignore */ }
    const cur = situationCurrent()
    reply(id, {
      situation: {
        schemaVersion: 1,
        generatedAtUtcMs: now,
        cursor: buckets.length ? buckets[buckets.length - 1].startUtcMs : cursor,
        window: { startUtcMs: windowStart, endUtcMs: now, bucketSeconds: 5 },
        current: cur,
        buckets,
        stateSegments: situationTransitions.filter((s) => s.startUtcMs >= windowStart),
        appSegments,
        health: {
          hook: hookActive ? 'ok' : 'down',
          uia: uiaOnline ? 'ok' : 'down',
          passwordGate: gate.state === 'ok' ? 'ok' : (gate.state === 'blocked' ? 'password' : 'unknown'),
          database: storage ? 'ok' : 'error',
          queueDepth: stagedKeys.length,
          queueCapacity: BUFFER_MAX,
          writeLatencyP95Ms: null,
          restartCount: bootCount,
          gapCount,
        },
        dataVersion: { status: situationVersion, day: keysToday + textToday },
      },
    })
  },
  'activity.inject'({ id, params }) {
    if (!DEBUG) return replyError(id, 'NOT_FOUND')
    if (!authed) return replyError(id, 'UNAUTHORIZED')
    const ts = params.ts || Date.now()
    if (params.kind === 'foreground') { activityClock.foreground(params.appKey || null, ts, 'ok') }
    else if (params.kind === 'session') { activityClock.session(Boolean(params.locked), ts) }
    else { activityClock.tick(ts, { appKey: params.appKey || null, idleMs: typeof params.idleMs === 'number' ? params.idleMs : null, locked: params.locked === true ? true : (params.locked === false ? false : undefined), confidence: 'ok', interactionDelta: params.interactionDelta || 0 }) }
    reply(id, { ok: true })
  },
  'debug.key'({ id, params }) {
    if (!DEBUG) return replyError(id, 'NOT_FOUND')
    if (!authed) return replyError(id, 'UNAUTHORIZED')
    const appPath = params.appPath || 'C:/fake/debug-app.exe'
    const appKey = appKeyOf(appPath)
    const ts = params.ts_utc_ms || Date.now()
    keysToday++
    keysByApp.set(appKey, (keysByApp.get(appKey) || 0) + 1)
    stagedKeys.push({ event_uuid: randomBytes(12).toString('hex'), ts_utc_ms: ts, event_type: 1, key_code: 30, modifiers: 0, is_repeat: 0, app_key: appKey, capture_mode: 1, active_segment_id: segmentFor(appKey, ts) })
    flushStagedKeys()
    recentKeys.push({ ts: Date.now(), appKey, keycode: 30 })
    if (recentKeys.length > 500) recentKeys.splice(0, recentKeys.length - 500)
    reply(id, { ok: true })
  },
  shutdown({ id }) {
    try { if (activityClock) activityClock.flush(Date.now()) } catch { /* ignore */ }
    shuttingDown = true
    flushStagedKeys()
    stopHook(); stopForegroundTracker(); stopUia(); closeStorage()
    reply(id, { ok: true })
    setTimeout(() => process.exit(0), 50)
  },
}

const rl = createInterface({ input: process.stdin })
rl.on('line', (line) => {
  if (shuttingDown) return
  let msg
  try { msg = JSON.parse(line) } catch { send({ jsonrpc: '2.0', id: null, error: { code: 'INVALID_ARGUMENT', message: 'bad json line' } }); return }
  if (!msg || typeof msg.method !== 'string') return
  const h = handlers[msg.method]
  if (!h) { replyError(msg.id, 'NOT_FOUND', 'unknown method ' + msg.method); return }
  try { h({ id: msg.id, params: msg.params || {} }) } catch (err) { replyError(msg.id, 'INTERNAL', String(err && err.message ? err.message : err)) }
})

const flushTimer = setInterval(flushStagedKeys, 800)
const retentionTimer = setInterval(() => { try { runRetention() } catch { /* ignore */ } }, 6 * 3600 * 1000)
// ---- 实时态势（AD-027 / DD-042 LiveSituationDto 子集）----
const SITUATION_BUCKET_MS = 5000
const SITUATION_MAX_BUCKETS = 720
let situationBuckets = []
let situationTransitions = []
let situationStateSince = 0
let situationVersion = 0
let bootCount = 0
function situationBucketFor(ts) {
  const start = Math.floor(ts / SITUATION_BUCKET_MS) * SITUATION_BUCKET_MS
  const last = situationBuckets[situationBuckets.length - 1]
  if (last && last.startUtcMs === start) return last
  if (last && start < last.startUtcMs) return null
  for (let t = last ? last.startUtcMs + SITUATION_BUCKET_MS : start; t < start; t += SITUATION_BUCKET_MS) {
    situationBuckets.push({ startUtcMs: t, keyCount: 0, inputUnits: 0, textCommitCount: 0, redactionCount: 0, droppedKeyCount: 0, droppedTextCount: 0 })
  }
  situationBuckets.push({ startUtcMs: start, keyCount: 0, inputUnits: 0, textCommitCount: 0, redactionCount: 0, droppedKeyCount: 0, droppedTextCount: 0 })
  if (situationBuckets.length > SITUATION_MAX_BUCKETS) situationBuckets.splice(0, situationBuckets.length - SITUATION_MAX_BUCKETS)
  return situationBuckets[situationBuckets.length - 1]
}
function situationBump() { situationVersion++ }
function pushSituationState(state, reasonCode) {
  const last = situationTransitions[situationTransitions.length - 1]
  if (last && last.state === state && last.reasonCode === reasonCode) return
  situationTransitions.push({ startUtcMs: Date.now(), state, reasonCode: reasonCode || null })
  if (situationTransitions.length > 240) situationTransitions.splice(0, situationTransitions.length - 240)
  situationStateSince = Date.now()
  situationBump()
}
function situationCurrent() {
  let state = 'running'
  let reasonCode = null
  if (config.paused) { state = 'paused'; reasonCode = 'user' }
  else if (gate.state !== 'ok') { state = 'protected'; reasonCode = gate.state === 'blocked' ? 'password' : 'unknown' }
  else if (!(currentControl && currentControl.appInfo && currentControl.appInfo.path && scopeAllows(currentControl.appInfo))) { state = 'excluded'; reasonCode = 'scope' }
  else if (fgFullscreen) { state = 'keys-only'; reasonCode = 'fullscreen' }
  else if (!(currentControl && currentControl.hasText)) { state = 'keys-only'; reasonCode = 'no-text-source' }
  else if (!hookActive) { state = 'degraded'; reasonCode = 'hook-down' }
  else if (!uiaOnline) { state = 'degraded'; reasonCode = 'uia-down' }
  const app = (currentControl && currentControl.appInfo && currentControl.appInfo.processName) || (fg.processName || null)
  return { state, reasonCode, appKey: (currentControl && currentControl.appInfo && currentControl.appInfo.appKey) || (fg.appKey || null), appName: state === 'protected' ? null : app, sinceUtcMs: situationStateSince || Date.now(), lastCommittedAtUtcMs: lastCaptureAt || null }
}
function situationPushCurrent() { const c = situationCurrent(); pushSituationState(c.state, c.reasonCode) }
function situationBackfill() {
  try {
    if (!storage) return
    const since = Date.now() - 60 * 60000
    const Database2 = require(path.join(VENDOR, 'better-sqlite3', 'lib', 'index.js'))
    const db2 = new Database2(dayDbPath(storage.currentDayKey()), { readonly: true })
    const keyRows = db2.prepare('SELECT ts_utc_ms FROM key_events WHERE ts_utc_ms >= ?').all(since)
    const textRows = db2.prepare('SELECT ts_end_utc_ms, input_units, redaction_count FROM text_records WHERE ts_end_utc_ms >= ?').all(since)
    db2.close()
    for (const r of keyRows) { const b = situationBucketFor(r.ts_utc_ms); if (b) b.keyCount++ }
    for (const r of textRows) { const b = situationBucketFor(r.ts_end_utc_ms); if (b) { b.inputUnits += r.input_units; b.textCommitCount++; b.redactionCount += r.redaction_count } }
  } catch { /* ignore */ }
}
const activityTimer = setInterval(() => {
  try {
    if (!activityClock || !storage || !config.usageTracking || config.usageTracking.enabled === false) return
    const now = Date.now()
    const healthFresh = lastHealth && (now - lastHealthTs <= 12000)
    const isLockUi = (pn) => /^(lockapp|logonui)\.exe$/i.test(String(pn || ''))
    if (healthFresh && typeof lastHealth.idleMs === 'number') {
      let appKey = null
      const ap = appInfoForPid(lastHealth.fgPid)
      if (ap && ap.appKey) appKey = ap.appKey
      const locked = Boolean(lastHealth.sessionLocked) || isLockUi(ap && ap.processName)
      activityClock.tick(now, { appKey: locked ? null : appKey, idleMs: lastHealth.idleMs, locked, confidence: 'ok', interactionDelta: usageInteractions })
    } else {
      const locked = isLockUi(fg.processName)
      activityClock.tick(now, { appKey: locked ? null : (fg.appKey || null), idleMs: null, locked, confidence: 'degraded', interactionDelta: usageInteractions })
    }
    usageInteractions = 0
  } catch { /* ignore */ }
}, 5000)
process.on('exit', () => { try { if (activityClock) activityClock.flush(Date.now()) } catch { /* ignore */ } })
flushTimer.unref()

const uiaRetryTimer = setInterval(() => {
  if (shuttingDown || UIA_DISABLED) return
  if (!uiaChild && Date.now() >= uiaRetryAt && config.enabled && !config.paused) startUia()
}, 5000)
uiaRetryTimer.unref()

const heartbeat = setInterval(() => { if (!authed) return; send({ jsonrpc: '2.0', method: 'heartbeat', params: { ts: Date.now() } }) }, 5000)
heartbeat.unref()

process.on('SIGTERM', () => process.exit(0))
