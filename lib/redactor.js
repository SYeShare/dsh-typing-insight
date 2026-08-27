/**
 * redactor.js — DD-015 脱敏器（纯 JS，无依赖）。
 * 规则：手机号、身份证、银行卡（Luhn）、邮箱；跨片段尾缓冲。
 * 返回 { text, count, flags }；flags 位图：1=手机号 2=身份证 4=银行卡 8=邮箱。
 */

const PHONE_RE = /(?<![0-9])(1[3-9][0-9])([0-9]{4})([0-9]{4})(?![0-9])/g
const ID_RE = /(?<![0-9])([0-9]{6})([0-9]{8})([0-9]{3})([0-9Xx])(?![0-9])/g
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g
const CARD_RE = /(?<![0-9])([0-9][0-9 -]{11,17}[0-9])(?![0-9])/g

export function isLuhn(digits) {
  let sum = 0
  let alt = false
  for (let i = digits.length - 1; i >= 0; i--) {
    let n = digits.charCodeAt(i) - 48
    if (alt) { n *= 2; if (n > 9) n -= 9 }
    sum += n
    alt = !alt
  }
  return sum % 10 === 0
}

function isValidIdCard(m) {
  const date = m[2]
  const y = Number(date.slice(0, 4)), mo = Number(date.slice(4, 6)), d = Number(date.slice(6, 8))
  if (y < 1900 || y > 2100 || mo < 1 || mo > 12 || d < 1 || d > 31) return false
  // 校验位（GB 11643）
  const base = m[1] + date + m[3]
  const w = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2]
  const chk = '10X98765432'
  let s = 0
  for (let i = 0; i < 17; i++) s += (base.charCodeAt(i) - 48) * w[i]
  return chk[s % 11] === m[4].toUpperCase()
}

export function redactText(text) {
  if (typeof text !== 'string' || !text) return { text, count: 0, flags: 0 }
  let out = text
  let count = 0
  let flags = 0
  // 手机号
  out = out.replace(PHONE_RE, (m, p1, p2, p3) => { count++; flags |= 1; return p1 + '****' + p3 + '[已脱敏:手机号]' })
  // 身份证（含校验位验证）
  out = out.replace(ID_RE, (m, g1, g2, g3, g4) => {
    if (isValidIdCard([null, g1, g2, g3, g4])) { count++; flags |= 2; return g1.slice(0, 6) + '********' + g1.slice(14) + '[已脱敏:身份证]' }
    return m
  })
  // 银行卡（Luhn，允许空格/短横线）
  out = out.replace(CARD_RE, (m, g1) => {
    const digits = g1.replace(/[ -]/g, '')
    if (digits.length >= 13 && digits.length <= 19 && isLuhn(digits)) {
      count++; flags |= 4
      return digits.slice(0, 4) + ' **** ' + digits.slice(-4) + '[已脱敏:银行卡]'
    }
    return m
  })
  // 邮箱
  out = out.replace(EMAIL_RE, (m) => { count++; flags |= 8; return '[已脱敏:邮箱]' })
  return { text: out, count, flags }
}

/** 跨片段尾缓冲：保留可能被拆分到下一次 commit 的尾部片段（最多 32 字符）。 */
export function tailCarry(prev, tail) {
  const joined = (tail || '') + (prev || '')
  if (!joined) return ''
  // 保留末尾的数字/邮箱前缀片段
  const m = joined.match(/[0-9A-Za-z._%+-@]{1,32}$/)
  return m ? m[0] : ''
}

export function redactWithCarry(fullText) {
  const r = redactText(fullText)
  return r
}
