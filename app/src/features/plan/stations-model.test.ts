import { describe, expect, it } from 'vitest'
import { BENCH, newId, onDb, routine, SQUAT } from '../train/train-fixtures.ts'
import { openDraft, reduceItem, saveItem } from './item-model.ts'
import { routineOf } from './plan-model.ts'
import {
  blankStation,
  checkStation,
  deleteStation,
  saveStation,
  stationChoices,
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
      },
    )
    expect(saveItem(engine, stored, draft).status).toBe('saved')
    expect(routineOf(engine.view(), routineId)?.items[0]?.stationId).toBe(saved.id)
    expect(deleteStation(engine, saved.id).status).toBe('saved')
    expect(stationsOf(engine.view())).toEqual([])
  })
})
