// UIA helper smoke test: hello → watch.start → observe focus/snapshot events → shutdown
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const dir = path.dirname(fileURLToPath(import.meta.url))
const exe = path.join(dir, 'native', 'win32-x64', 'typing-insight-uia.exe')
const child = spawn(exe, [], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
const rl = createInterface({ input: child.stdout })
let fail = 0
const events = []
function check(name, cond, extra) {
  console.log((cond ? 'PASS' : 'FAIL') + ' ' + name + (extra ? ' ' + extra : ''))
  if (!cond) fail++
}
rl.on('line', (line) => {
  const msg = JSON.parse(line)
  if (msg.id === 1) {
    check('hello.protocol', msg.result && msg.result.protocol === '1.0', JSON.stringify(msg.result))
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'watch.start', params: {} }) + '\n')
  } else if (msg.id === 2) {
    check('watch.start.ok', msg.result && msg.result.ok === true)
    // 观察 4 秒事件
    setTimeout(() => {
      const fc = events.filter((e) => e.type === 'focus.changed')
      const snap = events.filter((e) => e.type === 'text.snapshot')
      const pwd = events.filter((e) => e.type === 'password.changed')
      console.log('EVENT COUNTS focus=' + fc.length + ' snapshot=' + snap.length + ' password=' + pwd.length)
      if (fc.length > 0) console.log('FIRST FOCUS:', JSON.stringify(fc[0].params).slice(0, 300))
      if (snap.length > 0) console.log('FIRST SNAPSHOT:', JSON.stringify(snap[0].params).slice(0, 300))
      check('focus.events', fc.length > 0)
      check('focus.hasControlId', fc.length > 0 && typeof fc[0].params.controlId === 'string')
      check('focus.isPasswordTyped', fc.length > 0 && (fc[0].params.isPassword === true || fc[0].params.isPassword === false || fc[0].params.isPassword === null))
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'shutdown', params: {} }) + '\n')
    }, 4000)
  } else if (msg.id === 3) {
    check('shutdown.ok', msg.result && msg.result.ok === true)
    setTimeout(() => { console.log(fail === 0 ? 'SMOKE-UIA OK' : 'SMOKE-UIA FAILED'); process.exit(fail === 0 ? 0 : 1) }, 400)
  } else if (msg.method) {
    events.push({ type: msg.method, params: msg.params || {} })
    if (msg.method === 'fault') console.log('FAULT:', JSON.stringify(msg.params).slice(0, 300))
  }
})
child.stderr.on('data', (d) => console.log('stderr:', String(d).slice(0, 400)))
child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'hello', params: {} }) + '\n')
setTimeout(() => { console.log('TIMEOUT'); child.kill(); process.exit(1) }, 15000)
