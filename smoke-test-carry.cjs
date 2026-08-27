// carry 语义回归（防重复计数 + 跨片段脱敏）: 3 组用例
const { spawn } = require('child_process')
const path = require('path')
const fs = require('fs')
const dir = 'D:/Doc/输入记录与分析插件/plugin'
const DATA = dir + '/test-data-carry-' + Date.now()
fs.mkdirSync(DATA, { recursive: true })
const { createInterface } = require('readline')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const results = []
function chk(name, cond, extra) { results.push((cond ? 'PASS ' : 'FAIL ') + name + (extra ? ' ' + extra : '')); if (!cond) process.exitCode = 1 }
async function main() {
  const svc = spawn(process.execPath, [path.join(dir, 'lib', 'service-main.js')], {
    env: { ...process.env, TYPING_INSIGHT_TOKEN: 't1', TYPING_INSIGHT_DATA_DIR: DATA, TYPING_INSIGHT_DEBUG: '1' },
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  const rl = createInterface({ input: svc.stdout })
  let id = 0
  const pending = new Map()
  function call(m, p) {
    return new Promise((resolve) => {
      const i = String(++id)
      pending.set(i, resolve)
      svc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: i, method: m, params: p || {} }) + '\n')
    })
  }
  rl.on('line', (l) => {
    let m; try { m = JSON.parse(l) } catch { return }
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id) }
  })
  await call('hello', { token: 't1' })
  await call('config.apply', { config: { scope: { mode: 'blacklist', rules: [] } } })
  // 用例1：普通字母数字 carry 不得重复入库（E2E 场景）
  await call('debug.snapshot', { text: '', controlId: 'c1', pid: 771, appPath: 'C:/fake/t1.exe' })
  await call('debug.snapshot', { text: 'abc123', controlId: 'c1', pid: 771, appPath: 'C:/fake/t1.exe' })
  await call('debug.snapshot', { text: 'abc123微信测试zhangha', controlId: 'c1', pid: 771, appPath: 'C:/fake/t1.exe' })
  // 用例2：跨片段手机号 → 前段被回裁，后段存脱敏全文
  await call('debug.snapshot', { text: '', controlId: 'c2', pid: 771, appPath: 'C:/fake/t1.exe' })
  await call('debug.snapshot', { text: '138', controlId: 'c2', pid: 771, appPath: 'C:/fake/t1.exe' })
  await call('debug.snapshot', { text: '13812345678', controlId: 'c2', pid: 771, appPath: 'C:/fake/t1.exe' })
  // 用例3：跨片段邮箱 → 前段回裁为 '联系'，后段存脱敏全文
  await call('debug.snapshot', { text: '', controlId: 'c3', pid: 771, appPath: 'C:/fake/t1.exe' })
  await call('debug.snapshot', { text: '联系abc@', controlId: 'c3', pid: 771, appPath: 'C:/fake/t1.exe' })
  await call('debug.snapshot', { text: '联系abc@163.com', controlId: 'c3', pid: 771, appPath: 'C:/fake/t1.exe' })
  await sleep(1000)
  const date = new Date(Date.now() + 480 * 60000).toISOString().slice(0, 10)
  const Database = require('better-sqlite3')
  const db = new Database(path.join(DATA, 'days', date.slice(0, 4), date + '.sqlite'), { readonly: true })
  const all = db.prepare('SELECT control_id_hash, text_plain, input_units FROM text_records ORDER BY id').all()
  for (const r of all) console.log('ROW', r.control_id_hash.slice(0, 8), JSON.stringify(r.text_plain), 'units=' + r.input_units)
  const c1 = all.filter((r) => r.control_id_hash === all[0].control_id_hash)
  chk('case1.abc123-stored', c1.some((r) => r.text_plain === 'abc123'))
  chk('case1.weixin-exact', c1.some((r) => r.text_plain === '微信测试'))
  chk('case1.no-duplicate', !c1.some((r) => String(r.text_plain).indexOf('abc123微信') >= 0))
  const c2 = all.filter((r) => r.control_id_hash === all.find((r2) => String(r2.text_plain).indexOf('[已脱敏:手机号]') >= 0)?.control_id_hash)
  chk('case2.masked-only', c2.length === 1 && String(c2[0].text_plain).indexOf('[已脱敏:手机号]') >= 0)
  const c3 = all.filter((r) => r.control_id_hash === all.find((r2) => String(r2.text_plain).indexOf('[已脱敏:邮箱]') >= 0)?.control_id_hash)
  chk('case3.email-masked', c3.some((r) => String(r.text_plain).indexOf('[已脱敏:邮箱]') >= 0))
  chk('case3.prev-trimmed', c3.some((r) => r.text_plain === '联系'))
  const cat = new Database(path.join(DATA, 'catalog.sqlite'), { readonly: true })
  const st = cat.prepare('SELECT SUM(input_units) u, SUM(text_record_count) n FROM daily_stats').get()
  console.log('STATS units=' + st.u + ' records=' + st.n)
  db.close(); cat.close()
  await call('shutdown', {})
  await sleep(800)
  svc.kill()
  fs.rmSync(DATA, { recursive: true, force: true })
  console.log(results.join('\n'))
  const fails = results.filter((r) => r.startsWith('FAIL')).length
  console.log(fails === 0 ? 'CARRY OK' : 'CARRY FAILED ' + fails)
  process.exit(fails === 0 ? 0 : 1)
}
main().catch((e) => { console.log('FATAL', e.message); process.exit(1) })
setTimeout(() => { console.log('TIMEOUT'); process.exit(1) }, 30000)
