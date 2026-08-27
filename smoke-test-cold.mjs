// 冷启动全组件烟测（AD-008 启动序列 + AD-014 启动门）：真实 UIA helper + 钩子 + 存储
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import path from 'node:path'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'

const dir = path.dirname(fileURLToPath(import.meta.url))
const TOKEN = 'smoke-test-token-cold'
const DATA = path.join(dir, 'test-data-' + Date.now())
const child = spawn(process.execPath, [path.join(dir, 'lib', 'service-main.js')], {
  env: { ...process.env, TYPING_INSIGHT_TOKEN: TOKEN, TYPING_INSIGHT_DATA_DIR: DATA },
  stdio: ['pipe', 'pipe', 'pipe'],
})
const rl = createInterface({ input: child.stdout })
let fail = 0
function check(name, cond, extra) { console.log((cond ? 'PASS' : 'FAIL') + ' ' + name + (extra ? ' ' + extra : '')); if (!cond) fail++ }
function send(method, id, params) { child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params: params || {} }) + String.fromCharCode(10)) }
function finish() {
  child.kill()
  fs.rmSync(DATA, { recursive: true, force: true })
  console.log(fail === 0 ? 'SMOKE-COLD OK' : 'SMOKE-COLD FAILED')
  process.exit(fail === 0 ? 0 : 1)
}
let step = 0
rl.on('line', (line) => {
  const msg = JSON.parse(line)
  if (msg.id === '1') {
    check('hello.codeVersion', msg.result && msg.result.codeVersion && typeof msg.result.codeVersion === 'string')
    step = 1
    send('config.apply', '18', { config: { authorized: true } }) // 首次授权后钩子/UIA 才会启动
  } else if (msg.id === '18') {
    check('config.apply.authorized', msg.result && msg.result.ok === true)
    setTimeout(() => send('status.get', '2'), 6000) // 等 UIA helper 启动+首个焦点事件
  } else if (msg.id === '2') {
    const r = msg.result
    console.log('COLD STATUS:', JSON.stringify({ state: r.state, hookActive: r.hookActive, uiaOnline: r.uiaOnline, gate: r.gate, fg: r.foreground }).slice(0, 400))
    check('cold.state', r.state === 'running' || r.state === 'degraded')
    check('cold.hook', r.hookActive === true)
    check('cold.uiaOnline', r.uiaOnline === true)
    check('cold.gateTyped', r.gate === 'ok' || r.gate === 'blocked' || r.gate === 'unknown')
    check('cold.db', typeof r.dbSizeBytes === 'number' && r.dbSizeBytes > 0, 'db=' + r.dbSizeBytes)
    check('cold.captureEnabled', r.captureEnabled === true)
    send('capture.pause', '3')
  } else if (msg.id === '3') {
    check('pause.ok', msg.result && msg.result.ok === true)
    setTimeout(() => send('status.get', '4'), 600)
  } else if (msg.id === '4') {
    check('paused.hookOff', msg.result && msg.result.hookActive === false)
    check('paused.uiaOff', msg.result && msg.result.uiaOnline === false)
    send('capture.resume', '5')
  } else if (msg.id === '5') {
    check('resume.ok', msg.result && msg.result.ok === true)
    setTimeout(() => send('status.get', '6'), 6000)
  } else if (msg.id === '6') {
    check('resumed.uiaBack', msg.result && msg.result.uiaOnline === true)
    check('resumed.hookBack', msg.result && msg.result.hookActive === true)
    send('shutdown', '7')
  } else if (msg.id === '7') {
    check('shutdown.ok', msg.result && msg.result.ok === true)
    setTimeout(finish, 500)
  }
})
child.stderr.on('data', (d) => console.log('stderr:', String(d).slice(0, 300)))
send('hello', '1', { token: TOKEN })
setTimeout(() => { console.log('TIMEOUT at step ' + step); child.kill(); fs.rmSync(DATA, { recursive: true, force: true }); process.exit(1) }, 30000)
