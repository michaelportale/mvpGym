// Step 3e: a machine's numbers are read on that machine only, from session start to Progress.
import type { SyncEngine } from '@gym-next/core'
import { describe, expect, it } from 'vitest'
import { exerciseDetail, NO_STATION } from '../exercises/exercise-detail-model.ts'
import { chooseGym } from '../plan/gyms-model.ts'
import { createProgressModel } from '../progress/progress-model.ts'
import { nextTimeLines, nextTimeReason } from './next-time.ts'
import {
  addExercise,
  completeSet,
  DIFFERENT_MACHINE,
  finishWorkout,
  keepDraft,
  machineNote,
  removeExercise,
  setStation,
} from './session-model.ts'
import {
  at,
  BENCH,
  history,
  newId,
  onDb,
  routine,
  setIds,
  start,
  view,
  withSettings,
} from './train-fixtures.ts'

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

  it('a draft typed at one machine does not follow the block to another', () => {
    const s = twoMachines()
    const { routineId } = routine(s.engine, [{ exerciseId: PRESS, stationId: s.a }])
    const workoutId = start(s.engine, routineId)
    const [first] = setIds(s.engine, workoutId) as [string]
    keepDraft(
      s.store,
      { id: first, workoutId },
      { load: kg(105), reps: 5 },
      Date.parse(at('18:35:00')),
    )
    const moved = setStation(s.engine, workoutId, first, s.b, { ...opts, store: s.store })
    expect(moved.status).toBe('saved')
    // The row was re-read for machine B; the number typed for machine A must not be shown over it.
    expect(s.store.draft(first)).toBeNull()
    expect(loads(s.engine, workoutId)).toEqual([kg(60), kg(60)])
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

  // Review fixes: a load is never planned under another meaning than the one it will be logged as.
  const BENCH_MACHINE = 'Machine_Bench_Press' // the catalogue reads it as a total

  /** A per-side station at gym A holding 45 kg each; the lifter is at gym B. */
  function atAnotherGym() {
    const s = withSettings(onDb(), {})
    const gymA = newId()
    const gymB = newId()
    s.engine.mutate('createGym', { id: gymA, name: 'Gym A', note: null })
    s.engine.mutate('createGym', { id: gymB, name: 'Gym B', note: null })
    const hammer = station(s.engine, 'Hammer press', BENCH_MACHINE)
    s.engine.mutate('updateStation', { id: hammer, patch: { gymId: gymA } })
    const done = {
      exerciseId: BENCH_MACHINE,
      kg: 45,
      reps: 5,
      stationId: hammer,
      loadMeans: 'each' as const,
    }
    history(s.engine, null, [done, done], '2026-11-20')
    const linear = { kind: 'linear' as const, step: kg(2.5), deload: null }
    const planned = routine(s.engine, [
      { exerciseId: BENCH, progression: linear },
      { exerciseId: BENCH_MACHINE, stationId: hammer, progression: linear },
    ])
    expect(chooseGym(s.engine, gymB).status).toBe('saved')
    return { ...s, ...planned, gymA, gymB, hammer }
  }
  const pressSets = (engine: SyncEngine, workoutId: string) =>
    view(engine, workoutId).groups.find((g) => g.exerciseId === BENCH_MACHINE)?.sets ?? []

  it('a station left behind at another gym never lends its per-side load as a total', () => {
    const s = atAnotherGym()
    const workoutId = start(s.engine, s.routineId)
    // No station here, so the sets count totals: 45 each from gym A is not their history.
    expect(pressSets(s.engine, workoutId).map((set) => [set.load, set.basis])).toEqual([
      [null, 'total'],
      [null, 'total'],
    ])
  })

  it('a next-time line plans for the station the next session will use here', () => {
    const s = atAnotherGym()
    const workoutId = start(s.engine, s.routineId)
    // Confirmed: the plausibility check still compares with gym A's per-side number.
    const now = { now: at('18:40:00'), confirmed: true }
    for (const set of pressSets(s.engine, workoutId))
      expect(completeSet(s.engine, set.id, { load: kg(80), reps: 5, rir: 3 }, now).status).toBe(
        'logged',
      )
    finishWorkout(s.engine, workoutId, { now: at('19:15:00') })
    const line = nextTimeLines(s.engine.view(), workoutId).find(
      (l) => l.exerciseId === BENCH_MACHINE,
    )
    // From today's totals at gym B, not gym A's per-side history; and the next start agrees.
    expect(line).toMatchObject({ load: kg(82.5), basis: 'total', machine: null })
    const next = start(s.engine, s.routineId, '2026-12-08T18:00:00.000+01:00')
    expect(pressSets(s.engine, next).map((set) => set.load)).toEqual([kg(82.5), kg(82.5)])
  })

  it('a routine item added mid-session is at its station, like one planned at the start', () => {
    const s = atAnotherGym()
    expect(chooseGym(s.engine, s.gymA).status).toBe('saved')
    const workoutId = start(s.engine, s.routineId)
    const [first] = pressSets(s.engine, workoutId)
    expect(removeExercise(s.engine, workoutId, String(first?.id), opts).status).toBe('saved')
    const item = String(s.itemIds[1])
    expect(addExercise(s.engine, workoutId, BENCH_MACHINE, { newId }, opts, item).status).toBe(
      'saved',
    )
    const added = pressSets(s.engine, workoutId)
    expect(added.map((set) => [set.load, set.basis])).toEqual([
      [kg(47.5), 'perSide'],
      [kg(47.5), 'perSide'],
    ])
    expect(added.map((set) => s.engine.view().read('sets', set.id)?.stationId)).toEqual([
      s.hammer,
      s.hammer,
    ])
    // At the other gym the same item is added without the station, and without its loads.
    finishWorkout(s.engine, workoutId, { now: at('19:15:00') })
    chooseGym(s.engine, s.gymB)
    const elsewhere = start(s.engine, s.routineId, '2026-12-08T18:00:00.000+01:00')
    const [again] = pressSets(s.engine, elsewhere)
    removeExercise(s.engine, elsewhere, String(again?.id), opts)
    addExercise(s.engine, elsewhere, BENCH_MACHINE, { newId }, opts, item)
    expect(pressSets(s.engine, elsewhere).map((set) => [set.load, set.basis])).toEqual([
      [null, 'total'],
      [null, 'total'],
    ])
  })

  it('the different-machine note is only shown when a load could come from elsewhere', () => {
    const s = atAnotherGym()
    const workoutId = start(s.engine, s.routineId)
    // A total-convention station here: the only other history is per side, so nothing was read.
    const here = station(s.engine, 'Stack press', BENCH_MACHINE, 'cable')
    expect(machineNote(s.engine.view(), workoutId, BENCH_MACHINE, here)).toBeNull()
  })
})
