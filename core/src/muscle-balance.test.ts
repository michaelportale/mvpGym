import { describe, expect, it } from 'vitest'
import type { Muscle } from './exercise.ts'
import { muscleBalance } from './muscle-balance.ts'
import type { SetLog, Workout } from './workout.ts'

const muscles: Record<string, { primary: Muscle[]; secondary: Muscle[] }> = {
  bench: { primary: ['chest'], secondary: ['triceps'] },
  row: { primary: ['middle_back'], secondary: ['biceps'] },
}
const lookup = (id: string) => muscles[id]

let n = 0
const set = (exerciseId: string, kind: SetLog['kind'], completedAt: string | null): SetLog => ({
  id: `s${n++}`,
  exerciseId,
  kind,
  load: { value: 60, unit: 'kg' },
  reps: 8,
  rir: null,
  completedAt,
})
const workout = (sets: SetLog[]): Workout => ({
  id: `w${n++}`,
  routineId: null,
  startedAt: '2026-12-01T10:00:00Z',
  endedAt: '2026-12-01T11:00:00Z',
  name: null,
  note: null,
  sets,
})
const AT = '2026-12-01T10:10:00Z'
const NOW = '2026-12-05T12:00:00Z'

describe('muscleBalance', () => {
  it('muscleBalance excludes warm-ups', () => {
    const balance = muscleBalance(
      [
        workout([
          set('bench', 'warmup', AT),
          set('bench', 'warmup', AT),
          set('bench', 'working', AT),
          set('row', 'warmup', AT),
        ]),
      ],
      lookup,
      { nowIso: NOW, days: 28 },
    )
    expect(balance.muscles.map((m) => [m.muscle, m.direct, m.secondary])).toEqual([
      ['chest', 1, 0],
      ['triceps', 0, 1],
    ])
  })

  it('ranks muscles by weighted sets with each share of the total, inside the window only', () => {
    const balance = muscleBalance(
      [
        workout([
          set('bench', 'working', AT),
          set('row', 'working', AT),
          set('row', 'working', AT),
        ]),
        workout([set('bench', 'working', '2026-10-01T10:00:00Z')]), // outside 28 days
        workout([set('row', 'working', null)]), // not done
      ],
      lookup,
      { nowIso: NOW, days: 28 },
    )
    expect(balance.days).toBe(28)
    expect(balance.muscles.map((m) => m.muscle)).toEqual([
      'middle_back',
      'chest',
      'biceps',
      'triceps',
    ])
    const total = balance.muscles.reduce((sum, m) => sum + m.weighted, 0)
    expect(balance.muscles.reduce((sum, m) => sum + m.share, 0)).toBeCloseTo(1, 9)
    expect(balance.muscles[0]?.share).toBeCloseTo(2 / total, 9)
  })

  it('reports sets whose exercise is unknown instead of guessing', () => {
    const balance = muscleBalance([workout([set('mystery', 'working', AT)])], lookup, {
      nowIso: NOW,
      days: 7,
    })
    expect(balance.muscles).toEqual([])
    expect(balance.unknown).toEqual({ sets: 1, exerciseIds: ['mystery'] })
  })
})
