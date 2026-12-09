import { describe, expect, it } from 'vitest'
import { estimate1RM } from './e1rm.ts'
import type { Exercise } from './exercise.ts'
import { exerciseSeries, yourLifts } from './lift-history.ts'
import { toKg } from './units.ts'
import type { Load, SetLog, Workout } from './workout.ts'

const exercise = (id: string, name: string, over: Partial<Exercise> = {}): Exercise => ({
  id,
  name,
  equipment: 'barbell',
  primary: ['quads'],
  secondary: [],
  mechanic: 'compound',
  loadKind: 'external',
  perSide: false,
  instructions: [],
  images: [],
  source: 'custom',
  ...over,
})
const library = new Map(
  [
    exercise('squat', 'Squat'),
    exercise('bench', 'Bench Press'),
    exercise('curl', 'Curl'),
    exercise('pushup', 'Push-up', { loadKind: 'bodyweight' }),
    exercise('dip', 'Assisted Dip', { loadKind: 'assisted' }),
  ].map((e) => [e.id, e]),
)
const lookup = (id: string) => library.get(id)

let seq = 0
const kg = (value: number): Load => ({ value, unit: 'kg' })
const set = (exerciseId: string, load: Load | null, reps: number, over: Partial<SetLog> = {}) =>
  ({
    id: `s${seq++}`,
    exerciseId,
    kind: 'working',
    load,
    reps,
    rir: null,
    completedAt: 'done',
    ...over,
  }) satisfies SetLog
const workout = (day: number, sets: SetLog[], over: Partial<Workout> = {}): Workout => {
  const startedAt = `2026-11-${String(day).padStart(2, '0')}T10:00:00Z`
  return {
    id: `w${day}`,
    routineId: null,
    startedAt,
    endedAt: startedAt,
    name: null,
    note: null,
    sets: sets.map((s) => ({ ...s, completedAt: s.completedAt === null ? null : startedAt })),
    ...over,
  }
}

describe('yourLifts', () => {
  it('yourLifts orders by best load then name and labels unloaded work by reps', () => {
    const workouts = [
      workout(1, [set('squat', kg(100), 5), set('bench', kg(80), 5), set('curl', kg(80), 8)]),
      workout(2, [
        set('squat', kg(140), 3),
        set('squat', kg(140), 5),
        set('bench', kg(300), 1, { kind: 'warmup' }),
        set('pushup', null, 20),
        set('pushup', null, 25),
      ]),
    ]
    const rows = yourLifts(workouts, lookup)
    expect(rows.map((r) => r.exerciseId)).toEqual(['squat', 'bench', 'curl', 'pushup'])
    expect(rows[0]?.best).toEqual({ kind: 'load', load: kg(140), kg: 140, reps: 5 })
    expect(rows[1]?.best).toEqual({ kind: 'load', load: kg(80), kg: 80, reps: 5 })
    expect(rows[3]?.best).toEqual({ kind: 'reps', reps: 25 })
  })

  it('yourLifts ranks an assisted machine with less assistance as better', () => {
    const workouts = [
      workout(1, [set('dip', kg(40), 8), set('dip', kg(20), 6), set('squat', kg(60), 5)]),
      workout(2, [set('dip', kg(20), 8)]),
    ]
    const rows = yourLifts(workouts, lookup)
    expect(rows.map((r) => r.exerciseId)).toEqual(['squat', 'dip'])
    expect(rows[1]?.best).toEqual({ kind: 'assisted', load: kg(20), kg: 20, reps: 8 })
  })

  it('converts lb, skips undone sets, open workouts and unknown exercises', () => {
    const workouts = [
      workout(1, [
        set('bench', { value: 225, unit: 'lb' }, 5),
        set('squat', kg(100), 5),
        set('squat', kg(500), 5, { completedAt: null }),
        set('gone', kg(500), 5),
      ]),
      workout(2, [set('curl', kg(50), 5)], { endedAt: null }),
    ]
    const rows = yourLifts(workouts, lookup)
    expect(rows.map((r) => r.exerciseId)).toEqual(['bench', 'squat'])
    expect(rows[0]?.best).toMatchObject({ kind: 'load', kg: toKg(225, 'lb') })
    expect(yourLifts([], lookup)).toEqual([])
  })
})

describe('exerciseSeries', () => {
  const workouts = [
    workout(1, [set('squat', kg(100), 5), set('squat', kg(60), 5, { kind: 'warmup' })]),
    workout(2, [set('bench', kg(80), 5)]),
    workout(3, [set('squat', kg(120), 3), set('squat', kg(110), 8)]),
    workout(4, [set('squat', kg(120), 2)]),
    workout(5, [set('squat', kg(90), 5, { completedAt: null })]),
  ]

  it('exerciseSeries returns top-set and e1RM points per session and marks the PR session', () => {
    const top = exerciseSeries('squat', workouts, lookup, 'top')
    expect(top.map((p) => [p.workoutId, p.value, p.pr])).toEqual([
      ['w1', 100, false],
      ['w3', 120, true],
      ['w4', 120, false],
    ])
    expect(top[1]?.sets.map((s) => s.reps)).toEqual([3, 8])

    const e1rm = exerciseSeries('squat', workouts, lookup, 'e1rm')
    expect(e1rm.map((p) => [p.workoutId, p.value, p.pr])).toEqual([
      ['w1', estimate1RM(100, 5), false],
      ['w3', estimate1RM(110, 8), true],
      ['w4', estimate1RM(120, 2), false],
    ])
  })

  it('uses least assistance and reps for unloaded work, and no e1RM for them', () => {
    const history = [
      workout(1, [set('dip', kg(40), 8), set('pushup', null, 20)]),
      workout(2, [set('dip', kg(20), 6), set('pushup', null, 15)]),
    ]
    expect(exerciseSeries('dip', history, lookup, 'top').map((p) => [p.value, p.pr])).toEqual([
      [40, false],
      [20, true],
    ])
    expect(exerciseSeries('pushup', history, lookup, 'top').map((p) => [p.value, p.pr])).toEqual([
      [20, true],
      [15, false],
    ])
    expect(exerciseSeries('dip', history, lookup, 'e1rm')).toEqual([])
    expect(exerciseSeries('pushup', history, lookup, 'e1rm')).toEqual([])
  })

  it('is empty with no history or an unknown exercise', () => {
    expect(exerciseSeries('squat', [], lookup, 'top')).toEqual([])
    expect(exerciseSeries('gone', workouts, lookup, 'top')).toEqual([])
  })
})

describe('your lifts per machine (step 3e)', () => {
  const press = exercise('press', 'Chest Press', { equipment: 'machine' })
  const find = (id: string) => (id === 'press' ? press : lookup(id))
  const at = (stationId: string | null, load: number) => set('press', kg(load), 5, { stationId })

  it('the best counts no-station sets, never a heavier number from a machine', () => {
    const rows = yourLifts([workout(1, [at('a', 200)]), workout(2, [at(null, 80)])], find)
    expect(rows).toEqual([
      {
        exerciseId: 'press',
        name: 'Chest Press',
        best: { kind: 'load', load: kg(80), kg: 80, reps: 5 },
        stationId: null,
      },
    ])
  })

  it('with only machine sets, the best is the newest machine and names it', () => {
    const rows = yourLifts(
      [workout(1, [at('a', 200)]), workout(2, [at('b', 60), at('b', 70)])],
      find,
    )
    expect(rows[0]).toMatchObject({ best: { kg: 70 }, stationId: 'b' })
  })

  it('a free weight is one lift wherever it was logged', () => {
    const rows = yourLifts(
      [workout(1, [set('squat', kg(100), 5, { stationId: 'rack' }), set('squat', kg(120), 3)])],
      find,
    )
    expect(rows[0]).toMatchObject({ best: { kg: 120 }, stationId: null })
  })
})
