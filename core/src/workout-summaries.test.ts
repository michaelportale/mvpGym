import { describe, expect, it } from 'vitest'
import type { Exercise } from './exercise.ts'
import type { SetLog, Workout } from './workout.ts'
import { listWorkoutSummaries, workoutIdsOn } from './workout-summaries.ts'

const bench: Exercise = {
  id: 'bench',
  name: 'Bench Press',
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

let n = 0
const set = (load: number, reps: number, kind: SetLog['kind'] = 'working'): SetLog => ({
  id: `s${n++}`,
  exerciseId: 'bench',
  kind,
  load: { value: load, unit: 'kg' },
  reps,
  rir: null,
  completedAt: '2026-11-01T10:10:00Z',
})
const workout = (
  id: string,
  startedAt: string,
  endedAt: string | null,
  sets: SetLog[],
): Workout => ({ id, routineId: null, startedAt, endedAt, name: id, note: null, sets })

const history = [
  workout('first', '2026-11-01T10:00:00+01:00', '2026-11-01T11:00:00+01:00', [
    set(20, 10, 'warmup'),
    set(100, 5),
  ]),
  workout('second', '2026-11-08T10:00:00+01:00', '2026-11-08T10:45:30+01:00', [
    set(105, 5),
    set(105, 4),
  ]),
  workout('open', '2026-11-09T18:00:00+01:00', null, [set(50, 10)]),
]

describe('listWorkoutSummaries', () => {
  it('lists newest first with duration, volume and the PRs each workout set', () => {
    const summaries = listWorkoutSummaries(history, lookup)
    expect(summaries.map((s) => s.id)).toEqual(['open', 'second', 'first'])
    const second = summaries[1]
    expect(second).toMatchObject({
      day: '2026-11-08',
      durationMinutes: 45.5,
      doneSets: 2,
      workingSets: 2,
      volumeKg: 105 * 5 + 105 * 4,
      volumePartial: false,
      exercises: [{ exerciseId: 'bench', name: 'Bench Press', workingSets: 2 }],
    })
    expect(second?.prs.map((p) => p.metric).sort()).toEqual(['e1rm', 'load', 'volume'])
    expect(summaries[2]?.prs).toEqual([]) // the first session sets a baseline, not a PR
    expect(summaries[0]).toMatchObject({ durationMinutes: null, finished: false })
  })

  it('excludes warm-ups from working sets and volume', () => {
    const first = listWorkoutSummaries(history, lookup).find((s) => s.id === 'first')
    expect(first).toMatchObject({ doneSets: 2, workingSets: 1, volumeKg: 500 })
  })
})

describe('workoutIdsOn', () => {
  it('returns every workout started on the local day, in start order', () => {
    const twice = [workout('evening', '2026-11-08T18:00:00+01:00', null, []), ...history]
    expect(workoutIdsOn(twice, '2026-11-08')).toEqual(['second', 'evening'])
    expect(workoutIdsOn(twice, '2026-11-10')).toEqual([])
  })
})
