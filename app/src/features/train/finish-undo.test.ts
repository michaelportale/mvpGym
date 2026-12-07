import { describe, expect, it } from 'vitest'
import {
  activeWorkoutId,
  completeSet,
  deleteSet,
  discardWorkout,
  editSet,
  finishWorkout,
  keepDraft,
  reopenWorkout,
  startEmpty,
  startFromRoutine,
} from './session-model.ts'
import { at, BENCH, history, newId, onDb, routine, SQUAT, view } from './train-fixtures.ts'

const opts = (s: ReturnType<typeof onDb>, time = '18:40:00') => ({ now: at(time), store: s.store })

/** Squat 2 sets, Squat 2 sets (adjacent items), Bench 2 sets; the first squat set done. */
function session() {
  const s = onDb()
  const { routineId } = routine(s.engine, [
    { exerciseId: SQUAT, sets: 2 },
    { exerciseId: SQUAT, sets: 2 },
    { exerciseId: BENCH, sets: 2 },
  ])
  history(s.engine, routineId, [
    { exerciseId: SQUAT, kg: 100, reps: 5 },
    { exerciseId: BENCH, kg: 60, reps: 5 },
  ])
  const workoutId = startFromRoutine(s.engine, routineId, {
    now: () => at('18:30:00'),
    newId,
    store: s.store,
  })
  const ids = view(s.engine, workoutId, s.store).groups.flatMap((g) => g.sets.map((x) => x.id))
  completeSet(s.engine, ids[0] as string, 'as_prescribed', { ...opts(s), confirmed: false })
  return { ...s, workoutId, ids }
}

const shape = (s: ReturnType<typeof session>) =>
  view(s.engine, s.workoutId, s.store).groups.map((g) => [
    g.exerciseId,
    g.sets.map((x) => (x.done ? 'done' : 'open')),
  ])

describe('undo finish (reopen)', () => {
  it('reopens the workout with the deleted sets back, in place, as one write', () => {
    const s = session()
    const before = shape(s)
    const finished = finishWorkout(s.engine, s.workoutId, opts(s, '19:00:00'))
    if (finished.status !== 'finished') throw new Error(finished.status)
    expect(finished.deleted).toBe(5)
    expect(activeWorkoutId(s.engine.view())).toBeNull()
    const pending = s.engine.pending().length
    let notified = 0
    const tx = s.engine.transaction.bind(s.engine)
    s.engine.transaction = (fn) => {
      notified += 1
      return tx(fn)
    }
    expect(reopenWorkout(s.engine, finished.undo, { newId }, opts(s, '19:00:05'))).toEqual({
      status: 'reopened',
    })
    expect(notified).toBe(1)
    expect(s.engine.pending().length).toBeGreaterThan(pending)
    expect(activeWorkoutId(s.engine.view())).toBe(s.workoutId)
    expect(s.engine.view().read('workouts', s.workoutId)?.endedAt).toBeNull()
    // The same blocks as before the finish: two squat items stay apart, nothing done is lost.
    expect(shape(s)).toEqual(before)
  })

  it('brings back a typed draft on a set the finish deleted', () => {
    const s = session()
    const second = s.ids[1] as string
    keepDraft(
      s.store,
      { id: second, workoutId: s.workoutId },
      { load: { value: 105, unit: 'kg' }, reps: 4, rir: null },
      Date.parse(at('18:41:00')),
    )
    const finished = finishWorkout(s.engine, s.workoutId, opts(s, '19:00:00'))
    if (finished.status !== 'finished') throw new Error(finished.status)
    expect(s.store.draftsFor(s.workoutId)).toEqual([])
    reopenWorkout(s.engine, finished.undo, { newId }, opts(s, '19:00:05'))
    const drafts = s.store.draftsFor(s.workoutId)
    expect(drafts.map((d) => [d.load, d.reps])).toEqual([[{ value: 105, unit: 'kg' }, 4]])
    const restored = view(s.engine, s.workoutId, s.store).groups[0]?.sets[1]
    expect(restored?.draft?.reps).toBe(4)
  })

  it('a finish with every set done reopens by clearing the end only', () => {
    const s = onDb()
    const workoutId = startEmpty(s.engine, { now: () => at('18:30:00'), newId })
    const finished = finishWorkout(s.engine, workoutId, opts(s, '19:00:00'))
    if (finished.status !== 'finished') throw new Error(finished.status)
    expect(finished.deleted).toBe(0)
    expect(reopenWorkout(s.engine, finished.undo, { newId }, opts(s))).toEqual({
      status: 'reopened',
    })
    expect(activeWorkoutId(s.engine.view())).toBe(workoutId)
  })

  it('is refused while another workout is open, and a second undo reports gone', () => {
    const s = session()
    const finished = finishWorkout(s.engine, s.workoutId, opts(s, '19:00:00'))
    if (finished.status !== 'finished') throw new Error(finished.status)
    const other = startEmpty(s.engine, { now: () => at('19:01:00'), newId })
    const sets = s.engine.view().list('sets').length
    expect(reopenWorkout(s.engine, finished.undo, { newId }, opts(s))).toEqual({ status: 'open' })
    expect(s.engine.view().list('sets').length).toBe(sets)
    s.engine.mutate('deleteWorkout', { id: other })
    expect(reopenWorkout(s.engine, finished.undo, { newId }, opts(s)).status).toBe('reopened')
    expect(reopenWorkout(s.engine, finished.undo, { newId }, opts(s))).toEqual({ status: 'gone' })
  })

  it('a failed write rolls the whole reopen back', () => {
    const s = session()
    const finished = finishWorkout(s.engine, s.workoutId, opts(s, '19:00:00'))
    if (finished.status !== 'finished') throw new Error(finished.status)
    const sets = s.engine.view().list('sets').length
    const mutate = s.engine.mutate.bind(s.engine)
    let calls = 0
    s.engine.mutate = (name, args) => {
      calls += 1
      if (calls === 3) throw new Error('disk full')
      return mutate(name, args)
    }
    expect(reopenWorkout(s.engine, finished.undo, { newId }, opts(s)).status).toBe('failed')
    expect(s.engine.view().list('sets').length).toBe(sets)
    expect(s.engine.view().read('workouts', s.workoutId)?.endedAt).not.toBeNull()
  })
})

describe('correcting a finished workout (Progress, workout detail)', () => {
  it('a set can be edited, marked not done and logged again, or deleted, days later', () => {
    const s = session()
    completeSet(s.engine, s.ids[1] as string, 'as_prescribed', { ...opts(s), confirmed: false })
    finishWorkout(s.engine, s.workoutId, opts(s, '19:00:00'))
    const later = { now: '2026-12-08T09:00:00.000+01:00' }
    const [a, b] = s.ids as [string, string]
    expect(editSet(s.engine, a, { reps: 3 }, later).status).toBe('saved')
    expect(s.engine.view().read('sets', a)?.reps).toBe(3)
    expect(editSet(s.engine, a, { done: false }, later).status).toBe('saved')
    expect(
      completeSet(
        s.engine,
        a,
        { load: { value: 100, unit: 'kg' }, reps: 5 },
        {
          ...later,
          confirmed: true,
        },
      ).status,
    ).toBe('logged')
    expect(deleteSet(s.engine, b, later).status).toBe('saved')
    expect(s.engine.view().read('sets', b)).toBeUndefined()
    // The exercise keeps its last set; deleting the workout removes it all.
    expect(deleteSet(s.engine, a, later)).toEqual({ status: 'last_set' })
  })

  it('the whole workout can be deleted', () => {
    const s = session()
    finishWorkout(s.engine, s.workoutId, opts(s, '19:00:00'))
    expect(discardWorkout(s.engine, s.workoutId, { store: s.store })).toEqual({
      status: 'discarded',
    })
    expect(s.engine.view().read('workouts', s.workoutId)).toBeUndefined()
  })
})
