import { describe, expect, it } from 'vitest'
import type { Equipment, Exercise, MovementRole, Muscle } from './exercise.ts'
import { RELATED_ROLES, rankReplacements } from './replacements.ts'
import type { SetLog, Workout } from './workout.ts'

function ex(
  id: string,
  primary: Muscle[],
  role: MovementRole | null,
  equipment: Equipment = 'machine',
  name = id,
): Exercise {
  return {
    id,
    name,
    equipment,
    primary,
    secondary: [],
    mechanic: null,
    loadKind: 'external',
    perSide: false,
    role,
    instructions: [],
    images: [],
    source: 'custom',
  }
}

const bench = ex('bench', ['chest'], 'horizontal_push', 'barbell')
const dbPress = ex('db-press', ['chest'], 'horizontal_push', 'dumbbell')
const machinePress = ex('machine-press', ['chest'], 'horizontal_push', 'machine')
const fly = ex('fly', ['chest'], 'chest_fly', 'machine')
const dip = ex('dip', ['chest', 'triceps'], 'vertical_pull', 'bodyweight')
const mystery = ex('mystery', ['chest'], null, 'machine')
const curl = ex('curl', ['biceps'], 'elbow_flexion', 'dumbbell')

const opts = { workouts: [], stations: [], excludedStationIds: [] }

let seq = 0
function session(exerciseId: string, overrides: Partial<Workout> = {}, sets?: SetLog[]): Workout {
  const id = `w${seq++}`
  return {
    id,
    routineId: null,
    startedAt: '2026-12-01T10:00:00Z',
    endedAt: '2026-12-01T11:00:00Z',
    name: null,
    note: null,
    sets: sets ?? [
      {
        id: `${id}-s`,
        exerciseId,
        kind: 'working',
        load: null,
        reps: 8,
        rir: null,
        completedAt: '2026-12-01T10:10:00Z',
      },
    ],
    ...overrides,
  }
}

describe('rankReplacements', () => {
  it('same-role same-muscle ranks above same-muscle different-role', () => {
    const ranked = rankReplacements(bench, [dip, fly, dbPress, bench], opts)
    expect(ranked.map((r) => [r.exerciseId, r.tier])).toEqual([
      ['db-press', 1],
      ['fly', 2],
      ['dip', 3],
    ])
    expect(ranked[0]?.reasons).toEqual([
      { code: 'same_role', role: 'horizontal_push' },
      { code: 'same_primary', muscles: ['chest'] },
    ])
  })

  it('a fly is offered for a press with a different-movement reason, never equivalent', () => {
    const [ranked] = rankReplacements(bench, [fly], opts)
    expect(ranked?.tier).not.toBe(1)
    expect(ranked?.reasons).toContainEqual({
      code: 'different_movement',
      from: 'horizontal_push',
      to: 'chest_fly',
    })
    expect(ranked?.reasons.some((reason) => reason.code === 'same_role')).toBe(false)
    expect(RELATED_ROLES.horizontal_push).toContain('chest_fly')
    expect(RELATED_ROLES.chest_fly).toContain('horizontal_push')
    for (const [from, related] of Object.entries(RELATED_ROLES) as [
      MovementRole,
      MovementRole[],
    ][]) {
      for (const to of related) expect(RELATED_ROLES[to], `${to} -> ${from}`).toContain(from)
    }
  })

  it('unknown role ranks below verified matches', () => {
    const ranked = rankReplacements(bench, [mystery, dip], opts)
    expect(ranked.map((r) => [r.exerciseId, r.tier])).toEqual([
      ['dip', 3],
      ['mystery', 4],
    ])
    expect(ranked[1]?.reasons[0]).toEqual({ code: 'role_unknown' })
    // An unknown source role puts every candidate in the unknown tier.
    expect(rankReplacements(mystery, [bench], opts).map((r) => r.tier)).toEqual([4])
  })

  it('prior use counts distinct completed sessions only', () => {
    const workouts = [
      session('machine-press'),
      session('machine-press'),
      // Warm-up only, unfinished, open and planned sessions do not count.
      session('machine-press', {}, [
        {
          id: 'wu',
          exerciseId: 'machine-press',
          kind: 'warmup',
          load: null,
          reps: 8,
          rir: null,
          completedAt: '2026-12-01T10:10:00Z',
        },
        {
          id: 'planned',
          exerciseId: 'machine-press',
          kind: 'working',
          load: null,
          reps: 8,
          rir: null,
          completedAt: null,
        },
      ]),
      session('machine-press', { endedAt: null }),
      session('db-press'),
    ]
    const ranked = rankReplacements(bench, [dbPress, machinePress], { ...opts, workouts })
    expect(ranked.map((r) => [r.exerciseId, r.uses])).toEqual([
      ['machine-press', 2],
      ['db-press', 1],
    ])
    expect(ranked[0]?.reasons).toContainEqual({ code: 'used', sessions: 2 })
  })

  it('ties break by stable id', () => {
    const a = ex('b-id', ['chest'], 'horizontal_push', 'machine', 'Same Name')
    const b = ex('a-id', ['chest'], 'horizontal_push', 'machine', 'Same Name')
    const c = ex('c-id', ['chest'], 'horizontal_push', 'machine', 'Another')
    expect(rankReplacements(bench, [a, b, c], opts).map((r) => r.exerciseId)).toEqual([
      'c-id',
      'a-id',
      'b-id',
    ])
  })

  it('no shared primary muscle is never ranked', () => {
    expect(rankReplacements(bench, [curl], opts)).toEqual([])
    expect(rankReplacements(bench, [], opts)).toEqual([])
  })

  const station = (id: string, name: string, exerciseIds: string[]) => ({ id, name, exerciseIds })

  it('excluded station removes an exercise only reachable there', () => {
    const stations = [station('s1', 'Plate press', ['machine-press'])]
    const ranked = rankReplacements(bench, [machinePress, dbPress], {
      ...opts,
      stations,
      excludedStationIds: ['s1'],
    })
    expect(ranked.map((r) => r.exerciseId)).toEqual(['db-press'])
  })

  it('excluded station keeps an exercise available at another station', () => {
    const stations = [
      station('s1', 'Plate press #1', ['machine-press']),
      station('s2', 'Plate press #2', ['machine-press']),
      station('s3', 'Bench rack', ['db-press']),
    ]
    const ranked = rankReplacements(bench, [machinePress, dbPress], {
      ...opts,
      stations,
      excludedStationIds: ['s1', 's3'],
    })
    expect(ranked.map((r) => [r.exerciseId, r.viaStationId])).toEqual([
      ['db-press', null],
      ['machine-press', 's2'],
    ])
  })
})
