import { describe, expect, it } from 'vitest'
import { bestE1RM } from './e1rm.ts'
import type { Exercise } from './exercise.ts'
import { nextBurstReps, planDrops, splitTotalReps } from './intensifiers.ts'
import { recommendProgression } from './progression.ts'
import { exercisePRs } from './prs.ts'
import { restsAfterSet, startRest } from './rest-timer.ts'
import type { RoutineItem } from './routine.ts'
import { sessionVolumeKg } from './volume.ts'
import type { Load, SetKind, SetLog, Workout } from './workout.ts'

const kg = (value: number): Load => ({ value, unit: 'kg' })
const lb = (value: number): Load => ({ value, unit: 'lb' })

const curl: Exercise = {
  id: 'curl',
  name: 'Curl',
  equipment: 'dumbbell',
  primary: ['biceps'],
  secondary: [],
  mechanic: 'isolation',
  loadKind: 'external',
  perSide: false,
  instructions: [],
  images: [],
  source: 'custom',
}
const item: RoutineItem = {
  id: 'ri',
  exerciseId: 'curl',
  targetSets: 1,
  reps: { min: 8, max: 8 },
  targetRir: null,
  restSeconds: null,
  progression: { kind: 'linear', step: kg(2.5), deload: null },
  note: null,
}
const row = (
  id: string,
  kind: SetKind,
  load: Load,
  reps: number,
  parentId: string | null = null,
): SetLog => ({
  id,
  exerciseId: 'curl',
  kind,
  load,
  reps,
  rir: null,
  completedAt: '2026-12-01T10:10:00Z',
  parentId,
})
const workout = (sets: SetLog[]): Workout => ({
  id: 'w1',
  routineId: null,
  startedAt: '2026-12-01T10:00:00Z',
  endedAt: '2026-12-01T11:00:00Z',
  name: null,
  note: null,
  sets,
})

describe('drop-sets', () => {
  it('planned drops are percent lighter each, rounded down to the step', () => {
    const drops = planDrops(
      { load: kg(100), reps: 8 },
      { kind: 'drop', count: 4, percent: 20 },
      kg(2.5),
    )
    expect(drops).toEqual([
      { load: kg(80), reps: 8 },
      { load: kg(62.5), reps: 8 },
      { load: kg(50), reps: 8 },
      { load: kg(40), reps: 8 },
    ])
    expect(
      planDrops({ load: kg(20), reps: 10 }, { kind: 'drop', count: 2, percent: 25 }, lb(5)),
    ).toEqual([
      { load: lb(30), reps: 10 },
      { load: lb(20), reps: 10 },
    ])
    expect(
      planDrops({ load: null, reps: null }, { kind: 'drop', count: 1, percent: 20 }, kg(2.5)),
    ).toEqual([{ load: null, reps: null }])
  })

  it('drops add to volume but never to PRs, e1RM or progression', () => {
    const plain = workout([row('m', 'working', kg(20), 8)])
    const dropped = workout([
      row('m', 'working', kg(20), 8),
      row('d1', 'drop', kg(16), 30, 'm'),
      row('d2', 'drop', kg(30), 8, 'm'),
    ])
    expect(sessionVolumeKg(dropped, () => curl)).toBe(160 + 480 + 240)
    expect(exercisePRs([dropped], curl)).toEqual(exercisePRs([plain], curl))
    expect(bestE1RM(dropped.sets, curl)).toEqual(bestE1RM(plain.sets, curl))
    expect(recommendProgression(item, curl, [dropped])).toEqual(
      recommendProgression(item, curl, [plain]),
    )
  })
})

describe('rest-pause', () => {
  it('the split falls, roughly halves and sums to the total', () => {
    expect(splitTotalReps(12)).toEqual([6, 3, 2, 1])
    for (let total = 1; total <= 100; total++) {
      const split = splitTotalReps(total)
      expect(split.reduce((sum, reps) => sum + reps, 0)).toBe(total)
      split.forEach((reps, i) => {
        expect(reps).toBeGreaterThanOrEqual(1)
        if (i > 0) expect(reps).toBeLessThanOrEqual(split[i - 1] ?? 0)
      })
    }
    expect(() => splitTotalReps(0)).toThrow(RangeError)
    expect(() => splitTotalReps(2.5)).toThrow(RangeError)
  })

  it('the next burst is half the previous, at least 1', () => {
    expect([6, 5, 3, 2, 1].map(nextBurstReps)).toEqual([3, 2, 1, 1, 1])
  })

  it('bursts count toward volume only', () => {
    const plain = workout([row('a', 'working', kg(20), 6)])
    const bursts = workout([
      row('a', 'working', kg(20), 6),
      row('b1', 'burst', kg(20), 3, 'a'),
      row('b2', 'burst', kg(40), 2, 'a'),
    ])
    expect(sessionVolumeKg(bursts, () => curl)).toBe(120 + 60 + 80)
    expect(exercisePRs([bursts], curl)).toEqual(exercisePRs([plain], curl))
    expect(bestE1RM(bursts.sets, curl)).toEqual(bestE1RM(plain.sets, curl))
    expect(recommendProgression(item, curl, [bursts])).toEqual(
      recommendProgression(item, curl, [plain]),
    )
  })

  it('rest-pause starts no countdown between bursts', () => {
    const undone = (set: SetLog): SetLog => ({ ...set, completedAt: null })
    const sets = [
      row('a', 'working', kg(20), 6),
      undone(row('b1', 'burst', kg(20), 3, 'a')),
      undone(row('b2', 'burst', kg(20), 2, 'a')),
    ]
    expect(restsAfterSet(sets, 'a')).toBe(false)
    expect(restsAfterSet(sets, 'b1')).toBe(false)
    const burst = { id: 'b1', kind: 'burst' }
    expect(startRest({ workoutId: 'w1', set: burst, restSeconds: 15, nowMs: 0 })).toBeNull()
  })

  it('the drop or burst that closes the round starts the rest before the next exercise', () => {
    const sets = [
      row('a', 'working', kg(20), 6),
      row('b1', 'burst', kg(20), 3, 'a'),
      { ...row('b2', 'burst', kg(20), 2, 'a'), completedAt: null },
    ]
    expect(restsAfterSet(sets, 'b2')).toBe(true)
    const closing = { id: 'b2', kind: 'burst' }
    expect(
      startRest({ workoutId: 'w1', set: closing, restSeconds: 90, nowMs: 0, closesRound: true }),
    ).toMatchObject({ setId: 'b2', deadlineMs: 90_000 })
    const warmup = { id: 'w', kind: 'warmup' }
    expect(
      startRest({ workoutId: 'w1', set: warmup, restSeconds: 90, nowMs: 0, closesRound: true }),
    ).toBeNull()
  })
})
