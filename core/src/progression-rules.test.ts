import { describe, expect, it } from 'vitest'
import type { Exercise } from './exercise.ts'
import { recommendProgression } from './progression.ts'
import type { RoutineItem } from './routine.ts'
import type { Load, Workout } from './workout.ts'

const mkExercise = (id: string, loadKind: Exercise['loadKind'] = 'external'): Exercise => ({
  id,
  name: id,
  equipment: 'barbell',
  primary: ['quads'],
  secondary: [],
  mechanic: 'compound',
  loadKind,
  perSide: false,
  instructions: [],
  images: [],
  source: 'custom',
})
const squat = mkExercise('squat')
const assistedDip = mkExercise('assisted-dip', 'assisted')
const kg = (value: number): Load => ({ value, unit: 'kg' })
const lb = (value: number): Load => ({ value, unit: 'lb' })

const baseItem = (over: Partial<RoutineItem> = {}): RoutineItem => ({
  id: 'ri',
  exerciseId: 'squat',
  targetSets: 3,
  reps: { min: 5, max: 5 },
  targetRir: null,
  restSeconds: null,
  progression: { kind: 'linear', step: kg(2.5), deload: null },
  note: null,
  ...over,
})

let day = 0
const sess = (reps: number[], load: Load | null = kg(100), exerciseId = 'squat'): Workout => {
  day++
  const at = new Date(Date.UTC(2026, 0, day, 10)).toISOString()
  return {
    id: `w${day}`,
    routineId: 'r1',
    startedAt: at,
    endedAt: at,
    name: null,
    note: null,
    sets: reps.map((r, i) => ({
      id: `w${day}-${i}`,
      exerciseId,
      kind: 'working',
      load,
      reps: r,
      rir: null,
      completedAt: at,
    })),
  }
}

describe('triple progression', () => {
  const tripleItem = (over: Partial<RoutineItem> = {}, maxSets: number | null = 5): RoutineItem =>
    baseItem({
      reps: { min: 8, max: 10 },
      progression: { kind: 'triple', step: kg(2.5), deload: null, maxSets },
      ...over,
    })
  const plan = (item: RoutineItem, history: Workout[], exercise = squat) =>
    recommendProgression(item, exercise, history)

  it('triple opens at base sets and reps.min', () => {
    expect(plan(tripleItem(), [])).toMatchObject({
      decision: 'no_history',
      load: null,
      targetSets: 3,
      setReps: [8, 8, 8],
      cycle: { sets: 3 },
    })
  })

  it('triple climbs all base sets together one rep per good session', () => {
    const s1 = sess([8, 8, 8])
    expect(plan(tripleItem(), [s1])).toMatchObject({
      decision: 'increase_reps',
      load: kg(100),
      setReps: [9, 9, 9],
      cycle: { sets: 3 },
    })
    expect(plan(tripleItem(), [s1, sess([9, 9, 9])]).setReps).toEqual([10, 10, 10])
  })

  it('triple adds one set at reps.min once every set reaches reps.max', () => {
    const history = [sess([8, 8, 8]), sess([9, 9, 9]), sess([10, 10, 10])]
    expect(plan(tripleItem(), history)).toMatchObject({
      decision: 'increase_reps',
      load: kg(100),
      targetSets: 4,
      setReps: [10, 10, 10, 8],
      cycle: { sets: 4 },
    })
  })

  it('triple counts extra reps on a set already at the top toward the next set', () => {
    const s1 = sess([8, 8, 8])
    const s2 = sess([10, 10, 10])
    expect(plan(tripleItem(), [s1, s2]).setReps).toEqual([10, 10, 10, 8])
    expect(plan(tripleItem(), [s1, s2, sess([10, 10, 10, 10])]).setReps).toEqual([
      10, 10, 10, 10, 8,
    ])
  })

  it('triple raises load and restarts at base sets after the ceiling is full', () => {
    const history = [
      sess([8, 8, 8]),
      sess([10, 10, 10]),
      sess([10, 10, 10, 10]),
      sess([10, 10, 10, 10, 10]),
    ]
    expect(plan(tripleItem(), history)).toMatchObject({
      decision: 'increase_load',
      load: kg(102.5),
      previousLoad: kg(100),
      targetSets: 3,
      setReps: [8, 8, 8],
      cycle: { sets: 3 },
    })
    history.push(sess([8, 8, 8], kg(102.5)))
    expect(plan(tripleItem(), history)).toMatchObject({ load: kg(102.5), setReps: [9, 9, 9] })
  })

  it('triple holds without counting a miss when the added set was left out', () => {
    const history = [sess([8, 8, 8]), sess([10, 10, 10]), sess([10, 10, 10])]
    expect(plan(tripleItem(), history)).toMatchObject({
      decision: 'hold',
      load: kg(100),
      setReps: [10, 10, 10, 8],
      consecutiveMisses: 0,
    })
  })

  it('triple holds sets and aims after a miss without removing the added set', () => {
    const history = [sess([8, 8, 8]), sess([10, 10, 10])]
    for (const missed of [
      [10, 10, 10, 7],
      [10, 10, 9, 8],
    ]) {
      expect(plan(tripleItem(), [...history, sess(missed)])).toMatchObject({
        decision: 'hold',
        load: kg(100),
        targetSets: 4,
        setReps: [10, 10, 10, 8],
        consecutiveMisses: 1,
      })
    }
  })

  it('triple more reps on the moving set is progress not a stall', () => {
    const start = [sess([8, 8, 8]), sess([10, 10, 10])]
    const history = [...start, sess([10, 10, 9, 8]), sess([10, 10, 9, 9]), sess([10, 10, 9, 9])]
    expect(plan(tripleItem(), history)).toMatchObject({
      decision: 'hold',
      setReps: [10, 10, 10, 8],
      consecutiveMisses: 1,
    })
  })

  it('triple deloads after three stalls and restarts the cycle', () => {
    const history = [sess([8, 8, 8]), sess([9, 9, 8]), sess([9, 9, 8]), sess([9, 9, 8])]
    expect(plan(tripleItem(), history.slice(0, 3))).toMatchObject({
      decision: 'hold',
      setReps: [9, 9, 9],
      consecutiveMisses: 2,
    })
    expect(plan(tripleItem(), history)).toMatchObject({
      decision: 'deload',
      load: kg(90),
      previousLoad: kg(100),
      setReps: [8, 8, 8],
      cycle: { sets: 3 },
    })
    const ownFactor = tripleItem({
      progression: {
        kind: 'triple',
        step: kg(2.5),
        deload: { afterMisses: 3, factor: 0.8 },
        maxSets: 5,
      },
    })
    expect(plan(ownFactor, history).load).toEqual(kg(80))
    expect(plan(tripleItem(), [...history, sess([8, 8, 8], kg(90))])).toMatchObject({
      load: kg(90),
      setReps: [9, 9, 9],
      consecutiveMisses: 0,
    })
  })

  it('triple without a ceiling behaves like double with per-set aims', () => {
    const item = tripleItem({}, null)
    const s1 = sess([8, 8, 8])
    expect(plan(item, [s1])).toMatchObject({ decision: 'increase_reps', setReps: [9, 9, 9] })
    expect(plan(item, [s1, sess([10, 10, 10])])).toMatchObject({
      decision: 'increase_load',
      load: kg(102.5),
      targetSets: 3,
      setReps: [8, 8, 8],
      cycle: { sets: 3 },
    })
  })

  it('triple on an assisted exercise lowers assistance as its raise', () => {
    const item = tripleItem({
      exerciseId: 'assisted-dip',
      progression: { kind: 'triple', step: lb(5), deload: null, maxSets: null },
    })
    const history = [
      sess([8, 8, 8], lb(20), 'assisted-dip'),
      sess([10, 10, 10], lb(20), 'assisted-dip'),
    ]
    expect(plan(item, history, assistedDip)).toMatchObject({
      decision: 'increase_load',
      load: lb(15),
      setReps: [8, 8, 8],
    })
  })

  it('triple edit of the item restarts the cycle', () => {
    const history = [sess([8, 8, 8]), sess([9, 9, 9])]
    expect(plan(tripleItem(), history).setReps).toEqual([10, 10, 10])
    expect(plan(tripleItem({ targetSets: 4 }, 6), history)).toMatchObject({
      load: kg(100),
      targetSets: 4,
      setReps: [8, 8, 8, 8],
      cycle: { sets: 4 },
    })
    const fourSets = [sess([8, 8, 8]), sess([10, 10, 10]), sess([10, 10, 10, 10])]
    expect(plan(tripleItem(), fourSets).setReps).toEqual([10, 10, 10, 10, 8])
    expect(plan(tripleItem({}, null), fourSets)).toMatchObject({
      load: kg(100),
      setReps: [8, 8, 8],
    })
  })
})

describe('greyskull progression', () => {
  const greyItem = (over: Partial<RoutineItem> = {}): RoutineItem =>
    baseItem({
      progression: { kind: 'greyskull', step: kg(2.5), deload: { afterMisses: 1, factor: 0.9 } },
      ...over,
    })
  const plan = (item: RoutineItem, history: Workout[]) => recommendProgression(item, squat, history)

  it('greyskull marks only the last set amrap', () => {
    expect(plan(greyItem(), [])).toMatchObject({ decision: 'no_history', setReps: [5, 5, null] })
    expect(plan(greyItem(), [sess([5, 5, 6])]).setReps).toEqual([5, 5, null])
  })

  it('greyskull adds one step when the amrap set reaches target', () => {
    for (const amrap of [5, 9]) {
      expect(plan(greyItem(), [sess([5, 5, amrap])])).toMatchObject({
        decision: 'increase_load',
        load: kg(102.5),
        targetReps: 5,
        setReps: [5, 5, null],
      })
    }
  })

  it('greyskull adds two steps when the amrap set doubles target', () => {
    expect(plan(greyItem(), [sess([5, 5, 10])])).toMatchObject({
      decision: 'increase_load',
      load: kg(105),
      previousLoad: kg(100),
    })
  })

  it('greyskull holds the load when the last set was never done', () => {
    expect(plan(greyItem(), [sess([5, 5], kg(102.5))])).toMatchObject({
      decision: 'hold',
      load: kg(102.5),
      setReps: [5, 5, null],
    })
  })

  it('greyskull resets ten percent on the first miss rounded to the step', () => {
    for (const missed of [
      [5, 5, 4],
      [5, 4, 8],
    ]) {
      expect(plan(greyItem(), [sess(missed, kg(102.5))])).toMatchObject({
        decision: 'deload',
        load: kg(92.5),
        previousLoad: kg(102.5),
        setReps: [5, 5, null],
      })
    }
  })

  it('greyskull keeps resetting from the reduced load', () => {
    const history = [sess([5, 5, 4]), sess([5, 5, 4], kg(90))]
    expect(plan(greyItem(), history)).toMatchObject({
      decision: 'deload',
      load: kg(80),
      previousLoad: kg(90),
    })
  })

  it('greyskull with deload off holds after a miss', () => {
    const item = greyItem({ progression: { kind: 'greyskull', step: kg(2.5), deload: null } })
    expect(plan(item, [sess([5, 5, 4])])).toMatchObject({ decision: 'hold', load: kg(100) })
  })
})

describe('flat rules', () => {
  it('linear and double recommendations are unchanged by the new rules', () => {
    const history = [sess([9, 9, 9])]
    const double = baseItem({
      reps: { min: 8, max: 12 },
      progression: { kind: 'double', step: kg(2.5), deload: null },
    })
    for (const item of [baseItem(), double, baseItem({ progression: { kind: 'none' } })]) {
      for (const h of [[], history]) {
        const rec = recommendProgression(item, squat, h)
        expect(rec.setReps).toEqual(Array(rec.targetSets).fill(rec.targetReps))
        expect(rec.cycle).toBeUndefined()
      }
    }
    expect(recommendProgression(double, squat, history)).toEqual({
      decision: 'increase_reps',
      load: kg(100),
      targetReps: 10,
      targetSets: 3,
      setReps: [10, 10, 10],
      consecutiveMisses: 0,
      previousLoad: kg(100),
    })
  })
})

describe('per-side pairs in triple and greyskull', () => {
  /** One session of per-side pairs: the right row's parentId is its left row's id. */
  const pairs = (left: number[], right: number[], load: Load = kg(20)): Workout => {
    const w = sess([], load)
    w.sets = left.flatMap((l, i) => {
      const base = { exerciseId: 'squat', kind: 'working' as const, load, rir: null }
      const at = w.endedAt as string
      return [
        { ...base, id: `${w.id}-${i}L`, reps: l, completedAt: at, side: 'left' as const },
        {
          ...base,
          id: `${w.id}-${i}R`,
          reps: right[i] ?? 0,
          completedAt: at,
          side: 'right' as const,
          parentId: `${w.id}-${i}L`,
        },
      ]
    })
    return w
  }
  const perSide = { ...squat, perSide: true }

  it('triple reads each pair as one set and progresses', () => {
    const item = baseItem({
      reps: { min: 8, max: 10 },
      progression: { kind: 'triple', step: kg(2.5), deload: null, maxSets: 5 },
    })
    const rec = recommendProgression(item, perSide, [pairs([8, 8, 8], [8, 8, 8])])
    expect(rec).toMatchObject({ decision: 'increase_reps', setReps: [9, 9, 9] })
  })

  it('greyskull counts a pair by its weaker side', () => {
    const item = baseItem({
      progression: { kind: 'greyskull', step: kg(2.5), deload: { afterMisses: 1, factor: 0.9 } },
    })
    const rec = recommendProgression(item, perSide, [pairs([5, 5, 5], [2, 2, 2])])
    expect(rec.decision).not.toBe('increase_load')
  })
})
