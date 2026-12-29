import { describe, expect, it } from 'vitest'
import { timeOffNote } from './session-model.ts'
import { BENCH, history, onDb, routine, SQUAT, start, view } from './train-fixtures.ts'

const progression = {
  kind: 'linear' as const,
  step: { value: 2.5, unit: 'kg' as const },
  deload: null,
}

/** One lift last done on `day` in a routine, then that routine started on 5 December. */
function back(day: string) {
  const s = onDb()
  const { routineId } = routine(s.engine, [{ exerciseId: BENCH, progression }])
  const done = { exerciseId: BENCH, kg: 100, reps: 5 }
  history(s.engine, routineId, [done, done], day)
  const workoutId = start(s.engine, routineId)
  const load = view(s.engine, workoutId).groups[0]?.sets[0]?.load
  return { load, note: timeOffNote(s.engine.view(), workoutId, BENCH), s, workoutId }
}

describe('coming back after time off', () => {
  it.each([
    ['2026-11-28', 102.5, null],
    ['2026-11-15', 100, '2 weeks off: the load stays where it was.'],
    ['2026-11-01', 90, '4 weeks off: the load starts lighter.'],
  ])('last trained %s opens at %d kg and says why', (day, kg, note) => {
    const session = back(day)
    expect(session.load).toEqual({ value: kg, unit: 'kg' })
    expect(session.note).toBe(note)
  })

  it('after more than a year the load is left open', () => {
    const session = back('2025-11-01')
    expect(session.load ?? null).toBeNull()
    expect(session.note).toBe('57 weeks off: pick a light load to start again.')
  })

  it('says nothing about an exercise the routine does not have', () => {
    const { s, workoutId } = back('2026-11-01')
    expect(timeOffNote(s.engine.view(), workoutId, SQUAT)).toBeNull()
  })
})
