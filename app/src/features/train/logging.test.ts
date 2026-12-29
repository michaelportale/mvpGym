import { describe, expect, it } from 'vitest'
import {
  backgroundSession,
  completeSet,
  editorKey,
  editorValuesOf,
  editSet,
  finishDecision,
  forgetCorrection,
  LATE_FINISH_MS,
  RETURN_CLOSES_EDITOR_MS,
  returnToSession,
  swapInWorkout,
  undo,
} from './session-model.ts'
import { initialEditor } from './set-editor-model.ts'
import {
  at,
  BENCH,
  CURL,
  history,
  ms,
  newId,
  onDb,
  routine,
  start,
  view,
} from './train-fixtures.ts'

const kg = (value: number) => ({ value, unit: 'kg' as const })

/** Bench, 3 sets of 5 planned at 100 kg; the first logged at 18:31. */
function session() {
  const s = onDb()
  const { routineId } = routine(s.engine, [{ exerciseId: BENCH, sets: 3 }])
  const done = { exerciseId: BENCH, kg: 100, reps: 5 }
  history(s.engine, routineId, [done, done, done])
  const workoutId = start(s.engine, routineId)
  const shown = () => {
    const [group] = view(s.engine, workoutId, s.store).groups
    if (group === undefined) throw new Error('no block')
    return group
  }
  const first = shown().sets[0]?.id ?? ''
  const opts = { now: at('18:31:00'), store: s.store }
  completeSet(s.engine, first, { load: kg(100), reps: 5 }, { ...opts, confirmed: true })
  return { ...s, workoutId, shown, first, opts }
}

describe('the editor after a swap (Focus shows it without a sheet)', () => {
  it('starts again for the new exercise, and stays while only the numbers change', () => {
    const s = session()
    const key = () => editorKey(s.shown(), s.shown().sets[1] as never)
    const before = key()
    const second = s.shown().sets[1]?.id ?? ''
    s.engine.mutate('updateSet', { id: second, patch: { load: kg(90) } })
    expect(key()).toBe(before)
    const swapped = swapInWorkout(s.engine, s.workoutId, second, CURL, s.opts)
    const group = view(s.engine, s.workoutId, s.store).groups[1]
    expect(swapped.status).toBe('saved')
    expect(group?.exerciseId).toBe(CURL)
    expect(editorKey(group as never, group?.sets[0] as never)).not.toBe(before)
  })
})

describe('a correction to a logged set', () => {
  const T = ms('18:40:00')
  const typed = { load: kg(105), reps: 6 }

  it('is still in the editor after the app was closed, and is not taken for the log', () => {
    const s = session()
    const set = s.shown().sets[0]
    if (set === undefined) throw new Error('no set')
    expect(editorValuesOf(set, { load: kg(100), reps: 5 })).toBeNull()
    const values = editorValuesOf(set, typed)
    expect(values).toEqual({ setId: s.first, ...typed })
    backgroundSession(s.store, s.workoutId, values, T)
    expect(returnToSession(s.store, s.workoutId, T + 1000, s.engine.view())).toEqual({
      keypadSetId: s.first,
    })
    const back = s.shown().sets[0]
    expect(back).toMatchObject({ load: kg(100), reps: 5, draft: null, done: true })
    expect(back?.correction).toMatchObject(typed)
    expect(initialEditor({ ...set, draft: back?.correction ?? null }, 'kg')).toMatchObject({
      load: 105,
      reps: 6,
    })
  })

  it('is kept when away for long, and goes once saved or dropped', () => {
    const s = session()
    const leave = () => backgroundSession(s.store, s.workoutId, { setId: s.first, ...typed }, T)
    leave()
    const later = T + RETURN_CLOSES_EDITOR_MS
    expect(returnToSession(s.store, s.workoutId, later, s.engine.view()).keypadSetId).toBeNull()
    expect(s.shown().sets[0]?.correction).not.toBeNull()
    expect(editSet(s.engine, s.first, typed, s.opts).status).toBe('saved')
    expect(s.shown().sets[0]).toMatchObject({ ...typed, correction: null })
    leave()
    forgetCorrection(s.engine.view(), s.store, s.first)
    expect(s.shown().sets[0]?.correction).toBeNull()
  })

  it("does not reopen a set that was logged meanwhile, or drop an open set's draft", () => {
    const s = session()
    const second = s.shown().sets[1]?.id ?? ''
    backgroundSession(s.store, s.workoutId, { setId: second, ...typed }, T)
    forgetCorrection(s.engine.view(), s.store, second)
    expect(s.shown().sets[1]?.draft).toMatchObject(typed)
    const logged = completeSet(s.engine, second, typed, { ...s.opts, confirmed: true })
    expect(returnToSession(s.store, s.workoutId, T + 1, s.engine.view()).keypadSetId).toBeNull()
    if (logged.status !== 'logged') throw new Error(logged.status)
    expect(undo(s.engine, logged.undo, { newId }, s.opts).status).toBe('saved')
  })
})

describe('finishing long after the last set', () => {
  it('offers the time of the last set as the end', () => {
    const s = session()
    const last = Date.parse(at('18:31:00'))
    const decide = (later: number) =>
      finishDecision(s.engine.view(), s.workoutId, {
        now: new Date(last + later).toISOString(),
        store: s.store,
      })
    expect(decide(LATE_FINISH_MS - 1)).toEqual({ kind: 'confirm', undone: 2 })
    const late = decide(LATE_FINISH_MS)
    expect(late).toMatchObject({ kind: 'confirm', undone: 2 })
    expect(late.kind === 'confirm' && Date.parse(late.lastSetAt ?? '')).toBe(last)
  })
})
