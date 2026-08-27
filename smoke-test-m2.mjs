// M2 smoke test: 文本采集管线（diff→脱敏→落盘）via debug.snapshot
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import path from 'node:path'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import Database from 'better-sqlite3'

const dir = path.dirname(fileURLToPath(import.meta.url))
const TOKEN = 'smoke-test-token-789'
const DATA = path.join(dir, 'test-data-m2-' + Date.now())
fs.mkdirSync(DATA, { recursive: true })
const child = spawn(process.execPath, [path.join(dir, 'lib', 'service-main.js')], {
  env: { ...process.env, TYPING_INSIGHT_TOKEN: TOKEN, TYPING_INSIGHT_DATA_DIR: DATA, TYPING_INSIGHT_DEBUG: '1', TYPING_INSIGHT_UIA_DISABLED: '1' },
  stdio: ['pipe', 'pipe', 'pipe'],
})
const rl = createInterface({ input: child.stdout })
let fail = 0
let step = 0
function check(name, cond, extra) {
  console.log((cond ? 'PASS' : 'FAIL') + ' ' + name + (extra ? ' ' + extra : ''))
  if (!cond) fail++
}
function send(method, id, params) { child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params: params || {} }) + '\n') }
const seq = (() => { let n = 0; return () => 's' + (++n) })()
const ctrl = 'debug-ctrl-1'
const steps = [
  () => send('hello', '1', { token: TOKEN, version: '0.1.0' }),
  () => send('config.apply', '2', { config: { authorized: true, enabled: true, paused: false, scope: { mode: 'blacklist', rules: [] } } }),
  () => send('debug.snapshot', '3', { controlId: ctrl, text: '项目进度' }),
  () => send('debug.snapshot', '4', { controlId: ctrl, text: '项目进度更新了' }),
  () => send('debug.snapshot', '5', { controlId: ctrl, text: '项目进度更新了 13812345678' }),
  () => send('debug.snapshot', '6', { controlId: ctrl, text: '项目进度更新了 13812345678', composition: 'composing' }),
  () => send('debug.snapshot', '7', { controlId: ctrl, text: '联系 test@example.com 项目进度更新了 13812345678', composition: 'committed' }),
  () => send('debug.snapshot', '8', { controlId: ctrl, text: '身份证 110101199003078515 结尾' }),
  () => send('status.get', '9', {}),
  () => send('shutdown', '10', {}),
]
rl.on('line', (line) => {
  const msg = JSON.parse(line)
  if (msg.id === '1') {
    check('hello.codeVersion', msg.result && typeof msg.result.codeVersion === 'string', JSON.stringify(msg.result).slice(0, 200))
    steps[1]()
  } else if (msg.id === '2') {
    check('config.apply.ok', msg.result && msg.result.ok === true)
    steps[2]()
  } else if (msg.id === '3') {
    // 基线：无记录
    steps[3]()
  } else if (msg.id === '4') {
    steps[4]()
  } else if (msg.id === '5') {
    steps[5]()
  } else if (msg.id === '6') {
    // composing 无记录
    steps[6]()
  } else if (msg.id === '7') {
    steps[7]()
  } else if (msg.id === '8') {
    steps[8]()
  } else if (msg.id === '9') {
    const r = msg.result
    check('status.captureEnabled', r && r.captureEnabled === true)
    check('status.gate', r && r.gate === 'ok', 'gate=' + (r && r.gate))
    console.log('STATUS:', JSON.stringify({ textToday: r && r.textToday, redactionToday: r && r.redactionToday, todayStats: r && r.todayStats }, null, 1))
    steps[9]()
  } else if (msg.id === '10') {
    check('shutdown.ok', msg.result && msg.result.ok === true)
    // 等待子进程真正退出后再校验（避免文件占用与残留写入）
  }
})
child.on('exit', () => setTimeout(verifyDb, 300))
function verifyDb() {
  // 直接检查数据库
  const date = new Date(Date.now() + 480 * 60000).toISOString().slice(0, 10)
  const dbPath = path.join(DATA, 'days', date.slice(0, 4), date + '.sqlite')
  console.log('DB PATH:', dbPath)
  try {
    const db = new Database(dbPath, { readonly: true })
    const rows = db.prepare('SELECT text_plain, redaction_count, redaction_flags, input_units FROM text_records ORDER BY id').all()
    console.log('TEXT RECORDS:')
    for (const r of rows) console.log('  ', JSON.stringify(r.text_plain), 'units=' + r.input_units, 'redacted=' + r.redaction_count)
    check('db.rowCount', rows.length === 4, 'rows=' + rows.length)
    const phoneRow = rows.find((r) => String(r.text_plain).indexOf('13812345678') >= 0)
    check('db.phoneRedacted', !phoneRow)
    check('db.phoneMask', rows.some((r) => String(r.text_plain).indexOf('[已脱敏:手机号]') >= 0))
    const emailRow = rows.find((r) => String(r.text_plain).indexOf('test@example.com') >= 0)
    check('db.emailRedacted', !emailRow)
    check('db.emailMask', rows.some((r) => String(r.text_plain).indexOf('[已脱敏:邮箱]') >= 0))
    const idRow = rows.find((r) => String(r.text_plain).indexOf('110101199003078515') >= 0)
    check('db.idRedacted', !idRow)
    check('db.idMask', rows.some((r) => String(r.text_plain).indexOf('[已脱敏:身份证]') >= 0))
    db.close()
  } catch (e) {
    console.log('DB CHECK ERROR:', e.message)
    check('db.openable', false)
  }
  // catalog 检查
  try {
    const cat = new Database(path.join(DATA, 'catalog.sqlite'), { readonly: true })
    const stats = cat.prepare('SELECT * FROM daily_stats').all()
    console.log('CATALOG daily_stats:', JSON.stringify(stats))
    check('catalog.statsRows', stats.length > 0)
    cat.close()
  } catch (e) { check('catalog.openable', false) }
  try { fs.rmSync(DATA, { recursive: true, force: true }) } catch { /* ignore */ }
  console.log(fail === 0 ? 'SMOKE-M2 OK' : 'SMOKE-M2 FAILED')
  process.exit(fail === 0 ? 0 : 1)
}
child.stderr.on('data', (d) => console.log('stderr:', String(d).slice(0, 300)))
steps[0]()
setTimeout(() => { console.log('TIMEOUT at step ' + step); child.kill(); process.exit(1) }, 20000)
