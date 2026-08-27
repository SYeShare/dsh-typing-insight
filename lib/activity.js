/**
 * activity.js — DD-043/AD-028 ActivityClock
 * 输入：前台归属事件（activity.foreground）、5s 心跳（idleMs/sessionLocked/fgPid）、按键交互计数
 * 输出：app_usage_segments 行（foreground 段含 active_ms/strong_ms；gap 段 app_key=null）
 * 口径：前台活跃 = foreground ∩ unlocked ∩ idleAge<timeout ∩ healthy；缺口不补齐、锁屏不跨段。
 */
const DAY_MS = 86400000

export function localDayKeyOf(utcMs, tzOffsetMin) {
  const off = (tzOffsetMin || 480) * 60000
  return new Date(utcMs + off).toISOString().slice(0, 10)
}

export function dayStartUtcOf(utcMs, tzOffsetMin) {
  const off = (tzOffsetMin || 480) * 60000
  return utcMs - ((utcMs + off) % DAY_MS)
}

export function createActivityClock(opts) {
  opts = opts || {}
  const store = opts.store || {}
  const writeSegment = typeof store.writeUsageSegment === 'function' ? store.writeUsageSegment : () => {}
  const setState = typeof store.setState === 'function' ? store.setState : () => {}
  const tz = opts.tzOffsetMin || 480
  const heartbeatMs = opts.heartbeatMs || 5000
  const gapMaxMs = Math.max(15000, heartbeatMs * 3)
  let idleTimeoutMs = opts.idleTimeoutMs != null ? opts.idleTimeoutMs : 180000
  let strongWindowMs = opts.strongWindowMs != null ? opts.strongWindowMs : 30000
  let checkpointMs = opts.checkpointMs != null ? opts.checkpointMs : 300000
  let policies = {}

  let open = null // { appKey, policy, confidence, startUtc, activeMs, strongMs, interactions }
  let lastTickUtc = 0
  let locked = false
  let lastInputUtc = 0
  let initialized = false
  let enabled = true

  function configure(c) {
    if (!c) return
    enabled = c.enabled !== false
    if ([60, 180, 300].includes(Number(c.idleTimeoutSeconds))) idleTimeoutMs = Number(c.idleTimeoutSeconds) * 1000
    if (typeof c.strongInteractionWindowSeconds === 'number' && c.strongInteractionWindowSeconds > 0) strongWindowMs = c.strongInteractionWindowSeconds * 1000
    policies = {}
    for (const p of (Array.isArray(c.perAppPolicies) ? c.perAppPolicies : [])) {
      if (p && p.appKey && ['standard', 'foreground', 'excluded'].includes(p.policy)) policies[p.appKey] = p.policy
    }
  }

  function policyOf(appKey) { return appKey && policies[appKey] ? policies[appKey] : 'standard' }

  function writeSeg(seg) {
    try { writeSegment(seg) } catch { /* ignore */ }
    try { setState('activity_last_utc_ms', String(seg.end_utc_ms)) } catch { /* ignore */ }
  }

  // 纯函数投影：给定段在 [from, to] 内可计入的 active/strong 毫秒（AFK 回裁语义）
  function project(seg, from, to) {
    if (to <= from) return { active: 0, strong: 0 }
    let active = 0
    let strong = 0
    if (seg.policy === 'foreground') {
      active = to - from
    } else if (lastInputUtc > 0) {
      const activeEnd = Math.min(to, lastInputUtc + idleTimeoutMs)
      if (activeEnd > from) active = activeEnd - from
    }
    if (lastInputUtc > 0) {
      const strongEnd = Math.min(to, lastInputUtc + strongWindowMs)
      if (strongEnd > from) strong = strongEnd - from
    }
    return { active, strong }
  }

  function creditTo(utc) {
    if (!open) return
    const from = Math.max(open.startUtc, lastTickUtc)
    const p = project(open, from, utc)
    open.activeMs += p.active
    open.strongMs += p.strong
  }

  // 当前未关闭段的快照（不推进内部状态，避免与后续 tick 重复计费）
  function snapshot(utc) {
    if (!open) return null
    const from = Math.max(open.startUtc, lastTickUtc)
    const p = project(open, from, utc)
    return {
      app_key: open.appKey, kind: 'foreground', policy: open.policy, confidence: open.confidence || 'ok',
      start_utc_ms: open.startUtc, end_utc_ms: utc,
      active_ms: Math.round(open.activeMs + p.active), strong_ms: Math.round(open.strongMs + p.strong),
      interaction_count: open.interactions, live: true,
    }
  }

  // 周期性落盘：open 段超过 checkpointMs 就关闭重开，防崩溃丢段
  function checkpoint(utc) {
    if (!open || utc - open.startUtc < checkpointMs) return
    const appKey = open.appKey
    const policy = open.policy
    const confidence = open.confidence
    creditTo(utc)
    lastTickUtc = utc
    closeAt(utc)
    openAt(appKey, utc, confidence)
  }

  function closeAt(utc) {
    if (!open) return
    creditTo(utc)
    if (utc > open.startUtc) {
      const dayKey = utc === dayStartUtcOf(utc, tz) ? localDayKeyOf(utc - 1, tz) : localDayKeyOf(utc, tz)
      writeSeg({
        app_key: open.appKey, kind: 'foreground', policy: open.policy, confidence: open.confidence || 'ok',
        start_utc_ms: open.startUtc, end_utc_ms: utc,
        active_ms: Math.round(open.activeMs), strong_ms: Math.round(open.strongMs),
        interaction_count: open.interactions,
        local_date: dayKey,
      })
    }
    open = null
  }

  function openAt(appKey, utc, confidence) {
    if (!appKey || policyOf(appKey) === 'excluded') return
    open = { appKey, policy: policyOf(appKey), confidence: confidence || 'ok', startUtc: utc, activeMs: 0, strongMs: 0, interactions: 0 }
  }

  function splitMidnights(utc) {
    if (!open) return
    while (open.startUtc < dayStartUtcOf(utc, tz)) {
      const b = dayStartUtcOf(utc, tz)
      const appKey = open.appKey
      const policy = open.policy
      const confidence = open.confidence
      closeAt(b)
      open = { appKey, policy, confidence, startUtc: b, activeMs: 0, strongMs: 0, interactions: 0 }
    }
  }

  function tick(utc, info) {
    if (!enabled) return
    info = info || {}
    if (!initialized) {
      initialized = true
      lastTickUtc = utc
      lastInputUtc = typeof info.idleMs === 'number' ? utc - Math.max(0, info.idleMs) : 0
      if (info.appKey && !info.locked) openAt(info.appKey, utc, info.confidence)
      if (info.locked) locked = true
      return
    }
    if (typeof info.idleMs === 'number') lastInputUtc = utc - Math.max(0, info.idleMs)
    // 规则 6：键盘交互信号也刷新最后输入时间（降级模式下仍可判活跃）
    if (info.interactionDelta > 0) lastInputUtc = Math.max(lastInputUtc, utc)
    // 规则 4：心跳缺口（锁屏跨度不记 gap）
    if (utc - lastTickUtc > gapMaxMs) {
      if (!locked && !info.locked) {
        writeSeg({ app_key: null, kind: 'gap', policy: 'none', confidence: 'degraded', start_utc_ms: lastTickUtc, end_utc_ms: utc, active_ms: 0, strong_ms: 0, interaction_count: 0, local_date: localDayKeyOf(utc, tz) })
      }
      if (open) { closeAt(lastTickUtc); }
    }
    if (info.locked === true) {
      closeAt(utc)
      locked = true
      lastTickUtc = utc
      return
    }
    if (locked && info.locked === false) locked = false
    if (info.appKey && open && open.appKey !== info.appKey) closeAt(utc)
    if (info.appKey && !open && policyOf(info.appKey) !== 'excluded') openAt(info.appKey, utc, info.confidence)
    if (open) {
      open.confidence = info.confidence || open.confidence
      open.interactions += info.interactionDelta || 0
      splitMidnights(utc)
      creditTo(utc)
      lastTickUtc = utc
      checkpoint(utc)
    }
    lastTickUtc = utc
  }

  function foreground(appKey, utc, confidence) {
    if (!enabled) return
    if (!initialized) { initialized = true; lastTickUtc = utc }
    if (locked) return
    if (open && open.appKey === appKey) { open.confidence = confidence || open.confidence; return }
    closeAt(utc)
    openAt(appKey, utc, confidence)
    lastTickUtc = utc
  }

  function session(lockedNow, utc) {
    if (!enabled) return
    if (!initialized) { initialized = true; lastTickUtc = utc; locked = Boolean(lockedNow); return }
    if (lockedNow) {
      closeAt(utc)
      locked = true
      lastTickUtc = utc
    } else {
      locked = false
      lastTickUtc = utc
    }
  }

  function flush(utc) {
    if (!enabled) return
    closeAt(utc)
  }

  return { configure, tick, foreground, session, flush, snapshot, checkpoint }
}
