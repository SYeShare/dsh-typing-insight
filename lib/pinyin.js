/**
 * pinyin.js — 拼音残留清理：区分拼音与英文/代码。
 * 规则：
 *  1) 含撇号的拉丁串：命中英文缩写词表 → 保留；否则判为拼音 → 删除；
 *  2) 紧邻中文（无空白分隔）的拉丁串：命中英文/代码词表 → 保留；否则判为拼音 → 删除；
 *  3) 孤立短拉丁串（<=2 字符且两侧无英文语境）：不在词表 → 删除；
 *  4) 其余英文语境（带空格分隔的完整英文句段）原样保留。
 */
import { isEnglishToken } from './english-words.js'

const CJK_RE = /[一-鿿]/
const LATIN_RE = /[A-Za-z]/

export function isCjkChar(ch) { return CJK_RE.test(ch) }

function isLatinRunPinyinSuspect(run, prevChar, nextChar) {
  const lower = run.toLowerCase()
  // 1) 含撇号：只保留英文缩写词（don't / it's 等）
  if (lower.indexOf(String.fromCharCode(39)) >= 0) {
    return !isEnglishToken(lower)
  }
  // 2) 含大写/数字/下划线 → 代码标识符，保留
  if (/[A-Z0-9_]/.test(run)) return false
  // 2.5) 邮件上下文：拉丁串后紧跟 @（邮箱本地部分）→ 保留，避免拆散邮箱前缀
  if (nextChar === '@') return false
  // 3) 紧邻中文（无空白分隔）→ 拼音残留
  const cjkPrev = Boolean(prevChar && CJK_RE.test(prevChar))
  const cjkNext = Boolean(nextChar && CJK_RE.test(nextChar))
  if (cjkPrev || cjkNext) {
    // 单字符单位（如 3s / 5ms）仅紧邻数字时保留
    if (run.length === 1 && ((prevChar && /[0-9]/.test(prevChar)) || (nextChar && /[0-9]/.test(nextChar)))) return false
    // 长度>=3 且在词表 → 视为夹在中文里的真实英文词（如 python、module）
    if (run.length >= 3 && isEnglishToken(lower)) return false
    return true
  }
  // 4) 完全孤立（整条记录只有它）→ 拼音残留，删除
  if (prevChar === null && nextChar === null) return true
  // 5) 常见英文词表 → 保留
  if (isEnglishToken(lower)) return false
  // 6) 两侧有空白分隔 → 英文语境，保留（如 "hello world"）
  if (prevChar === ' ' || nextChar === ' ') return false
  // 7) 其他（标点邻接等）→ 保守保留
  return false
}

/** 清理文本中的拼音残留，返回 { text, removed } */
export function stripPinyin(text) {
  const s = String(text || '')
  if (!s) return { text: s, removed: 0 }
  let out = ''
  let i = 0
  let removed = 0
  while (i < s.length) {
    const ch = s[i]
    if (LATIN_RE.test(ch)) {
      let j = i
      while (j < s.length && /[A-Za-z']/.test(s[j])) j++
      const run = s.slice(i, j)
      const prevChar = i > 0 ? s[i - 1] : null
      const nextChar = j < s.length ? s[j] : null
      if (isLatinRunPinyinSuspect(run, prevChar, nextChar)) {
        removed++
      } else {
        out += run
      }
      i = j
    } else {
      out += ch
      i++
    }
  }
  // 清理多余空白
  out = out.replace(/ {2,}/g, ' ').replace(/^ +| +$/g, '')
  return { text: out, removed }
}
