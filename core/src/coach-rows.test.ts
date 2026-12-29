import { describe, expect, it } from 'vitest'
import { coachFromRows, coachStateFromRows, currentRunPlan } from './coach-rows.ts'
import type { RowReader } from './replica.ts'
import { type PlanResult, planRuns } from './run-plan.ts'
import { addDays } from './schedule.ts'
import type { TrainingRow, TrainingTable } from './training-mutations.ts'
import { goalRow } from './training-schemas.ts'

// Synthetic athletes only. Wednesday 2026-12-09; weeks start on Monday (2026-12-07).
const id = (n: number) => `019adc00-0000-7000-8000-${String(n).padStart(12, '0')}`
const TODAY = '2026-12-09'
const CTX = { today: TODAY, nowIso: `${TODAY}T18:00:00+00:00`, offsetMinutes: 0 }
const back = (days: number) => addDays(TODAY, -days)

function reader(tables: Partial<Record<TrainingTable, TrainingRow[]>>): RowReader {
  return {
    read: (table, rowId) => tables[table]?.find((row) => row.id === rowId),
    readArchived: (table, rowId) => tables[table]?.find((row) => row.id === rowId),
    list: (table) => tables[table] ?? [],
  }
}

let next = 100
const run = (ago: number, km: number): TrainingRow => ({
  id: id(next++),
  source: 'manual',
  sport: 'run',
  startedAt: `${back(ago)}T07:00:00Z`,
  endedAt: `${back(ago)}T09:00:00Z`,
  durationS: 3600,
  distanceM: km * 1000,
})
const ROUTINE = id(1)
const SQUAT = 'Barbell_Squat'
const routines: TrainingRow[] = [{ id: ROUTINE, name: 'Legs', note: null }]
const routine_items: TrainingRow[] = [
  {
    id: id(2),
    routineId: ROUTINE,
    position: 0,
    exerciseId: SQUAT,
    targetSets: 2,
    reps: { min: 5, max: 8 },
    targetRir: 2,
    restSeconds: 120,
    progression: { kind: 'double', step: { value: 2.5, unit: 'kg' }, deload: null },
    note: null,
    group: null,
    intensifier: null,
    stationId: null,
    pyramid: null,
  },
]
const plan = (week: Record<string, string | null>): TrainingRow[] => [
  {
    id: id(3),
    mode: 'week',
    week: { mon: null, tue: null, wed: null, thu: null, fri: null, sat: null, sun: null, ...week },
  },
]
/** A finished squat session `ago` days back: two sets of `reps` at 100 kg. */
function session(n: number, ago: number, reps: number) {
  const workout: TrainingRow = {
    id: id(n),
    routineId: ROUTINE,
    startedAt: `${back(ago)}T10:00:00Z`,
    endedAt: `${back(ago)}T11:00:00Z`,
    name: null,
    note: null,
    rpe: null,
  }
  const sets: TrainingRow[] = [0, 1].map((position) => ({
    id: id(n * 10 + position),
    workoutId: workout.id,
    position,
    exerciseId: SQUAT,
    kind: 'working',
    load: { value: 100, unit: 'kg' },
    reps,
    rir: 0,
    completedAt: `${back(ago)}T10:1${position}:00Z`,
    parentId: null,
    side: null,
    group: null,
    stationId: null,
    loadMeans: null,
  }))
  return { workout, sets }
}
const triggers = (view: RowReader, signals = {}) =>
  coachFromRows(view, CTX, signals).map((s) => s.id)

describe('coach state from rows (step 8a)', () => {
  it('an empty account fires nothing', () => {
    expect(coachFromRows(reader({}), CTX)).toEqual([])
    expect(coachStateFromRows(reader({}), CTX)).toMatchObject({
      missedRuns: null,
      liftDaysLastWeek: null,
      hrv: 'unknown',
      body: null,
      runKm: [0, 0, 0, 0],
      runKmThisWeek: 0,
      liftsPlanned: false,
    })
  })

  it('sums running by the owner’s week and flags a jump over two weeks ago', () => {
    // Weeks back from Monday 12-07: 20, 20, 20 and 21 km, then 27 km by Wednesday.
    const cardio_sessions = [
      run(30, 20),
      run(23, 20),
      run(16, 20),
      run(9, 21),
      run(2, 14),
      run(0, 13),
    ]
    const state = coachStateFromRows(reader({ cardio_sessions }), CTX)
    expect(state.runKm).toEqual([20, 20, 20, 21])
    expect(state.runKmThisWeek).toBe(27)
    expect(triggers(reader({ cardio_sessions }))).toEqual(['load-spike:week'])
  })

  it('flags a logged run over 110% of the longest run of the 30 days before it, for a week', () => {
    const rows = (ago: number) => [run(ago + 20, 10), run(ago + 7, 10), run(ago, 12)]
    const fresh = coachStateFromRows(reader({ cardio_sessions: rows(3) }), CTX)
    expect(fresh.overCapRun).toMatchObject({ day: back(3), km: 12 })
    expect(fresh.overCapRun?.capKm).toBeCloseTo(11)
    expect(coachStateFromRows(reader({ cardio_sessions: rows(8) }), CTX).overCapRun).toBeNull()
    // Exactly 110% is inside the rule, and a first run has nothing to be measured against.
    expect(
      coachStateFromRows(reader({ cardio_sessions: [run(10, 10), run(1, 11)] }), CTX).overCapRun,
    ).toBeNull()
    expect(coachStateFromRows(reader({ cardio_sessions: [run(1, 30)] }), CTX).overCapRun).toBeNull()
  })

  it('flags a deficit with rising mileage, and not with a flat month', () => {
    const goals = [{ id: id(4), kind: 'lose', ratePctPerWeek: -0.5 }]
    const rising = [run(30, 20), run(23, 20), run(16, 23), run(9, 23)]
    const flat = [run(30, 20), run(23, 20), run(16, 20), run(9, 21)]
    expect(triggers(reader({ goals, cardio_sessions: rising }))).toEqual([
      'goal-conflict:deficit-mileage',
    ])
    expect(triggers(reader({ goals, cardio_sessions: flat }))).toEqual([])
  })

  describe('with a running plan', () => {
    const made = back(23) // Monday 2026-11-16
    const built = planRuns({
      today: made,
      weekStart: 'monday',
      goal: { kind: 'half', eventDate: '2027-04-18' },
      longestKm: 10,
      weeklyKm: 24,
      runsPerWeek: 3,
      conservative: false,
    }) as Extract<PlanResult, { status: 'planned' }>
    const goals = [{ id: id(5), kind: 'half', eventDate: '2027-04-18' }]
    const version = {
      id: id(6),
      goalId: id(5),
      createdAt: `${made}T08:00:00Z`,
      cause: 'created',
      kind: 'half',
      eventDate: '2027-04-18',
      startLongestKm: 10,
      startWeeklyKm: 24,
      runsPerWeek: 3,
      conservative: false,
      flags: built.flags,
      weeks: built.weeks,
    }

    it('reads the phase and counts runs missed since the plan was made', () => {
      expect(built.status).toBe('planned')
      const view = reader({ goals, plan_versions: [version] })
      expect(currentRunPlan(view)?.version.id).toBe(id(6))
      const state = coachStateFromRows(view, CTX)
      expect(state.runPhase).toBe(built.weeks[3]?.phase)
      expect(state.missedRuns).toEqual({ missedRuns: 6, emptyWeek: true })
      expect(triggers(view)).toContain('missed-session:runs')
    })

    it('is quiet when the runs were done, and ignores a plan the goal has moved away from', () => {
      const done = [16, 14, 12, 9, 7, 5].map((ago) => run(ago, 8))
      expect(
        coachStateFromRows(reader({ goals, plan_versions: [version], cardio_sessions: done }), CTX)
          .missedRuns,
      ).toEqual({ missedRuns: 0, emptyWeek: false })
      const moved = [{ ...goals[0], id: id(5), eventDate: '2027-05-02' }]
      const state = coachStateFromRows(reader({ goals: moved, plan_versions: [version] }), CTX)
      expect(state.missedRuns).toBeNull()
      expect(state.runPhase).toBeNull()
    })

    it('swaps a quality run only when the caller passes both the run and the HRV signal', () => {
      const view = reader({ goals, plan_versions: [version] })
      expect(triggers(view, { hrv: 'below' })).not.toContain('readiness-swap:hrv')
      expect(triggers(view, { hrv: 'below', runToday: 'quality' })).toContain('readiness-swap:hrv')
    })
  })

  describe('lifting', () => {
    it('flags a week with no lifting only for someone already lifting with lifting ahead', () => {
      const week = plan({ mon: ROUTINE, thu: ROUTINE })
      const before = session(20, 12, 6)
      const lifter = reader({
        routines,
        routine_items,
        plan: week,
        workouts: [before.workout],
        sets: before.sets,
      })
      expect(coachStateFromRows(lifter, CTX).liftDaysLastWeek).toBe(0)
      expect(triggers(lifter)).toEqual(['missed-session:lifts'])
      // New this week: nothing was missed.
      expect(
        coachStateFromRows(reader({ routines, routine_items, plan: week }), CTX),
      ).toMatchObject({ liftDaysLastWeek: null, liftsPlanned: true })
      // One session last week is enough.
      const last = session(21, 5, 6)
      const kept = reader({
        routines,
        routine_items,
        plan: week,
        workouts: [before.workout, last.workout],
        sets: [...before.sets, ...last.sets],
      })
      expect(triggers(kept)).toEqual([])
      expect(coachStateFromRows(kept, CTX).liftDaysLastWeek).toBe(1)
      // Lifted a month ago with no plan and nothing recent: nothing is planned, so nothing fires.
      const old = session(22, 30, 6)
      const lapsed = reader({ routines, routine_items, workouts: [old.workout], sets: old.sets })
      expect(coachStateFromRows(lapsed, CTX)).toMatchObject({
        liftDaysLastWeek: null,
        liftsPlanned: false,
      })
    })

    it('a date Adjust ahead set for a workout trained yesterday is not a lifting day', () => {
      const adjusted = {
        id: id(3),
        mode: 'rotation',
        loop: { routineIds: [ROUTINE], passStartedAt: `${back(5)}T00:00:00Z` },
        overrides: { [TODAY]: ROUTINE },
        adjustment: { acceptedAt: `${back(3)}T08:00:00Z`, replacedOverrides: { [TODAY]: null } },
      }
      const early = session(50, 1, 6)
      const state = (tables: Parameters<typeof reader>[0]) =>
        coachStateFromRows(reader({ routines, routine_items, plan: [adjusted], ...tables }), CTX)
      expect(state({}).liftToday).toBe(true)
      expect(state({ workouts: [early.workout], sets: early.sets }).liftToday).toBe(false)
    })

    it('knows today is a lifting day, for the short-night rule', () => {
      const view = reader({ routines, routine_items, plan: plan({ wed: ROUTINE }) })
      expect(coachStateFromRows(view, CTX).liftToday).toBe(true)
      expect(triggers(view, { sleepHours: 5.5 })).toEqual(['readiness-swap:sleep'])
      expect(triggers(view, { hrv: 'below' })).toEqual([])
      // Once today's session is done there is nothing left to hold back.
      const done = session(40, 0, 6)
      const after = reader({
        routines,
        routine_items,
        plan: plan({ wed: ROUTINE }),
        workouts: [done.workout],
        sets: done.sets,
      })
      expect(coachStateFromRows(after, CTX).liftToday).toBe(false)
    })

    it('names a lift under its rep minimum two sessions running', () => {
      const a = session(30, 9, 4)
      const b = session(31, 2, 4)
      const view = reader({
        routines,
        routine_items,
        workouts: [a.workout, b.workout],
        sets: [...a.sets, ...b.sets],
      })
      expect(coachStateFromRows(view, CTX).stalled).toEqual([
        { exerciseId: SQUAT, name: 'Barbell Squat', consecutiveMisses: 2 },
      ])
      const one = reader({ routines, routine_items, workouts: [b.workout], sets: b.sets })
      expect(coachStateFromRows(one, CTX).stalled).toEqual([])
    })
  })
})

it('the coach leaves out a loss goal this person must not have', () => {
  const goals = [{ id: id(1), kind: 'lose', ratePctPerWeek: -0.5, primary: true }].map((row) =>
    goalRow.parse(row),
  )
  const settings = (noLossTargets: boolean) => [
    { id: id(2), displayName: 'Tester', unit: 'kg', noLossTargets },
  ]
  const body = (off: boolean) =>
    coachStateFromRows(reader({ goals, settings: settings(off) }), CTX).body
  expect(body(false)).toMatchObject({ kind: 'lose' })
  expect(body(true)).toBeNull()
})
