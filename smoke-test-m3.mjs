// M3/M4 smoke test: stats.day / report.week / analysis.run / export.run
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import path from 'node:path'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'

const dir = path.dirname(fileURLToPath(import.meta.url))
const TOKEN = 'smoke-test-token-999'
const DATA = path.join(dir, 'test-data-' + Date.now())
const APP = 'C:/fake/vs-devenv.exe'
const child = spawn(process.execPath, [path.join(dir, 'lib', 'service-main.js')], {
  env: { ...process.env, TYPING_INSIGHT_TOKEN: TOKEN, TYPING_INSIGHT_DATA_DIR: DATA, TYPING_INSIGHT_DEBUG: '1', TYPING_INSIGHT_UIA_DISABLED: '1' },
  stdio: ['pipe', 'pipe', 'pipe'],
})
const rl = createInterface({ input: child.stdout })
let fail = 0
function check(name, cond, extra) { console.log((cond ? 'PASS' : 'FAIL') + ' ' + name + (extra ? ' ' + extra : '')); if (!cond) fail++ }
function send(method, id, params) { child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params: params || {} }) + String.fromCharCode(10)) }
const now = Date.now()
const today = new Date(now + 480 * 60000).toISOString().slice(0, 10)
let phase = 0
function burst() {
  let i = 3
  for (let h = 0; h < 3; h++) for (let k = 0; k < 5; k++) send('debug.key', String(i++), { ts_utc_ms: now - (2 - h) * 3600000 + k * 1000, appPath: APP })
  send('debug.snapshot', String(i++), { controlId: 'c1', text: '基线', appPath: APP })
  send('debug.snapshot', String(i++), { controlId: 'c1', text: '基线 视觉算子平台 接口文档 编写', appPath: APP })
  send('debug.snapshot', String(i++), { controlId: 'c1', text: '基线 视觉算子平台 接口文档 编写 相机标定 参数验证', appPath: APP })
  setTimeout(() => send('stats.day', '30', { date: today }), 800)
}
function finish() {
  child.kill()
  fs.rmSync(DATA, { recursive: true, force: true })
  console.log(fail === 0 ? 'SMOKE-M3 OK' : 'SMOKE-M3 FAILED')
  process.exit(fail === 0 ? 0 : 1)
}
rl.on('line', (line) => {
  const msg = JSON.parse(line)
  if (msg.id === '1') { check('hello', msg.result && msg.result.protocol === '1.0'); send('config.apply', '2', { config: { authorized: true, enabled: true, paused: false, scope: { mode: 'blacklist', rules: [] } } }) }
  else if (msg.id === '2') { check('config.ok', msg.result && msg.result.ok); burst() }
  else if (msg.id === '30') {
    const s = msg.result && msg.result.stats
    console.log('DAY:', JSON.stringify({ units: s && s.inputUnits, keys: s && s.keyCount, texts: s && s.textRecords, hours: s && s.hours && s.hours.length, speed: s && s.speed, apps: (s && s.apps || []).map((a) => a.name) }))
    check('day.keyCount', s && s.keyCount === 15, 'keys=' + (s && s.keyCount))
    check('day.textRecords', s && s.textRecords === 2, 'texts=' + (s && s.textRecords))
    check('day.units', s && s.inputUnits > 0, 'units=' + (s && s.inputUnits))
    check('day.hours', s && s.hours && s.hours.length === 3, 'hours=' + (s && s.hours && s.hours.length))
    check('day.speed', s && (s.speed === null || typeof s.speed === 'number'), 'speed=' + (s && s.speed))
    check('day.apps', s && s.apps && s.apps.length === 1, 'apps=' + (s && s.apps && s.apps.length))
    send('report.week', '31', { offset: 0 })
  } else if (msg.id === '31') {
    const r = msg.result && msg.result.report
    check('week.trend', r && r.trend && r.trend.length === 7)
    check('week.totals', r && r.totals && r.totals.keyCount === 15, JSON.stringify(r && r.totals))
    check('week.topApps', r && r.topApps && r.topApps.length >= 1)
    check('week.summary', typeof r.summary === 'string' && r.summary.length > 0)
    send('analysis.run', '32', { date: today })
  } else if (msg.id === '32') {
    const a = msg.result && msg.result.analysis
    console.log('ANALYSIS:', JSON.stringify({ keywords: (a && a.keywords || []).slice(0, 8), topics: (a && a.topics || []).map((t) => t.label), summary: a && a.summary }).slice(0, 600))
    check('analysis.keywords', a && a.keywords && a.keywords.length >= 3, 'kw=' + (a && a.keywords && a.keywords.length))
    check('analysis.topics', Array.isArray(a.topics) && a.topics.length >= 1 && a.topics.length <= 5)
    check('analysis.summary', a && typeof a.summary === 'string' && a.summary.length > 0)
    check('analysis.local', a && a.provider === 'local')
    send('export.run', '33', { date: today, format: 'md' })
  } else if (msg.id === '33') {
    const r = msg.result
    console.log('EXPORT:', JSON.stringify(r).slice(0, 300))
    check('export.ok', r && r.ok === true)
    check('export.fileExists', r && r.path && fs.existsSync(r.path))
    if (r && r.path && fs.existsSync(r.path)) {
      const c = fs.readFileSync(r.path, 'utf8')
      check('export.contentHasStats', c.indexOf('输入记录日报') >= 0)
    }
    send('shutdown', '34', {})
  } else if (msg.id === '34') {
    check('shutdown.ok', msg.result && msg.result.ok === true)
    setTimeout(finish, 400)
  }
})
child.stderr.on('data', (d) => console.log('stderr:', String(d).slice(0, 300)))
send('hello', '1', { token: TOKEN })
setTimeout(() => { console.log('TIMEOUT'); child.kill(); fs.rmSync(DATA, { recursive: true, force: true }); process.exit(1) }, 30000)
