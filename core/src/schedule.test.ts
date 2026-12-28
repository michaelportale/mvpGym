import { describe, expect, it } from 'vitest'
import {
  addDays,
  assignEvery,
  clearRoutine,
  currentPass,
  moveSession,
  nextSession,
  type Plan,
  type PlanPatch,
  type ScheduleWorkout,
  saveLoop,
  scheduledOn,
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
const live = new Set([A, B, C])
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
/** A weekday edit made that evening, with the workouts logged by then. */
const on = (today: string, workouts: ScheduleWorkout[] = []) => ({
  today,
  nowIso: `${today}T18:00:00-05:00`,
  workouts,
})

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
    const patch = setWeekday(plan(), 'tue', A, live, on(TODAY))
    expect(apply(plan(), patch).week.tue).toBe(A)
    expect(
      apply(apply(plan(), patch), setWeekday(plan(), 'tue', null, live, on(TODAY))).week.tue,
    ).toBeNull()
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
    const set = setOverride(plan({ overrides: { '2026-11-01': B } }), '2026-12-08', 'rest', TODAY)
    if (!set.ok) throw new Error('refused')
    // Old overrides are pruned so the record stays small.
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
    const result = switchMode(base, 'week', on(TODAY))
    expect(result.patch).toEqual({ mode: 'week' })
    expect(result.confirm).toBe(true)
    const after = apply(base, result.patch)
    expect(after.loop.routineIds).toEqual([A])
    expect(after.week.mon).toBe(B)
    expect(switchMode(plan({ mode: 'week' }), 'rotation', on(TODAY)).confirm).toBe(false)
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

  it('week mode reads a UTC-stamped workout on the local day it happened', () => {
    // 01:30 UTC on the 8th is 20:30 on Monday the 7th at UTC-5.
    const evening = done(A, '2026-12-08T01:30:00Z', '2026-12-08T02:30:00Z')
    const late = { ...ctx, nowIso: '2026-12-07T22:00:00-05:00' }
    expect(nextSession(weekPlan({ mon: A, wed: C }), routines, [evening], late)).toEqual({
      routineId: C,
      reason: 'rest',
      on: '2026-12-09',
      doneToday: true,
    })
    // 02:00 UTC on the 7th is still Sunday the 6th: Monday is not done.
    const sunday = done(A, '2026-12-07T02:00:00Z', '2026-12-07T03:00:00Z')
    expect(nextSession(weekPlan({ mon: A }), routines, [sunday], late)).toMatchObject({
      routineId: A,
      reason: 'weekday',
      doneToday: false,
    })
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

  it('a pin on a past date is ignored', () => {
    const past = { ...loopPlan([A, B, C]), overrides: { '2026-12-05': A } }
    expect(nextSession(past, routines, [], ctx)).toMatchObject({ routineId: A, reason: 'loop' })
  })

  it('rotation: rest today returns the next session tomorrow', () => {
    const rested = (more: Plan['overrides'] = {}) =>
      nextSession(
        { ...loopPlan([A, B]), overrides: { [TODAY]: 'rest', ...more } },
        routines,
        [],
        ctx,
      )
    expect(rested()).toEqual({ routineId: A, reason: 'rest', on: '2026-12-08', doneToday: false })
    expect(rested({ '2026-12-08': 'rest' })).toMatchObject({ routineId: A, on: '2026-12-09' })
    expect(rested({ '2026-12-08': C })).toEqual({
      routineId: C,
      reason: 'rest',
      on: '2026-12-08',
      doneToday: false,
    })
    // A later pin still holds its loop routine back.
    expect(rested({ '2026-12-10': A })).toMatchObject({ routineId: B, on: '2026-12-08' })
    expect(rested({ '2026-12-10': A, '2026-12-11': B })).toMatchObject({
      routineId: A,
      reason: 'rest',
      on: '2026-12-10',
    })
  })

  it("rotation: today's pin wins outside the loop and when done this pass", () => {
    const pinned = (routineId: string, ws: ScheduleWorkout[] = []) =>
      nextSession({ ...loopPlan([A, B]), overrides: { [TODAY]: routineId } }, routines, ws, ctx)
    expect(pinned(C)).toMatchObject({ routineId: C, reason: 'override', on: TODAY })
    const w = done(A, '2026-12-05T10:00:00-05:00', '2026-12-05T11:00:00-05:00')
    expect(pinned(A, [w])).toMatchObject({ routineId: A, reason: 'override', on: TODAY })
    // A deleted routine's pin reads as nothing.
    expect(pinned(GONE)).toMatchObject({ routineId: A, reason: 'loop' })
  })

  it('rotation: a finished pin is not offered again', () => {
    const p = { ...loopPlan([A, B]), overrides: { [TODAY]: B } }
    const ws = [
      done(A, '2026-12-05T10:00:00-05:00', '2026-12-05T11:00:00-05:00'),
      done(B, '2026-12-07T07:00:00-05:00', '2026-12-07T08:00:00-05:00'),
    ]
    expect(nextSession(p, routines, ws, ctx)).toMatchObject({ routineId: A, reason: 'loop' })
    // The same outside the loop.
    const outside = { ...loopPlan([A, B]), overrides: { [TODAY]: C } }
    const c = done(C, '2026-12-07T07:00:00-05:00', '2026-12-07T08:00:00-05:00')
    expect(nextSession(outside, routines, [c], ctx)).toMatchObject({ routineId: A, reason: 'loop' })
  })

  it('rotation: a pin finished today in a UTC-stamped workout is not offered again', () => {
    const p = { ...loopPlan([A, B]), overrides: { [TODAY]: B } }
    const ws = [
      done(A, '2026-12-05T10:00:00-05:00', '2026-12-05T11:00:00-05:00'),
      done(B, '2026-12-08T01:30:00Z', '2026-12-08T02:30:00Z'),
    ]
    const late = { ...ctx, nowIso: '2026-12-07T22:00:00-05:00' }
    expect(nextSession(p, routines, ws, late)).toMatchObject({ routineId: A, reason: 'loop' })
  })

  it('rotation: with nothing left in the loop, the earliest later pin is next', () => {
    const p = { ...loopPlan([]), overrides: { '2026-12-10': C } }
    expect(nextSession(p, routines, [], ctx)).toMatchObject({
      routineId: C,
      reason: 'override',
      on: '2026-12-10',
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

const WED = '2026-12-09'
const adjustment = (replacedOverrides: Record<string, string | null>) => ({
  acceptedAt: NOW,
  replacedOverrides,
})
function patchOf(edit: ReturnType<typeof moveSession> | ReturnType<typeof setOverride>): PlanPatch {
  if (!edit.ok) throw new Error(edit.reason)
  return edit.patch
}

describe('an adjusted rotation trained ahead of its dates', () => {
  // Adjust ahead, accepted on Monday, laid Push on Mon, Pull on Wed and Legs on Fri.
  const FRI = '2026-12-11'
  const laid = { [TODAY]: A, [WED]: B, [FRI]: C }
  const adjusted = (more: Partial<Plan> = {}): Plan => ({
    ...loopPlan([A, B, C]),
    overrides: laid,
    adjustment: {
      acceptedAt: '2026-12-07T08:00:00-05:00',
      replacedOverrides: { [TODAY]: null, [WED]: null, [FRI]: null },
    },
    ...more,
  })
  const ws = [
    done(A, '2026-12-07T10:00:00-05:00', '2026-12-07T11:00:00-05:00'),
    done(B, '2026-12-08T10:00:00-05:00', '2026-12-08T11:00:00-05:00'),
  ]
  const nextOn = (p: Plan, today: string, workouts = ws) =>
    nextSession(p, routines, workouts, { ...ctx, today, nowIso: `${today}T18:00:00-05:00` })

  it('does not offer a workout again on the date it was laid on', () => {
    const legs = { routineId: C, reason: 'override', on: FRI, doneToday: false }
    expect(nextOn(adjusted(), '2026-12-08')).toEqual(legs)
    expect(nextOn(adjusted(), WED)).toEqual(legs)
  })

  it('still trains a date set by hand, even for a workout done this pass', () => {
    // Set after the adjustment, so the date has left its restore list.
    const base = adjusted()
    const byHand = apply(base, patchOf(setOverride(base, WED, B, '2026-12-08')))
    const pull = { routineId: B, reason: 'override', on: WED }
    expect(nextOn(byHand, '2026-12-08')).toMatchObject(pull)
    expect(nextOn(byHand, WED)).toMatchObject(pull)
    // Set before it, and laid on the same workout: still the user's date.
    const { adjustment } = adjusted()
    if (adjustment === null) throw new Error('no adjustment')
    const replacedOverrides = { ...adjustment.replacedOverrides, [WED]: B }
    const before = adjusted({ adjustment: { ...adjustment, replacedOverrides } })
    expect(nextOn(before, WED)).toMatchObject(pull)
  })

  it('keeps a date whose workout was last trained before the adjustment', () => {
    const earlier = done(B, '2026-11-30T10:00:00-05:00', '2026-11-30T11:00:00-05:00')
    expect(nextOn(adjusted(), WED, [earlier])).toMatchObject({ routineId: B, on: WED })
  })

  it('goes on to the next pass once every laid workout is done', () => {
    const c = done(C, '2026-12-09T10:00:00-05:00', '2026-12-09T11:00:00-05:00')
    expect(nextOn(adjusted(), FRI, [...ws, c])).toMatchObject({ routineId: A, reason: 'loop' })
  })
})

describe('changing the weekday of a day already trained', () => {
  const NEXT_WED = '2026-12-16'
  const base = weekPlan({ wed: A, fri: C })
  const push = done(A, `${WED}T07:00:00-05:00`, `${WED}T08:00:00-05:00`)
  const next = (p: Plan) =>
    nextSession(p, routines, [push], { ...ctx, today: WED, nowIso: `${WED}T18:00:00-05:00` })

  it.each([
    ['another workout', B],
    ['Rest', null],
  ])('to %s keeps today and starts next week, from either Wednesday', (_to, value) => {
    for (const patch of [
      setWeekday(base, 'wed', value, live, on(WED, [push])),
      assignEvery(base, NEXT_WED, value, live, on(WED, [push])),
      assignEvery(base, WED, value, live, on(WED, [push])),
    ]) {
      const after = apply(base, patch)
      expect(after.week.wed).toBe(value)
      expect(scheduledOn(after, WED, live)).toBe(A)
      expect(scheduledOn(after, NEXT_WED, live)).toBe(value)
      expect(next(after)).toMatchObject({ routineId: C, reason: 'rest', doneToday: true })
      // And it still reads so tomorrow, after another change.
      const later = apply(after, setWeekday(after, 'wed', C, live, on('2026-12-10', [push])))
      expect(scheduledOn(later, WED, live)).toBe(A)
    }
  })

  it('keeps a workout set just for today that was trained', () => {
    const swapped = weekPlan({ wed: B }, { [WED]: A })
    const after = apply(swapped, assignEvery(swapped, WED, C, live, on(WED, [push])))
    expect(scheduledOn(after, WED, live)).toBe(A)
    expect(scheduledOn(after, NEXT_WED, live)).toBe(C)
  })

  it('follows the new plan today when its own workout is not finished', () => {
    const other = done(B, `${WED}T07:00:00-05:00`, `${WED}T08:00:00-05:00`)
    for (const workouts of [[], [other]]) {
      const after = apply(base, assignEvery(base, WED, C, live, on(WED, workouts)))
      expect(scheduledOn(after, WED, live)).toBe(C)
    }
  })

  it('keeps today while its workout is open, so finishing it leaves the day done', () => {
    const open = { ...push, endedAt: null }
    for (const patch of [
      setWeekday(base, 'wed', B, live, on(WED, [open])),
      assignEvery(base, NEXT_WED, B, live, on(WED, [open])),
      assignEvery(base, WED, B, live, on(WED, [open])),
    ]) {
      const after = apply(base, patch)
      expect(scheduledOn(after, NEXT_WED, live)).toBe(B)
      expect(next(after)).toMatchObject({ routineId: C, reason: 'rest', doneToday: true })
      // Discarded instead: today still holds it, and going back to plan drops that.
      const at = { ...ctx, today: WED, nowIso: `${WED}T18:00:00-05:00` }
      expect(nextSession(after, routines, [], at)).toMatchObject({ routineId: A, on: WED })
      const dropped = apply(after, patchOf(setOverride(after, WED, null, WED)))
      expect(scheduledOn(dropped, WED, live)).toBe(B)
    }
    // Left open since yesterday, it is not today's.
    const stale = { ...open, startedAt: '2026-12-08T23:00:00-05:00' }
    const after = apply(base, assignEvery(base, WED, B, live, on(WED, [stale])))
    expect(scheduledOn(after, WED, live)).toBe(B)
  })

  it('switching how you train keeps the finished day and does not ask about it', () => {
    const recorded = apply(base, setWeekday(base, 'wed', B, live, on(WED, [push])))
    const { patch, confirm, clearsDates } = switchMode(recorded, 'rotation', on(WED, [push]))
    expect([confirm, clearsDates]).toEqual([false, false])
    expect(scheduledOn(apply(recorded, patch), WED, live)).toBe(A)
    // Another date is still asked about and cleared.
    const dated = { ...recorded, overrides: { ...recorded.overrides, '2026-12-11': B } }
    const both = switchMode(dated, 'rotation', on(WED, [push]))
    expect([both.confirm, both.clearsDates]).toEqual([true, true])
    expect(both.patch.overrides).toMatchObject({ [WED]: A })
    expect(both.patch.overrides?.['2026-12-11']).toBeUndefined()
  })

  it('takes today and the chosen date off the adjustment restore list together', () => {
    const adjusted = {
      ...base,
      adjustment: adjustment({ [WED]: C, [NEXT_WED]: C, '2026-12-11': null }),
    }
    expect(assignEvery(adjusted, NEXT_WED, B, live, on(WED, [push])).adjustment).toEqual(
      adjustment({ '2026-12-11': null }),
    )
  })

  it('records nothing for today when the workout stays the same', () => {
    const swapped = weekPlan({ wed: B }, { [WED]: A })
    for (const plan of [base, swapped]) {
      const { overrides } = assignEvery(plan, WED, A, live, on(WED, [push]))
      expect(overrides?.[WED]).toBeUndefined()
    }
  })

  it('takes today off the adjustment restore list, so undo leaves it', () => {
    const adjusted = { ...base, adjustment: adjustment({ [WED]: C, '2026-12-11': null }) }
    expect(setWeekday(adjusted, 'wed', B, live, on(WED, [push])).adjustment).toEqual(
      adjustment({ '2026-12-11': null }),
    )
  })
})

describe('past days', () => {
  it('past rest survives an unrelated edit', () => {
    const base = weekPlan({ mon: A }, { [TODAY]: 'rest' })
    const next = apply(base, patchOf(setOverride(base, '2026-12-11', B, '2026-12-08')))
    expect(next.overrides).toEqual({ [TODAY]: 'rest', '2026-12-11': B })
    expect(scheduledOn(next, TODAY, live)).toBeNull()

    const old = weekPlan({}, { '2026-11-08': A, '2026-11-09': B })
    expect(patchOf(setOverride(old, WED, C, TODAY)).overrides).toEqual({
      '2026-11-09': B,
      [WED]: C,
    })
  })

  it('the override map stays at 60 keys, dropping the oldest history first', () => {
    const many = Object.fromEntries(
      Array.from({ length: 60 }, (_, i) => [addDays('2026-11-20', i), 'rest' as const]),
    )
    delete many[WED]
    many['2027-02-01'] = 'rest'
    const overrides = patchOf(setOverride(weekPlan({}, many), WED, A, TODAY)).overrides ?? {}
    expect(Object.keys(overrides)).toHaveLength(60)
    expect(overrides[WED]).toBe(A)
    expect(overrides['2026-11-20']).toBeUndefined()
    // All ahead (an API write): the farthest dates go, never the one just set.
    const ahead = Object.fromEntries(
      Array.from({ length: 60 }, (_, i) => [addDays('2026-12-10', i), 'rest' as const]),
    )
    const kept = patchOf(setOverride(weekPlan({}, ahead), WED, A, TODAY)).overrides ?? {}
    expect(Object.keys(kept)).toHaveLength(60)
    expect(kept[WED]).toBe(A)
  })

  it('setWeekday keeps past days as they were', () => {
    const base = weekPlan({ mon: A })
    const next = apply(base, setWeekday(base, 'mon', B, live, on(WED)))
    expect(next.overrides).toEqual({
      '2026-12-07': A,
      '2026-11-30': A,
      '2026-11-23': A,
      '2026-11-16': A,
    })
    expect(scheduledOn(next, '2026-12-14', live)).toBe(B)

    const empty = setWeekday(weekPlan({}), 'mon', B, live, on(WED)).overrides
    expect(empty).toEqual({
      '2026-12-07': 'rest',
      '2026-11-30': 'rest',
      '2026-11-23': 'rest',
      '2026-11-16': 'rest',
    })
    const moved = weekPlan({ mon: A }, { '2026-11-30': C })
    expect(setWeekday(moved, 'mon', B, live, on(WED)).overrides).toMatchObject({
      '2026-11-30': C,
      '2026-12-07': A,
    })
    // Today is not past: it follows the new plan.
    expect(Object.keys(setWeekday(base, 'mon', B, live, on(TODAY)).overrides ?? {}).sort()).toEqual(
      ['2026-11-09', '2026-11-16', '2026-11-23', '2026-11-30'],
    )
    expect(setWeekday(loopPlan([A]), 'mon', B, live, on(WED)).overrides).toBeUndefined()
    expect(setWeekday(plan(), 'mon', B, live, on(WED)).overrides).toBeUndefined()
  })
})

describe('past days of a deleted routine', () => {
  it('read as nothing planned after the weekday is set again', () => {
    // The 30th is also a dead pin, which falls back to its weekday when read.
    const base = weekPlan({ mon: GONE }, { '2026-11-30': GONE })
    for (const patch of [
      setWeekday(base, 'mon', B, live, on(WED)),
      assignEvery(base, '2026-12-14', B, live, on(WED)),
    ]) {
      const next = apply(base, patch)
      for (const date of ['2026-12-07', '2026-11-30', '2026-11-23', '2026-11-16'])
        expect(scheduledOn(next, date, live), date).toBeNull()
      expect(scheduledOn(next, '2026-12-14', live)).toBe(B)
    }
  })
})

describe('a past date override naming a deleted routine', () => {
  it('keeps reading as its weekday did after the weekday is set again', () => {
    const base = weekPlan({ mon: A }, { '2026-11-30': GONE })
    expect(scheduledOn(base, '2026-11-30', live)).toBe(A)
    const next = apply(base, setWeekday(base, 'mon', B, live, on(WED)))
    expect(scheduledOn(next, '2026-11-30', live)).toBe(A)
  })
})

describe('assignEvery', () => {
  it("clears the tapped date's override only when it is today or later", () => {
    const base = weekPlan({ mon: A }, { '2026-12-07': C, '2026-12-14': C, '2026-12-21': 'rest' })
    const ahead = apply(base, assignEvery(base, '2026-12-14', B, live, on(WED)))
    expect(ahead.week.mon).toBe(B)
    expect(ahead.overrides['2026-12-14']).toBeUndefined()
    expect(ahead.overrides).toMatchObject({ '2026-12-07': C, '2026-12-21': 'rest' })
    const past = apply(base, assignEvery(base, '2026-12-07', B, live, on(WED)))
    expect(past.week.mon).toBe(B)
    expect(past.overrides).toMatchObject({ '2026-12-07': C, '2026-12-14': C })
  })

  it('takes the tapped date off the adjustment restore list', () => {
    const base = {
      ...weekPlan({}, { [WED]: A }),
      adjustment: adjustment({ [WED]: C, '2026-12-10': null }),
    }
    expect(assignEvery(base, WED, B, live, on(TODAY)).adjustment).toEqual(
      adjustment({ '2026-12-10': null }),
    )
    // An untouched list is not written.
    expect('adjustment' in assignEvery(base, '2026-12-11', B, live, on(TODAY))).toBe(false)
    expect('adjustment' in setWeekday(base, 'wed', B, live, on(TODAY))).toBe(false)
  })
})

describe('moveSession', () => {
  it('swaps two planned days', () => {
    const base = weekPlan({ wed: A, fri: B })
    expect(patchOf(moveSession(base, WED, '2026-12-11', live, TODAY))).toEqual({
      overrides: { [WED]: B, '2026-12-11': A },
    })
  })

  it('onto an empty day leaves Rest', () => {
    const base = weekPlan({ wed: A })
    expect(patchOf(moveSession(base, WED, '2026-12-10', live, TODAY)).overrides).toEqual({
      [WED]: 'rest',
      '2026-12-10': A,
    })
  })

  it('from a past day writes the target and rests the past date', () => {
    const base = weekPlan({ mon: A, thu: B })
    expect(patchOf(moveSession(base, TODAY, '2026-12-10', live, WED)).overrides).toEqual({
      [TODAY]: 'rest',
      '2026-12-10': A,
    })
  })

  it('drops an override equal to the weekday', () => {
    const base = weekPlan({ wed: A, fri: B })
    const swapped = apply(base, patchOf(moveSession(base, WED, '2026-12-11', live, TODAY)))
    expect(patchOf(moveSession(swapped, WED, '2026-12-11', live, TODAY)).overrides).toEqual({})
    // Back to an empty weekday: nothing is left to call changed.
    const toEmpty = weekPlan({ wed: A }, { [WED]: 'rest', '2026-12-10': A })
    expect(patchOf(moveSession(toEmpty, '2026-12-10', WED, live, TODAY)).overrides).toEqual({})
  })

  it('refuses a target outside today..today+13', () => {
    const base = weekPlan({ wed: A })
    const refused = { ok: false, reason: 'outside_window' }
    for (const to of ['2026-12-06', '2026-12-21', 'nope'])
      expect(moveSession(base, WED, to, live, TODAY), to).toEqual(refused)
    expect(moveSession(base, WED, '2026-12-20', live, TODAY).ok).toBe(true)
    // A source whose Rest could not be kept, or that cannot be overridden yet.
    expect(moveSession(base, '2026-11-04', WED, live, TODAY)).toEqual(refused)
    expect(moveSession(base, '2026-12-23', WED, live, TODAY)).toEqual(refused)
  })

  it('refuses an empty source', () => {
    const refused = { ok: false, reason: 'nothing_to_move' }
    expect(moveSession(weekPlan({ wed: A }), TODAY, WED, live, TODAY)).toEqual(refused)
    expect(moveSession(weekPlan({ wed: GONE }), WED, TODAY, live, TODAY)).toEqual(refused)
    expect(moveSession(weekPlan({ wed: A }), WED, WED, live, TODAY)).toEqual(refused)
  })

  it('takes both dates off the adjustment restore list', () => {
    const base = {
      ...weekPlan({ wed: A }),
      adjustment: adjustment({ [WED]: C, '2026-12-10': null, '2026-12-11': B }),
    }
    expect(patchOf(moveSession(base, WED, '2026-12-10', live, TODAY)).adjustment).toEqual(
      adjustment({ '2026-12-11': B }),
    )
  })
})

describe('clearRoutine', () => {
  it('clears weekdays, dates ahead and the restore list, and rests the past', () => {
    const base = {
      ...weekPlan(
        { mon: A, tue: B },
        { '2026-12-04': A, '2026-12-05': B, [WED]: A, '2026-12-11': B },
      ),
      adjustment: adjustment({ [WED]: B, '2026-12-11': A }),
    }
    const next = apply(base, clearRoutine(base, A, '2026-12-08'))
    expect(next.week).toEqual({ ...base.week, mon: null })
    expect(next.overrides).toEqual({
      '2026-11-16': 'rest',
      '2026-11-23': 'rest',
      '2026-11-30': 'rest',
      '2026-12-04': 'rest',
      '2026-12-05': B,
      '2026-12-07': 'rest',
      '2026-12-11': B,
    })
    expect(next.adjustment).toEqual(adjustment({ [WED]: B, '2026-12-11': null }))
  })

  it('leaves the loop, and writes nothing when the routine is not used', () => {
    const base = { ...loopPlan([A, B]), overrides: { '2026-12-05': A, [TODAY]: A } }
    expect(clearRoutine(base, A, TODAY)).toEqual({ overrides: { '2026-12-05': 'rest' } })
    expect(clearRoutine(base, C, TODAY)).toEqual({})
  })
})

describe('switchMode dates', () => {
  it('clears overrides from today and the adjustment, keeps past ones, week and loop', () => {
    const base = {
      ...weekPlan({ mon: A }, { '2026-12-05': B, [TODAY]: 'rest', [WED]: C }),
      adjustment: adjustment({ [WED]: null }),
    }
    expect(switchMode(base, 'rotation', on(TODAY))).toEqual({
      patch: { mode: 'rotation', overrides: { '2026-12-05': B }, adjustment: null },
      confirm: true,
      clearsDates: true,
    })
    const pastOnly = weekPlan({ mon: A }, { '2026-12-05': B })
    expect(switchMode(pastOnly, 'rotation', on(TODAY))).toEqual({
      patch: { mode: 'rotation' },
      confirm: false,
      clearsDates: false,
    })
    expect(switchMode(loopPlan([A]), 'none', on(TODAY))).toMatchObject({
      confirm: true,
      clearsDates: false,
    })
    // Choosing the current mode changes nothing.
    expect(switchMode(base, 'week', on(TODAY))).toEqual({
      patch: {},
      confirm: false,
      clearsDates: false,
    })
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

  it('weekTally counts a UTC-stamped workout on its local day', () => {
    // 02:00 UTC on Monday the 7th is Sunday the 6th at UTC-5; 01:30 UTC on the 9th is the 8th.
    const utc = [
      done(A, '2026-12-07T02:00:00Z', '2026-12-07T03:00:00Z'),
      done(A, '2026-12-08T17:00:00-05:00', '2026-12-08T18:00:00-05:00'),
      done(B, '2026-12-09T01:30:00Z', '2026-12-09T02:30:00Z'),
    ]
    expect(weekTally(week, routines, utc, { ...opts, weekStart: 'monday' })).toMatchObject({
      trained: 1,
    })
    expect(weekTally(week, routines, utc, { ...opts, weekStart: 'sunday' })).toMatchObject({
      trained: 2,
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
