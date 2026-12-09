import { describe, expect, it } from 'vitest'
import { startFromRoutine, workoutOf } from '../train/session-model.ts'
import { BENCH, newId, onDb, routine, SQUAT } from '../train/train-fixtures.ts'
import { openDraft, reduceItem, saveItem } from './item-model.ts'
import { routineOf } from './plan-model.ts'
import {
  blankStation,
  checkStation,
  deleteStation,
  saveStation,
  stationChoices,
  stationName,
  stationsOf,
} from './stations-model.ts'

const deps = { newId }

describe('stations model (P7)', () => {
  it('station picker lists only stations supporting the exercise', () => {
    const { engine } = onDb()
    saveStation(
      engine,
      { ...blankStation(), name: 'Hammer incline #2', equipment: 'machine', exerciseIds: [BENCH] },
      null,
      deps,
    )
    // A broad equipment category never implies a station.
    saveStation(
      engine,
      { ...blankStation(), name: 'Rack 1', equipment: 'barbell', exerciseIds: [SQUAT] },
      null,
      deps,
    )
    expect(stationChoices(engine.view(), BENCH).map((s) => s.name)).toEqual(['Hammer incline #2'])
    expect(stationChoices(engine.view(), 'Barbell_Curl')).toEqual([])
  })

  it('a station name is required and at most 80 characters', () => {
    expect(checkStation({ ...blankStation(), name: ' ' })).toEqual({ name: 'Enter a name.' })
    expect(checkStation({ ...blankStation(), name: 'x'.repeat(81) })).toEqual({
      name: 'Keep the name to 80 characters.',
    })
    const { engine } = onDb()
    expect(saveStation(engine, blankStation(), null, deps).status).toBe('invalid')
  })

  it('a station chosen on the item is saved, and deleting the station archives it', () => {
    const { engine } = onDb()
    const saved = saveStation(
      engine,
      { ...blankStation(), name: 'Rack 1', equipment: 'barbell', exerciseIds: [SQUAT] },
      null,
      deps,
    )
    if (saved.status !== 'saved') throw new Error('station')
    const { routineId } = routine(engine, [{ exerciseId: SQUAT }])
    const stored = routineOf(engine.view(), routineId)?.items[0]
    if (stored === undefined) throw new Error('item')
    const draft = reduceItem(
      openDraft(stored),
      { type: 'station', id: saved.id },
      {
        exercise: { id: SQUAT, primary: ['quads'], loadKind: 'external' },
        unit: 'kg',
        workouts: [],
      },
    )
    expect(saveItem(engine, stored, draft).status).toBe('saved')
    expect(routineOf(engine.view(), routineId)?.items[0]?.stationId).toBe(saved.id)
    expect(deleteStation(engine, saved.id).status).toBe('saved')
    expect(stationsOf(engine.view())).toEqual([])
  })

  it('a deleted station still labels the item and history, and a new session skips it', () => {
    const { engine } = onDb()
    const saved = saveStation(
      engine,
      { ...blankStation(), name: 'Rack 1', equipment: 'barbell', exerciseIds: [SQUAT] },
      null,
      deps,
    )
    if (saved.status !== 'saved') throw new Error('station')
    const { routineId } = routine(engine, [{ exerciseId: SQUAT }])
    const stored = routineOf(engine.view(), routineId)?.items[0]
    if (stored === undefined) throw new Error('item')
    engine.mutate('updateRoutineItem', { id: stored.id, patch: { stationId: saved.id } })
    const at = '2026-12-05T18:30:00.000+01:00'
    const first = startFromRoutine(engine, routineId, { now: () => at, newId })
    engine.mutate('updateWorkout', {
      id: first,
      patch: { endedAt: '2026-12-05T19:30:00.000+01:00' },
    })
    expect(deleteStation(engine, saved.id).status).toBe('saved')
    const view = engine.view()
    const historySet = workoutOf(view, first)?.sets[0]
    expect(historySet?.stationId).toBe(saved.id)
    expect(stationName(view, historySet?.stationId)).toBe('Rack 1')
    expect(stationName(view, routineOf(view, routineId)?.items[0]?.stationId)).toBe('Rack 1')
    // The next session no longer links the archived station (the store refuses new links to it).
    const second = startFromRoutine(engine, routineId, {
      now: () => '2026-12-05T20:00:00.000+01:00',
      newId,
    })
    expect(workoutOf(engine.view(), second)?.sets.every((s) => s.stationId == null)).toBe(true)
    expect(routineOf(engine.view(), routineId)?.items[0]?.stationId).toBe(saved.id)
  })
  it('a changed load convention reaches the unlogged sets of the open workout only', () => {
    const { engine } = onDb()
    const form = { ...blankStation(), name: 'Hammer row', exerciseIds: [SQUAT] }
    const saved = saveStation(engine, form, null, deps)
    if (saved.status !== 'saved') throw new Error('station')
    const { routineId } = routine(engine, [{ exerciseId: SQUAT, sets: 3, stationId: saved.id }])
    const means = (workoutId: string) =>
      workoutOf(engine.view(), workoutId)?.sets.map((set) => set.loadMeans)
    // A finished workout: nothing in it changes, logged or not.
    const before = startFromRoutine(engine, routineId, {
      now: () => '2026-12-04T18:30:00.000+01:00',
      newId,
    })
    engine.mutate('updateWorkout', {
      id: before,
      patch: { endedAt: '2026-12-04T19:30:00.000+01:00' },
    })
    const open = startFromRoutine(engine, routineId, {
      now: () => '2026-12-05T18:30:00.000+01:00',
      newId,
    })
    const first = workoutOf(engine.view(), open)?.sets[0]
    if (first === undefined) throw new Error('set')
    engine.mutate('updateSet', {
      id: first.id,
      patch: { load: { value: 70, unit: 'lb' }, reps: 8, completedAt: '2026-12-05T18:40:00+01:00' },
    })
    expect(means(open)).toEqual(['total', 'total', 'total'])
    // At the machine the numbers turn out to be per side.
    const edited = saveStation(engine, { ...form, loadConvention: 'perSide' }, saved.id, deps)
    expect(edited.status).toBe('saved')
    expect(means(open)).toEqual(['total', 'each', 'each'])
    expect(means(before)).toEqual(['total', 'total', 'total'])
    // Saving without changing the convention writes no set.
    const pending = engine.pending().length
    saveStation(
      engine,
      { ...form, name: 'Hammer row #2', loadConvention: 'perSide' },
      saved.id,
      deps,
    )
    expect(engine.pending().length).toBe(pending + 1)
  })
})
