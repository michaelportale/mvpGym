import { describe, expect, it } from 'vitest'
import {
  activeWorkoutId,
  canReopen,
  completeSet,
  deleteSet,
  discardWorkout,
  editorSetGone,
  editSet,
  FINISH_UNDO_MS,
  finishWorkout,
  forgetGoneWorkouts,
  keepDraft,
  missingItems,
  reopenWorkout,
  startEmpty,
  startFromRoutine,
  swapInWorkout,
  undo,
} from './session-model.ts'
import {
  at,
  BENCH,
  CURL,
  history,
  ms,
  newId,
  onDb,
  routine,
  SQUAT,
  view,
} from './train-fixtures.ts'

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
    let transactions = 0
    const tx = s.engine.transaction.bind(s.engine)
    s.engine.transaction = (fn) => {
      transactions += 1
      return tx(fn)
    }
    expect(reopenWorkout(s.engine, finished.undo, { newId }, opts(s, '19:00:05'))).toEqual({
      status: 'reopened',
    })
    expect(transactions).toBe(1)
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
  it('a set can be edited or deleted days later, keeping the day it was done', () => {
    const s = session()
    completeSet(s.engine, s.ids[1] as string, 'as_prescribed', { ...opts(s), confirmed: false })
    finishWorkout(s.engine, s.workoutId, opts(s, '19:00:00'))
    const later = { now: '2026-12-08T09:00:00.000+01:00' }
    const [a, b] = s.ids as [string, string]
    const doneAt = s.engine.view().read('sets', a)?.completedAt
    expect(editSet(s.engine, a, { reps: 3 }, later).status).toBe('saved')
    expect(s.engine.view().read('sets', a)?.reps).toBe(3)
    // A correction never re-dates the set (editorActions offers no re-log after a finish).
    expect(s.engine.view().read('sets', a)?.completedAt).toBe(doneAt)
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

describe('undo finish keeps the session as the user left it', () => {
  it('a this-workout swap keeps its routine item after the undo', () => {
    const s = onDb()
    const { routineId, itemIds } = routine(s.engine, [
      { exerciseId: SQUAT, sets: 2, restSeconds: 200 },
      { exerciseId: BENCH, sets: 1 },
    ])
    const workoutId = startFromRoutine(s.engine, routineId, {
      now: () => at('18:30:00'),
      newId,
      store: s.store,
    })
    const open = view(s.engine, workoutId, s.store).groups[0]?.sets[0]?.id ?? ''
    expect(swapInWorkout(s.engine, workoutId, open, CURL, opts(s)).status).toBe('saved')
    const curl = view(s.engine, workoutId, s.store).groups[0]?.sets[0]?.id as string
    completeSet(
      s.engine,
      curl,
      { load: { value: 30, unit: 'kg' }, reps: 8 },
      {
        ...opts(s),
        confirmed: true,
      },
    )
    const items = () => view(s.engine, workoutId, s.store).groups.map((g) => g.item?.id ?? null)
    expect(items()).toEqual(itemIds)
    const finished = finishWorkout(s.engine, workoutId, opts(s, '19:00:00'))
    if (finished.status !== 'finished') throw new Error(finished.status)
    expect(reopenWorkout(s.engine, finished.undo, { newId }, opts(s, '19:01:00')).status).toBe(
      'reopened',
    )
    expect(items()).toEqual(itemIds)
    expect(missingItems(s.engine.view(), workoutId, s.store)).toEqual([])
  })

  it('the Focus layout and a Resume from the overnight prompt come back too', () => {
    const s = session()
    s.store.setLayout(s.workoutId, 'focus')
    s.store.setUi({ ...s.store.ui(s.workoutId), resumedAtMs: ms('18:45:00') })
    const finished = finishWorkout(s.engine, s.workoutId, opts(s, '19:00:00'))
    if (finished.status !== 'finished') throw new Error(finished.status)
    expect(s.store.layout(s.workoutId)).toBeNull()
    reopenWorkout(s.engine, finished.undo, { newId }, opts(s, '19:01:00'))
    expect(s.store.layout(s.workoutId)).toBe('focus')
    expect(s.store.ui(s.workoutId).resumedAtMs).toBe(ms('18:45:00'))
  })

  it('is offered for ten minutes after the finish, then expires without writing', () => {
    const s = session()
    const finished = finishWorkout(s.engine, s.workoutId, opts(s, '19:00:00'))
    if (finished.status !== 'finished') throw new Error(finished.status)
    expect(FINISH_UNDO_MS).toBe(10 * 60_000)
    expect(canReopen(finished.undo, ms('19:09:59'))).toBe(true)
    expect(canReopen(finished.undo, ms('19:10:01'))).toBe(false)
    expect(reopenWorkout(s.engine, finished.undo, { newId }, opts(s, '19:10:01'))).toEqual({
      status: 'expired',
    })
    expect(activeWorkoutId(s.engine.view())).toBeNull()
  })

  it('an Undo token from before the finish reports gone after a reopen, writing nothing', () => {
    const s = session()
    // A changed load fills forward onto the later squat sets, so this log touches them.
    const [, second, third] = s.ids as [string, string, string]
    const logged = completeSet(
      s.engine,
      second,
      { load: { value: 123, unit: 'kg' }, reps: 5 },
      { ...opts(s), confirmed: true },
    )
    if (logged.status !== 'logged') throw new Error(logged.status)
    expect(logged.undo.ops.some((op) => op.kind === 'update' && op.id === third)).toBe(true)
    const finished = finishWorkout(s.engine, s.workoutId, opts(s, '19:00:00'))
    if (finished.status !== 'finished') throw new Error(finished.status)
    reopenWorkout(s.engine, finished.undo, { newId }, opts(s, '19:01:00'))
    const before = JSON.stringify(s.engine.view().list('sets'))
    expect(undo(s.engine, logged.undo, { newId }, opts(s, '19:02:00'))).toEqual({ status: 'gone' })
    expect(JSON.stringify(s.engine.view().list('sets'))).toBe(before)
  })
})

describe('local session records after a finish', () => {
  it('a finished workout keeps its blocks: two items of one lift stay apart for corrections', () => {
    const s = session()
    const thirdSet = s.ids[2] as string // the first set of the second squat item
    completeSet(s.engine, thirdSet, 'as_prescribed', { ...opts(s), confirmed: false })
    finishWorkout(s.engine, s.workoutId, opts(s, '19:00:00'))
    expect(view(s.engine, s.workoutId, s.store).groups.map((g) => g.sets.length)).toEqual([1, 1])
    // Each item keeps its one set: deleting it would empty its block.
    expect(deleteSet(s.engine, thirdSet, { now: at('20:00:00'), store: s.store })).toEqual({
      status: 'last_set',
    })
  })

  it('records of a workout that is gone from the replica are forgotten; live ones stay', () => {
    const s = session()
    finishWorkout(s.engine, s.workoutId, opts(s, '19:00:00'))
    const other = startEmpty(s.engine, { now: () => at('19:05:00'), newId })
    s.store.setLayout(other, 'focus')
    s.store.saveDraft({
      setId: 'x',
      workoutId: s.workoutId,
      load: null,
      reps: 1,
      rir: null,
      notSaved: false,
      updatedAtMs: 1,
    })
    forgetGoneWorkouts(s.engine, s.store)
    expect(s.store.workoutIds().sort()).toEqual([s.workoutId, other].sort())
    // Deleted by a sync or an agent: its blocks and drafts go.
    s.engine.mutate('deleteWorkout', { id: s.workoutId })
    forgetGoneWorkouts(s.engine, s.store)
    expect(s.store.workoutIds()).toEqual([other])
    expect(s.store.setBlocks(s.workoutId).size).toBe(0)
  })
})

describe('local records and the current view', () => {
  it('the sweep reads the engine now, so a workout started after a view was taken is kept', () => {
    const s = onDb()
    // What a held-still render saw (useView pauses off screen): no workouts at all.
    const stale = { view: () => ({ read: () => undefined, list: () => [] }) }
    const { routineId } = routine(s.engine, [{ exerciseId: SQUAT, sets: 2 }])
    const workoutId = startFromRoutine(s.engine, routineId, {
      now: () => at('18:30:00'),
      newId,
      store: s.store,
    })
    forgetGoneWorkouts(s.engine, s.store)
    expect(s.store.setBlocks(workoutId).size).toBe(2)
    // The same sweep against the stale view would forget it: the reason it reads the engine.
    forgetGoneWorkouts(stale as never, s.store)
    expect(s.store.setBlocks(workoutId).size).toBe(0)
  })

  it('a gone undo closes the editor only when the editor set itself is gone', () => {
    const s = session()
    const [a, b] = s.ids as [string, string]
    expect(editorSetGone(s.engine.view(), null)).toBe(false)
    expect(editorSetGone(s.engine.view(), a)).toBe(false)
    expect(deleteSet(s.engine, b, opts(s)).status).toBe('saved')
    expect(editorSetGone(s.engine.view(), b)).toBe(true)
  })
})
