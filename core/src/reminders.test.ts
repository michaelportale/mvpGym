import { describe, expect, it } from 'vitest'
import {
  type PlannedAlert,
  planReminders,
  type ReminderInput,
  type ReminderSettings,
  rescheduleDiff,
} from './reminders.ts'
import type { ScheduleWorkout } from './schedule.ts'
import { planRow } from './training-schemas.ts'

const USER = '019adc00-0000-7000-8000-000000000001'
const PUSH = '019adc00-0000-7000-8000-000000000002'
const PULL = '019adc00-0000-7000-8000-000000000003'
const ROUTINES = [
  { id: PUSH, name: 'Push' },
  { id: PULL, name: 'Pull' },
]
type Week = Record<'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun', string | null>
const EMPTY_WEEK: Week = {
  mon: null,
  tue: null,
  wed: null,
  thu: null,
  fri: null,
  sat: null,
  sun: null,
}
// Mondays: 2026-12-07, 2026-12-14. 2026-12-05 is a Saturday.
const weekPlan = (week: Partial<Week> = { mon: PUSH }) =>
  planRow.parse({ id: USER, mode: 'week', week: { ...EMPTY_WEEK, ...week } })
const loopPlan = () =>
  planRow.parse({
    id: USER,
    mode: 'rotation',
    loop: { routineIds: [PUSH, PULL], passStartedAt: '2026-11-01T00:00:00Z' },
  })
const ON: ReminderSettings = { on: true, time: '18:00', nudge: true }
const workoutOn = (day: string, n = 9): ScheduleWorkout => ({
  id: `019adc00-0000-7000-8000-00000000009${n}`,
  routineId: PUSH,
  startedAt: `${day}T10:00:00+00:00`,
  endedAt: `${day}T11:00:00+00:00`,
})

function input(patch: Partial<ReminderInput> = {}): ReminderInput {
  return {
    plan: weekPlan(),
    routines: ROUTINES,
    workouts: [],
    settings: ON,
    nowMs: Date.parse('2026-12-05T09:00:00Z'),
    offsetOn: () => 0,
    activeWorkoutId: null,
    ...patch,
  }
}

const ofKind = (alerts: PlannedAlert[], kind: PlannedAlert['kind']) =>
  alerts.filter((a) => a.kind === kind)

describe('planReminders', () => {
  it('reminder fires at local time and follows tz change', () => {
    const newYork = ofKind(planReminders(input({ offsetOn: () => -300 })), 'reminder')
    expect(newYork.map((a) => a.day)).toEqual(['2026-12-07', '2026-12-14'])
    expect(newYork[0]?.fireAtMs).toBe(Date.parse('2026-12-07T23:00:00Z'))
    const berlin = ofKind(planReminders(input({ offsetOn: () => 60 })), 'reminder')
    expect(berlin[0]?.fireAtMs).toBe(Date.parse('2026-12-07T17:00:00Z'))
    expect(newYork[0]?.id).toBe(berlin[0]?.id) // the same alert, moved: never a second one
    expect(newYork[0]?.body).toContain('Push')
  })

  it('schedules nothing when reminders are off or there is no schedule', () => {
    expect(planReminders(input({ settings: { ...ON, on: false } }))).toEqual([])
    expect(planReminders(input({ plan: planRow.parse({ id: USER }) }))).toEqual([])
  })

  it('no nudge on rest day', () => {
    const alerts = planReminders(input())
    const nudgeDays = ofKind(alerts, 'nudge').map((a) => a.day)
    expect(nudgeDays).toEqual(['2026-12-07', '2026-12-14'])
    // A rest override on a planned day removes both.
    const rested = planReminders(
      input({ plan: planRow.parse({ ...weekPlan(), overrides: { '2026-12-07': 'rest' } }) }),
    )
    expect(rested.some((a) => a.day === '2026-12-07')).toBe(false)
  })

  it('no nudge while a workout is open', () => {
    const now = Date.parse('2026-12-07T12:00:00Z')
    const open = { ...workoutOn('2026-12-07'), endedAt: null }
    const alerts = planReminders(input({ nowMs: now, workouts: [open], activeWorkoutId: open.id }))
    expect(alerts.some((a) => a.day === '2026-12-07')).toBe(false)
  })

  it('a planned day with a workout already logged gets no reminder or nudge', () => {
    const now = Date.parse('2026-12-07T12:00:00Z')
    const alerts = planReminders(input({ nowMs: now, workouts: [workoutOn('2026-12-07')] }))
    expect(alerts.some((a) => a.day === '2026-12-07')).toBe(false)
  })

  it('loop schedule nudges only on second consecutive missed day', () => {
    // Trained on the 5th: the 6th is the first day off, the 7th the second.
    const alerts = planReminders(input({ plan: loopPlan(), workouts: [workoutOn('2026-12-05')] }))
    const nudges = ofKind(alerts, 'nudge').map((a) => a.day)
    expect(nudges[0]).toBe('2026-12-07')
    expect(nudges).not.toContain('2026-12-06')
  })

  it('names the workout Today will name on that day', () => {
    // Push is held for Thursday the 10th, so until then the next one is Pull.
    const held = planRow.parse({ ...loopPlan(), overrides: { '2026-12-10': PUSH } })
    const reminders = ofKind(planReminders(input({ plan: held })), 'reminder')
    const named = Object.fromEntries(reminders.map((a) => [a.day, a.body.split(' ')[0]]))
    expect(named).toMatchObject({
      '2026-12-05': 'Pull',
      '2026-12-09': 'Pull',
      '2026-12-10': 'Push',
      '2026-12-11': 'Push',
    })
  })

  it('plans nothing on a rotation day before the only dates left, or with nothing in the rotation', () => {
    const dated = planRow.parse({
      ...loopPlan(),
      overrides: { '2026-12-07': PULL, '2026-12-08': PUSH },
    })
    const alerts = planReminders(input({ plan: dated, workouts: [workoutOn('2026-11-01')] }))
    expect(alerts[0]).toMatchObject({ day: '2026-12-07', body: 'Pull is planned for today.' })
    const empty = planRow.parse({ id: USER, mode: 'rotation' })
    expect(planReminders(input({ plan: empty }))).toEqual([])
  })

  it('a past rotation day with nothing due is not a miss', () => {
    // Push done on the 1st and Pull set for the 7th: the days between had nothing to train.
    const alerts = planReminders(
      input({
        plan: planRow.parse({ ...loopPlan(), overrides: { '2026-12-07': PULL } }),
        workouts: [workoutOn('2026-12-01')],
        nowMs: Date.parse('2026-12-07T09:00:00Z'),
      }),
    )
    expect(ofKind(alerts, 'nudge')[0]?.day).toBe('2026-12-07')
  })

  it('counts a UTC-stamped workout on its local day', () => {
    // 01:30 UTC on Tuesday the 8th is 20:30 on Monday at UTC-5, so Tuesday is still to come.
    const late = {
      ...workoutOn('2026-12-08'),
      startedAt: '2026-12-08T01:30:00Z',
      endedAt: '2026-12-08T02:30:00Z',
    }
    const alerts = planReminders(
      input({
        plan: weekPlan({ mon: PUSH, tue: PULL }),
        workouts: [late],
        nowMs: Date.parse('2026-12-08T02:40:00Z'),
        offsetOn: () => -300,
      }),
    )
    expect(alerts[0]).toMatchObject({ kind: 'reminder', day: '2026-12-08' })
  })

  it('nudges stop after three consecutive misses until a workout is logged', () => {
    // Every day planned; nothing logged since the 1st (a Tuesday), so the 2nd..4th are misses.
    const daily = weekPlan({
      mon: PUSH,
      tue: PUSH,
      wed: PUSH,
      thu: PUSH,
      fri: PUSH,
      sat: PUSH,
      sun: PUSH,
    })
    const silent = planReminders(input({ plan: daily, workouts: [workoutOn('2026-12-01')] }))
    expect(ofKind(silent, 'nudge')).toEqual([])
    expect(ofKind(silent, 'reminder').length).toBeGreaterThan(0) // reminders still come

    // Logged yesterday: today is miss 1, then 2 and 3 are nudged, then silence.
    const fresh = planReminders(input({ plan: daily, workouts: [workoutOn('2026-12-04')] }))
    expect(ofKind(fresh, 'nudge').map((a) => a.day)).toEqual([
      '2026-12-05',
      '2026-12-06',
      '2026-12-07',
    ])
  })

  it('nudge window starts at later of 20:00 or reminder+2h and ends 21:30', () => {
    const at = (time: string) =>
      ofKind(planReminders(input({ settings: { ...ON, time } })), 'nudge')[0]?.fireAtMs ?? null
    expect(at('07:00')).toBe(Date.parse('2026-12-07T20:00:00Z'))
    expect(at('19:00')).toBe(Date.parse('2026-12-07T21:00:00Z'))
    expect(at('19:30')).toBe(Date.parse('2026-12-07T21:30:00Z'))
    expect(at('19:31')).toBeNull()
    // Off when the nudge switch is off.
    const off = planReminders(input({ settings: { ...ON, nudge: false } }))
    expect(ofKind(off, 'nudge')).toEqual([])
  })

  it('never plans an alert in the past and covers 14 days', () => {
    const now = Date.parse('2026-12-07T18:30:00Z')
    const alerts = planReminders(input({ nowMs: now }))
    expect(alerts.every((a) => a.fireAtMs > now)).toBe(true)
    expect(ofKind(alerts, 'reminder').map((a) => a.day)).toEqual(['2026-12-14'])
  })

  it('rejects a malformed time', () => {
    expect(() => planReminders(input({ settings: { ...ON, time: '25:00' } }))).toThrow(RangeError)
  })
})

describe('rescheduleDiff', () => {
  it('reschedule replaces, never duplicates', () => {
    const planned = planReminders(input())
    const first = rescheduleDiff([], planned)
    expect(first.schedule).toHaveLength(planned.length)
    expect(first.cancel).toEqual([])
    // Again with the same plan plus a stale alert and an unrelated rest alert.
    const ids = [...planned.map((a) => a.id), 'reminder:2026-11-30', 'rest:abc']
    const again = rescheduleDiff(ids, planned)
    expect(again.cancel).toEqual(['reminder:2026-11-30'])
    // Same ids replace in place (the port's schedule replaces by id), so no duplicates.
    expect(new Set(again.schedule.map((a) => a.id)).size).toBe(again.schedule.length)
    expect(again.schedule.map((a) => a.id)).toEqual(planned.map((a) => a.id))
  })
})
