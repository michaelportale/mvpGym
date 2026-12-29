import { describe, expect, it } from 'vitest'
import { nextTimeLines, nextTimeReason } from './next-time.ts'
import { completeSet, finishWorkout, type WriteOpts } from './session-model.ts'
import {
  at,
  BENCH,
  CURL,
  history,
  onDb,
  routine,
  type Session,
  SQUAT,
  setIds,
  start,
  view,
} from './train-fixtures.ts'

const double = { kind: 'double' as const, step: { value: 2.5, unit: 'kg' as const }, deload: null }
const opts = (s: Session, time: string): WriteOpts & { confirmed: boolean } => ({
  now: at(time),
  store: s.store,
  confirmed: true,
})

/** Bench and squat on double progression 5-8, curl on none; history at 100 kg. */
function trained() {
  const s = onDb()
  const { routineId, itemIds } = routine(s.engine, [
    { exerciseId: BENCH, reps: { min: 5, max: 8 }, progression: double },
    { exerciseId: SQUAT, reps: { min: 5, max: 8 }, progression: double },
    { exerciseId: CURL, reps: { min: 8, max: 12 } },
  ])
  history(s.engine, routineId, [
    { exerciseId: BENCH, kg: 100, reps: 7 },
    { exerciseId: BENCH, kg: 100, reps: 7 },
    { exerciseId: SQUAT, kg: 100, reps: 7 },
    { exerciseId: SQUAT, kg: 100, reps: 7 },
    { exerciseId: CURL, kg: 30, reps: 10 },
    { exerciseId: CURL, kg: 30, reps: 10 },
  ])
  const workoutId = start(s.engine, routineId)
  return { ...s, routineId, itemIds, workoutId }
}

describe('next-time suggestions (S10)', () => {
  it('finish lists one next-time line per progressing item', () => {
    const s = trained()
    const ids = setIds(s.engine, s.workoutId)
    const load = { value: 100, unit: 'kg' as const }
    // Bench: both sets at the top, final RIR 2 -> up one step. Squat: final RIR 1 -> up too, with a note.
    completeSet(s.engine, ids[0] as string, { load, reps: 8 }, opts(s, '18:35:00'))
    completeSet(s.engine, ids[1] as string, { load, reps: 8, rir: 2 }, opts(s, '18:40:00'))
    completeSet(s.engine, ids[2] as string, { load, reps: 8 }, opts(s, '18:45:00'))
    completeSet(s.engine, ids[3] as string, { load, reps: 8, rir: 1 }, opts(s, '18:50:00'))
    completeSet(s.engine, ids[4] as string, 'as_prescribed', opts(s, '18:55:00'))
    finishWorkout(s.engine, s.workoutId, opts(s, '19:00:00'))

    const lines = nextTimeLines(s.engine.view(), s.workoutId)
    expect(lines.map((line) => [line.exerciseId, line.load, line.reps, line.effort])).toEqual([
      [BENCH, { value: 102.5, unit: 'kg' }, 5, 'passed'],
      [SQUAT, { value: 102.5, unit: 'kg' }, 5, 'near_failure'],
    ])
    expect(lines[0]?.why).toBe('effort-gate')
    // Step 3d: each line says what its load is.
    expect(lines.map((line) => line.basis)).toEqual(['total', 'total'])
    expect(nextTimeReason(lines[1] as (typeof lines)[number])).toMatch(/close to failure/)
  })

  it('an item with nothing done in the session shows no line', () => {
    const s = trained()
    const ids = setIds(s.engine, s.workoutId)
    completeSet(s.engine, ids[0] as string, 'as_prescribed', opts(s, '18:35:00'))
    finishWorkout(s.engine, s.workoutId, opts(s, '19:00:00'))
    expect(nextTimeLines(s.engine.view(), s.workoutId).map((l) => l.exerciseId)).toEqual([BENCH])
  })

  it('the next session opens at the suggested load', () => {
    const s = trained()
    const ids = setIds(s.engine, s.workoutId)
    const load = { value: 100, unit: 'kg' as const }
    completeSet(s.engine, ids[0] as string, { load, reps: 8 }, opts(s, '18:35:00'))
    completeSet(s.engine, ids[1] as string, { load, reps: 8, rir: 3 }, opts(s, '18:40:00'))
    finishWorkout(s.engine, s.workoutId, opts(s, '19:00:00'))
    const [line] = nextTimeLines(s.engine.view(), s.workoutId)
    const next = start(s.engine, s.routineId, '2026-12-08T18:00:00.000+01:00')
    const bench = view(s.engine, next).groups[0]?.sets[0]
    expect(bench).toMatchObject({ load: line?.load, reps: line?.reps })
    expect(bench?.load).toEqual({ value: 102.5, unit: 'kg' })
  })

  it('the effort-unknown text never states a reps-in-reserve value', () => {
    const text = nextTimeReason({
      decision: 'increase_load',
      effort: 'unknown',
      reviewSuggested: false,
    })
    expect(text).toMatch(/Effort unknown/)
    expect(text).not.toMatch(/\d/)
    expect(text).not.toMatch(/no reps in reserve\b(?! were)/)
  })
})
