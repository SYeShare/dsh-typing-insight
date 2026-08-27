/**
 * diff.js — DD-014 前后缀 diff：提取由输入产生的新增中段。
 * 返回 { added: string|null, kind: 'input'|'baseline'|'paste-suspect'|'too-large'|'no-change' }
 */

const MAX_ADDED = 16384

export function extractAdded(prev, next) {
  if (prev === null || prev === undefined) return { added: null, kind: 'baseline' }
  if (prev === next) return { added: null, kind: 'no-change' }
  // 最长公共前缀
  let p = 0
  const minLen = Math.min(prev.length, next.length)
  while (p < minLen && prev[p] === next[p]) p++
  // 最长公共后缀（不越过前缀边界）
  let s = 0
  while (s < minLen - p && prev[prev.length - 1 - s] === next[next.length - 1 - s]) s++
  const added = next.slice(p, next.length - s)
  if (added.length === 0) return { added: null, kind: 'no-change' }
  if (added.length > MAX_ADDED) return { added: null, kind: 'too-large' }
  return { added, kind: 'input' }
}

/** 粘贴/程序化更新判定：与最近按键时间间隔过大或按键不足。 */
export function isPasteSuspect(added, keyInfo) {
  if (!keyInfo || !keyInfo.count || keyInfo.count === 0) return true
  const gap = Date.now() - keyInfo.lastTs
  if (gap > 5000) return true
  // 一次变化远超按键数能解释的长度（每键最多 4 字符，含 IME）
  if (added.length > keyInfo.count * 4 + 8) return true
  return false
}
