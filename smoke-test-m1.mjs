// M1 smoke test: hello → hook/tracker → config round-trip → pause/resume → shutdown
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const dir = path.dirname(fileURLToPath(import.meta.url))
const TOKEN = 'smoke-test-token-456'
const child = spawn(process.execPath, [path.join(dir, 'lib', 'service-main.js')], {
  env: { ...process.env, TYPING_INSIGHT_TOKEN: TOKEN, TYPING_INSIGHT_DATA_DIR: path.join(dir, 'test-data-m1-' + Date.now()) },
  stdio: ['pipe', 'pipe', 'pipe'],
})
const rl = createInterface({ input: child.stdout })
let fail = 0
let step = 0
function check(name, cond, extra) {
  console.log((cond ? 'PASS' : 'FAIL') + ' ' + name + (extra ? ' ' + extra : ''))
  if (!cond) fail++
}
function send(method, id, params) {
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params: params || {} }) + '\n')
}
rl.on('line', (line) => {
  const msg = JSON.parse(line)
  if (msg.id === '1') { // hello
    check('hello.protocol', msg.result && msg.result.protocol === '1.0')
    step = 1
    send('config.apply', '18', { config: { authorized: true } }) // 首次授权后钩子才会启动
  } else if (msg.id === '18') {
    setTimeout(() => send('status.get', '2'), 1500) // 等钩子和前台跟踪就绪
  } else if (msg.id === '2') {
    check('status.state', msg.result && msg.result.state === 'running', JSON.stringify(msg.result && msg.result.foreground))
    check('status.hookActive', msg.result && msg.result.hookActive === true)
    check('status.fgPid', msg.result && typeof msg.result.foreground.pid === 'number')
    check('status.captureEnabled', msg.result && msg.result.captureEnabled === true)
    step = 2
    send('config.apply', '3', { config: { authorized: true, enabled: true, paused: false, scope: { mode: 'blacklist', rules: [] } } })
  } else if (msg.id === '3') {
    check('config.apply.ok', msg.result && msg.result.ok === true)
    send('config.get', '4')
  } else if (msg.id === '4') {
    check('config.get.mode', msg.result && msg.result.config && msg.result.config.scope.mode === 'blacklist')
    send('capture.pause', '5')
  } else if (msg.id === '5') {
    check('pause.ok', msg.result && msg.result.ok === true && msg.result.paused === true)
    setTimeout(() => send('status.get', '6'), 500)
  } else if (msg.id === '6') {
    check('paused.hookInactive', msg.result && msg.result.paused === true && msg.result.hookActive === false)
    send('capture.resume', '7')
  } else if (msg.id === '7') {
    check('resume.ok', msg.result && msg.result.ok === true)
    setTimeout(() => send('status.get', '8'), 500)
  } else if (msg.id === '8') {
    check('resumed.hookActive', msg.result && msg.result.hookActive === true)
    send('shutdown', '9')
  } else if (msg.id === '9') {
    check('shutdown.ok', msg.result && msg.result.ok === true)
    setTimeout(() => { console.log(fail === 0 ? 'SMOKE-M1 OK' : 'SMOKE-M1 FAILED'); process.exit(fail === 0 ? 0 : 1) }, 400)
  }
})
child.stderr.on('data', (d) => console.log('stderr:', String(d).slice(0, 300)))
send('hello', '1', { token: TOKEN, version: '0.1.0' })
setTimeout(() => { console.log('TIMEOUT at step ' + step); child.kill(); process.exit(1) }, 20000)
