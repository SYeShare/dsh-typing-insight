// M0 smoke test: spawn service-main.js and verify hello/status/shutdown
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const dir = path.dirname(fileURLToPath(import.meta.url))
const TOKEN = 'smoke-test-token-123'
const child = spawn(process.execPath, [path.join(dir, 'lib', 'service-main.js')], {
  env: { ...process.env, TYPING_INSIGHT_TOKEN: TOKEN, TYPING_INSIGHT_DATA_DIR: path.join(dir, 'test-data-m0-' + Date.now()) },
  stdio: ['pipe', 'pipe', 'pipe'],
})
const rl = createInterface({ input: child.stdout })
let fail = 0
function check(name, cond, extra) {
  console.log((cond ? 'PASS' : 'FAIL') + ' ' + name + (extra ? ' ' + extra : ''))
  if (!cond) fail++
}
rl.on('line', (line) => {
  const msg = JSON.parse(line)
  if (msg.id === '1') {
    check('hello.protocol', msg.result && msg.result.protocol === '1.0', JSON.stringify(msg.result))
    check('hello.pid', typeof msg.result.pid === 'number')
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: '9', method: 'config.apply', params: { config: { authorized: true } } }) + '\n')
  } else if (msg.id === '9') {
    check('config.apply.authorized', msg.result && msg.result.ok === true)
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: '2', method: 'status.get', params: {} }) + '\n')
  } else if (msg.id === '2') {
    check('status.state', msg.result && msg.result.state === 'running')
    check('status.captureEnabled', msg.result && msg.result.captureEnabled === true)
    check('status.components', msg.result && typeof msg.result.hookActive === 'boolean' && typeof msg.result.uiaOnline === 'boolean' && typeof msg.result.gate === 'string')
    check('status.contract', msg.result && msg.result.retentionDays === 90 && msg.result.usageToday && typeof msg.result.usageToday.foregroundMs === 'number')
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: '3', method: 'shutdown', params: {} }) + '\n')
  } else if (msg.id === '3') {
    check('shutdown.ok', msg.result && msg.result.ok === true)
    setTimeout(() => { console.log(fail === 0 ? 'SMOKE OK' : 'SMOKE FAILED'); process.exit(fail === 0 ? 0 : 1) }, 300)
  }
})
child.stderr.on('data', (d) => console.log('stderr:', String(d).slice(0, 200)))
child.on('exit', (code) => { /* handled via shutdown reply */ })
setTimeout(() => {
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: '1', method: 'hello', params: { token: TOKEN, version: '0.1.0' } }) + '\n')
}, 300)
setTimeout(() => { console.log('TIMEOUT'); child.kill(); process.exit(1) }, 8000)
