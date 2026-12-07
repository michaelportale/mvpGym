import { describe, expect, it } from 'vitest'
import { CATALOGUE } from '../catalogue.ts'
import { exerciseInput, setRow, weighInRow, workoutRow } from '../training-schemas.ts'
import type { ParsedSession } from './csv.ts'
import { type ImportMutation, importWorkoutId, planImport, planWeighIns } from './plan.ts'

/** A stand-in hash for tests: deterministic bytes from the key (real callers inject SHA-256). */
function fakeHash(key: string): Uint8Array {
  const bytes = new Uint8Array(32)
  for (let i = 0; i < key.length; i++) {
    const index = i % 32
    bytes[index] = ((bytes[index] ?? 0) * 31 + key.charCodeAt(i)) % 256
  }
  return bytes
}
function idGenerator() {
  let n = 0
  return () => `01900000-0000-7000-8000-${String(++n).padStart(12, '0')}`
}

const session = (overrides: Partial<ParsedSession> = {}): ParsedSession => ({
  sourceKey: 'strong|2026-11-02|18:30|push day',
  date: '2026-11-02',
  startTime: '18:30',
  endTime: '19:35',
  name: 'Push Day',
  sets: [
    {
      exercise: 'barbell squat',
      kind: 'warmup',
      load: { value: 40, unit: 'kg' },
      reps: 8,
      rir: null,
    },
    {
      exercise: 'Barbell Squat',
      kind: 'working',
      load: { value: 100, unit: 'kg' },
      reps: 5,
      rir: 2,
    },
  ],
  ...overrides,
})
const base = () => ({
  exercises: CATALOGUE,
  existing: [],
  hash: fakeHash,
  newId: idGenerator(),
  offsetMinutes: -300,
})
const args = (mutations: ImportMutation[], name: ImportMutation['name']) =>
  mutations.filter((m) => m.name === name).map((m) => m.args)

describe('planImport', () => {
  it('deterministic workout id is stable for a source key', () => {
    const key = 'strong|2026-11-02|18:30|push day'
    // The id's time is the local wall time read as UTC, so it does not depend on the offset.
    const at = Date.parse('2026-11-02T18:30:00Z')
    expect(importWorkoutId(key, at, fakeHash)).toBe(importWorkoutId(key, at, fakeHash))
    expect(importWorkoutId(key, at, fakeHash)).not.toBe(importWorkoutId(`${key}x`, at, fakeHash))
    const { mutations } = planImport([session()], base())
    expect(args(mutations, 'startWorkout')[0]?.id).toBe(importWorkoutId(key, at, fakeHash))
    expect(() => workoutRow.parse(args(mutations, 'startWorkout')[0])).not.toThrow()
  })

  it('imported workouts have null routineId', () => {
    const { mutations, preview } = planImport([session()], base())
    expect(preview).toMatchObject({ new: 1, duplicate: 0, conflict: 0 })
    const workout = workoutRow.parse(args(mutations, 'startWorkout')[0])
    expect(workout).toMatchObject({
      routineId: null,
      startedAt: '2026-11-02T18:30:00-05:00',
      endedAt: '2026-11-02T19:35:00-05:00',
      name: 'Push Day',
    })
    const sets = args(mutations, 'logSet').map((set) => setRow.parse(set))
    expect(sets.map((s) => [s.exerciseId, s.kind, s.position, s.reps, s.rir])).toEqual([
      ['Barbell_Squat', 'warmup', 0, 8, null],
      ['Barbell_Squat', 'working', 1, 5, 2],
    ])
    expect(sets.every((s) => s.completedAt === workout.endedAt)).toBe(true)
  })

  it('a session without a time starts at noon local and ends when it starts', () => {
    const { mutations } = planImport([session({ startTime: null, endTime: null })], base())
    expect(args(mutations, 'startWorkout')[0]).toMatchObject({
      startedAt: '2026-11-02T12:00:00-05:00',
      endedAt: '2026-11-02T12:00:00-05:00',
    })
  })

  it('reimport of the same key is all duplicates', () => {
    const first = planImport([session()], base())
    const workout = args(first.mutations, 'startWorkout')[0] as { id: string }
    const existing = [
      { id: workout.id, sets: args(first.mutations, 'logSet').map((s) => setRow.parse(s)) },
    ]
    const again = planImport([session()], { ...base(), existing })
    expect(again.preview).toMatchObject({ new: 0, duplicate: 1, conflict: 0 })
    expect(again.mutations).toEqual([])
  })

  it('reimport from another time zone is still all duplicates', () => {
    const first = planImport([session()], base())
    const workout = args(first.mutations, 'startWorkout')[0] as { id: string }
    const existing = [
      { id: workout.id, sets: args(first.mutations, 'logSet').map((s) => setRow.parse(s)) },
    ]
    for (const offsetMinutes of [60, -300, 330]) {
      const again = planImport([session()], { ...base(), existing, offsetMinutes })
      expect(again.preview, String(offsetMinutes)).toMatchObject({ new: 0, duplicate: 1 })
    }
  })

  it('reimport with a custom name over 80 characters matches the custom it created', () => {
    const long = `Cable ${'very '.repeat(20)}long row`
    const sets = [{ exercise: long, kind: 'working' as const, load: null, reps: 10, rir: null }]
    const first = planImport([session({ sets })], base())
    const created = args(first.mutations, 'createExercise')[0] as { id: string; name: string }
    expect(created.name.length).toBeLessThanOrEqual(80)
    const workout = args(first.mutations, 'startWorkout')[0] as { id: string }
    const again = planImport([session({ sets })], {
      ...base(),
      exercises: [...CATALOGUE, created],
      existing: [
        { id: workout.id, sets: args(first.mutations, 'logSet').map((s) => setRow.parse(s)) },
      ],
    })
    expect(again.preview).toMatchObject({ new: 0, duplicate: 1, conflict: 0 })
    expect(again.mutations).toEqual([])
  })

  it('a changed copy of a key is a conflict and writes nothing for it', () => {
    const first = planImport([session()], base())
    const workout = args(first.mutations, 'startWorkout')[0] as { id: string }
    const existing = [
      { id: workout.id, sets: args(first.mutations, 'logSet').map((s) => setRow.parse(s)) },
    ]
    const changed = session()
    changed.sets[1] = { ...(changed.sets[1] as ParsedSession['sets'][number]), reps: 6 }
    const other = session({ sourceKey: 'strong|2026-11-03||', date: '2026-11-03', startTime: null })
    const result = planImport([changed, other], { ...base(), existing })
    expect(result.preview).toMatchObject({ new: 1, duplicate: 0, conflict: 1 })
    expect(result.preview.conflicts).toEqual(['strong|2026-11-02|18:30|push day'])
    expect(args(result.mutations, 'startWorkout').map((w) => w.id)).not.toContain(workout.id)
    // The same key twice in one batch: identical is a duplicate, changed is a conflict.
    expect(planImport([session(), session()], base()).preview).toMatchObject({
      new: 1,
      duplicate: 1,
    })
    expect(planImport([session(), changed], base()).preview).toMatchObject({ new: 1, conflict: 1 })
    // A duplicate session creates none of its unknown exercises.
    const odd = session({
      sets: [{ exercise: 'Zercher Hold', kind: 'working', load: null, reps: 1, rir: null }],
    })
    const oddFirst = planImport([odd], base())
    const oddWorkout = args(oddFirst.mutations, 'startWorkout')[0] as { id: string }
    const oddExisting = [
      { id: oddWorkout.id, sets: args(oddFirst.mutations, 'logSet').map((s) => setRow.parse(s)) },
    ]
    const oddAgain = planImport([odd], {
      ...base(),
      exercises: [
        ...CATALOGUE,
        { id: args(oddFirst.mutations, 'createExercise')[0]?.id as string, name: 'Zercher Hold' },
      ],
      existing: oddExisting,
    })
    expect(oddAgain).toMatchObject({ preview: { duplicate: 1 }, mutations: [] })
    expect(planImport([odd], { ...base(), existing: oddExisting }).mutations).toEqual([])
  })

  it('unmatched names propose a custom exercise and the mapping can unite aliases', () => {
    const odd = session({
      sets: [
        { exercise: 'Zercher Hold', kind: 'working', load: null, reps: null, rir: null },
        { exercise: 'zercher  hold', kind: 'working', load: null, reps: 3, rir: null },
        { exercise: 'Zercher Carry', kind: 'working', load: null, reps: 3, rir: null },
        { exercise: 'Squat (Barbell)', kind: 'working', load: null, reps: 3, rir: null },
      ],
    })
    const auto = planImport([odd], base())
    expect(auto.preview.exercises).toEqual([
      { source: 'Zercher Hold', exerciseId: null, create: true },
      { source: 'Zercher Carry', exerciseId: null, create: true },
      { source: 'Squat (Barbell)', exerciseId: null, create: true },
    ])
    const created = args(auto.mutations, 'createExercise')
    expect(created.map((e) => e.name)).toEqual(['Zercher Hold', 'Zercher Carry', 'Squat (Barbell)'])
    for (const exercise of created) expect(() => exerciseInput.parse(exercise)).not.toThrow()
    // Unknown reps and loads stay null, never 0.
    expect(args(auto.mutations, 'logSet')[0]).toMatchObject({ load: null, reps: null })

    const mapped = planImport([odd], {
      ...base(),
      mapping: {
        'Zercher Carry': { sameAs: 'Zercher Hold' },
        'Squat (Barbell)': { exerciseId: 'Barbell_Squat' },
      },
    })
    expect(mapped.preview.exercises).toEqual([
      { source: 'Zercher Hold', exerciseId: null, create: true },
      { source: 'Zercher Carry', exerciseId: null, create: true, sameAs: 'Zercher Hold' },
      { source: 'Squat (Barbell)', exerciseId: 'Barbell_Squat', create: false },
    ])
    const [hold] = args(mapped.mutations, 'createExercise')
    expect(args(mapped.mutations, 'createExercise')).toHaveLength(1)
    expect(args(mapped.mutations, 'logSet').map((s) => s.exerciseId)).toEqual([
      hold?.id,
      hold?.id,
      hold?.id,
      'Barbell_Squat',
    ])
    // Exercises are created before the workouts that use them.
    expect(mapped.mutations.map((m) => m.name)).toEqual([
      'createExercise',
      'startWorkout',
      'logSet',
      'logSet',
      'logSet',
      'logSet',
    ])
  })

  it('per-hand loads are not doubled and no bar mass is added', () => {
    const dumbbells = session({
      sets: [
        {
          exercise: 'Dumbbell Bench Press',
          kind: 'working',
          load: { value: 30, unit: 'kg' },
          reps: 8,
          rir: null,
        },
        {
          exercise: 'Barbell Squat',
          kind: 'working',
          load: { value: 0, unit: 'lb' },
          reps: 5,
          rir: null,
        },
      ],
    })
    const loads = args(planImport([dumbbells], base()).mutations, 'logSet').map((s) => s.load)
    expect(loads).toEqual([
      { value: 30, unit: 'kg' },
      { value: 0, unit: 'lb' },
    ])
  })

  it('a per-date offset follows a DST change', () => {
    const offsetMinutes = (date: string) => (date < '2026-11-01' ? -240 : -300)
    const sessions = [
      session({ sourceKey: 'a', date: '2026-10-31' }),
      session({ sourceKey: 'b', date: '2026-11-02' }),
    ]
    const started = args(
      planImport(sessions, { ...base(), offsetMinutes }).mutations,
      'startWorkout',
    )
    expect(started.map((w) => w.startedAt)).toEqual([
      '2026-10-31T18:30:00-04:00',
      '2026-11-02T18:30:00-05:00',
    ])
  })

  it('empty input plans nothing', () => {
    expect(planImport([], base())).toEqual({
      preview: { new: 0, duplicate: 0, conflict: 0, conflicts: [], exercises: [] },
      mutations: [],
    })
  })
})

describe('planImport load meaning', () => {
  const set = (exercise: string, loadMeans?: 'each' | 'total') => ({
    exercise,
    kind: 'working' as const,
    load: { value: 10, unit: 'kg' as const },
    reps: 10,
    rir: null,
    ...(loadMeans === undefined ? {} : { loadMeans }),
  })

  it('a new custom exercise records loads per hand only when every source set says so', () => {
    const { mutations } = planImport(
      [
        session({
          sets: [set('Zebra Curl', 'each'), set('Zebra Curl', 'each'), set('Odd Press', 'each')],
        }),
        session({
          sourceKey: 'other',
          date: '2026-11-03',
          sets: [set('Odd Press'), set('Plain Row', 'total')],
        }),
      ],
      base(),
    )
    const created = args(mutations, 'createExercise')
    expect(created.map((c) => [c.name, c.loadMeans])).toEqual([
      ['Zebra Curl', 'each'],
      ['Odd Press', undefined],
      ['Plain Row', undefined],
    ])
    for (const c of created) expect(() => exerciseInput.parse(c)).not.toThrow()
  })
})

describe('per-item offsets', () => {
  it('the offset callback gets each item with its own local wall time', () => {
    const calls: string[] = []
    const a = session({ sourceKey: 'a', startTime: null, endTime: null })
    const b = session({ sourceKey: 'b', startTime: '01:30', endTime: null })
    const started = args(
      planImport([a, b], {
        ...base(),
        offsetMinutes: (date, time, item) => {
          calls.push(`${date} ${time} ${item?.sourceKey}`)
          return item?.sourceKey === 'a' ? 60 : -300
        },
      }).mutations,
      'startWorkout',
    )
    expect(calls).toEqual(['2026-11-02 12:00 a', '2026-11-02 01:30 b'])
    expect(started.map((w) => w.startedAt)).toEqual([
      '2026-11-02T12:00:00+01:00',
      '2026-11-02T01:30:00-05:00',
    ])
    const seen: string[] = []
    planWeighIns([{ day: '2026-11-02', load: { value: 80, unit: 'kg' }, time: '06:45' }], {
      existingDays: new Set(),
      newId: idGenerator(),
      offsetMinutes: (date, time) => {
        seen.push(`${date} ${time}`)
        return 0
      },
    })
    expect(seen).toEqual(['2026-11-02 06:45'])
  })
})

describe('planWeighIns', () => {
  it('plans one manual weigh-in per new day and leaves existing days alone', () => {
    const plan = planWeighIns(
      [
        { day: '2026-11-01', load: { value: 80.5, unit: 'kg' }, time: '07:15' },
        { day: '2026-11-02', load: { value: 177, unit: 'lb' }, time: null },
        { day: '2026-11-03', load: { value: 80, unit: 'kg' }, time: null },
      ],
      {
        existingDays: new Set(['2026-11-03']),
        newId: idGenerator(),
        offsetMinutes: (day) => (day === '2026-11-01' ? -240 : -300),
      },
    )
    expect(plan.new).toBe(2)
    expect(plan.existing).toBe(1)
    expect(plan.mutations).toEqual([
      {
        name: 'setWeighIn',
        args: {
          id: '01900000-0000-7000-8000-000000000001',
          day: '2026-11-01',
          load: { value: 80.5, unit: 'kg' },
          measuredAt: '2026-11-01T07:15:00-04:00',
          source: 'manual',
        },
      },
      {
        name: 'setWeighIn',
        args: {
          id: '01900000-0000-7000-8000-000000000002',
          day: '2026-11-02',
          load: { value: 177, unit: 'lb' },
          measuredAt: '2026-11-02T12:00:00-05:00',
          source: 'manual',
        },
      },
    ])
    for (const m of plan.mutations) expect(() => weighInRow.parse(m.args)).not.toThrow()
  })
})
