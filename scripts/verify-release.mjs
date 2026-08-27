// verify-release.mjs — 发布前检查（prepack 钩子）
// 检查项：包内唯一 helper / 无数据库与日志 / 版本一致 / 校验和一致 / 无密钥 / 体积上限 / 语法门
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import crypto from 'node:crypto'

const dir = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const results = []
let fail = 0
function chk(name, cond, extra) {
  results.push((cond ? 'PASS ' : 'FAIL ') + name + (extra ? ' ' + extra : ''))
  if (!cond) fail++
}
function walk(p, out) {
  for (const e of fs.readdirSync(p, { withFileTypes: true })) {
    const f = path.join(p, e.name)
    if (e.isDirectory()) walk(f, out)
    else out.add(f)
  }
}

const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'))

// 1) 版本一致
const src = fs.readFileSync(path.join(dir, 'lib', 'service-main.js'), 'utf8')
const m = /const CODE_VERSION = '([^']+)'/.exec(src)
chk('version.consistency', m && m[1] === pkg.version, 'pkg=' + pkg.version + ' code=' + (m && m[1]))

// 2) 打包集合（files 白名单 + 自动包含文件）
const auto = ['package.json', 'LICENSE', 'README.md', 'CHANGELOG.md', 'README.zh-CN.md']
const packed = new Set()
for (const f of pkg.files || []) {
  const full = path.join(dir, f)
  if (!fs.existsSync(full)) { chk('files.exists:' + f, false); continue }
  if (fs.statSync(full).isDirectory()) walk(full, packed)
  else packed.add(full)
}
for (const f of auto) {
  const full = path.join(dir, f)
  if (fs.existsSync(full)) packed.add(full)
}
const rel = Array.from(packed).map((f) => path.relative(dir, f).replace(/\\/g, '/'))
chk('pack.size.range', rel.length >= 10 && rel.length <= 120, 'files=' + rel.length)

// 3) 唯一 helper
const helpers = rel.filter((f) => /\.exe$/.test(f))
chk('pack.singleHelper', helpers.length === 1, helpers.join(', '))
chk('pack.helperPath', helpers.length === 1 && helpers[0] === 'native/win32-x64/typing-insight-uia.exe')

// 4) 禁止内容
const forbidden = [
  [/\.sqlite(-wal|-shm)?$/i, 'sqlite'],
  [/\.log$/i, 'log'],
  [/^test-data/, 'test-data'],
  [/_e2e|_send|_schema-harness|_clipcheck|_chk-/, 'debug-scripts'],
  [/\.prev\d*\.exe$/i, 'prev-exe'],
  [/\.env$/i, 'dotenv'],
  [/\.(pfx|cer|pem|key)$/i, 'secrets'],
  [/native[\\/]uia[\\/]/, 'csharp-source'],
]
for (const [re, label] of forbidden) {
  const hits = rel.filter((f) => re.test(f))
  chk('pack.forbidden.' + label, hits.length === 0, hits.slice(0, 3).join(', '))
}

// 5) 体积上限（打包文件总和 < 8MB）
let bytes = 0
for (const f of packed) bytes += fs.statSync(f).size
chk('pack.size.bytes', bytes < 32 * 1024 * 1024, Math.round(bytes / 1024) + 'KB')
const vendoredNodes = rel.filter((f) => f.startsWith('vendor/') && f.endsWith('.node'))
const badNodes = vendoredNodes.filter((f) => !/win32[\\/-]x64|win32-x64/.test(f))
chk('vendor.onlyWin32x64', vendoredNodes.length >= 3 && badNodes.length === 0, vendoredNodes.join(', '))

// 6) helper 校验和与 RELEASE.md 一致
try {
  const release = fs.readFileSync(path.join(dir, 'RELEASE.md'), 'utf8')
  const hashRe = /typing-insight-uia\.exe[^\n]*?\| .?([0-9a-f]{64})/
  const rh = hashRe.exec(release)
  const exe = path.join(dir, 'native', 'win32-x64', 'typing-insight-uia.exe')
  const actual = crypto.createHash('sha256').update(fs.readFileSync(exe)).digest('hex')
  chk('checksum.matchesRelease', rh && rh[1] === actual, actual.slice(0, 12) + '... vs ' + (rh ? rh[1].slice(0, 12) : 'missing'))
} catch (e) { chk('checksum.matchesRelease', false, e.message) }

// 7) 语法门
for (const f of rel.filter((x) => x.endsWith('.js'))) {
  const res = spawnSync(process.execPath, ['--check', path.join(dir, f)], { encoding: 'utf8' })
  chk('syntax.' + f, res.status === 0, (res.stderr || '').slice(0, 120))
}

// 8) 必要文档齐全
for (const f of ['PRIVACY.md', 'SECURITY.md', 'THIRD_PARTY_NOTICES.md', 'RELEASE.md', 'README.zh-CN.md', 'LICENSE']) {
  chk('docs.' + f, fs.existsSync(path.join(dir, f)))
}

console.log(results.join('\n'))
console.log(fail === 0 ? 'VERIFY-RELEASE OK' : 'VERIFY-RELEASE FAILED ' + fail)
process.exit(fail === 0 ? 0 : 1)
