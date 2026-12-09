import { describe, expect, it } from 'vitest'
import type { Exercise } from './exercise.ts'
import {
  completeBlocker,
  isComparableLoad,
  type LoadSource,
  loadPrefill,
  setLoadMeans,
  stationLoadMeans,
  withLoadMeans,
} from './load-meaning.ts'
import { checkSet } from './plausibility.ts'
import { exercisePRs } from './prs.ts'
import { toKg } from './units.ts'
import type { Workout } from './workout.ts'

const lb = (value: number) => ({ value, unit: 'lb' as const })

describe('setLoadMeans', () => {
  it("prefers the set's snapshot over the exercise's current meaning", () => {
    expect(setLoadMeans({ loadMeans: 'total' }, { loadMeans: 'each' })).toBe('total')
    expect(setLoadMeans({ loadMeans: 'each' }, { loadMeans: 'total' })).toBe('each')
  })

  it("reads an earlier row (null or absent) as the exercise's meaning, else total", () => {
    expect(setLoadMeans({ loadMeans: null }, { loadMeans: 'each' })).toBe('each')
    expect(setLoadMeans({}, {})).toBe('total')
    expect(setLoadMeans({}, undefined)).toBe('total')
  })
})

describe('withLoadMeans', () => {
  it("snapshots the exercise's meaning when the writer did not say", () => {
    const row: { id: string; loadMeans?: 'total' | 'each' | null } = { id: 's' }
    expect(withLoadMeans(row, { loadMeans: 'each' })).toEqual({ id: 's', loadMeans: 'each' })
    expect(withLoadMeans(row, {})).toEqual({ id: 's', loadMeans: 'total' })
    expect(withLoadMeans(row, undefined)).toEqual({ id: 's', loadMeans: null })
  })

  it('keeps an explicit value, null included', () => {
    expect(withLoadMeans({ loadMeans: 'total' as const }, { loadMeans: 'each' }).loadMeans).toBe(
      'total',
    )
    expect(withLoadMeans({ loadMeans: null }, { loadMeans: 'each' }).loadMeans).toBeNull()
  })
})

describe('stationLoadMeans', () => {
  it('per hand and per side read as each; a total or a machine setting as total', () => {
    expect(stationLoadMeans({ loadConvention: 'perHand' })).toBe('each')
    expect(stationLoadMeans({ loadConvention: 'perSide' })).toBe('each')
    expect(stationLoadMeans({ loadConvention: 'total' })).toBe('total')
    expect(stationLoadMeans({ loadConvention: 'machineSetting' })).toBe('total')
  })
})

describe('withLoadMeans at a station', () => {
  const row: { id: string; loadMeans?: 'total' | 'each' | null } = { id: 's' }

  it("the station's convention wins over the exercise's meaning", () => {
    expect(withLoadMeans(row, { loadMeans: 'total' }, { loadConvention: 'perSide' })).toEqual({
      id: 's',
      loadMeans: 'each',
    })
    expect(withLoadMeans(row, { loadMeans: 'each' }, { loadConvention: 'total' }).loadMeans).toBe(
      'total',
    )
    expect(withLoadMeans(row, undefined, { loadConvention: 'perHand' }).loadMeans).toBe('each')
  })

  it("without a station the exercise's meaning stands", () => {
    expect(withLoadMeans(row, { loadMeans: 'each' }, null).loadMeans).toBe('each')
    expect(withLoadMeans(row, { loadMeans: 'each' }, undefined).loadMeans).toBe('each')
  })

  it('an explicit value is kept at a station too', () => {
    expect(
      withLoadMeans({ loadMeans: null }, { loadMeans: 'total' }, { loadConvention: 'perSide' })
        .loadMeans,
    ).toBeNull()
  })
})

describe('isComparableLoad', () => {
  it('history under a different load meaning is not comparable', () => {
    expect(
      isComparableLoad(
        { exerciseId: 'a', loadMeans: 'each' },
        { exerciseId: 'a', loadMeans: 'total' },
      ),
    ).toBe(false)
    expect(
      isComparableLoad(
        { exerciseId: 'a', loadMeans: 'each' },
        { exerciseId: 'a', loadMeans: 'each' },
      ),
    ).toBe(true)
  })

  it('an unknown meaning or another exercise is never comparable', () => {
    expect(
      isComparableLoad({ exerciseId: 'a', loadMeans: null }, { exerciseId: 'a', loadMeans: null }),
    ).toBe(false)
    expect(
      isComparableLoad(
        { exerciseId: 'a', loadMeans: 'each' },
        { exerciseId: 'b', loadMeans: 'each' },
      ),
    ).toBe(false)
  })
})

describe('progression and PRs', () => {
  it('progression and PRs compare per-hand values', () => {
    const db: Exercise = {
      id: 'db_press',
      name: 'Dumbbell Press',
      equipment: 'dumbbell',
      primary: ['chest'],
      secondary: [],
      mechanic: 'compound',
      loadKind: 'external',
      perSide: false,
      instructions: [],
      images: [],
      source: 'custom',
    }
    const workout: Workout = {
      id: 'w',
      routineId: null,
      startedAt: '2026-12-05T10:00:00Z',
      endedAt: '2026-12-05T11:00:00Z',
      name: null,
      note: null,
      sets: [
        {
          id: 's',
          exerciseId: 'db_press',
          kind: 'working',
          load: lb(50),
          reps: 8,
          rir: null,
          completedAt: '2026-12-05T10:10:00Z',
        },
      ],
    }
    expect(exercisePRs([workout], db).heaviestLoad?.kg).toBe(toKg(50, 'lb'))
  })
})

describe('loadPrefill', () => {
  const src = (over: Partial<LoadSource>): LoadSource => ({
    exerciseId: 'incline_db',
    loadMeans: 'each',
    kind: 'working',
    load: lb(40),
    completedAt: '2026-12-01T10:00:00Z',
    ...over,
  })

  it('pre-fills from the latest comparable done working set', () => {
    const sources = [
      src({ load: lb(35), completedAt: '2026-11-20T10:00:00Z' }),
      src({ load: lb(40), completedAt: '2026-12-01T10:00:00-05:00' }),
      src({ load: lb(45), completedAt: '2026-12-01T12:00:00Z' }),
      src({ load: lb(99), kind: 'warmup', completedAt: '2026-12-02T10:00:00Z' }),
      src({ load: lb(99), completedAt: null }),
      src({ load: null, completedAt: '2026-12-03T10:00:00Z' }),
    ]
    expect(loadPrefill({ exerciseId: 'incline_db', loadMeans: 'each' }, sources)).toEqual({
      load: lb(40),
      hint: null,
      machine: null,
    })
  })

  it('at a station, pre-fills from that machine; else another machine, flagged (step 3e)', () => {
    const sources = [
      src({ machine: 'a', load: lb(90), completedAt: '2026-11-20T10:00:00Z' }),
      src({ machine: 'b', load: lb(60), completedAt: '2026-12-01T10:00:00Z' }),
      src({ machine: null, load: lb(40), completedAt: '2026-12-02T10:00:00Z' }),
    ]
    const target = { exerciseId: 'incline_db', loadMeans: 'each' as const }
    expect(loadPrefill({ ...target, machine: 'a' }, sources)).toMatchObject({
      load: lb(90),
      machine: 'same',
    })
    expect(loadPrefill({ ...target, machine: 'c' }, sources)).toMatchObject({
      load: lb(40),
      machine: 'different',
    })
    // No station on the block: the latest comparable load anywhere, as before.
    expect(loadPrefill(target, sources)).toMatchObject({ load: lb(40), machine: null })
    // Another machine under another meaning is never a pre-fill.
    expect(
      loadPrefill({ exerciseId: 'incline_db', loadMeans: 'total', machine: 'c' }, sources),
    ).toMatchObject({ load: null, machine: null })
  })

  it('a swapped exercise opens with an empty load and a hint from the old one', () => {
    const old = src({ exerciseId: 'incline_bench' })
    expect(loadPrefill({ exerciseId: 'flat_db', loadMeans: 'each' }, [old])).toEqual({
      load: null,
      hint: old,
      machine: null,
    })
  })

  it('history under another load meaning is never pre-filled', () => {
    const total = src({ loadMeans: 'total', load: lb(80) })
    const unknown = src({ loadMeans: null, load: lb(90), completedAt: '2026-12-02T10:00:00Z' })
    expect(loadPrefill({ exerciseId: 'incline_db', loadMeans: 'each' }, [total, unknown])).toEqual({
      load: null,
      hint: unknown,
      machine: null,
    })
  })

  it('has neither load nor hint without history', () => {
    expect(loadPrefill({ exerciseId: 'x', loadMeans: 'total' }, [])).toEqual({
      load: null,
      hint: null,
      machine: null,
    })
  })
})

describe('completeBlocker', () => {
  const external = { loadKind: 'external' as const }

  it('Complete is blocked until load then reps', () => {
    expect(completeBlocker({ load: null, reps: null }, external)).toBe('load')
    expect(completeBlocker({ load: lb(40), reps: null }, external)).toBe('reps')
    expect(completeBlocker({ load: lb(40), reps: 8 }, external)).toBeNull()
  })

  it('an unknown load is never completed as 0, but a typed 0 is a load', () => {
    expect(completeBlocker({ load: null, reps: 5 }, { loadKind: 'assisted' })).toBe('load')
    expect(completeBlocker({ load: { value: 0, unit: 'kg' }, reps: 5 }, external)).toBeNull()
  })

  it('bodyweight work needs only reps', () => {
    expect(completeBlocker({ load: null, reps: 10 }, { loadKind: 'bodyweight' })).toBeNull()
    expect(completeBlocker({ load: null, reps: null }, { loadKind: 'bodyweight' })).toBe('reps')
  })

  it('a non-finite or negative load and non-integer or negative reps block', () => {
    expect(completeBlocker({ load: lb(Number.NaN), reps: 5 }, external)).toBe('load')
    expect(completeBlocker({ load: lb(-5), reps: 5 }, external)).toBe('load')
    expect(completeBlocker({ load: lb(40), reps: 2.5 }, external)).toBe('reps')
    expect(completeBlocker({ load: lb(40), reps: -1 }, external)).toBe('reps')
  })
})

describe('plausibility still guards a typed load', () => {
  it('checkSet still flags a unit mix-up on a typed load', () => {
    const workout: Workout = {
      id: 'w',
      routineId: null,
      startedAt: '2026-12-01T10:00:00Z',
      endedAt: '2026-12-01T11:00:00Z',
      name: null,
      note: null,
      sets: [
        {
          id: 's',
          exerciseId: 'bench',
          kind: 'working',
          load: { value: 100, unit: 'kg' },
          reps: 5,
          rir: null,
          completedAt: '2026-12-01T10:10:00Z',
        },
      ],
    }
    const flags = checkSet(
      { exerciseId: 'bench', load: { value: 100, unit: 'lb' }, reps: 5 },
      { prescribed: null, workouts: [workout], exercise: { equipment: 'barbell' } },
    )
    expect(flags).toEqual(['unit_mixup'])
  })
})
