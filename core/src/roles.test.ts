import { describe, expect, it } from 'vitest'
import { exerciseById } from './catalogue.ts'
import { type Exercise, MOVEMENT_ROLES } from './exercise.ts'
import { CATALOGUE_ROLES, roleOf, stationSupports, stationsFor } from './roles.ts'
import { assembleWorkouts } from './training-rows.ts'
import { exerciseInput } from './training-schemas.ts'

const CUSTOM = '01900000-0000-7000-8000-000000000001'
const custom = (role: unknown): Exercise =>
  ({
    id: CUSTOM,
    name: 'Landmine Press',
    equipment: 'barbell',
    primary: ['shoulders'],
    secondary: [],
    mechanic: 'compound',
    loadKind: 'external',
    perSide: false,
    role,
    instructions: [],
    images: [],
    source: 'custom',
  }) as Exercise

const station = (id: string, equipment: 'machine' | 'barbell', exerciseIds: string[]) => ({
  id,
  name: `Station ${id}`,
  maker: null,
  model: null,
  equipment,
  exerciseIds,
  loadConvention: 'total' as const,
})

describe('roleOf', () => {
  it('roleOf returns curated catalogue roles and null for unmapped', () => {
    const cases: [string, string | null][] = [
      ['Barbell_Bench_Press_-_Medium_Grip', 'horizontal_push'],
      ['Barbell_Squat', 'squat'],
      ['Romanian_Deadlift', 'hinge'],
      ['Pullups', 'vertical_pull'],
      ['Dumbbell_Flyes', 'chest_fly'],
      ['Rope_Climb', null],
    ]
    for (const [id, role] of cases) {
      const exercise = exerciseById(id)
      if (exercise === undefined) throw new Error(`missing ${id}`)
      expect(roleOf(exercise), id).toBe(role)
    }
  })

  it('every curated id is in the catalogue and maps to a known role', () => {
    for (const [id, role] of Object.entries(CATALOGUE_ROLES)) {
      expect(exerciseById(id), id).toBeDefined()
      expect(MOVEMENT_ROLES, id).toContain(role)
    }
  })

  it("roleOf prefers a custom exercise's own role", () => {
    expect(roleOf(custom('vertical_push'))).toBe('vertical_push')
    expect(roleOf(custom(null))).toBeNull()
    expect(roleOf(custom(undefined))).toBeNull()
    // A custom exercise reusing a catalogue id cannot happen, but a role always wins over the map.
    const bench = exerciseById('Barbell_Bench_Press_-_Medium_Grip') as Exercise
    expect(roleOf({ ...bench, role: 'other' })).toBe('other')
  })

  it('an invalid role parses as rejected not coerced', () => {
    const input = {
      id: CUSTOM,
      name: 'Landmine Press',
      equipment: 'barbell',
      primary: ['shoulders'],
      secondary: [],
      mechanic: 'compound',
      loadKind: 'external',
      perSide: false,
      instructions: [],
      images: [],
    }
    expect(exerciseInput.safeParse({ ...input, role: 'diagonal_push' }).success).toBe(false)
    expect(exerciseInput.parse(input).role).toBeNull()
    expect(roleOf(custom('diagonal_push'))).toBeNull()
  })
})

describe('stations', () => {
  const press = station('s1', 'machine', ['Machine_Bench_Press'])
  const rack = station('s2', 'barbell', ['Barbell_Squat', 'Barbell_Bench_Press_-_Medium_Grip'])

  it('station supports only its listed exercises', () => {
    expect(stationSupports(press, 'Machine_Bench_Press')).toBe(true)
    expect(stationSupports(press, 'Lying_Leg_Curls')).toBe(false)
    expect(stationsFor('Barbell_Squat', [press, rack]).map((s) => s.id)).toEqual(['s2'])
  })

  it('a broad equipment category never implies a station', () => {
    // Both are machine exercises, but the chest press station lists only the press.
    expect(stationsFor('Lying_Leg_Curls', [press])).toEqual([])
    // A barbell station does not support an unlisted barbell lift.
    expect(stationsFor('Romanian_Deadlift', [rack])).toEqual([])
    expect(stationsFor('Barbell_Squat', [])).toEqual([])
  })

  it('setRow keeps stationId through history assembly', () => {
    const workoutId = '01900000-0000-7000-8000-000000000010'
    const stationId = '01900000-0000-7000-8000-000000000020'
    const [workout] = assembleWorkouts(
      [
        {
          id: workoutId,
          routineId: null,
          startedAt: '2026-12-07T10:00:00-05:00',
          endedAt: '2026-12-07T11:00:00-05:00',
          name: null,
          note: null,
        },
      ],
      [
        {
          id: '01900000-0000-7000-8000-000000000011',
          workoutId,
          position: 0,
          exerciseId: 'Machine_Bench_Press',
          kind: 'working',
          load: { value: 50, unit: 'kg' },
          reps: 10,
          rir: null,
          completedAt: '2026-12-07T10:10:00-05:00',
          stationId,
        },
      ],
    )
    expect(workout?.sets[0]?.stationId).toBe(stationId)
  })
})
