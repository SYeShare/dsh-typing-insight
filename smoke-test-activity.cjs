// ActivityClock 单元回归（DD-043）：17 项
const { createActivityClock, dayStartUtcOf, localDayKeyOf } = require('./lib/activity.js')
const segs = []
const states = {}
const clock = createActivityClock({
  store: { writeUsageSegment: (s) => segs.push({ ...s }), setState: (k, v) => { states[k] = v } },
  heartbeatMs: 5000, idleTimeoutMs: 180000, strongWindowMs: 30000, checkpointMs: 300000,
})
clock.configure({ enabled: true, idleTimeoutSeconds: 180, perAppPolicies: [{ appKey: 'video', policy: 'foreground' }, { appKey: 'desk', policy: 'excluded' }] })
const T0 = dayStartUtcOf(Date.now(), 480) + 10 * 3600 * 1000
const A = 'appA'
const results = []
function chk(name, cond) { results.push((cond ? 'PASS ' : 'FAIL ') + name); if (!cond) process.exitCode = 1 }
clock.tick(T0, { appKey: A, idleMs: 1000, locked: false })
chk('open-on-first-tick', segs.length === 0)
clock.tick(T0 + 5000, { appKey: A, idleMs: 2000, locked: false })
clock.tick(T0 + 10000, { appKey: A, idleMs: 3000, locked: false })
clock.foreground('appB', T0 + 12000, 'ok')
chk('switch-closes-A', segs.length === 1 && segs[0].app_key === A && segs[0].end_utc_ms === T0 + 12000)
chk('A-active-12s', segs[0].active_ms === 12000 && segs[0].strong_ms === 12000)
clock.tick(T0 + 15000, { appKey: 'appB', idleMs: 3000, locked: false })
clock.tick(T0 + 20000, { appKey: 'appB', idleMs: 8000, locked: false })
clock.foreground(null, T0 + 22000, 'ok')
chk('B-active-window', segs[1].app_key === 'appB' && segs[1].active_ms === 10000)
chk('B-strong-window', segs[1].strong_ms === 10000)
clock.foreground(A, T0 + 22000, 'ok')
clock.tick(T0 + 25000, { appKey: A, idleMs: 200000, locked: false })
clock.tick(T0 + 30000, { appKey: A, idleMs: 205000, locked: false })
clock.foreground(null, T0 + 32000, 'ok')
chk('AFK-no-credit', segs[2].active_ms === 0 && segs[2].strong_ms === 0)
clock.foreground(A, T0 + 32000, 'ok')
clock.tick(T0 + 35000, { appKey: A, idleMs: 1000, locked: false })
clock.session(true, T0 + 36000)
chk('lock-closes', segs[3].end_utc_ms === T0 + 36000 && segs[3].active_ms === 4000)
clock.session(false, T0 + 40000)
clock.tick(T0 + 40000, { appKey: A, idleMs: 1000, locked: false })
chk('unlock-reopens', segs.length === 4)
clock.tick(T0 + 61000, { appKey: A, idleMs: 1000, locked: false })
const gapSeg = segs[segs.length - 1]
chk('gap-row', gapSeg.app_key === null && gapSeg.kind === 'gap' && gapSeg.start_utc_ms === T0 + 40000 && gapSeg.end_utc_ms === T0 + 61000)
clock.foreground('video', T0 + 61000, 'ok')
clock.tick(T0 + 66000, { appKey: 'video', idleMs: 999000, locked: false })
clock.foreground(null, T0 + 70000, 'ok')
chk('foreground-policy', segs[segs.length - 1].app_key === 'video' && segs[segs.length - 1].active_ms === 9000 && segs[segs.length - 1].strong_ms === 0)
clock.foreground('desk', T0 + 70000, 'ok')
clock.tick(T0 + 75000, { appKey: 'desk', idleMs: 1000, locked: false })
clock.foreground(A, T0 + 76000, 'ok')
chk('excluded-no-row', segs.every((s) => s.app_key !== 'desk'))
const midnight = dayStartUtcOf(T0 + 86400000, 480)
clock.foreground(null, midnight - 8000, 'ok')
clock.foreground(A, midnight - 3000, 'ok')
clock.tick(midnight + 2000, { appKey: A, idleMs: 1000, locked: false })
chk('midnight-split', segs.some((s) => s.app_key === A && s.end_utc_ms === midnight && s.local_date === localDayKeyOf(midnight - 3000)))
const snap1 = clock.snapshot(midnight + 4000)
chk('snapshot-projects', Boolean(snap1) && snap1.active_ms === 4000)
clock.tick(midnight + 7000, { appKey: A, idleMs: 1000, locked: false })
clock.foreground(null, midnight + 9000, 'ok')
const lastSeg = segs[segs.length - 1]
chk('snapshot-no-double', lastSeg.app_key === A && lastSeg.start_utc_ms === midnight && lastSeg.active_ms === 9000)
const T2 = midnight + 9000
clock.foreground(A, T2, 'ok')
for (let t = T2 + 5000; t <= T2 + 300000; t += 5000) clock.tick(t, { appKey: A, idleMs: 1000, locked: false })
chk('checkpoint-split', segs.some((s) => s.app_key === A && s.end_utc_ms === T2 + 300000 && s.start_utc_ms === T2))
clock.flush(T2 + 310000)
chk('flush-closes', segs[segs.length - 1].app_key === A && segs[segs.length - 1].end_utc_ms === T2 + 310000)
chk('state-saved', states.activity_last_utc_ms === String(T2 + 310000))
console.log(results.join('\n'))
const fails = results.filter((r) => r.startsWith('FAIL')).length
console.log(fails === 0 ? 'ACTIVITY OK' : 'ACTIVITY FAILED ' + fails)
