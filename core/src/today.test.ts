import { describe, expect, it } from 'vitest'
import type { Exercise } from './exercise.ts'
import { nextSessionLine, tallyLine, todaySummary } from './today.ts'
import type { SetLog, Workout } from './workout.ts'

const bench: Exercise = {
  id: 'bench',
  name: 'Bench',
  equipment: 'barbell',
  primary: ['chest'],
  secondary: [],
  mechanic: 'compound',
  loadKind: 'external',
  perSide: false,
  instructions: [],
  images: [],
  source: 'custom',
}
const lookup = (id: string) => (id === 'bench' ? bench : undefined)

let seq = 0
function set(kg: number, completedAt: string | null, kind: SetLog['kind'] = 'working'): SetLog {
  return {
    id: `s${seq++}`,
    exerciseId: 'bench',
    kind,
    load: { value: kg, unit: 'kg' },
    reps: 5,
    rir: null,
    completedAt,
  }
}
function workout(id: string, startedAt: string, endedAt: string | null, sets: SetLog[]): Workout {
  return { id, routineId: 'r1', startedAt, endedAt, name: 'Push', note: null, sets }
}

const TODAY = '2026-12-07'
const yesterday = workout('w0', '2026-12-06T10:00:00-05:00', '2026-12-06T11:00:00-05:00', [
  set(100, '2026-12-06T10:10:00-05:00'),
])

describe('todaySummary', () => {
  it('todaySummary counts only working sets finished today in local date', () => {
    // Starts before midnight, finishes after it: only the sets done today count.
    const late = workout('w1', '2026-12-06T23:30:00-05:00', '2026-12-07T00:45:00-05:00', [
      set(100, '2026-12-06T23:40:00-05:00'),
      set(40, '2026-12-07T00:05:00-05:00', 'warmup'),
      set(100, '2026-12-07T00:10:00-05:00'),
      set(100, '2026-12-07T00:20:00-05:00'),
      set(100, null),
    ])
    const summary = todaySummary([yesterday, late], TODAY, lookup, -300)
    expect(summary).not.toBeNull()
    expect(summary?.workingSets).toBe(2)
    expect(summary?.volumeKg).toBe(1000)
    expect(summary?.workouts).toEqual([
      { id: 'w1', routineId: 'r1', name: 'Push', durationS: 4500 },
    ])
  })

  it('todaySummary lists PR events from today', () => {
    const today = workout('w2', '2026-12-07T10:00:00-05:00', '2026-12-07T11:00:00-05:00', [
      set(110, '2026-12-07T10:10:00-05:00'),
    ])
    const summary = todaySummary([yesterday, today], TODAY, lookup, -300)
    expect(summary?.prs.map((pr) => [pr.workoutId, pr.metric]).sort()).toEqual([
      ['w2', 'e1rm'],
      ['w2', 'load'],
      ['w2', 'volume'],
    ])
    // Yesterday's first-ever sets are not today's PRs.
    expect(todaySummary([yesterday], '2026-12-06', lookup, -300)?.prs).toEqual([])
  })

  it('todaySummary counts a UTC-stamped workout on its local day', () => {
    // 01:30 UTC on the 8th is 20:30 on the 7th at UTC-5.
    const evening = workout('w4', '2026-12-08T01:30:00Z', '2026-12-08T02:30:00Z', [
      set(100, '2026-12-08T01:40:00Z'),
    ])
    expect(todaySummary([evening], TODAY, lookup, -300)?.workingSets).toBe(1)
    expect(todaySummary([evening], '2026-12-08', lookup, -300)).toBeNull()
  })

  it('todaySummary is empty with no workout today', () => {
    expect(todaySummary([], TODAY, lookup, -300)).toBeNull()
    expect(todaySummary([yesterday], TODAY, lookup, -300)).toBeNull()
    const open = workout('w3', '2026-12-07T10:00:00-05:00', null, [
      set(100, '2026-12-07T10:10:00-05:00'),
    ])
    expect(todaySummary([open], TODAY, lookup, -300)).toBeNull()
  })
})

describe('home lines', () => {
  const nameOf = (id: string) => ({ a: 'Push', b: 'Pull' })[id]
  const ctx = { today: TODAY, nameOf, hasRoutines: true }

  it('names the next session and its reason without NaN or undefined', () => {
    const cases: [Parameters<typeof nextSessionLine>[0], boolean, string, string][] = [
      [null, false, 'Make your first routine', ''],
      [null, true, 'Nothing scheduled', ''],
      [
        { routineId: 'a', reason: 'weekday', on: TODAY, doneToday: false },
        true,
        'Next: Push',
        'Today · Monday',
      ],
      [
        { routineId: 'a', reason: 'loop', on: TODAY, doneToday: false },
        true,
        'Next: Push',
        'Next in your rotation',
      ],
      [
        { routineId: 'b', reason: 'override', on: TODAY, doneToday: false },
        true,
        'Next: Pull',
        'Pinned for today',
      ],
      [
        { routineId: 'b', reason: 'override', on: '2026-12-10', doneToday: false },
        true,
        'Next: Pull',
        'Pinned for Thursday',
      ],
      [
        { routineId: 'b', reason: 'rest', on: '2026-12-10', doneToday: false },
        true,
        'Rest day. Next: Pull · Thursday',
        '',
      ],
      [
        { routineId: 'b', reason: 'rest', on: '2026-12-17', doneToday: true },
        true,
        'Done for today. Next: Pull · Thursday 17 Dec',
        '',
      ],
      [
        { routineId: 'gone', reason: 'loop', on: TODAY, doneToday: false },
        true,
        'Next: Untitled routine',
        'Next in your rotation',
      ],
    ]
    for (const [next, hasRoutines, title, detail] of cases) {
      const line = nextSessionLine(next, { ...ctx, hasRoutines })
      expect(line).toEqual({ title, detail })
      expect(JSON.stringify(line)).not.toMatch(/NaN|undefined|null/)
    }
  })

  it('tallyLine reads the week, the pass or trained days', () => {
    expect(tallyLine({ kind: 'week', trained: 3, planned: 5 })).toBe('3 of 5 this week')
    expect(tallyLine({ kind: 'week', trained: 0, planned: 0 })).toBe('Nothing planned this week')
    expect(tallyLine({ kind: 'week', trained: 2, planned: 0 })).toBe('2 days trained this week')
    expect(tallyLine({ kind: 'pass', done: 2, total: 3 })).toBe('2 of 3 this pass')
    expect(tallyLine({ kind: 'pass', done: 0, total: 0 })).toBe('Your rotation is empty')
    expect(tallyLine({ kind: 'none', trained: 1 })).toBe('1 day trained this week')
    expect(tallyLine({ kind: 'none', trained: 0 })).toBe('0 days trained this week')
  })
})
