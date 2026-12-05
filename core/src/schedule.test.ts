import { describe, expect, it } from 'vitest'
import {
  currentPass,
  nextSession,
  type Plan,
  type PlanPatch,
  type ScheduleWorkout,
  saveLoop,
  setOverride,
  setWeekday,
  startOver,
  switchMode,
  weekTally,
} from './schedule.ts'
import { planRow } from './training-schemas.ts'

const id = (n: number) => `01900000-0000-7000-8000-${String(n).padStart(12, '0')}`
const USER = id(99)
const A = id(1)
const B = id(2)
const C = id(3)
const GONE = id(50)
const routines = [
  { id: A, name: 'Push' },
  { id: B, name: 'Pull' },
  { id: C, name: 'Legs' },
]

// 2026-12-07 is a Monday. The device is at UTC-5.
const TODAY = '2026-12-07'
const NOW = '2026-12-07T18:00:00-05:00'

function plan(overrides: Partial<Plan> = {}): Plan {
  return planRow.parse({ id: USER, ...overrides })
}
function apply(base: Plan, patch: PlanPatch): Plan {
  return planRow.parse({ ...base, ...patch })
}
let seq = 100
function done(routineId: string | null, startedAt: string, endedAt: string): ScheduleWorkout {
  return { id: id(seq++), routineId, startedAt, endedAt }
}
const loopPlan = (routineIds: string[], passStartedAt = '2026-12-01T00:00:00-05:00') =>
  plan({ mode: 'rotation', loop: { routineIds, passStartedAt } })
const ctx = { today: TODAY, nowIso: NOW, activeWorkoutId: null }

describe('currentPass', () => {
  it('no workouts gives the first loop routine', () => {
    const pass = currentPass(loopPlan([A, B, C]), routines, [], NOW)
    expect(pass.next).toBe(A)
    expect([...pass.done]).toEqual([])
  })

  it('a finished workout on routine a makes b next', () => {
    const w = done(A, '2026-12-02T10:00:00-05:00', '2026-12-02T11:00:00-05:00')
    expect(currentPass(loopPlan([A, B, C]), routines, [w], NOW).next).toBe(B)
  })

  it('a routine done out of order stays credited and the first undone is next', () => {
    const w = done(B, '2026-12-02T10:00:00-05:00', '2026-12-02T11:00:00-05:00')
    const pass = currentPass(loopPlan([A, B, C]), routines, [w], NOW)
    expect(pass.next).toBe(A)
    expect([...pass.done]).toEqual([B])
  })

  it('a full pass starts a new pass after the closing workout', () => {
    const ws = [
      done(A, '2026-12-02T10:00:00-05:00', '2026-12-02T11:00:00-05:00'),
      done(B, '2026-12-03T10:00:00-05:00', '2026-12-03T11:00:00-05:00'),
      done(C, '2026-12-04T10:00:00-05:00', '2026-12-04T11:00:00-05:00'),
    ]
    const pass = currentPass(loopPlan([A, B, C]), routines, ws, NOW)
    expect(pass.passStartedAt).toBe('2026-12-04T11:00:00-05:00')
    expect(pass.next).toBe(A)
    expect(pass.done.size).toBe(0)
  })

  it('the closing workout does not credit the new pass', () => {
    const ws = [
      done(A, '2026-12-02T10:00:00-05:00', '2026-12-02T11:00:00-05:00'),
      done(B, '2026-12-03T10:00:00-05:00', '2026-12-03T11:00:00-05:00'),
      done(A, '2026-12-05T10:00:00-05:00', '2026-12-05T11:00:00-05:00'),
    ]
    const pass = currentPass(loopPlan([A, B]), routines, ws, NOW)
    expect(pass.passStartedAt).toBe('2026-12-03T11:00:00-05:00')
    expect([...pass.done]).toEqual([A])
    expect(pass.next).toBe(B)
  })

  it('imported workouts with null routineId never advance the loop', () => {
    const w = done(null, '2026-12-02T10:00:00-05:00', '2026-12-02T11:00:00-05:00')
    expect(currentPass(loopPlan([A, B]), routines, [w], NOW).next).toBe(A)
  })

  it('the open workout never counts', () => {
    const open = { id: id(7), routineId: A, startedAt: '2026-12-07T17:00:00-05:00', endedAt: null }
    expect(currentPass(loopPlan([A, B]), routines, [open], NOW).next).toBe(A)
  })

  it('a workout stamped after now does not credit', () => {
    const w = done(A, '2026-12-07T19:00:00-05:00', '2026-12-07T20:00:00-05:00')
    expect(currentPass(loopPlan([A, B]), routines, [w], NOW).next).toBe(A)
  })

  it('deleted routines are dropped from the loop when read', () => {
    const pass = currentPass(loopPlan([GONE, A, B]), routines, [], NOW)
    expect(pass.loop).toEqual([A, B])
    expect(pass.next).toBe(A)
    // A deleted routine can never hold a pass open.
    const ws = [
      done(A, '2026-12-02T10:00:00-05:00', '2026-12-02T11:00:00-05:00'),
      done(B, '2026-12-03T10:00:00-05:00', '2026-12-03T11:00:00-05:00'),
    ]
    expect(currentPass(loopPlan([GONE, A, B]), routines, ws, NOW).passStartedAt).toBe(
      '2026-12-03T11:00:00-05:00',
    )
  })

  it('repeated ids in the loop count once', () => {
    const pass = currentPass(loopPlan([B, A, B]), routines, [], NOW)
    expect(pass.loop).toEqual([B, A])
  })
})

describe('loop edits', () => {
  it('first save starts the pass at local start of today', () => {
    const edit = saveLoop(plan(), [A, B, A], { routines, workouts: [], nowIso: NOW, today: TODAY })
    expect(edit.loop).toEqual({ routineIds: [A, B], passStartedAt: '2026-12-07T00:00:00-05:00' })
    // A session trained earlier today counts.
    const morning = done(A, '2026-12-07T07:00:00-05:00', '2026-12-07T08:00:00-05:00')
    expect(currentPass(apply(plan(), edit), routines, [morning], NOW).next).toBe(B)
  })

  it('first save across a DST change uses the offset of now', () => {
    const edit = saveLoop(plan(), [A], {
      routines,
      workouts: [],
      nowIso: '2026-11-01T09:00:00-05:00',
      today: '2026-11-01',
    })
    expect(edit.loop?.passStartedAt).toBe('2026-11-01T00:00:00-05:00')
  })

  it('start over is strict from now and refused with an open workout', () => {
    const refused = startOver(loopPlan([A, B]), { nowIso: NOW, activeWorkoutId: id(7) })
    expect(refused).toEqual({ ok: false, reason: 'open_workout' })
    const edit = startOver(loopPlan([A, B]), { nowIso: NOW, activeWorkoutId: null })
    if (!edit.ok) throw new Error('refused')
    const after = apply(loopPlan([A, B]), edit.patch)
    const earlierToday = done(A, '2026-12-07T07:00:00-05:00', '2026-12-07T08:00:00-05:00')
    expect(currentPass(after, routines, [earlierToday], NOW).next).toBe(A)
  })

  it('an edit that completes the pass starts the next one immediately', () => {
    const base = loopPlan([A, B, C])
    const ws = [done(A, '2026-12-02T10:00:00-05:00', '2026-12-02T11:00:00-05:00')]
    // Removing B and C leaves only A, which is done: the pass closes now.
    const patch = saveLoop(base, [A], { routines, workouts: ws, nowIso: NOW, today: TODAY })
    expect(patch.loop).toEqual({ routineIds: [A], passStartedAt: NOW })
    expect(currentPass(apply(base, patch), routines, ws, NOW).next).toBe(A)
    // A plain reorder keeps the pass.
    const reorder = saveLoop(base, [C, B, A], {
      routines,
      workouts: ws,
      nowIso: NOW,
      today: TODAY,
    })
    expect(reorder.loop?.passStartedAt).toBe('2026-12-01T00:00:00-05:00')
  })

  it('adding or removing a routine keeps credit for the current pass', () => {
    const ws = [
      done(A, '2026-12-02T10:00:00-05:00', '2026-12-02T11:00:00-05:00'),
      done(B, '2026-12-03T10:00:00-05:00', '2026-12-03T11:00:00-05:00'),
      done(A, '2026-12-04T10:00:00-05:00', '2026-12-04T11:00:00-05:00'),
    ]
    const edit = { routines, workouts: ws, nowIso: NOW, today: TODAY }
    // [A, B]: the first pass closed with B; the current pass has A done, B next.
    const added = apply(loopPlan([A, B]), saveLoop(loopPlan([A, B]), [A, B, C], edit))
    expect(currentPass(added, routines, ws, NOW)).toMatchObject({ done: new Set([A]), next: B })

    const four = [
      ...ws.slice(0, 2),
      done(C, '2026-12-04T10:00:00-05:00', '2026-12-04T11:00:00-05:00'),
    ]
    four.push(done(A, '2026-12-05T10:00:00-05:00', '2026-12-05T11:00:00-05:00'))
    const base = loopPlan([A, B, C])
    const removed = apply(base, saveLoop(base, [A, B], { ...edit, workouts: four }))
    expect(currentPass(removed, routines, four, NOW)).toMatchObject({ done: new Set([A]), next: B })
  })

  it('setWeekday stores one routine id or null per day', () => {
    const patch = setWeekday(plan(), 'tue', A)
    expect(apply(plan(), patch).week.tue).toBe(A)
    expect(apply(apply(plan(), patch), setWeekday(plan(), 'tue', null)).week.tue).toBeNull()
  })

  it('setOverride accepts today and day 13 and refuses day 14 and yesterday', () => {
    const cases: [string, boolean][] = [
      ['2026-12-07', true],
      ['2026-12-20', true],
      ['2026-12-21', false],
      ['2026-12-06', false],
      ['2026-02-30', false],
    ]
    for (const [date, ok] of cases) {
      expect(setOverride(plan(), date, A, TODAY).ok, date).toBe(ok)
    }
    const set = setOverride(plan({ overrides: { '2026-12-01': B } }), '2026-12-08', 'rest', TODAY)
    if (!set.ok) throw new Error('refused')
    // Past overrides are pruned so the record stays small.
    expect(set.patch.overrides).toEqual({ '2026-12-08': 'rest' })
    const cleared = setOverride(plan({ overrides: { '2026-12-08': A } }), '2026-12-08', null, TODAY)
    expect(cleared).toEqual({ ok: true, patch: { overrides: {} } })
  })

  it('switchMode keeps both the loop and the weekdays', () => {
    const base = plan({
      mode: 'rotation',
      loop: { routineIds: [A], passStartedAt: NOW },
      week: { mon: B, tue: null, wed: null, thu: null, fri: null, sat: null, sun: null },
    })
    const result = switchMode(base, 'week')
    expect(result.patch).toEqual({ mode: 'week' })
    expect(result.confirm).toBe(true)
    const after = apply(base, result.patch)
    expect(after.loop.routineIds).toEqual([A])
    expect(after.week.mon).toBe(B)
    expect(switchMode(plan({ mode: 'week' }), 'rotation').confirm).toBe(false)
  })
})

const weekPlan = (week: Partial<Plan['week']>, overrides: Plan['overrides'] = {}) =>
  plan({
    mode: 'week',
    week: { mon: null, tue: null, wed: null, thu: null, fri: null, sat: null, sun: null, ...week },
    overrides,
  })

describe('nextSession', () => {
  it("week mode returns today's weekday routine", () => {
    expect(nextSession(weekPlan({ mon: A }), routines, [], ctx)).toEqual({
      routineId: A,
      reason: 'weekday',
      on: TODAY,
      doneToday: false,
    })
  })

  it('week mode returns the next training day on a rest day', () => {
    expect(nextSession(weekPlan({ thu: B }), routines, [], ctx)).toEqual({
      routineId: B,
      reason: 'rest',
      on: '2026-12-10',
      doneToday: false,
    })
  })

  it('week mode marks today done after a finished workout on that routine', () => {
    const w = done(A, '2026-12-07T07:00:00-05:00', '2026-12-07T08:00:00-05:00')
    expect(nextSession(weekPlan({ mon: A, wed: C }), routines, [w], ctx)).toEqual({
      routineId: C,
      reason: 'rest',
      on: '2026-12-09',
      doneToday: true,
    })
  })

  it('week mode reads the local date of a workout across midnight', () => {
    // 23:30 local on Sunday is Monday in UTC; it must not count as done today.
    const w = done(A, '2026-12-06T23:30:00-05:00', '2026-12-07T00:10:00-05:00')
    expect(nextSession(weekPlan({ mon: A }), routines, [w], ctx)?.doneToday).toBe(false)
  })

  it('an override wins over the weekday', () => {
    expect(nextSession(weekPlan({ mon: A }, { [TODAY]: C }), routines, [], ctx)).toMatchObject({
      routineId: C,
      reason: 'override',
      on: TODAY,
    })
    expect(
      nextSession(weekPlan({ mon: A, tue: B }, { [TODAY]: 'rest' }), routines, [], ctx),
    ).toMatchObject({ routineId: B, reason: 'rest', on: '2026-12-08' })
  })

  it('rotation skips a routine pinned to a future date until that date', () => {
    const p = { ...loopPlan([A, B, C]), overrides: { '2026-12-09': A } }
    expect(nextSession(p, routines, [], ctx)).toMatchObject({ routineId: B, reason: 'loop' })
    expect(
      nextSession(p, routines, [], {
        ...ctx,
        today: '2026-12-09',
        nowIso: '2026-12-09T08:00:00-05:00',
      }),
    ).toMatchObject({ routineId: A, reason: 'override', on: '2026-12-09' })
  })

  it('a pin on a past date or a done routine is ignored', () => {
    const w = done(C, '2026-12-02T10:00:00-05:00', '2026-12-02T11:00:00-05:00')
    const past = { ...loopPlan([A, B, C]), overrides: { '2026-12-05': A } }
    expect(nextSession(past, routines, [], ctx)).toMatchObject({ routineId: A, reason: 'loop' })
    const pinnedDone = { ...loopPlan([A, B, C]), overrides: { [TODAY]: C } }
    expect(nextSession(pinnedDone, routines, [w], ctx)).toMatchObject({
      routineId: A,
      reason: 'loop',
    })
  })

  it('nextSession is null with no routines and never throws on dangling ids', () => {
    expect(nextSession(loopPlan([A]), [], [], ctx)).toBeNull()
    expect(nextSession(weekPlan({ mon: A }), [], [], ctx)).toBeNull()
    expect(nextSession(plan({ mode: 'none' }), routines, [], ctx)).toBeNull()
    expect(nextSession(loopPlan([]), routines, [], ctx)).toBeNull()
    const dangling = weekPlan({ mon: GONE, tue: GONE }, { [TODAY]: GONE })
    expect(nextSession(dangling, routines, [], ctx)).toBeNull()
    expect(nextSession(loopPlan([GONE]), routines, [], ctx)).toBeNull()
  })
})

describe('weekTally', () => {
  const opts = { today: '2026-12-09', nowIso: '2026-12-09T20:00:00-05:00' }
  const week = weekPlan({ mon: A, wed: B, fri: C, sun: A })
  const ws = [
    done(A, '2026-12-07T07:00:00-05:00', '2026-12-07T08:00:00-05:00'),
    done(null, '2026-12-07T18:00:00-05:00', '2026-12-07T19:00:00-05:00'),
    done(B, '2026-12-09T07:00:00-05:00', '2026-12-09T08:00:00-05:00'),
    // Sunday before: inside a sunday week, outside a monday week.
    done(C, '2026-12-06T10:00:00-05:00', '2026-12-06T11:00:00-05:00'),
  ]

  it('weekTally counts distinct trained days over planned days with monday start', () => {
    expect(weekTally(week, routines, ws, { ...opts, weekStart: 'monday' })).toEqual({
      kind: 'week',
      trained: 2,
      planned: 4,
    })
  })

  it('weekTally follows a sunday week start', () => {
    // Sun 6 .. Sat 12: planned Sun 6, Mon, Wed, Fri.
    expect(weekTally(week, routines, ws, { ...opts, weekStart: 'sunday' })).toEqual({
      kind: 'week',
      trained: 3,
      planned: 4,
    })
  })

  it('weekTally counts n of m this pass in rotation mode and skips dangling ids', () => {
    const p = loopPlan([A, B, GONE])
    expect(weekTally(p, routines, ws.slice(0, 2), { ...opts, weekStart: 'monday' })).toEqual({
      kind: 'pass',
      done: 1,
      total: 2,
    })
    expect(weekTally(plan(), routines, [], { ...opts, weekStart: 'monday' })).toEqual({
      kind: 'none',
      trained: 0,
    })
  })
})
