import { describe, expect, it } from 'vitest'
import type { Exercise } from './exercise.ts'
import { recommendProgression } from './progression.ts'
import type { RoutineItem } from './routine.ts'
import type { Load, SetLog, Workout } from './workout.ts'

const mkExercise = (id: string, loadKind: Exercise['loadKind'] = 'external'): Exercise => ({
  id,
  name: id,
  equipment: loadKind === 'bodyweight' ? 'bodyweight' : 'barbell',
  primary: ['quads'],
  secondary: [],
  mechanic: 'compound',
  loadKind,
  perSide: false,
  instructions: [],
  images: [],
  source: 'custom',
})

const squat = mkExercise('squat', 'external')
const pullup = mkExercise('pullup', 'bodyweight')
const assistedDip = mkExercise('assisted-dip', 'assisted')

const mkSet = (
  id: string,
  exerciseId: string,
  load: Load | null,
  reps: number | null,
  over: Partial<SetLog> = {},
): SetLog => ({
  id,
  exerciseId,
  kind: 'working',
  load,
  reps,
  rir: null,
  completedAt: '2026-11-17T10:15:00Z',
  ...over,
})

const mkWorkout = (
  id: string,
  startedAt: string,
  sets: SetLog[],
  endedAt: string | null = startedAt,
): Workout => ({
  id,
  routineId: 'r1',
  startedAt,
  endedAt,
  name: null,
  note: null,
  sets,
})

const kg = (value: number): Load => ({ value, unit: 'kg' })
const lb = (value: number): Load => ({ value, unit: 'lb' })

const linearItem = (over: Partial<RoutineItem> = {}): RoutineItem => ({
  id: 'ri-squat',
  exerciseId: 'squat',
  targetSets: 3,
  reps: { min: 5, max: 5 },
  targetRir: null,
  restSeconds: 180,
  progression: {
    kind: 'linear',
    step: kg(2.5),
    deload: { afterMisses: 3, factor: 0.9 },
  },
  note: null,
  ...over,
})

const doubleItem = (over: Partial<RoutineItem> = {}): RoutineItem => ({
  id: 'ri-bench',
  exerciseId: 'squat',
  targetSets: 3,
  reps: { min: 8, max: 12 },
  targetRir: 2,
  restSeconds: 120,
  progression: {
    kind: 'double',
    step: kg(2.5),
    deload: { afterMisses: 3, factor: 0.9 },
  },
  note: null,
  ...over,
})

describe('recommendProgression', () => {
  it('returns no_history when there are no finished matching sessions', () => {
    const inProgress = mkWorkout(
      'w1',
      '2026-11-17T10:00:00Z',
      [mkSet('s1', 'squat', kg(100), 5)],
      null,
    )
    const warmupOnly = mkWorkout('w2', '2026-11-18T10:00:00Z', [
      mkSet('s2', 'squat', kg(60), 5, { kind: 'warmup' }),
    ])
    expect(recommendProgression(linearItem(), squat, [inProgress, warmupOnly])).toEqual({
      decision: 'no_history',
      load: null,
      targetReps: 5,
      targetSets: 3,
      setReps: Array(3).fill(5),
      consecutiveMisses: 0,
      previousLoad: null,
    })
  })

  it('rejects mismatched exercise and invalid routine items', () => {
    expect(() => recommendProgression(linearItem(), pullup, [])).toThrow(RangeError)
    expect(() => recommendProgression(linearItem({ targetSets: 0 }), squat, [])).toThrow(RangeError)
  })

  it('holds last load when progression kind is none', () => {
    const w = mkWorkout('w1', '2026-11-17T10:00:00Z', [
      mkSet('s1', 'squat', kg(100), 5),
      mkSet('s2', 'squat', kg(100), 5),
      mkSet('s3', 'squat', kg(100), 5),
    ])
    expect(recommendProgression(linearItem({ progression: { kind: 'none' } }), squat, [w])).toEqual(
      {
        decision: 'hold',
        load: kg(100),
        targetReps: 5,
        targetSets: 3,
        setReps: Array(3).fill(5),
        consecutiveMisses: 0,
        previousLoad: kg(100),
      },
    )
  })

  describe('linear progression', () => {
    it('adds step once all target sets hit target reps', () => {
      const w = mkWorkout('w1', '2026-11-17T10:00:00Z', [
        mkSet('s1', 'squat', kg(100), 5),
        mkSet('s2', 'squat', kg(100), 5),
        mkSet('s3', 'squat', kg(100), 5),
      ])
      expect(recommendProgression(linearItem(), squat, [w])).toEqual({
        decision: 'increase_load',
        load: kg(102.5),
        targetReps: 5,
        targetSets: 3,
        setReps: Array(3).fill(5),
        consecutiveMisses: 0,
        previousLoad: kg(100),
      })
    })

    it('sorts workouts chronologically regardless of input order', () => {
      const older = mkWorkout('w1', '2026-11-10T10:00:00Z', [
        mkSet('s1', 'squat', kg(100), 5),
        mkSet('s2', 'squat', kg(100), 5),
        mkSet('s3', 'squat', kg(100), 5),
      ])
      const newer = mkWorkout('w2', '2026-11-17T10:00:00Z', [
        mkSet('s4', 'squat', kg(102.5), 5),
        mkSet('s5', 'squat', kg(102.5), 5),
        mkSet('s6', 'squat', kg(102.5), 4),
      ])
      expect(recommendProgression(linearItem(), squat, [newer, older])).toMatchObject({
        decision: 'hold',
        load: kg(102.5),
        consecutiveMisses: 1,
      })
    })

    it('does not falsely pass when a backoff set drops the load', () => {
      const w = mkWorkout('w1', '2026-11-17T10:00:00Z', [
        mkSet('s1', 'squat', kg(100), 5),
        mkSet('s2', 'squat', kg(100), 5),
        mkSet('s3', 'squat', kg(90), 5),
      ])
      expect(recommendProgression(linearItem(), squat, [w])).toMatchObject({
        decision: 'hold',
        load: kg(100),
        consecutiveMisses: 1,
      })
    })

    it('ignores unmarked lighter warmups and bonus burnout sets', () => {
      const w = mkWorkout('w1', '2026-11-17T10:00:00Z', [
        mkSet('s0', 'squat', kg(60), 5),
        mkSet('s1', 'squat', kg(100), 5),
        mkSet('s2', 'squat', kg(100), 5),
        mkSet('s3', 'squat', kg(100), 5),
        mkSet('s4', 'squat', kg(100), 3),
      ])
      expect(recommendProgression(linearItem(), squat, [w])).toMatchObject({
        decision: 'increase_load',
        load: kg(102.5),
      })
    })

    it('deloads after consecutive misses at the same load and resets streak after deloading', () => {
      const miss100 = (id: string, date: string) =>
        mkWorkout(id, date, [
          mkSet(`${id}-1`, 'squat', kg(100), 5),
          mkSet(`${id}-2`, 'squat', kg(100), 5),
          mkSet(`${id}-3`, 'squat', kg(100), 4),
        ])
      const s1 = miss100('w1', '2026-11-10T10:00:00Z')
      const s2 = miss100('w2', '2026-11-12T10:00:00Z')
      const s3 = miss100('w3', '2026-11-14T10:00:00Z')

      expect(recommendProgression(linearItem(), squat, [s1, s2])).toMatchObject({
        decision: 'hold',
        load: kg(100),
        consecutiveMisses: 2,
      })

      expect(recommendProgression(linearItem(), squat, [s1, s2, s3])).toEqual({
        decision: 'deload',
        load: kg(90),
        targetReps: 5,
        targetSets: 3,
        setReps: Array(3).fill(5),
        consecutiveMisses: 3,
        previousLoad: kg(100),
      })

      // Missing once at the newly deloaded weight does not double-deload immediately.
      const s4 = mkWorkout('w4', '2026-11-16T10:00:00Z', [
        mkSet('w4-1', 'squat', kg(90), 5),
        mkSet('w4-2', 'squat', kg(90), 5),
        mkSet('w4-3', 'squat', kg(90), 4),
      ])
      expect(recommendProgression(linearItem(), squat, [s1, s2, s3, s4])).toMatchObject({
        decision: 'hold',
        load: kg(90),
        consecutiveMisses: 1,
      })
    })

    it('guarantees deload drops by at least one step when percentage rounds back to current load', () => {
      const item = linearItem({
        progression: { kind: 'linear', step: kg(2.5), deload: { afterMisses: 1, factor: 0.9 } },
      })
      const w = mkWorkout('w1', '2026-11-17T10:00:00Z', [
        mkSet('s1', 'squat', kg(5), 4),
        mkSet('s2', 'squat', kg(5), 4),
        mkSet('s3', 'squat', kg(5), 4),
      ])
      expect(recommendProgression(item, squat, [w])).toMatchObject({
        decision: 'deload',
        load: kg(2.5),
      })
    })

    it('converts across kg and lb into the step unit', () => {
      const item = linearItem({
        progression: { kind: 'linear', step: lb(5), deload: null },
      })
      const w = mkWorkout('w1', '2026-11-17T10:00:00Z', [
        mkSet('s1', 'squat', kg(100), 5),
        mkSet('s2', 'squat', kg(100), 5),
        mkSet('s3', 'squat', kg(100), 5),
      ])
      // 100 kg ~= 220.46 lb, +5 lb = 225.46 lb -> rounded to 225 lb
      expect(recommendProgression(item, squat, [w])).toMatchObject({
        decision: 'increase_load',
        load: lb(225),
        previousLoad: kg(100),
      })
    })
  })

  describe('double progression', () => {
    it('advances reps from the weakest top working set until reps.max, then bumps load and resets reps', () => {
      const s1 = mkWorkout('w1', '2026-11-10T10:00:00Z', [
        mkSet('s1', 'squat', kg(80), 8),
        mkSet('s2', 'squat', kg(80), 8),
        mkSet('s3', 'squat', kg(80), 8),
      ])
      expect(recommendProgression(doubleItem(), squat, [s1])).toEqual({
        decision: 'increase_reps',
        load: kg(80),
        targetReps: 9,
        targetSets: 3,
        setReps: Array(3).fill(9),
        consecutiveMisses: 0,
        previousLoad: kg(80),
      })

      const s2 = mkWorkout('w2', '2026-11-12T10:00:00Z', [
        mkSet('s4', 'squat', kg(80), 12),
        mkSet('s5', 'squat', kg(80), 11),
        mkSet('s6', 'squat', kg(80), 10),
      ])
      expect(recommendProgression(doubleItem(), squat, [s1, s2])).toEqual({
        decision: 'increase_reps',
        load: kg(80),
        targetReps: 11,
        targetSets: 3,
        setReps: Array(3).fill(11),
        consecutiveMisses: 0,
        previousLoad: kg(80),
      })

      const s3 = mkWorkout('w3', '2026-11-14T10:00:00Z', [
        mkSet('s7', 'squat', kg(80), 12),
        mkSet('s8', 'squat', kg(80), 12),
        mkSet('s9', 'squat', kg(80), 12),
      ])
      expect(recommendProgression(doubleItem(), squat, [s1, s2, s3])).toEqual({
        decision: 'increase_load',
        load: kg(82.5),
        targetReps: 8,
        targetSets: 3,
        setReps: Array(3).fill(8),
        consecutiveMisses: 0,
        previousLoad: kg(80),
      })
    })

    it('holds on miss below reps.min and deloads after configured misses', () => {
      const miss = (id: string, date: string) =>
        mkWorkout(id, date, [
          mkSet(`${id}-1`, 'squat', kg(80), 8),
          mkSet(`${id}-2`, 'squat', kg(80), 8),
          mkSet(`${id}-3`, 'squat', kg(80), 6),
        ])
      const item = doubleItem({
        progression: { kind: 'double', step: kg(2.5), deload: { afterMisses: 2, factor: 0.9 } },
      })
      const w1 = miss('w1', '2026-11-10T10:00:00Z')
      const w2 = miss('w2', '2026-11-12T10:00:00Z')
      expect(recommendProgression(item, squat, [w1])).toMatchObject({
        decision: 'hold',
        load: kg(80),
        targetReps: 8,
        consecutiveMisses: 1,
      })
      expect(recommendProgression(item, squat, [w1, w2])).toMatchObject({
        decision: 'deload',
        load: kg(70), // 90% is 72: rounded down
        targetReps: 8,
        consecutiveMisses: 2,
      })
    })
  })

  describe('bodyweight and assisted exercises', () => {
    it('tracks reps for unweighted bodyweight exercises and holds at reps.max', () => {
      const item = doubleItem({ exerciseId: 'pullup' })
      const w1 = mkWorkout('w1', '2026-11-10T10:00:00Z', [
        mkSet('s1', 'pullup', null, 10),
        mkSet('s2', 'pullup', null, 9),
        mkSet('s3', 'pullup', null, 8),
      ])
      expect(recommendProgression(item, pullup, [w1])).toEqual({
        decision: 'increase_reps',
        load: null,
        targetReps: 9,
        targetSets: 3,
        setReps: Array(3).fill(9),
        consecutiveMisses: 0,
        previousLoad: null,
      })

      const w2 = mkWorkout('w2', '2026-11-12T10:00:00Z', [
        mkSet('s4', 'pullup', null, 12),
        mkSet('s5', 'pullup', null, 12),
        mkSet('s6', 'pullup', null, 12),
      ])
      expect(recommendProgression(item, pullup, [w1, w2])).toEqual({
        decision: 'hold',
        load: null,
        targetReps: 12,
        targetSets: 3,
        setReps: Array(3).fill(12),
        consecutiveMisses: 0,
        previousLoad: null,
      })
    })

    it('reduces assistance on pass and increases assistance on deload for assisted exercises', () => {
      const item = linearItem({
        exerciseId: 'assisted-dip',
        reps: { min: 8, max: 8 },
        progression: { kind: 'linear', step: lb(5), deload: { afterMisses: 2, factor: 0.9 } },
      })

      // Hardest working load is the lowest assistance (20 lb, not 30 lb warmup)
      const pass = mkWorkout('w1', '2026-11-10T10:00:00Z', [
        mkSet('s0', 'assisted-dip', lb(30), 8),
        mkSet('s1', 'assisted-dip', lb(20), 8),
        mkSet('s2', 'assisted-dip', lb(20), 8),
        mkSet('s3', 'assisted-dip', lb(20), 8),
      ])
      expect(recommendProgression(item, assistedDip, [pass])).toEqual({
        decision: 'increase_load',
        load: lb(15),
        targetReps: 8,
        targetSets: 3,
        setReps: Array(3).fill(8),
        consecutiveMisses: 0,
        previousLoad: lb(20),
      })

      const miss1 = mkWorkout('w2', '2026-11-12T10:00:00Z', [
        mkSet('s4', 'assisted-dip', lb(15), 8),
        mkSet('s5', 'assisted-dip', lb(15), 7),
        mkSet('s6', 'assisted-dip', lb(15), 6),
      ])
      const miss2 = mkWorkout('w3', '2026-11-14T10:00:00Z', [
        mkSet('s7', 'assisted-dip', lb(15), 8),
        mkSet('s8', 'assisted-dip', lb(15), 7),
        mkSet('s9', 'assisted-dip', lb(15), 6),
      ])
      expect(recommendProgression(item, assistedDip, [pass, miss1, miss2])).toMatchObject({
        decision: 'deload',
        load: lb(20),
        consecutiveMisses: 2,
      })

      // At 0 assistance, passing holds at 0 rather than going negative
      const zero = mkWorkout('w4', '2026-11-16T10:00:00Z', [
        mkSet('s10', 'assisted-dip', lb(0), 8),
        mkSet('s11', 'assisted-dip', lb(0), 8),
        mkSet('s12', 'assisted-dip', lb(0), 8),
      ])
      expect(recommendProgression(item, assistedDip, [zero])).toMatchObject({
        decision: 'hold',
        load: lb(0),
      })
    })
  })
})
