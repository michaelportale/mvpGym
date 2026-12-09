import { describe, expect, it } from 'vitest'
import { estimate1RM } from './e1rm.ts'
import type { Exercise } from './exercise.ts'
import { exerciseHistory, HISTORY_SESSIONS } from './exercise-history.ts'
import type { Load, SetLog, Workout } from './workout.ts'

const exercise = (id: string, over: Partial<Exercise> = {}): Exercise => ({
  id,
  name: id,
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
  [exercise('squat'), exercise('dip', { loadKind: 'assisted', equipment: 'machine' })].map((e) => [
    e.id,
    e,
  ]),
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
  const startedAt = `2026-10-${String(day).padStart(2, '0')}T10:00:00Z`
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

describe('exerciseHistory', () => {
  it('is null with no history or an unknown exercise', () => {
    expect(exerciseHistory('squat', [], lookup)).toBeNull()
    expect(exerciseHistory('gone', [workout(1, [set('gone', kg(10), 5)])], lookup)).toBeNull()
  })

  it('exerciseHistory excludes warmups and unfinished sets', () => {
    const history = exerciseHistory(
      'squat',
      [
        workout(1, [
          set('squat', kg(200), 1, { kind: 'warmup' }),
          set('squat', kg(150), 3, { completedAt: null }),
          set('squat', kg(100), 5),
        ]),
        workout(2, [set('squat', kg(300), 1, { kind: 'warmup' })]),
        workout(3, [set('squat', kg(180), 2)], { endedAt: null }),
      ],
      lookup,
    )
    expect(history?.best).toMatchObject({ kind: 'load', kg: 100, reps: 5 })
    expect(history?.sessions.map((s) => [s.workoutId, s.sets.map((x) => x.reps)])).toEqual([
      ['w1', [5]],
    ])
    expect(history?.last?.workoutId).toBe('w1')
  })

  it('exerciseHistory lists ten sessions newest first and charts all', () => {
    const workouts = Array.from({ length: 12 }, (_, i) =>
      workout(i + 1, [set('squat', kg(100 + i), 5)]),
    )
    const history = exerciseHistory('squat', workouts, lookup)
    expect(HISTORY_SESSIONS).toBe(10)
    expect(history?.sessions.map((s) => s.workoutId)).toEqual(
      Array.from({ length: 10 }, (_, i) => `w${12 - i}`),
    )
    expect(history?.last?.workoutId).toBe('w12')
    expect(history?.chart.top.map((p) => p.workoutId)).toEqual(workouts.map((w) => w.id))
    expect(history?.chart.top.map((p) => p.value)).toEqual(workouts.map((_, i) => 100 + i))
    expect(history?.chart.e1rm.at(-1)?.value).toBeCloseTo(estimate1RM(111, 5) ?? Number.NaN)
  })

  it('exerciseHistory marks the first session reaching the best as PR once', () => {
    const history = exerciseHistory(
      'squat',
      [
        workout(1, [set('squat', kg(100), 5)]),
        workout(2, [set('squat', kg(120), 3)]),
        workout(3, [set('squat', kg(120), 3)]),
        workout(4, [set('squat', kg(110), 5)]),
      ],
      lookup,
    )
    expect(history?.sessions.map((s) => [s.workoutId, s.pr])).toEqual([
      ['w4', false],
      ['w3', false],
      ['w2', true],
      ['w1', false],
    ])
    expect(history?.chart.top.filter((p) => p.pr)).toHaveLength(1)
  })

  it('the PR session holds the best set, so equal weight with more reps takes it', () => {
    const history = exerciseHistory(
      'squat',
      [workout(1, [set('squat', kg(120), 3)]), workout(2, [set('squat', kg(120), 5)])],
      lookup,
    )
    expect(history?.best).toMatchObject({ kind: 'load', kg: 120, reps: 5 })
    expect(history?.sessions.map((s) => [s.workoutId, s.pr])).toEqual([
      ['w2', true],
      ['w1', false],
    ])
    expect(history?.chart.top.map((p) => [p.workoutId, p.pr])).toEqual([
      ['w1', false],
      ['w2', true],
    ])
  })

  it('best set is the heaviest with most reps breaking a tie', () => {
    const history = exerciseHistory(
      'squat',
      [
        workout(1, [set('squat', kg(120), 3)]),
        workout(2, [set('squat', kg(120), 5), set('squat', kg(100), 10)]),
      ],
      lookup,
    )
    expect(history?.best).toMatchObject({ kind: 'load', kg: 120, reps: 5 })
  })

  it('best set for assisted is least assistance', () => {
    const history = exerciseHistory(
      'dip',
      [
        workout(1, [set('dip', kg(40), 8)]),
        workout(2, [set('dip', kg(20), 6), set('dip', kg(30), 10)]),
      ],
      lookup,
    )
    expect(history?.best).toMatchObject({ kind: 'assisted', kg: 20, reps: 6 })
    expect(history?.chart.e1rm).toEqual([])
    expect(history?.sessions.find((s) => s.pr)?.workoutId).toBe('w2')
  })
})

describe('exercise history per machine (step 3e)', () => {
  const press = exercise('press', { equipment: 'machine' })
  const find = (id: string) => (id === 'press' ? press : lookup(id))
  const workouts = [
    workout(1, [set('press', kg(200), 5, { stationId: 'a' })]),
    workout(2, [set('press', kg(60), 5, { stationId: 'b' })]),
    workout(3, [set('press', kg(65), 5, { stationId: 'b' })]),
  ]

  it('reads one machine at a time, the newest by default, and lists the others', () => {
    const history = exerciseHistory('press', workouts, find)
    expect(history?.machine).toBe('b')
    expect(history?.machines).toEqual(['b', 'a'])
    expect(history?.best).toMatchObject({ kg: 65 })
    expect(history?.chart.top.map((p) => p.value)).toEqual([60, 65])
    expect(history?.last.workoutId).toBe('w3')
  })

  it('a chosen machine filters the best, the sessions and the chart', () => {
    const history = exerciseHistory('press', workouts, find, undefined, 'a')
    expect(history?.machine).toBe('a')
    expect(history?.best).toMatchObject({ kg: 200 })
    expect(history?.sessions.map((s) => s.workoutId)).toEqual(['w1'])
    // A machine without history falls back to the default.
    expect(exerciseHistory('press', workouts, find, undefined, 'gone')?.machine).toBe('b')
  })

  it('no-station sets come first when there are any; a free weight has no filter', () => {
    const mixed = [...workouts, workout(4, [set('press', kg(40), 5)])]
    expect(exerciseHistory('press', mixed, find)?.machine).toBeNull()
    const squat = exerciseHistory('squat', [workout(1, [set('squat', kg(100), 5)])], find)
    expect(squat?.machines).toEqual([])
    expect(squat?.machine).toBeNull()
  })
})
