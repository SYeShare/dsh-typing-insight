const { stripPinyin } = require('./lib/pinyin.js')
const cases = [
  ['ou是否', '是否'],
  ['ng已经w', '已经'],
  ['wg完成ji', '完成'],
  ['hou后续d', '后续'],
  ['de的ji', '的'],
  ['o', ''],
  ['w', ''],
  ['统计 the data', '统计 the data'],
  ['安装Node', '安装Node'],
  ['使用 const 定义', '使用 const 定义'],
  ["don't stop", "don't stop"],
  ["jie'xia", ''],
  ['nng', ''],
  ['hello world', 'hello world'],
  ['myFunc 完成', 'myFunc 完成'],
  ['var1 赋值', 'var1 赋值'],
  ['编写测试用例 module', '编写测试用例 module'],
  ['接口 document 完成', '接口 document 完成'],
]
let fail = 0
for (const [input, expected] of cases) {
  const r = stripPinyin(input)
  const ok = r.text === expected
  if (!ok) fail++
  console.log((ok ? 'PASS' : 'FAIL') + ' [' + JSON.stringify(input) + '] -> ' + JSON.stringify(r.text) + (ok ? '' : '  期望 ' + JSON.stringify(expected)))
}
console.log(fail === 0 ? 'PY SANITIZER OK' : 'PY SANITIZER FAILED')
process.exit(fail === 0 ? 0 : 1)
