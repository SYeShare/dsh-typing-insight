// 统一版本号：package.json.version + lib/service-main.js CODE_VERSION（两处必须一致，prepack 门校验）
// 用法：node scripts/bump-version.mjs 1.0.0-rc.2
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const dir = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const v = process.argv[2]
if (!v || !/^\d+\.\d+\.\d+(-[\w.]+)?$/.test(v)) {
  console.log('usage: node scripts/bump-version.mjs <semver>  例: node scripts/bump-version.mjs 1.0.0-rc.2')
  process.exit(1)
}
const pkgPath = path.join(dir, 'package.json')
const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'))
const old = pkg.version
pkg.version = v
fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n')
const svc = path.join(dir, 'lib', 'service-main.js')
let src = fs.readFileSync(svc, 'utf8')
src = src.replace(/const CODE_VERSION = '[^']+'/, "const CODE_VERSION = '" + v + "'")
fs.writeFileSync(svc, src)
console.log('bumped ' + old + ' -> ' + v)
console.log('后续：更新 CHANGELOG.md → git add -A && git commit → npm.cmd publish --access public --tag next')
