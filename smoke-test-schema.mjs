// 工具 Schema 冷启动门检查（AD-014/DD-030）：所有 object 节点必须显式声明 additionalProperties
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
const dir = path.dirname(fileURLToPath(import.meta.url))
const src = fs.readFileSync(path.join(dir, 'lib', 'index.js'), 'utf8')
let transformed = src
  .replace("import { defineTool } from '@deepseek-ai/dsh-tools'", 'const defineTool = (t) => { tools.push(t); return t }')
  .replace("import { createSupervisor } from './supervisor.js'", 'const createSupervisor = () => ({ status: () => ({}), pause: () => ({}), resume: () => ({}), getConfig: () => ({}), applyConfig: () => ({}), appsList: () => ({}), dayStats: () => ({}), weekReport: () => ({}), runAnalysis: () => ({}), runExport: () => ({}), clear: () => ({}), maintenance: () => ({}), usageDay: () => ({}), situation: () => ({}), shutdown: () => {} })')
transformed = 'const tools = [];\n' + transformed
const tmp = path.join(dir, '_schema-harness-' + Date.now() + '.mjs')
fs.writeFileSync(tmp, transformed)
try {
  const mod = await import(pathToFileURL(tmp).href)
  const captured = []
  const mockCtx = { tools: { register: (t) => captured.push(t) }, get: () => undefined, on: () => {} }
  await mod.apply(mockCtx)
  let fail = 0
  const errors = []
  function walk(node, label) {
    if (node === null || typeof node !== 'object') return
    if (Array.isArray(node)) { for (const v of node) walk(v, label); return }
    if (node.type === 'object' && !Object.prototype.hasOwnProperty.call(node, 'additionalProperties')) {
      fail++
      errors.push(label + ' 缺少 additionalProperties')
    }
    for (const k of Object.keys(node)) if (k !== 'additionalProperties') walk(node[k], label + '.' + k)
  }
  for (const t of captured) {
    walk(t.parameters, t.name + '.parameters')
    if (t.output && t.output.schema) walk(t.output.schema, t.name + '.output')
    console.log((errors.length ? 'FAIL ' : 'PASS ') + t.name)
    for (const e of errors.splice(0)) console.log('   ' + e)
  }
  console.log('TOOLS: ' + captured.length)
  console.log(fail === 0 ? 'SCHEMA OK' : 'SCHEMA FAILED ' + fail)
  process.exit(fail === 0 ? 0 : 1)
} finally {
  fs.rmSync(tmp, { force: true })
}
