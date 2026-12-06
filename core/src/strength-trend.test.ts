import { describe, expect, it } from 'vitest'
import { estimate1RM } from './e1rm.ts'
import type { Exercise } from './exercise.ts'
import { strengthTrend } from './strength-trend.ts'
import type { SetLog, Workout } from './workout.ts'

const exercise = (id: string, over: Partial<Exercise> = {}): Exercise => ({
  id,
  name: id.toUpperCase(),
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
    exercise('squat'),
    exercise('bench'),
    exercise('row'),
    exercise('press'),
    exercise('pullup', { loadKind: 'bodyweight' }),
  ].map((e) => [e.id, e]),
)
const lookup = (id: string) => library.get(id)

const NOW = Date.parse('2026-12-05T12:00:00Z')
const DAY = 86_400_000
let seq = 0
const set = (exerciseId: string, kg: number, over: Partial<SetLog> = {}): SetLog => ({
  id: `s${seq++}`,
  exerciseId,
  kind: 'working',
  load: { value: kg, unit: 'kg' },
  reps: 5,
  rir: null,
  completedAt: '2026-01-01T00:00:00Z',
  ...over,
})
const workout = (daysAgo: number, sets: SetLog[]): Workout => {
  const startedAt = new Date(NOW - daysAgo * DAY).toISOString()
  return {
    id: `w${seq++}`,
    routineId: null,
    startedAt,
    endedAt: startedAt,
    name: null,
    note: null,
    sets: sets.map((s) => ({ ...s, completedAt: s.completedAt === null ? null : startedAt })),
  }
}
const e1 = (kg: number) => estimate1RM(kg, 5) ?? 0

describe('strengthTrend', () => {
  it('strengthTrend lists lifts with two estimates in 8 weeks, most-trained first, capped at 3', () => {
    const workouts = [
      workout(50, [set('squat', 100), set('bench', 60), set('row', 50), set('press', 40)]),
      workout(30, [set('squat', 105), set('bench', 62), set('row', 52), set('press', 42)]),
      workout(20, [set('squat', 110), set('bench', 65), set('row', 55)]),
      workout(10, [set('squat', 112), set('bench', 66)]),
      workout(5, [set('squat', 115)]),
      workout(3, [set('pullup', 0, { load: null, reps: 10 })]),
      workout(2, [set('pullup', 0, { load: null, reps: 12 })]),
    ]
    const rows = strengthTrend(workouts, lookup, { now: NOW })
    expect(rows.map((r) => [r.exerciseId, r.sessions])).toEqual([
      ['squat', 5],
      ['bench', 4],
      ['row', 3],
    ])
    expect(rows[0]?.name).toBe('SQUAT')
    expect(rows[0]?.currentKg).toBe(e1(115))
    expect(rows[0]?.changeKg).toBeCloseTo(e1(115) - e1(100), 9)
    expect(strengthTrend(workouts, lookup, { now: NOW, limit: 10 })).toHaveLength(4)
  })

  it('strengthTrend ignores warm-ups and sets outside the window', () => {
    const workouts = [
      workout(60, [set('squat', 200)]),
      workout(20, [set('squat', 100), set('squat', 300, { kind: 'warmup' })]),
      workout(10, [set('squat', 110), set('squat', 300, { completedAt: null })]),
      workout(-1, [set('squat', 300)]),
      workout(15, [set('bench', 60)]),
    ]
    const rows = strengthTrend(workouts, lookup, { now: NOW })
    expect(rows).toEqual([
      {
        exerciseId: 'squat',
        name: 'SQUAT',
        sessions: 2,
        currentKg: e1(110),
        changeKg: e1(110) - e1(100),
      },
    ])
  })

  it('ignores unfinished workouts and is empty for no history', () => {
    const open = { ...workout(5, [set('squat', 100)]), endedAt: null }
    expect(strengthTrend([open, workout(4, [set('squat', 100)])], lookup, { now: NOW })).toEqual([])
    expect(strengthTrend([], lookup, { now: NOW })).toEqual([])
  })

  it('breaks a session tie by name', () => {
    const workouts = [
      workout(5, [set('row', 50), set('bench', 60)]),
      workout(4, [set('row', 50), set('bench', 60)]),
    ]
    expect(strengthTrend(workouts, lookup, { now: NOW }).map((r) => r.exerciseId)).toEqual([
      'bench',
      'row',
    ])
  })

  it('throws RangeError on a bad now, weeks or limit', () => {
    expect(() => strengthTrend([], lookup, { now: Number.NaN })).toThrow(RangeError)
    expect(() => strengthTrend([], lookup, { now: NOW, weeks: 0 })).toThrow(RangeError)
    expect(() => strengthTrend([], lookup, { now: NOW, limit: -1 })).toThrow(RangeError)
  })
})
