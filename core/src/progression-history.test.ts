import { describe, expect, it } from 'vitest'
import { estimate1RM } from './e1rm.ts'
import type { Exercise } from './exercise.ts'
import { recommendProgression } from './progression.ts'
import type { ProgressionRule, Routine, RoutineItem } from './routine.ts'
import { planSession } from './session-plan.ts'
import { recommendNextTime, routineSlot } from './suggestions.ts'
import type { SetLog, Workout } from './workout.ts'

const lb = (value: number) => ({ value, unit: 'lb' as const })
const squat: Exercise = {
  id: 'squat',
  name: 'Squat',
  equipment: 'barbell',
  primary: ['quads'],
  secondary: [],
  mechanic: 'compound',
  loadKind: 'external',
  perSide: false,
  instructions: [],
  images: [],
  source: 'custom',
}
const lookup = (id: string) => (id === 'squat' ? squat : undefined)

const item = (
  id: string,
  min: number,
  max: number,
  kind: 'linear' | 'double' = 'linear',
  deload: { afterMisses: number; factor: number } | null = null,
): RoutineItem => ({
  id,
  exerciseId: 'squat',
  targetSets: 3,
  reps: { min, max },
  targetRir: null,
  restSeconds: null,
  progression: { kind, step: lb(10), deload },
  note: null,
})
const routine = (id: string, ...items: RoutineItem[]): Routine => ({
  id,
  name: id,
  note: null,
  items,
})

let n = 0
const sets = (load: number, ...reps: (number | null)[]): SetLog[] =>
  reps.map((r) => ({
    id: `s${n++}`,
    exerciseId: 'squat',
    kind: 'working',
    load: lb(load),
    reps: r ?? 5,
    rir: null,
    completedAt: r === null ? null : '2026-06-01T10:30:00Z',
  }))
const DAY = 86_400_000
const START = Date.parse('2026-06-01T10:00:00Z')
/** A finished workout `day` days after 1 June 2026. */
const workout = (day: number, routineId: string | null, logged: SetLog[]): Workout => ({
  id: `w${n++}`,
  routineId,
  startedAt: new Date(START + day * DAY).toISOString(),
  endedAt: new Date(START + day * DAY + 3_600_000).toISOString(),
  name: null,
  note: null,
  sets: logged,
})
const on = (day: number) => new Date(START + day * DAY).toISOString()
const loads = (plan: ReturnType<typeof planSession>) =>
  plan.map(({ sets: planned }) => planned[0]?.load?.value ?? null)

describe('which history an item progresses from', () => {
  const heavy = routine('heavy', item('h', 5, 5))
  const light = routine('light', item('l', 8, 12, 'double'))

  it('heavy and light days of one lift each follow their own sessions', () => {
    const history = [
      workout(0, 'light', sets(200, 12, 12, 12)),
      workout(2, 'heavy', sets(315, 5, 5, 5)),
      workout(4, 'light', sets(210, 8, 8, 8)),
    ]
    expect(loads(planSession(heavy, lookup, history))).toEqual([325])
    const [planned] = planSession(light, lookup, history)
    expect(planned?.recommendation).toMatchObject({ load: lb(210), targetReps: 9 })
  })

  it('a lift twice in one routine reads each its own sets', () => {
    const both = routine('both', item('a', 5, 5), item('b', 8, 8))
    const history = [workout(0, 'both', [...sets(300, 5, 5, 5), ...sets(200, 8, 8, 8)])]
    expect(loads(planSession(both, lookup, history))).toEqual([310, 210])
  })

  it('an extra set on the first block does not shift the second', () => {
    const both = routine('both', item('a', 5, 5), item('b', 8, 8))
    const other = sets(50, 10).map((set) => ({ ...set, exerciseId: 'curl' }))
    const history = [
      workout(0, 'both', [...sets(300, 5, 5, 5, 5), ...other, ...sets(200, 8, 8, 8)]),
    ]
    expect(loads(planSession(both, lookup, history))).toEqual([310, 210])
  })

  it('a new routine starts from sessions in the same rep band only', () => {
    const history = [workout(0, null, sets(200, 10, 10, 10)), workout(2, null, sets(315, 5, 5, 5))]
    expect(loads(planSession(light, lookup, history))).toEqual([200])
    expect(loads(planSession(heavy, lookup, history))).toEqual([325])
    // Nothing near these reps yet: no load is better than a heavy single's load for sets of 8.
    expect(loads(planSession(light, lookup, history.slice(1)))).toEqual([null])
  })
})

describe('the next load', () => {
  it.each([
    [135, 145],
    [185, 195],
    [225, 235],
    [45, 55],
    [140, 150],
  ])('%i lb plus a 10 lb step is %i', (from, to) => {
    const next = recommendProgression(item('i', 5, 5), squat, [
      workout(0, null, sets(from, 5, 5, 5)),
    ])
    expect(next.load).toEqual(lb(to))
  })

  it('takes one step off the assistance too', () => {
    const next = recommendProgression(item('i', 5, 5), { ...squat, loadKind: 'assisted' }, [
      workout(0, null, sets(45, 5, 5, 5)),
    ])
    expect(next.load).toEqual(lb(35))
  })
})

describe('an unfinished session', () => {
  const deload = { afterMisses: 2, factor: 0.9 }
  const miss = (day: number) => workout(day, null, sets(300, 4, 4, 4))
  const cut = (day: number) => workout(day, null, sets(300, 5, null, null))

  it('holds the load and leaves the miss count as it was', () => {
    const it_ = item('i', 5, 5, 'linear', deload)
    expect(recommendProgression(it_, squat, [cut(0), cut(2)])).toMatchObject({
      decision: 'hold',
      load: lb(300),
      consecutiveMisses: 0,
    })
    expect(recommendProgression(it_, squat, [miss(0), cut(2)])).toMatchObject({
      decision: 'hold',
      consecutiveMisses: 1,
    })
    expect(recommendProgression(it_, squat, [miss(0), cut(2), miss(4)])).toMatchObject({
      decision: 'deload',
      consecutiveMisses: 2,
    })
  })

  it('is still a miss when a set that was done fell short', () => {
    const failed = workout(0, null, sets(300, 3, null, null))
    expect(recommendProgression(item('i', 5, 5), squat, [failed]).consecutiveMisses).toBe(1)
  })

  it('double progression asks for the reps already reached again', () => {
    const next = recommendProgression(item('i', 8, 12, 'double'), squat, [
      workout(0, null, sets(200, 10, 10, null)),
    ])
    expect(next).toMatchObject({ decision: 'hold', load: lb(200), targetReps: 10 })
  })

  it('does not reset a triple cycle or drop a greyskull load', () => {
    const rule = (progression: ProgressionRule) => ({ ...item('i', 5, 6), progression })
    const triple = rule({ kind: 'triple', step: lb(10), deload: null, maxSets: 4 })
    const grown = [workout(0, null, sets(200, 6, 6, 6)), workout(2, null, sets(200, 6, 6, null))]
    expect(recommendProgression(triple, squat, grown)).toMatchObject({
      decision: 'hold',
      setReps: [6, 6, 6, 5],
      consecutiveMisses: 0,
    })
    const greyskull = rule({
      kind: 'greyskull',
      step: lb(10),
      deload: { afterMisses: 1, factor: 0.9 },
    })
    expect(recommendProgression(greyskull, squat, [cut(0)])).toMatchObject({
      decision: 'hold',
      load: lb(300),
    })
  })
})

describe('time off', () => {
  const heavy = routine('heavy', item('h', 5, 5))
  const plan = (days: number, history = [workout(0, 'heavy', sets(300, 5, 5, 5))]) =>
    planSession(heavy, lookup, history, undefined, on(days))[0]?.recommendation

  it.each([
    [14, 310, 'increase_load'],
    [15, 300, 'hold'],
    [28, 300, 'hold'],
    [29, 270, 'deload'],
    [56, 270, 'deload'],
    [57, 250, 'deload'], // 85% is 255: down to a whole step
    [85, 220, 'deload'], // 75% is 225
    [183, 180, 'deload'],
    [365, 180, 'deload'],
  ])('%i days off prescribes %i', (days, load, decision) => {
    expect(plan(days)).toMatchObject({ load: lb(load), decision, targetReps: 5 })
  })

  it('over a year starts fresh', () => {
    expect(plan(366)).toMatchObject({ load: null, decision: 'no_history', layoffDays: 366 })
  })

  it('names the days off only when they changed something', () => {
    expect(plan(14)?.layoffDays).toBeNull()
    expect(plan(29)?.layoffDays).toBe(29)
  })

  it('the same lift in the same rep band elsewhere is not time off', () => {
    const history = [
      workout(0, 'heavy', sets(300, 5, 5, 5)),
      workout(40, 'other', sets(305, 5, 5, 5)),
    ]
    expect(plan(42, history)).toMatchObject({ load: lb(310), layoffDays: null })
  })

  it('old misses do not count after more than four weeks', () => {
    const missed = [
      workout(0, 'heavy', sets(300, 4, 4, 4)),
      workout(2, 'heavy', sets(300, 4, 4, 4)),
    ]
    expect(plan(40, missed)).toMatchObject({ consecutiveMisses: 0, reviewSuggested: false })
  })

  it('an assisted lift returns with more assistance', () => {
    const [planned] = planSession(
      heavy,
      () => ({ ...squat, loadKind: 'assisted' }),
      [workout(0, 'heavy', sets(50, 5, 5, 5))],
      undefined,
      on(40),
    )
    expect(planned?.recommendation.load).toEqual(lb(60)) // 110% is 55: up to a whole step
  })
})

describe('effort', () => {
  const at = (rir: number | null) => {
    const logged = sets(200, 12, 12, 12)
    return [
      workout(
        0,
        null,
        logged.map((set, i) => (i === 2 ? { ...set, rir } : set)),
      ),
    ]
  }

  it.each([
    [0, 'near_failure'],
    [1, 'near_failure'],
    [2, 'passed'],
    [null, 'unknown'],
  ])('a last set at RIR %s still earns the load', (rir, effort) => {
    expect(recommendNextTime(item('i', 8, 12, 'double'), squat, at(rir))).toMatchObject({
      decision: 'increase_load',
      load: lb(210),
      targetReps: 8,
      effort,
    })
  })
})

describe('estimated 1RM', () => {
  it('reads up to 10 reps to failure and at most 3 in reserve', () => {
    expect(estimate1RM(100, 10)).not.toBeNull()
    expect(estimate1RM(100, 11)).toBeNull()
    expect(estimate1RM(100, 5, 3)).not.toBeNull()
    expect(estimate1RM(100, 5, 4)).toBeNull()
  })
})

it('routineSlot places a repeated exercise', () => {
  const both = routine('both', item('a', 5, 5), item('b', 8, 8))
  expect(routineSlot(both, 'b')).toEqual({ routineId: 'both', offset: 3, index: 1, count: 2 })
})
