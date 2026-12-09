// Step 3e: a machine's numbers are read on that machine only, from session start to Progress.
import type { SyncEngine } from '@gym-next/core'
import { describe, expect, it } from 'vitest'
import { exerciseDetail, NO_STATION } from '../exercises/exercise-detail-model.ts'
import { createProgressModel } from '../progress/progress-model.ts'
import { nextTimeReason } from './next-time.ts'
import { DIFFERENT_MACHINE, machineNote, setStation } from './session-model.ts'
import { at, BENCH, history, newId, onDb, routine, setIds, start, view } from './train-fixtures.ts'

const PRESS = 'Leverage_Chest_Press'
const kg = (value: number) => ({ value, unit: 'kg' as const })

// The catalogue reads a lever press per side, so its stations do too: a station under another
// meaning never takes a load from that history.
function station(engine: SyncEngine, name: string, exerciseId = PRESS, equipment = 'machine') {
  const id = newId()
  engine.mutate('createStation', {
    id,
    name,
    maker: null,
    model: null,
    equipment,
    exerciseIds: [exerciseId],
    loadConvention: equipment === 'machine' ? 'perSide' : 'total',
  })
  return id
}

/** Two machines with their own history: A at 100 kg, then B (newer) at 60 kg. */
function twoMachines() {
  const s = onDb()
  const a = station(s.engine, 'Press A')
  const b = station(s.engine, 'Press B')
  history(s.engine, null, [{ exerciseId: PRESS, kg: 100, reps: 5, stationId: a }], '2026-11-20')
  history(s.engine, null, [{ exerciseId: PRESS, kg: 60, reps: 5, stationId: b }], '2026-11-27')
  return { ...s, a, b }
}
const loads = (engine: SyncEngine, workoutId: string) =>
  view(engine, workoutId).groups[0]?.sets.map((set) => set.load)
const opts = { now: at('18:40:00') }

describe('per-machine history in the app (step 3e)', () => {
  it('a session starts each block from its own machine, not the newest number anywhere', () => {
    const s = twoMachines()
    const onA = routine(s.engine, [{ exerciseId: PRESS, stationId: s.a }])
    const first = start(s.engine, onA.routineId)
    expect(loads(s.engine, first)).toEqual([kg(100), kg(100)])
    expect(machineNote(s.engine.view(), first, PRESS, s.a)).toBeNull()
  })

  it('changing the station re-reads the loads from that machine', () => {
    const s = twoMachines()
    const { routineId } = routine(s.engine, [{ exerciseId: PRESS, stationId: s.a }])
    const workoutId = start(s.engine, routineId)
    const [first] = setIds(s.engine, workoutId) as [string]
    expect(setStation(s.engine, workoutId, first, s.b, opts).status).toBe('saved')
    expect(loads(s.engine, workoutId)).toEqual([kg(60), kg(60)])
    // A machine never used: the exercise's latest load from elsewhere, and the screen says so.
    const c = station(s.engine, 'Press C')
    setStation(s.engine, workoutId, first, c, opts)
    expect(loads(s.engine, workoutId)).toEqual([kg(60), kg(60)])
    expect(machineNote(s.engine.view(), workoutId, PRESS, c)).toBe(DIFFERENT_MACHINE)
    expect(machineNote(s.engine.view(), workoutId, PRESS, s.b)).toBeNull()
  })

  it('a free weight keeps its planned loads when it moves between racks', () => {
    const s = onDb()
    const rackA = station(s.engine, 'Rack A', BENCH, 'barbell')
    const rackB = station(s.engine, 'Rack B', BENCH, 'barbell')
    const done = { exerciseId: BENCH, kg: 80, reps: 5, stationId: rackA }
    history(s.engine, null, [done, done])
    const { routineId } = routine(s.engine, [
      {
        exerciseId: BENCH,
        stationId: rackB,
        progression: { kind: 'linear', step: kg(2.5), deload: null },
      },
    ])
    const workoutId = start(s.engine, routineId)
    // Rack B has no sets of its own, yet the bar is the same bar: history is read as one.
    expect(loads(s.engine, workoutId)).toEqual([kg(82.5), kg(82.5)])
    const [first] = setIds(s.engine, workoutId) as [string]
    setStation(s.engine, workoutId, first, rackA, opts)
    expect(loads(s.engine, workoutId)).toEqual([kg(82.5), kg(82.5)])
    expect(machineNote(s.engine.view(), workoutId, BENCH, rackB)).toBeNull()
  })

  it('exercise detail reads one machine at a time behind a station filter', () => {
    const s = twoMachines()
    const detail = exerciseDetail(s.engine.view(), PRESS, 'kg')
    if (detail.status !== 'found' || detail.history === null) throw new Error('no history')
    expect(detail.history.machines).toEqual([
      { id: s.b, name: 'Press B' },
      { id: s.a, name: 'Press A' },
    ])
    expect(detail.history.machine).toBe(s.b)
    expect(detail.history.best).toBe('60 kg per side × 5')
    expect(detail.history.chart.top.map((p) => p.value)).toEqual([60])
    const onA = exerciseDetail(s.engine.view(), PRESS, 'kg', s.a)
    if (onA.status !== 'found' || onA.history === null) throw new Error('no history')
    expect(onA.history.best).toBe('100 kg per side × 5')
    expect(onA.history.sessions).toHaveLength(1)
    // Sets without a station are their own choice, shown first.
    history(s.engine, null, [{ exerciseId: PRESS, kg: 40, reps: 5 }], '2026-11-10')
    const mixed = exerciseDetail(s.engine.view(), PRESS, 'kg')
    if (mixed.status !== 'found' || mixed.history === null) throw new Error('no history')
    expect(mixed.history.machine).toBeNull()
    expect(mixed.history.machines.map((m) => m.name)).toEqual(['Press B', 'Press A', NO_STATION])
    expect(mixed.history.best).toBe('40 kg each × 5')
  })

  it('Progress names the machine a machine-only best comes from', () => {
    const s = twoMachines()
    const lifts = createProgressModel().build(s.engine.view(), {
      nowIso: at('18:00:00'),
      today: '2026-12-05',
      range: '3M',
      weeksBack: 0,
    }).lifts
    expect(lifts.map((l) => [l.name, l.best])).toEqual([
      ['Leverage Chest Press', 'Best on Press B: 60 kg per side × 5'],
    ])
  })

  it('a next-time line says when it came from a different machine', () => {
    const line = { decision: 'increase_load', effort: 'passed', reviewSuggested: false } as const
    expect(nextTimeReason({ ...line, machine: 'different' })).toBe(
      'Every set reached the top with reps to spare. From a different machine.',
    )
    expect(nextTimeReason({ ...line, machine: 'same' })).not.toMatch(/different machine/)
  })
})
