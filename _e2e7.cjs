const { spawn, execSync } = require('child_process')
const http = require('http')
const path = require('path')
const fs = require('fs')
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
const dir = 'D:/Doc/输入记录与分析插件/plugin'
const PROF = 'D:/Doc/_e2eprof7'
const DATA = dir + '/test-data-e2e-' + Date.now()
fs.mkdirSync(DATA, { recursive: true })
const PORT = 18723
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const pageLines = []
let cmdState = { seq: 0, cmd: null }
const server = http.createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*')
  if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return }
  if (req.url === '/cmd' && req.method === 'GET') { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(cmdState)); return }
  if (req.url === '/evt' && req.method === 'POST') {
    let body = ''
    req.on('data', (c) => { body += c })
    req.on('end', () => { try { pageLines.push(JSON.parse(body)) } catch { pageLines.push({ raw: String(body).slice(0, 200) }) } res.writeHead(200); res.end('ok') })
    return
  }
  res.writeHead(404); res.end()
})
function pids() {
  try {
    return execSync('tasklist /FO CSV /NH', { encoding: 'utf8' }).split(/\r?\n/).filter((l) => l.includes('typing-insight')).map((l) => { const m = l.match(/"(d+)"/); return m ? Number(m[1]) : 0 }).filter((x) => x > 0)
  } catch { return [] }
}
async function main() {
  await new Promise((r) => server.listen(PORT, '127.0.0.1', r))
  const before = pids()
  const url = 'file:///' + encodeURI(dir.replace(/\\/g, '/')) + '/_e2e7.html'
  const edge = spawn(EDGE, ['--user-data-dir=' + PROF, '--no-first-run', '--no-default-browser-check', '--disable-sync', '--no-sync', '--app=' + url], { stdio: 'ignore' })
  edge.on('exit', (code) => console.log('EDGE_CHILD_EXIT code=' + code))
  await sleep(4500)
  const svc = spawn(process.execPath, [path.join(dir, 'lib', 'service-main.js')], {
    env: { ...process.env, TYPING_INSIGHT_TOKEN: 't1', TYPING_INSIGHT_DATA_DIR: DATA, TYPING_INSIGHT_DEBUG: '1' },
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  const { createInterface } = require('readline')
  const rl = createInterface({ input: svc.stdout })
  let svcErr = ''
  svc.stderr.on('data', (d) => { svcErr += String(d) })
  let rpcId = 0
  function send(m, p) { svc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: String(++rpcId), method: m, params: p || {} }) + '\n') }
  rl.on('line', (l) => { try { const m = JSON.parse(l); if (m.id === '1') send('config.apply', { config: { authorized: true, enabled: true, paused: false, scope: { mode: 'blacklist', rules: [] } } }) } catch {} })
  send('hello', { token: 't1' })
  await sleep(3000)
  console.log('PAGE_EVTS_AFTER_LOAD:', pageLines.length)
  const markA = pageLines.length
  let aOut = ''
  try { aOut = execSync('powershell -NoProfile -ExecutionPolicy Bypass -File "' + dir + '/_send7.ps1" -Mode activate', { encoding: 'utf8' }) } catch (e) { aOut = 'ERR ' + String(e.stdout || e.message || e).trim().slice(0, 160) }
  send('debug.key', { appPath: EDGE, ts_utc_ms: Date.now() })
  cmdState = { seq: cmdState.seq + 1, cmd: 'type:ascii' }
  await sleep(3000)
  const eventsA = pageLines.slice(markA)
  const markB = pageLines.length
  let bOut = ''
  try { bOut = execSync('powershell -NoProfile -ExecutionPolicy Bypass -File "' + dir + '/_send7.ps1" -Mode paste', { encoding: 'utf8' }) } catch (e) { bOut = 'ERR ' + String(e.stdout || e.message || e).trim().slice(0, 160) }
  await sleep(3000)
  const eventsB = pageLines.slice(markB)
  await sleep(1000)
  const Database = require('better-sqlite3')
  const date = new Date(Date.now() + 480 * 60000).toISOString().slice(0, 10)
  const out = { phaseA: String(aOut).trim(), phaseB: String(bOut).trim(), keys: 0, texts: 0, samples: [], dbErr: null }
  try {
    const db = new Database(path.join(DATA, 'days', date.slice(0, 4), date + '.sqlite'), { readonly: true })
    out.keys = db.prepare('select count(*) c from key_events').get().c
    out.texts = db.prepare('select count(*) c from text_records').get().c
    out.samples = db.prepare('select text_plain from text_records order by id desc limit 8').all().map((x) => x.text_plain)
    db.close()
  } catch (e) { out.dbErr = e.message }
  const read = (f) => { try { return fs.readFileSync(path.join(DATA, f), 'utf8') } catch { return null } }
  out.health = read('uia-health.json')
  out.trace = read('uia-trace.log')
  out.snapLog = read('uia-snap.log')
  out.keyDrops = read('key-drop.log')
  out.svcErr = svcErr.slice(0, 2000)
  const summarize = (arr) => {
    const counts = {}
    for (const e of arr) counts[e.t] = (counts[e.t] || 0) + 1
    const interesting = arr.filter((e) => e.t !== 'heartbeat')
    return { counts, interesting }
  }
  out.eventsA = summarize(eventsA)
  out.eventsB = summarize(eventsB)
  const strict = []
  const hasABC = (out.samples || []).indexOf('abc123') >= 0
  const hasWX = (out.samples || []).indexOf('微信测试') >= 0
  const onlyExpected = (out.samples || []).every((s) => s === 'abc123' || s === '微信测试')
  strict.push((hasABC ? 'PASS' : 'FAIL') + ' strict.abc123-exact')
  strict.push((hasWX ? 'PASS' : 'FAIL') + ' strict.weixin-exact')
  strict.push((out.texts === 2 ? 'PASS' : 'FAIL') + ' strict.texts-2')
  strict.push((onlyExpected ? 'PASS' : 'FAIL') + ' strict.no-duplicate-carry')
  console.log('=== E2E7 RESULT ===')
  console.log(JSON.stringify(out, null, 1).slice(0, 14000))
  console.log('STRICT:', strict.join(' | '))
  svc.kill(); edge.kill(); server.close()
  await sleep(1200)
  const after = pids()
  for (const pid of after) { if (!before.includes(pid)) { try { execSync('taskkill /F /PID ' + pid) } catch {} } }
  fs.rmSync(PROF, { recursive: true, force: true })
  fs.rmSync(DATA, { recursive: true, force: true })
  process.exit(0)
}
main().catch((e) => { console.log('FATAL', e.message); process.exit(1) })
setTimeout(() => { console.log('TIMEOUT'); process.exit(1) }, 75000)
