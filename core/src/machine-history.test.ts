import { describe, expect, it } from 'vitest'
import type { Exercise } from './exercise.ts'
import {
  freeWorkouts,
  isFreeWeight,
  machineHistory,
  machineOf,
  machinesOf,
  scopeWorkouts,
} from './machine-history.ts'
import type { SetLog, Workout } from './workout.ts'

const press: Exercise = {
  id: 'press',
  name: 'Chest Press',
  equipment: 'machine',
  primary: ['chest'],
  secondary: [],
  mechanic: 'compound',
  loadKind: 'external',
  perSide: false,
  instructions: [],
  images: [],
  source: 'custom',
}
const bench: Exercise = { ...press, id: 'bench', name: 'Bench', equipment: 'barbell' }

let n = 0
function set(over: Partial<SetLog> & { exerciseId: string }): SetLog {
  n++
  return {
    id: `s${n}`,
    kind: 'working',
    load: { value: 100, unit: 'kg' },
    reps: 5,
    rir: null,
    completedAt: '2026-12-01T10:00:00.000Z',
    ...over,
  }
}
function workout(day: number, sets: SetLog[], finished = true): Workout {
  const at = `2026-12-${String(day).padStart(2, '0')}T10:00:00.000Z`
  return {
    id: `w${day}`,
    routineId: null,
    startedAt: at,
    endedAt: finished ? at : null,
    name: null,
    note: null,
    sets,
  }
}
const ids = (workouts: readonly Workout[]) => workouts.map((w) => w.sets.map((s) => s.id))

describe('machine history (step 3e)', () => {
  it('a free weight reads the same anywhere; a machine number belongs to its station', () => {
    expect(isFreeWeight(bench)).toBe(true)
    expect(isFreeWeight(press)).toBe(false)
    expect(isFreeWeight({ equipment: 'cable' })).toBe(false)
    expect(machineOf({ stationId: 'rack' }, bench)).toBeNull()
    expect(machineOf({ stationId: 'a' }, press)).toBe('a')
    expect(machineOf({ stationId: null }, press)).toBeNull()
    expect(machineOf({}, press)).toBeNull()
  })

  it('scopes one exercise to a machine and leaves the others alone', () => {
    const a = set({ exerciseId: 'press', stationId: 'a' })
    const b = set({ exerciseId: 'press', stationId: 'b' })
    const none = set({ exerciseId: 'press' })
    const other = set({ exerciseId: 'bench', stationId: 'rack' })
    const workouts = [workout(1, [a, b, none, other])]
    expect(ids(scopeWorkouts(workouts, press, 'a'))).toEqual([[a.id, other.id]])
    expect(ids(scopeWorkouts(workouts, press, null))).toEqual([[none.id, other.id]])
    // A free weight has one bucket, whatever rack it was at.
    expect(ids(scopeWorkouts(workouts, bench, null))).toEqual([[a.id, b.id, none.id, other.id]])
  })

  it('reads the same station when it has history, else the rest with a flag', () => {
    const a = set({ exerciseId: 'press', stationId: 'a', loadMeans: 'total' })
    const b = set({ exerciseId: 'press', stationId: 'b', loadMeans: 'each' })
    const workouts = [workout(1, [a]), workout(2, [b])]
    const same = machineHistory(workouts, press, { stationId: 'a' })
    expect(same.from).toBe('same')
    expect(ids(same.workouts)).toEqual([[a.id], []])
    // A station never used: the exercise's other history, flagged.
    const other = machineHistory(workouts, press, { stationId: 'c' })
    expect(other.from).toBe('different')
    expect(ids(other.workouts)).toEqual([[a.id], [b.id]])
    // The fallback never crosses a load meaning: a per-side number is not a total.
    const each = machineHistory(workouts, press, { stationId: 'c', loadMeans: 'each' })
    expect(each.from).toBe('different')
    expect(ids(each.workouts)).toEqual([[], [b.id]])
    // A free weight at a rack whose meaning is not given: the whole history, as before.
    expect(machineHistory(workouts, bench, { stationId: 'rack' })).toEqual({ workouts, from: null })
  })

  it('never reads a load under another meaning, with or without a station', () => {
    const total = set({ exerciseId: 'press', stationId: 'a', loadMeans: 'total' })
    const each = set({ exerciseId: 'press', stationId: 'b', loadMeans: 'each' })
    const workouts = [workout(1, [total]), workout(2, [each])]
    // No station: the block is stamped with the exercise's meaning (total), so only that is read.
    const none = machineHistory(workouts, press, { stationId: null })
    expect(none.from).toBeNull()
    expect(ids(none.workouts)).toEqual([[total.id], []])
    // The station's own sets under an older meaning do not count as its history.
    const changed = machineHistory(workouts, press, { stationId: 'a', loadMeans: 'each' })
    expect(changed.from).toBe('different')
    expect(ids(changed.workouts)).toEqual([[], [each.id]])
    // A free weight is one history, but still one meaning at a time.
    const db = { ...bench, id: 'press', loadMeans: 'each' as const }
    const atTotalRack = machineHistory(workouts, db, { stationId: 'rack', loadMeans: 'total' })
    expect(ids(atTotalRack.workouts)).toEqual([[total.id], []])
    expect(ids(machineHistory(workouts, db, { stationId: null }).workouts)).toEqual([[], [each.id]])
    // An explicit null says the meaning is unknown: nothing is filtered.
    expect(machineHistory(workouts, press, { stationId: null, loadMeans: null }).workouts).toBe(
      workouts,
    )
  })

  it('only done working sets in finished workouts make a station count as used', () => {
    const warm = set({ exerciseId: 'press', stationId: 'a', kind: 'warmup' })
    const open = set({ exerciseId: 'press', stationId: 'a' })
    const undone = set({ exerciseId: 'press', stationId: 'a', completedAt: null })
    const elsewhere = set({ exerciseId: 'press', stationId: 'b' })
    const workouts = [workout(1, [warm, undone, elsewhere]), workout(2, [open], false)]
    expect(machineHistory(workouts, press, { stationId: 'a' }).from).toBe('different')
    // Nothing anywhere: no history, no flag.
    expect(machineHistory([workout(1, [warm])], press, { stationId: 'a' }).from).toBeNull()
  })

  it('lists the machines an exercise has history on, newest first', () => {
    const workouts = [
      workout(1, [set({ exerciseId: 'press', stationId: 'a' })]),
      workout(2, [set({ exerciseId: 'press' })]),
      workout(3, [set({ exerciseId: 'press', stationId: 'b' })]),
      workout(4, [set({ exerciseId: 'press', stationId: 'a', completedAt: null })]),
    ]
    expect(machinesOf(workouts, press)).toEqual(['b', null, 'a'])
    expect(machinesOf(workouts, bench)).toEqual([])
  })

  it('free workouts drop every set logged on a machine station', () => {
    const a = set({ exerciseId: 'press', stationId: 'a' })
    const none = set({ exerciseId: 'press' })
    const rack = set({ exerciseId: 'bench', stationId: 'rack' })
    const lookup = (id: string) => (id === 'press' ? press : id === 'bench' ? bench : undefined)
    expect(ids(freeWorkouts([workout(1, [a, none, rack])], lookup))).toEqual([[none.id, rack.id]])
  })
})
