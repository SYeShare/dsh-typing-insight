// run-regression.mjs — 全量回归入口（npm test）
// 用法：node scripts/run-regression.mjs [--with-e2e]（E2E 需要前台焦点，默认跳过）
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const dir = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const withE2e = process.argv.includes('--with-e2e')
const suites = [
  ['pinyin', 'node', ['smoke-test-pinyin.cjs'], 60],
  ['M0', 'node', ['smoke-test.mjs'], 60],
  ['M1', 'node', ['smoke-test-m1.mjs'], 60],
  ['UIA', 'node', ['smoke-test-uia.mjs'], 60],
  ['M2', 'node', ['smoke-test-m2.mjs'], 90],
  ['M3', 'node', ['smoke-test-m3.mjs'], 90],
  ['cold', 'node', ['smoke-test-cold.mjs'], 90],
  ['activity', 'node', ['smoke-test-activity.cjs'], 60],
  ['carry', 'node', ['smoke-test-carry.cjs'], 60],
  ['schema', 'node', ['smoke-test-schema.mjs'], 60],
]
if (withE2e) suites.push(['e2e', 'node', ['_e2e7.cjs'], 120])
let failed = 0
for (const [label, cmd, args, timeoutSec] of suites) {
  const t0 = Date.now()
  const res = spawnSync(cmd, args, { cwd: dir, encoding: 'utf8', timeout: timeoutSec * 1000, maxBuffer: 64 * 1024 * 1024 })
  const ok = res.status === 0
  if (!ok) failed++
  console.log((ok ? 'PASS ' : 'FAIL ') + label + ' (' + Math.round((Date.now() - t0) / 1000) + 's)')
  if (!ok) {
    const out = (res.stdout || '') + (res.stderr || '')
    const lines = out.split(/\r?\n/).filter((l) => /FAIL|Error|error|Traceback/i.test(l)).slice(0, 10)
    console.log('  ' + (lines.join('\n  ') || out.slice(-400)))
  }
}
console.log(failed === 0 ? 'REGRESSION OK (' + suites.length + ' suites)' : 'REGRESSION FAILED ' + failed + '/' + suites.length)
process.exit(failed === 0 ? 0 : 1)
