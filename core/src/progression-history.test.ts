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
  expect(routineSlot(both, 'b')).toEqual({
    routineId: 'both',
    offset: 3,
    index: 1,
    ranges: [
      { min: 5, max: 5 },
      { min: 8, max: 8 },
    ],
    targets: [3, 3],
  })
})

describe('sets that belong to other work', () => {
  const heavy = item('h', 5, 5)
  const light = item('l', 8, 8)
  const curl = sets(50, 10).map((set) => ({ ...set, exerciseId: 'curl' }))
  const both = routine('both', heavy, light)
  const before = workout(0, 'both', [...sets(300, 5, 5, 5), ...curl, ...sets(200, 8, 8, 8)])
  const next = (...logged: SetLog[]) =>
    loads(planSession(both, lookup, [before, workout(2, 'both', logged)]))

  it('one mixed workout lends only the sets in the rep band', () => {
    const mixed = workout(0, null, [...sets(315, 5, 5, 5), ...sets(200, 10, 10, 10)])
    const [planned] = planSession(routine('new', item('n', 8, 12, 'double')), lookup, [mixed])
    expect(planned?.recommendation).toMatchObject({ load: lb(200), consecutiveMisses: 0 })
  })

  it('a skipped block reads its own last session, not its neighbour', () => {
    expect(next(...curl, ...sets(210, 8, 8, 8))).toEqual([310, 220])
    expect(next(...sets(310, 5, 5, 5))).toEqual([320, 210])
  })

  it('blocks done in another order are told apart by their reps', () => {
    expect(next(...sets(210, 8, 8, 8), ...curl, ...sets(310, 5, 5, 5))).toEqual([320, 220])
  })

  it('a block cut short does not take sets from the one beside it', () => {
    const plan = planSession(both, lookup, [
      before,
      workout(2, 'both', [...sets(310, 5, 5), ...sets(210, 8, 8, 8)]),
    ])
    expect(loads(plan)).toEqual([310, 220])
    expect(plan[0]?.recommendation.consecutiveMisses).toBe(0)
  })

  it('a light block that fell short is a miss there, not a heavy session', () => {
    const history = [before, workout(2, 'both', [...sets(310, 5, 5, 5), ...sets(210, 6, 6, 6)])]
    const plan = planSession(both, lookup, history)
    expect(loads(plan)).toEqual([320, 210])
    expect(plan[1]?.recommendation.consecutiveMisses).toBe(1)
  })

  it('reps between two items, with the other block skipped, count for neither', () => {
    expect(next(...sets(210, 6, 6, 6))).toEqual([310, 210])
  })

  it('two loads in one block do not stand in for a skipped block', () => {
    expect(next(...sets(200, 8), ...sets(210, 8, 8))).toEqual([310, 210])
  })

  it('two items with the same reps go by position', () => {
    const twins = routine('twins', item('a', 5, 5), item('b', 5, 5))
    const done = workout(0, 'twins', [...sets(300, 5, 5, 5), ...curl, ...sets(250, 5, 5, 5)])
    expect(loads(planSession(twins, lookup, [done]))).toEqual([310, 260])
  })

  it('an edited routine does not hand a removed or added item the old sets', () => {
    expect(loads(planSession(routine('both', light), lookup, [before]))).toEqual([210])
    const alone = workout(0, 'both', sets(300, 5, 5, 5))
    expect(loads(planSession(routine('both', light, heavy), lookup, [alone]))).toEqual([null, 310])
  })

  it('a failed set at the working load still counts against a lone item', () => {
    const superset = [...sets(200, 12), ...curl, ...sets(200, 12), ...curl, ...sets(200, 5)]
    const one = routine('one', item('o', 8, 12, 'double'))
    const [planned] = planSession(one, lookup, [workout(0, 'one', superset)])
    expect(planned?.recommendation).toMatchObject({ load: lb(200), consecutiveMisses: 1 })
  })

  it('a range across two bands does not take singles or heavy sixes', () => {
    const plan = (min: number, max: number, history: Workout) =>
      loads(planSession(routine('new', item('n', min, max, 'double')), lookup, [history]))
    expect(plan(5, 8, workout(0, null, sets(400, 1)))).toEqual([null])
    expect(plan(5, 8, workout(0, null, sets(300, 5, 5, 5)))).toEqual([300])
    expect(plan(12, 15, workout(0, null, sets(250, 6, 6, 6)))).toEqual([null])
  })
})

describe('time off, in detail', () => {
  const at = (r: Routine, history: Workout[], day: number, exercise: Exercise = squat) =>
    planSession(r, () => exercise, history, undefined, on(day))[0]?.recommendation

  it('training only the light block does not keep the heavy one fresh', () => {
    const both = routine('both', item('h', 5, 5), item('l', 8, 8))
    const history = [
      workout(0, 'both', [...sets(300, 5, 5, 5), ...sets(200, 8, 8, 8)]),
      ...[14, 28, 42, 56].map((day) => workout(day, 'both', sets(200, 8, 8, 8))),
    ]
    expect(at(both, history, 60)).toMatchObject({ load: lb(250), layoffDays: 60 })
  })

  it('misses on either side of a long gap do not add up', () => {
    const it_ = item('i', 5, 5, 'linear', { afterMisses: 2, factor: 0.9 })
    const missed = (day: number) => workout(day, null, sets(300, 4, 4, 4))
    expect(recommendProgression(it_, squat, [missed(0), missed(40)]).consecutiveMisses).toBe(1)
    expect(recommendProgression(it_, squat, [missed(0), missed(28)]).consecutiveMisses).toBe(2)
  })

  it('ignores workouts dated after now, and dates it cannot read', () => {
    const r = routine('heavy', item('h', 5, 5))
    const last = workout(0, 'heavy', sets(300, 5, 5, 5))
    expect(at(r, [last, workout(400, null, sets(300, 5, 5, 5))], 60)?.layoffDays).toBe(60)
    const bad = planSession(r, lookup, [last], undefined, 'not a date')
    expect(bad[0]?.recommendation).toMatchObject({ load: lb(310), layoffDays: null })
  })

  it('a restart is loadable after a change of unit, and never under the empty bar', () => {
    const r = routine('heavy', item('h', 5, 5))
    const kilos = sets(100, 5, 5, 5).map((set) => ({
      ...set,
      load: { value: 100, unit: 'kg' as const },
    }))
    expect(at(r, [workout(0, 'heavy', kilos)], 40)?.load).toEqual(lb(190))
    const bar = [workout(0, 'heavy', sets(45, 5, 5, 5))]
    expect(at(r, bar, 40)).toMatchObject({ load: lb(45), decision: 'hold' })
    expect(at(r, [workout(0, 'heavy', sets(50, 5, 5, 5))], 200)?.load).toEqual(lb(45))
    expect(at(r, bar, 40, { ...squat, equipment: 'dumbbell' })?.load).toEqual(lb(35))
  })

  it('a triple cycle carries on from the plan it was given after time off', () => {
    const triple = (maxSets: number | null): Routine =>
      routine('t', {
        ...item('t', 8, 10),
        progression: { kind: 'triple', step: lb(10), deload: null, maxSets },
      })
    const full = workout(0, 't', sets(200, 10, 10, 10))
    expect(at(triple(null), [full], 20)).toMatchObject({ load: lb(200), setReps: [10, 10, 10] })
    const repeated = [full, workout(20, 't', sets(200, 10, 10, 10))]
    expect(at(triple(null), repeated, 22)).toMatchObject({ load: lb(210), setReps: [8, 8, 8] })
    const eased = [full, workout(40, 't', sets(180, 8, 8, 8))]
    expect(at(triple(null), eased, 42)).toMatchObject({ load: lb(180), setReps: [9, 9, 9] })
    // Trained elsewhere in between, so nothing was eased and the raised load is the plan.
    const raised = [full, workout(40, 't', sets(210, 8, 8, 8))]
    expect(at(triple(null), raised, 42)).toMatchObject({ load: lb(210), setReps: [9, 9, 9] })
    const four = [full, workout(2, 't', sets(200, 10, 10, 10, 10))]
    expect(at(triple(4), four, 22)?.setReps).toEqual([10, 10, 10, 10])
  })
})

describe('a triple session cut short', () => {
  const triple = (...history: Workout[]) =>
    recommendProgression(
      {
        ...item('i', 8, 10),
        progression: { kind: 'triple', step: lb(10), deload: null, maxSets: null },
      },
      squat,
      history,
    )
  const start = [workout(0, null, sets(200, 8, 8, 8)), workout(2, null, sets(200, 9, 9, 9))]

  it('keeps its aims when the sets done were in the range', () => {
    const next = triple(...start, workout(4, null, sets(200, 9, 9)))
    expect(next).toMatchObject({ setReps: [10, 10, 10], consecutiveMisses: 0 })
  })

  it('stalls when a set done fell below the range', () => {
    const failed = [4, 6, 8].map((day) => workout(day, null, sets(200, 5)))
    expect(triple(...start, failed[0] as Workout).consecutiveMisses).toBe(1)
    expect(triple(...start, ...failed)).toMatchObject({ decision: 'deload' })
  })
})

it('a deload rounds down', () => {
  const it_ = item('i', 5, 5, 'linear', { afterMisses: 1, factor: 0.9 })
  const after = (load: number) =>
    recommendProgression(it_, squat, [workout(0, null, sets(load, 4, 4, 4))]).load
  expect(after(300)).toEqual(lb(270))
  expect(after(175)).toEqual(lb(155)) // 90% is 157.5: two whole steps off what was on the bar
})

describe('which block of a repeated lift a set was for', () => {
  const curl = { ...(sets(50, 10)[0] as SetLog), exerciseId: 'curl' }
  /** Rounds of a superset: each set of the lift with a curl after it. */
  const rounds = (...lifted: SetLog[]) => lifted.flatMap((set) => [set, curl])
  const five = item('h', 5, 5)
  const eight = item('l', 8, 8)
  const pair = routine('both', five, eight)
  const plan = (r: Routine, ...days: SetLog[][]) =>
    planSession(
      r,
      lookup,
      days.map((logged, i) => workout(i * 4, r.id, logged)),
      undefined,
      on(days.length * 4),
    )

  it('beating the reps on the heavy block does not give its load to the light one', () => {
    const r = routine('top', { ...item('t', 5, 5), targetSets: 1 }, item('b', 8, 12, 'double'))
    const first = [...sets(300, 8), ...sets(200, 10, 10, 10)]
    expect(loads(plan(r, first))).toEqual([310, 200])
    expect(loads(plan(r, first, [...sets(310, 8), ...sets(200, 11, 11, 11)]))).toEqual([320, 200])
  })

  it('one rep more than asked every time keeps both blocks going up', () => {
    const days = [0, 1, 2, 3, 4, 5].map((n) => [
      ...sets(300 + 10 * n, 6, 6, 6),
      ...sets(200 + 10 * n, 8, 8, 8),
    ])
    const planned = plan(pair, ...days)
    expect(loads(planned)).toEqual([360, 260])
    expect(planned.map((p) => p.recommendation.layoffDays)).toEqual([null, null])
  })

  it('superset rounds are one block, for equal, overlapping and three ranges', () => {
    const twins = routine('twins', item('a', 5, 5), item('b', 5, 5))
    expect(loads(plan(twins, rounds(...sets(300, 5, 5, 5), ...sets(250, 5, 5, 5))))).toEqual([
      310, 260,
    ])
    const near = routine('near', item('a', 6, 10, 'double'), item('b', 8, 12, 'double'))
    expect(loads(plan(near, rounds(...sets(200, 9, 9, 9), ...sets(150, 10, 10, 10))))).toEqual([
      200, 150,
    ])
    const three = routine(
      'three',
      { ...item('a', 1, 1), targetSets: 1 },
      { ...item('b', 3, 3), targetSets: 2 },
      eight,
    )
    expect(
      loads(plan(three, [...sets(400, 1), ...sets(350, 4, 3), ...sets(200, 8, 8, 8)])),
    ).toEqual([410, 360, 210])
  })

  it('misses in a superset count towards the deload', () => {
    const rule = { afterMisses: 2, factor: 0.9 }
    const r = routine('both', five, item('l', 8, 8, 'linear', rule))
    const day = [...sets(300, 5, 5, 5), ...rounds(...sets(200, 8, 7, 6))]
    expect(plan(r, day, day)[1]?.recommendation).toMatchObject({
      decision: 'deload',
      load: lb(180),
    })
  })

  it('a load changed inside one block does not stand in for the block that was skipped', () => {
    const twins = routine('twins', item('a', 5, 5), item('b', 5, 5))
    const both = [...sets(300, 5, 5, 5), curl, ...sets(250, 5, 5, 5)]
    expect(loads(plan(twins, both, [...sets(300, 5), ...sets(310, 5, 5)]))[1]).toBe(260)
  })

  it('knows the blocks again at the lighter loads after time off', () => {
    const twins = routine('twins', item('a', 5, 5), item('b', 5, 5))
    const both = workout(0, 'twins', [...sets(300, 5, 5, 5), curl, ...sets(250, 5, 5, 5)])
    const back = workout(100, 'twins', [...sets(220, 5, 5, 5), curl, ...sets(180, 5, 5, 5)])
    expect(loads(planSession(twins, lookup, [both, back], undefined, on(102)))).toEqual([230, 190])
  })

  it('a bodyweight lift done twice is told apart by its reps', () => {
    const bare = (...reps: number[]) => sets(0, ...reps).map((set) => ({ ...set, load: null }))
    const r = routine('bw', item('a', 5, 5, 'double'), item('b', 12, 15, 'double'))
    const planned = plan(r, [...bare(5, 5, 5), curl, ...bare(13, 13, 13)])
    expect(planned.map((p) => p.recommendation.targetReps)).toEqual([5, 14])
  })
})

describe('blocks of a repeated lift at loads close together', () => {
  const rule = { afterMisses: 2, factor: 0.9 }
  const both = routine('both', item('h', 5, 5), item('l', 8, 8, 'linear', rule))
  const plan = (r: Routine, ...days: SetLog[][]) =>
    planSession(
      r,
      lookup,
      days.map((logged, i) => workout(i * 4, r.id, logged)),
      undefined,
      on(days.length * 4),
    )
  const first = [...sets(300, 5, 5, 5), ...sets(275, 8, 8, 8)]

  it('a miss on the light block stays its own, and leads to its deload', () => {
    const missed = [...sets(305, 5, 5, 5), ...sets(280, 6, 6, 6)]
    const once = plan(both, first, missed)
    expect(loads(once)).toEqual([315, 280])
    expect(once[1]?.recommendation.consecutiveMisses).toBe(1)
    const twice = plan(both, first, missed, missed)
    expect(twice[1]?.recommendation).toMatchObject({ decision: 'deload', load: lb(250) })
  })

  it('a good day on the heavy block does not give its load to the light one', () => {
    expect(loads(plan(both, first, [...sets(305, 7, 7, 7), ...sets(280, 8, 8, 8)]))).toEqual([
      315, 290,
    ])
    const top = routine('top', { ...item('t', 5, 5), targetSets: 1 }, item('b', 8, 12, 'double'))
    const day = [...sets(300, 5), ...sets(250, 10, 10, 10)]
    expect(loads(plan(top, day, [...sets(305, 8), ...sets(250, 11, 11, 11)]))).toEqual([315, 250])
    expect(loads(plan(top, day, [...sets(305, 8), ...sets(250, 11, 11)]))).toEqual([315, 250])
  })

  it('a load changed inside the only block done is still one block', () => {
    expect(loads(plan(both, first, [...sets(305, 5), ...sets(300, 5, 5)]))[1]).toBe(285)
    expect(loads(plan(both, [...sets(300, 5), ...sets(295, 5, 5)]))[1]).toBeNull()
  })

  it('a block added to the routine does not take the load of the one that was there', () => {
    const before = sets(300, 5, 5, 5)
    expect(loads(plan(both, before, sets(305, 7, 7, 7)))).toEqual([315, null])
    expect(loads(plan(both, before, [...sets(295, 5), ...sets(300, 5, 5)]))[1]).toBeNull()
    expect(loads(plan(both, before, [...sets(310, 5, 5, 5), ...sets(275, 8, 8, 8)]))).toEqual([
      320, 285,
    ])
  })

  it('a heavy single before the work is not the work of a lone lift', () => {
    const lone = routine('lone', item('o', 8, 8, 'linear', rule))
    const [planned] = plan(lone, sets(220, 8, 8, 8), [...sets(315, 1), ...sets(225, 8, 8)])
    expect(planned?.recommendation).toMatchObject({ load: lb(225), consecutiveMisses: 0 })
  })
})

describe('a lone lift that failed at its working load', () => {
  const rule = { afterMisses: 2, factor: 0.9 }
  const r = routine('lone', item('o', 8, 8, 'linear', rule))
  const twice = (logged: SetLog[]) =>
    planSession(r, lookup, [workout(0, 'lone', logged), workout(2, 'lone', logged)])[0]
      ?.recommendation

  it.each([
    ['ramp', [...sets(135, 8), ...sets(185, 8), ...sets(225, 5, 5, 5)]],
    ['backoff', [...sets(225, 5, 5, 5), ...sets(135, 12)]],
  ])('does not fall back to its %s sets', (_, logged) => {
    expect(twice(logged)).toMatchObject({ decision: 'deload', previousLoad: lb(225) })
  })
})

it('an as-many-as-possible set counts in a new routine too', () => {
  const grey: Routine['items'][number] = {
    ...item('g', 5, 5),
    progression: { kind: 'greyskull', step: lb(10), deload: null },
  }
  const old = workout(0, 'old', sets(300, 5, 5, 9))
  expect(loads(planSession(routine('new', grey), lookup, [old]))).toEqual([310])
})

describe('time off beside another change', () => {
  it('never lifts a deload that was due', () => {
    const r = routine('d', item('o', 5, 5, 'linear', { afterMisses: 2, factor: 0.8 }))
    const missed = [0, 2].map((day) => workout(day, 'd', sets(300, 4, 4, 4)))
    const after = (days: number) =>
      planSession(r, lookup, missed, undefined, on(2 + days))[0]?.recommendation.load
    expect(after(28)).toEqual(lb(240))
    expect(after(29)).toEqual(lb(240))
    expect(after(200)).toEqual(lb(180))
  })

  it('takes added weight off a bodyweight lift', () => {
    const r = routine('p', item('o', 5, 5))
    const pullUp: Exercise = { ...squat, loadKind: 'bodyweight', equipment: 'none' as never }
    const [planned] = planSession(
      r,
      () => pullUp,
      [workout(0, 'p', sets(10, 5, 5, 5))],
      undefined,
      on(200),
    )
    expect(planned?.recommendation.load).toEqual(lb(0))
  })
})
