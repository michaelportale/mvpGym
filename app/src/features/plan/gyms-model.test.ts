import { describe, expect, it } from 'vitest'
import { replacementRows } from '../train/replacement-model.ts'
import { startFromRoutine, workoutOf } from '../train/session-model.ts'
import {
  BENCH,
  onDb as bare,
  newId,
  routine,
  type Session,
  withSettings,
} from '../train/train-fixtures.ts'
import {
  chooseGym,
  currentGymOf,
  deleteGym,
  gymChoices,
  gymName,
  gymsOf,
  saveGym,
  stationGroups,
} from './gyms-model.ts'
import { blankStation, saveStation, stationChoices, stationsOf } from './stations-model.ts'

const deps = { newId }
/** A signed-in phone: the settings row exists, as after the first pull. */
const onDb = () => withSettings(bare(), {})
type Engine = Session['engine']

function gym(engine: Engine, name: string): string {
  const saved = saveGym(engine, { name, note: '' }, null, deps)
  if (saved.status !== 'saved') throw new Error('gym')
  return saved.id
}
function station(engine: Engine, name: string, gymId: string | null, exerciseIds = [BENCH]) {
  const saved = saveStation(engine, { ...blankStation(), name, exerciseIds, gymId }, null, deps)
  if (saved.status !== 'saved') throw new Error('station')
  return saved.id
}
const startAt = (engine: Engine, routineId: string, time: string) =>
  startFromRoutine(engine, routineId, { now: () => `2026-12-05T${time}:00.000+01:00`, newId })
const finish = (engine: Engine, workoutId: string) =>
  engine.mutate('updateWorkout', {
    id: workoutId,
    patch: { endedAt: '2026-12-05T23:00:00.000+01:00' },
  })

describe('gyms model (step 3b)', () => {
  it('a gym needs a name; it can be renamed, noted and deleted', () => {
    const { engine } = onDb()
    expect(saveGym(engine, { name: ' ', note: '' }, null, deps)).toEqual({
      status: 'invalid',
      errors: { name: 'Enter a name.' },
    })
    const id = gym(engine, ' Downtown ')
    expect(gymsOf(engine.view())).toEqual([{ id, name: 'Downtown', note: null }])
    saveGym(engine, { name: 'Downtown club', note: 'Opens at 5' }, id, deps)
    expect(gymName(engine.view(), id)).toBe('Downtown club')
    expect(gymsOf(engine.view())[0]?.note).toBe('Opens at 5')
    expect(deleteGym(engine, id).status).toBe('saved')
    expect(gymsOf(engine.view())).toEqual([])
    expect(gymName(engine.view(), id)).toBeNull()
  })

  it('the only gym is current; with several it is the one chosen on Train', () => {
    const { engine } = onDb()
    expect(currentGymOf(engine.view())).toBeNull()
    const downtown = gym(engine, 'Downtown')
    expect(currentGymOf(engine.view())).toBe(downtown)
    const uptown = gym(engine, 'Uptown')
    expect(currentGymOf(engine.view())).toBeNull()
    expect(chooseGym(engine, uptown).status).toBe('saved')
    expect(currentGymOf(engine.view())).toBe(uptown)
    expect(gymChoices(engine.view())).toEqual([
      { id: downtown, name: 'Downtown', current: false },
      { id: uptown, name: 'Uptown', current: true },
    ])
    // Deleting the chosen gym leaves the remaining one current.
    deleteGym(engine, uptown)
    expect(currentGymOf(engine.view())).toBe(downtown)
  })

  it('a new station starts at the current gym, and deleting a gym keeps its stations', () => {
    const { engine } = onDb()
    const downtown = gym(engine, 'Downtown')
    expect(blankStation(engine.view()).gymId).toBe(downtown)
    const id = station(engine, 'Hammer row', downtown)
    expect(stationsOf(engine.view())[0]?.gymId).toBe(downtown)
    deleteGym(engine, downtown)
    expect(stationsOf(engine.view()).map((s) => [s.id, s.gymId])).toEqual([[id, null]])
  })

  it('Plan lists stations by gym, the current gym first', () => {
    const { engine } = onDb()
    const downtown = gym(engine, 'Downtown')
    const uptown = gym(engine, 'Uptown')
    station(engine, 'Rack', downtown)
    station(engine, 'Cable', uptown)
    station(engine, 'Bands', null)
    chooseGym(engine, uptown)
    expect(
      stationGroups(engine.view()).map((g) => [g.title, g.stations.map((s) => s.name)]),
    ).toEqual([
      ['Uptown', ['Cable']],
      ['Downtown', ['Rack']],
      ['Any gym', ['Bands']],
    ])
  })

  it('without gyms the station list is one untitled group', () => {
    const { engine } = onDb()
    station(engine, 'Rack', null)
    expect(stationGroups(engine.view()).map((g) => g.title)).toEqual([null])
  })

  it("the station picker shows the current gym's stations first and names the other gym", () => {
    const { engine } = onDb()
    const downtown = gym(engine, 'Downtown')
    const uptown = gym(engine, 'Uptown')
    station(engine, 'A rack', downtown)
    station(engine, 'B rack', uptown)
    station(engine, 'C bench', null)
    chooseGym(engine, uptown)
    expect(stationChoices(engine.view(), BENCH).map((s) => [s.name, s.gymName])).toEqual([
      ['B rack', null],
      ['C bench', null],
      ['A rack', 'Downtown'],
    ])
  })

  it("a routine's station applies only at that station's gym", () => {
    const { engine } = onDb()
    const downtown = gym(engine, 'Downtown')
    const uptown = gym(engine, 'Uptown')
    const rack = station(engine, 'Downtown rack', downtown)
    const { routineId } = routine(engine, [{ exerciseId: BENCH, sets: 1, stationId: rack }])
    const stationOf = (workoutId: string) => workoutOf(engine.view(), workoutId)?.sets[0]?.stationId

    chooseGym(engine, uptown)
    const away = startAt(engine, routineId, '10:00')
    expect(stationOf(away)).toBeNull()
    finish(engine, away)

    chooseGym(engine, downtown)
    const home = startAt(engine, routineId, '12:00')
    expect(stationOf(home)).toBe(rack)
    finish(engine, home)
    // The routine itself is gym-agnostic: it still names the station.
    expect(engine.view().list('routine_items')[0]?.stationId).toBe(rack)
  })

  it('replacements only count stations at the current gym', () => {
    const { engine } = onDb()
    const downtown = gym(engine, 'Downtown')
    const uptown = gym(engine, 'Uptown')
    const machine = 'Leverage_Chest_Press'
    const press = station(engine, 'Hammer chest', downtown, [machine])
    const row = () =>
      replacementRows(engine.view(), BENCH, []).find((found) => found.exerciseId === machine)
    chooseGym(engine, downtown)
    expect(row()?.stationId).toBe(press)
    // At the other gym the machine is not there, so it is not offered at all.
    chooseGym(engine, uptown)
    expect(row()).toBeUndefined()
  })
})
