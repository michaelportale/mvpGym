import { describe, expect, it } from 'vitest'
import {
  backgroundSession,
  completeSet,
  editorKey,
  editorValuesOf,
  editSet,
  finishDecision,
  finishWorkout,
  forgetCorrection,
  LATE_FINISH_MS,
  RETURN_CLOSES_EDITOR_MS,
  reopenWorkout,
  returnToSession,
  setStation,
  startFromRoutine,
  swapInWorkout,
  undo,
} from './session-model.ts'
import { editorEntry, editorReducer, initialEditor } from './set-editor-model.ts'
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

  it('starts again on another machine, and an undo does not carry its numbers back', () => {
    const s = onDb()
    const LEG_PRESS = 'Leg_Press'
    const machines = [newId(), newId()] as const
    for (const id of machines)
      s.engine.mutate('createStation', {
        id,
        name: `Machine ${id.slice(-3)}`,
        maker: null,
        model: null,
        equipment: 'machine',
        exerciseIds: [LEG_PRESS],
        loadConvention: 'total',
      } as never)
    const { routineId } = routine(s.engine, [{ exerciseId: LEG_PRESS }])
    const now = () => at('18:30:00')
    const workoutId = startFromRoutine(s.engine, routineId, { now, newId, store: s.store })
    const opts = { now: at('18:31:00'), store: s.store }
    const block = () => {
      const [group] = view(s.engine, workoutId, s.store).groups
      const set = group?.sets[0]
      if (group === undefined || set === undefined) throw new Error('no set')
      return { group, set }
    }
    const { id } = block().set
    expect(setStation(s.engine, workoutId, id, machines[0], opts).status).toBe('saved')
    const before = editorKey(block().group, block().set)
    const moved = setStation(s.engine, workoutId, id, machines[1], opts)
    if (moved.status !== 'saved') throw new Error(moved.status)
    expect(editorKey(block().group, block().set)).not.toBe(before)
    const editor = editorValuesOf(block().set, { load: kg(140), reps: 9 })
    expect(undo(s.engine, moved.undo, { newId }, { ...opts, editor }).status).toBe('saved')
    expect(block().set).toMatchObject({ machine: machines[0], draft: null })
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

  it('is not made of values typed before another device logged the set', () => {
    const s = session()
    const second = s.shown().sets[1]?.id ?? ''
    backgroundSession(s.store, s.workoutId, { setId: second, ...typed }, T)
    const completedAt = new Date(T + 60_000).toISOString()
    s.engine.mutate('updateSet', { id: second, patch: { load: kg(90), reps: 4, completedAt } })
    expect(s.shown().sets[1]).toMatchObject({ reps: 4, done: true, correction: null })
  })

  it('is not made of the values that were just logged', () => {
    const s = session()
    backgroundSession(s.store, s.workoutId, { setId: s.first, load: kg(100), reps: 5 }, T)
    expect(s.shown().sets[0]?.correction).toBeNull()
    const back = returnToSession(s.store, s.workoutId, T + 1, s.engine.view())
    expect(back.keypadSetId).toBeNull()
  })

  it('does not wipe the RIR another device logged while the editor was open', () => {
    const s = session()
    const second = s.shown().sets[1]
    if (second === undefined) throw new Error('no set')
    const open = editorValuesOf(second, typed)
    const logged = { load: kg(105), reps: 6, rir: 2, completedAt: at('18:35:00') }
    s.engine.mutate('updateSet', { id: second.id, patch: logged })
    backgroundSession(s.store, s.workoutId, open, T, s.engine.view())
    expect(s.shown().sets[1]?.correction).toBeNull()
    backgroundSession(s.store, s.workoutId, open && { ...open, reps: 7 }, T, s.engine.view())
    expect(s.shown().sets[1]?.correction).toMatchObject({ reps: 7, rir: 2 })
  })

  it('comes back when a finish is undone', () => {
    const s = session()
    backgroundSession(s.store, s.workoutId, { setId: s.first, ...typed }, T)
    const finished = finishWorkout(s.engine, s.workoutId, { now: at('18:45:00'), store: s.store })
    if (finished.status !== 'finished') throw new Error(finished.status)
    const opts = { now: at('18:46:00'), store: s.store }
    expect(reopenWorkout(s.engine, finished.undo, { newId }, opts).status).toBe('reopened')
    expect(s.shown().sets[0]?.correction).toMatchObject(typed)
  })

  it('keeps a cleared RIR cleared, and an untouched one as logged', () => {
    const s = session()
    expect(editSet(s.engine, s.first, { rir: 2 }, s.opts).status).toBe('saved')
    const leaveWith = (change: (state: ReturnType<typeof initialEditor>) => typeof state) => {
      const set = s.shown().sets[0]
      if (set === undefined) throw new Error('no set')
      const entry = editorEntry(change(initialEditor(set, 'kg')), set, 'kg')
      backgroundSession(s.store, s.workoutId, editorValuesOf(set, entry), T)
      const after = s.shown().sets[0]
      if (after === undefined) throw new Error('no set')
      const back = { ...after, draft: after.correction }
      const again = initialEditor(back, 'kg')
      s.store.clearDraft(s.first)
      return {
        correction: after.correction,
        shown: again.rir,
        entry: editorEntry(again, back, 'kg'),
      }
    }
    const cleared = leaveWith((state) => editorReducer(state, { type: 'rir', chip: 2 }))
    expect(cleared.correction).not.toBeNull()
    expect(cleared).toMatchObject({ shown: null, entry: { rir: null } })
    const reps = leaveWith((state) => editorReducer(state, { type: 'reps', value: 6 }))
    expect(reps).toMatchObject({ shown: 2, entry: { reps: 6 } })
    expect(reps.entry.rir ?? 2).toBe(2)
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
