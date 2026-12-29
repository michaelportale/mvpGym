import { describe, expect, it } from 'vitest'
import {
  addExercise,
  finishWorkout,
  removeExercise,
  reopenWorkout,
  setStation,
  timeOffNote,
  undo,
} from './session-model.ts'
import { at, BENCH, history, newId, onDb, routine, setIds, start, view } from './train-fixtures.ts'

const kg = (value: number) => ({ value, unit: 'kg' as const })
const progression = { kind: 'linear' as const, step: kg(2.5), deload: null }
const PRESS = 'Leverage_Chest_Press'
const LIGHTER = '4 weeks off: the load starts lighter.'

/** One lift last done on `day` in a routine, then that routine started on 5 December. */
function back(day: string, items = [{ exerciseId: BENCH, progression }]) {
  const s = onDb()
  const { routineId, itemIds } = routine(s.engine, items)
  const done = { exerciseId: BENCH, kg: 100, reps: 5 }
  history(s.engine, routineId, [done, done], day)
  const workoutId = start(s.engine, routineId, at('18:30:00'), s.store)
  const groups = () => view(s.engine, workoutId, s.store).groups
  const note = (index = 0) =>
    timeOffNote(s.engine.view(), s.store, workoutId, groups()[index]?.sets.map((x) => x.id) ?? [])
  return { ...s, workoutId, itemIds, groups, note }
}

describe('coming back after time off', () => {
  it.each([
    ['2026-11-28', 102.5, null],
    ['2026-11-15', 100, '2 weeks off: the load stays where it was.'],
    ['2026-11-01', 90, LIGHTER],
  ])('last trained %s opens at %d kg and says why', (day, load, note) => {
    const session = back(day)
    expect(session.groups()[0]?.sets[0]?.load).toEqual(kg(load))
    expect(session.note()).toBe(note)
  })

  it('after more than a year the load is left open', () => {
    const session = back('2025-11-01')
    expect(session.groups()[0]?.sets[0]?.load ?? null).toBeNull()
    expect(session.note()).toBe('57 weeks off: pick a light load to start again.')
  })

  it('belongs to the block it was planned for, not to the exercise', () => {
    const session = back('2026-11-01', [
      { exerciseId: BENCH, progression },
      { exerciseId: BENCH, progression: { kind: 'none' } as never },
    ])
    expect(session.note(0)).toBe(LIGHTER)
    expect(session.note(1)).toBeNull()
  })

  it('goes away when the loads are replaced, and survives an edit of the routine', () => {
    const session = back('2026-11-01')
    session.engine.mutate('updateRoutineItem', {
      id: String(session.itemIds[0]),
      patch: { progression: { kind: 'none' } },
    })
    expect(session.note()).toBe(LIGHTER)
    for (const id of setIds(session.engine, session.workoutId))
      session.engine.mutate('updateSet', { id, patch: { load: kg(100) } })
    expect(session.note()).toBeNull()
  })

  it('a change of machine takes the note away with the loads', () => {
    const s = onDb()
    const station = (name: string) => {
      const id = newId()
      s.engine.mutate('createStation', {
        id,
        name,
        maker: null,
        model: null,
        equipment: 'machine',
        exerciseIds: [PRESS],
        loadConvention: 'perSide',
      })
      return id
    }
    const [a, b] = [station('A'), station('B')]
    const { routineId } = routine(s.engine, [{ exerciseId: PRESS, stationId: a, progression }])
    const on = (stationId: string, load: number) => ({
      exerciseId: PRESS,
      kg: load,
      reps: 5,
      stationId,
    })
    history(s.engine, routineId, [on(a, 100), on(a, 100)], '2026-10-20')
    history(s.engine, null, [on(b, 60), on(b, 60)], '2026-10-21')
    const workoutId = start(s.engine, routineId, at('18:30:00'), s.store)
    const ids = setIds(s.engine, workoutId)
    const note = () => timeOffNote(s.engine.view(), s.store, workoutId, ids)
    expect(note()).toBe('6 weeks off: the load starts lighter.')
    const opts = { now: at('18:31:00'), store: s.store }
    expect(setStation(s.engine, workoutId, String(ids[0]), b, opts).status).toBe('saved')
    expect(note()).toBeNull()
  })

  it('an item added during the session has it too', () => {
    const session = back('2026-11-01')
    const opts = { now: at('18:31:00'), store: session.store }
    const { engine, workoutId, itemIds } = session
    addExercise(engine, workoutId, BENCH, { newId }, opts, String(itemIds[0]))
    expect(session.groups()).toHaveLength(2)
    expect(session.note(1)).toBe(LIGHTER)
  })

  it('is forgotten with the session', () => {
    const session = back('2026-11-01')
    session.store.dropSession(session.workoutId)
    expect(session.note()).toBeNull()
    expect(session.store.workoutIds()).not.toContain(session.workoutId)
  })

  it('comes back with the sets after an undo, and after a finish is undone', () => {
    const session = back('2026-11-01')
    const { engine, store, workoutId } = session
    const opts = { now: at('18:31:00'), store }
    const removed = removeExercise(engine, workoutId, String(setIds(engine, workoutId)[0]), opts)
    if (removed.status !== 'saved') throw new Error(removed.status)
    expect(undo(engine, removed.undo, { newId }, opts).status).toBe('saved')
    expect(session.note()).toBe(LIGHTER)

    const [first] = setIds(engine, workoutId)
    engine.mutate('updateSet', {
      id: String(first),
      patch: { load: kg(95), reps: 5, completedAt: at('18:32:00') },
    })
    const finished = finishWorkout(engine, workoutId, { ...opts, now: at('18:33:00') })
    if (finished.status !== 'finished') throw new Error(finished.status)
    reopenWorkout(engine, finished.undo, { newId }, { ...opts, now: at('18:34:00') })
    expect(session.note()).toBe(LIGHTER)
  })

  it('a lift with no load says that the reps start lower', () => {
    const s = onDb()
    const PUSH = 'Pushups'
    const rule = { kind: 'double' as const, step: kg(2.5), deload: null }
    const { routineId } = routine(s.engine, [{ exerciseId: PUSH, progression: rule }])
    const done = { exerciseId: PUSH, kg: 0, reps: 8 }
    history(s.engine, routineId, [done, done], '2026-11-01')
    for (const row of s.engine.view().list('sets'))
      s.engine.mutate('updateSet', { id: row.id, patch: { load: null } })
    const workoutId = start(s.engine, routineId, at('18:30:00'), s.store)
    const ids = setIds(s.engine, workoutId)
    expect(timeOffNote(s.engine.view(), s.store, workoutId, ids)).toBe(
      '4 weeks off: the reps start lower.',
    )
  })
})
