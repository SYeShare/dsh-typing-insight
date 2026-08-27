/**
 * analysis.js — M4 本地分析：分词、关键词（TF）、主题聚类（TF-IDF + 余弦）、抽取式摘要。
 * 全部本地运行（AD-004），无网络依赖。
 */
import { Jieba } from '../vendor/@node-rs/jieba/index.js'

const jieba = new Jieba()

const STOPWORDS = new Set(['的', '了', '是', '在', '我', '你', '他', '她', '它', '们', '这', '那', '有', '和', '与', '就', '都', '而', '及', '或', '也', '被', '把', '让', '向', '从', '到', '对', '为', '以', '于', '之', '上', '下', '中', '个', '些', '要', '会', '能', '可以', '没有', '不', '还', '又', '很', '太', '更', '最', '已经', '正在', '因为', '所以', '但是', '如果', '然后', '一个', '自己', '什么', '怎么', '为什么', '谢谢', '感觉', '觉得', '这个', '那个', '就是', '还是', '处理', '进行', '完成', '相关', '问题', '工作', '内容', '现在', '今天', '昨天', '需要', '应该', '通过', '开始', '继续', '主要', '目前', '情况'])

export function tokenize(text) {
  if (!text) return []
  const raw = jieba.cut(String(text), true)
  const out = []
  for (const w of raw) {
    const t = w.trim()
    if (!t) continue
    if (STOPWORDS.has(t)) continue
    const isCjk = /^[一-鿿]/.test(t)
    if (isCjk && t.length >= 2) out.push(t)
    else if (!isCjk && /^[A-Za-z][A-Za-z0-9._-]{2,}$/.test(t)) out.push(t.toLowerCase())
  }
  return out
}

export function keywordsFromTokens(tokenLists, topN) {
  const freq = new Map()
  for (const list of tokenLists) {
    for (const w of list) freq.set(w, (freq.get(w) || 0) + 1)
  }
  return Array.from(freq.entries()).map(([word, count]) => ({ word, count })).sort((a, b) => b.count - a.count).slice(0, topN || 20)
}

export function splitSentences(text) {
  return String(text || '').split(/[。！？!?;；]+/).concat(String(text || '').split(String.fromCharCode(10))).map((s) => s.trim()).filter((s) => s.length >= 4)
}

function docVector(tokens, idf) {
  const tf = new Map()
  for (const w of tokens) tf.set(w, (tf.get(w) || 0) + 1)
  const vec = new Map()
  for (const [w, c] of tf) vec.set(w, (c / Math.max(tokens.length, 1)) * (idf.get(w) || 1))
  return vec
}

function cosine(a, b) {
  let dot = 0, na = 0, nb = 0
  for (const [w, v] of a) { na += v * v; const bv = b.get(w); if (bv) dot += v * bv }
  for (const [, v] of b) nb += v * v
  if (na === 0 || nb === 0) return 0
  return dot / Math.sqrt(na * nb)
}

/** docs: [{ id, text, appName }] → { topics: [{label, keywords, samples, weight}], keywords } */
export function analyzeDocs(docs, opts) {
  opts = opts || {}
  const maxTopics = Math.max(1, Math.min(5, opts.maxTopics || 5))
  const allTokens = docs.map((d) => tokenize(d.text))
  const keywords = keywordsFromTokens(allTokens, 20)
  if (!docs.length) return { keywords: [], topics: [] }
  // IDF
  const df = new Map()
  for (const list of allTokens) {
    const seen = new Set(list)
    for (const w of seen) df.set(w, (df.get(w) || 0) + 1)
  }
  const N = Math.max(docs.length, 1)
  const idf = new Map()
  for (const [w, c] of df) idf.set(w, Math.log(1 + N / (1 + c)))
  const vecs = docs.map((d, i) => docVector(allTokens[i], idf))
  // 贪心选中心（确定性）
  const k = Math.min(maxTopics, docs.length)
  const centers = []
  const used = new Set()
  if (k >= 1) { centers.push(0); used.add(0) }
  while (centers.length < k) {
    let best = -1, bestScore = -1
    for (let i = 0; i < docs.length; i++) {
      if (used.has(i)) continue
      let minSim = 1
      for (const c of centers) minSim = Math.min(minSim, cosine(vecs[i], vecs[c]))
      if (minSim > bestScore) { bestScore = minSim; best = i }
    }
    if (best < 0) break
    centers.push(best); used.add(best)
  }
  const assign = docs.map(() => 0)
  for (let i = 0; i < docs.length; i++) {
    let bestC = 0, bestSim = -1
    for (let c = 0; c < centers.length; c++) {
      const s = cosine(vecs[i], vecs[centers[c]])
      if (s > bestSim) { bestSim = s; bestC = c }
    }
    assign[i] = bestC
  }
  const topics = []
  for (let c = 0; c < centers.length; c++) {
    const memberTokens = []
    const memberDocs = []
    for (let i = 0; i < docs.length; i++) { if (assign[i] === c) { memberTokens.push(allTokens[i]); memberDocs.push(docs[i]) } }
    if (!memberDocs.length) continue
    const kw = keywordsFromTokens(memberTokens, 5).map((x) => x.word)
    const label = kw.slice(0, 2).join('/') || '未命名主题'
    const samples = memberDocs.slice(0, 3).map((d) => d.text.slice(0, 120))
    topics.push({ label, keywords: kw, samples, weight: memberDocs.length / docs.length })
  }
  topics.sort((a, b) => b.weight - a.weight)
  return { keywords, topics: topics.slice(0, maxTopics) }
}

/** 抽取式摘要：关键词加权句子，最多 maxLen 字符。 */
export function extractiveSummary(text, maxLen) {
  const max = maxLen || 200
  const sentences = splitSentences(text)
  if (!sentences.length) return String(text || '').slice(0, max)
  const freq = new Map()
  for (const s of sentences) { for (const w of tokenize(s)) freq.set(w, (freq.get(w) || 0) + 1) }
  const scored = sentences.map((s) => {
    let score = 0
    const toks = tokenize(s)
    for (const w of toks) score += freq.get(w) || 0
    return { s, score: toks.length ? score / toks.length : 0 }
  }).sort((a, b) => b.score - a.score)
  let out = '', used = 0
  for (const x of scored) {
    if (used >= 3) break
    if (out.length + x.s.length > max) continue
    out += x.s + '。'
    used++
  }
  return out || sentences[0].slice(0, max)
}
