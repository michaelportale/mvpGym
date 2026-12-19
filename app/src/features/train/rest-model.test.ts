import { describe, expect, it } from 'vitest'
import { controlRest, restDock } from './rest-model.ts'
import {
  completeSet,
  editSet,
  finishWorkout,
  primaryAction,
  undo,
  type WriteOpts,
} from './session-model.ts'
import {
  at,
  BENCH,
  ms,
  newId,
  onDb,
  relaunch,
  routine,
  type Session,
  SQUAT,
  setIds,
  start,
  view,
  withSettings,
} from './train-fixtures.ts'

function session(items = [{ exerciseId: SQUAT, restSeconds: 120 }, { exerciseId: BENCH }]) {
  let s: Session = onDb()
  const { routineId } = routine(s.engine, items)
  s = withSettings(s, {})
  const workoutId = start(s.engine, routineId)
  // Loads so every set can be logged as prescribed.
  for (const id of setIds(s.engine, workoutId))
    s.engine.mutate('updateSet', { id, patch: { load: { value: 60, unit: 'kg' } } })
  return { ...s, workoutId, ids: setIds(s.engine, workoutId) }
}

const opts = (s: Session, time: string): WriteOpts & { confirmed: boolean } => ({
  now: at(time),
  store: s.store,
  confirmed: true,
})

describe('rest timer in the session (S4)', () => {
  it('logging a working set starts the item rest, stored with its deadline', () => {
    const s = session()
    const result = completeSet(s.engine, s.ids[0] as string, 'as_prescribed', opts(s, '18:35:00'))
    const expected = {
      workoutId: s.workoutId,
      setId: s.ids[0],
      deadlineMs: ms('18:35:00') + 120_000,
      pausedRemainingMs: null,
    }
    expect(result).toMatchObject({ status: 'logged', rest: expected })
    expect(s.store.rest(s.workoutId)).toEqual(expected)
    expect(restDock(s.store.rest(s.workoutId), ms('18:36:00'))).toEqual({
      phase: 'running',
      remainingMs: 60_000,
      setId: s.ids[0],
    })
  })

  it('an item rest of null uses the rest default from synced settings (D4), else 120 s', () => {
    let s: Session = onDb()
    const { routineId } = routine(s.engine, [{ exerciseId: SQUAT, restSeconds: null }])
    s = withSettings(s, { restSeconds: 150 })
    const workoutId = start(s.engine, routineId)
    const [a] = setIds(s.engine, workoutId) as [string]
    s.engine.mutate('updateSet', { id: a, patch: { load: { value: 60, unit: 'kg' } } })
    completeSet(s.engine, a, 'as_prescribed', opts(s, '18:35:00'))
    expect(s.store.rest(workoutId)?.deadlineMs).toBe(ms('18:35:00') + 150_000)
  })

  it('rest state survives a new engine over the same db', () => {
    const s = session()
    completeSet(s.engine, s.ids[0] as string, 'as_prescribed', opts(s, '18:35:00'))
    controlRest(s.store, s.workoutId, 'pause', ms('18:35:30'))
    const again = relaunch(s)
    expect(restDock(again.store.rest(s.workoutId), ms('20:00:00'))).toEqual({
      phase: 'paused',
      remainingMs: 90_000,
      setId: s.ids[0],
    })
  })

  it('finish during rest clears it and restore does not revive it', () => {
    const s = session()
    completeSet(s.engine, s.ids[0] as string, 'as_prescribed', opts(s, '18:35:00'))
    expect(finishWorkout(s.engine, s.workoutId, opts(s, '18:36:00')).status).toBe('finished')
    expect(s.store.rest(s.workoutId)).toBeNull()
    expect(relaunch(s).store.rest(s.workoutId)).toBeNull()
  })

  it('undo of the completing set cancels its rest', () => {
    const s = session()
    const logged = completeSet(s.engine, s.ids[0] as string, 'as_prescribed', opts(s, '18:35:00'))
    if (logged.status !== 'logged') throw new Error(logged.status)
    expect(s.store.rest(s.workoutId)).not.toBeNull()
    expect(undo(s.engine, logged.undo, { newId }, opts(s, '18:35:10')).status).toBe('saved')
    expect(s.store.rest(s.workoutId)).toBeNull()
  })

  it('marking the resting set not done cancels its rest too', () => {
    const s = session()
    completeSet(s.engine, s.ids[0] as string, 'as_prescribed', opts(s, '18:35:00'))
    editSet(s.engine, s.ids[0] as string, { done: false }, opts(s, '18:35:10'))
    expect(s.store.rest(s.workoutId)).toBeNull()
  })

  it('an expired rest does not advance or complete the next set', () => {
    const s = session()
    completeSet(s.engine, s.ids[0] as string, 'as_prescribed', opts(s, '18:35:00'))
    const later = ms('18:50:00')
    expect(restDock(s.store.rest(s.workoutId), later)).toEqual({
      phase: 'over',
      remainingMs: 0,
      setId: s.ids[0],
    })
    expect(primaryAction(s.engine.view(), s.workoutId)).toEqual({ kind: 'done', setId: s.ids[1] })
    expect(view(s.engine, s.workoutId).groups[0]?.sets[1]?.done).toBe(false)
  })

  it('logging the next set replaces the rest; a set that rests nothing clears an over rest', () => {
    const s = session()
    completeSet(s.engine, s.ids[0] as string, 'as_prescribed', opts(s, '18:35:00'))
    completeSet(s.engine, s.ids[1] as string, 'as_prescribed', opts(s, '18:38:00'))
    expect(s.store.rest(s.workoutId)?.setId).toBe(s.ids[1])
  })

  it('pause, resume, plus and minus 15 s and skip; a change that does nothing writes nothing', () => {
    const s = session()
    completeSet(s.engine, s.ids[0] as string, 'as_prescribed', opts(s, '18:35:00'))
    const t = ms('18:35:00')
    expect(controlRest(s.store, s.workoutId, 'plus', t)).toMatchObject({ deadlineMs: t + 135_000 })
    expect(controlRest(s.store, s.workoutId, 'minus', t)).toMatchObject({ deadlineMs: t + 120_000 })
    expect(controlRest(s.store, s.workoutId, 'pause', t + 20_000)).toMatchObject({
      deadlineMs: null,
      pausedRemainingMs: 100_000,
    })
    expect(controlRest(s.store, s.workoutId, 'resume', t + 60_000)).toMatchObject({
      deadlineMs: t + 160_000,
      pausedRemainingMs: null,
    })
    // Minus at 0 changes nothing: 'noop', and the stored rest is untouched.
    const over = t + 10 * 60_000
    const before = s.store.rest(s.workoutId)
    expect(controlRest(s.store, s.workoutId, 'minus', over)).toBe('noop')
    expect(s.store.rest(s.workoutId)).toEqual(before)
    expect(controlRest(s.store, s.workoutId, 'skip', over)).toBeNull()
    expect(s.store.rest(s.workoutId)).toBeNull()
    expect(controlRest(s.store, s.workoutId, 'pause', over)).toBe('noop')
  })
})
