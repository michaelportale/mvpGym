import { describe, expect, it } from 'vitest'
import { bestE1RM } from './e1rm.ts'
import type { Exercise, LoadKind, Muscle } from './exercise.ts'
import { checkSet } from './plausibility.ts'
import { recommendProgression } from './progression.ts'
import { exercisePRs } from './prs.ts'
import type { RoutineItem } from './routine.ts'
import { KG_PER_LB, toKg } from './units.ts'
import {
  sessionVolumeKg,
  type VolumeExercise,
  type VolumeSet,
  volumeLoadKg,
  weeklyMuscleSets,
  workoutVolumeKg,
} from './volume.ts'
import type { Load, SetLog, Workout } from './workout.ts'

const kg = (value: number): Load => ({ value, unit: 'kg' })
const lb = (value: number): Load => ({ value, unit: 'lb' })
const DONE = '2026-12-01T10:30:00Z'

const vset = (
  load: Load | null,
  reps: number | null,
  over: Partial<VolumeSet> = {},
): VolumeSet => ({
  exerciseId: 'x',
  kind: 'working',
  load,
  reps,
  completedAt: DONE,
  ...over,
})

const vex = (
  loadKind: LoadKind = 'external',
  over: Partial<VolumeExercise> = {},
): VolumeExercise => ({ loadKind, perSide: false, ...over })

describe('workoutVolumeKg', () => {
  it('workoutVolumeKg sums working sets in kg and excludes warm-ups', () => {
    const sets = [vset(kg(100), 5), vset(kg(100), 5), vset(kg(200), 5, { kind: 'warmup' })]
    expect(workoutVolumeKg(sets)).toEqual({ kg: 1000, partial: false })
  })

  it('workoutVolumeKg converts lb sets to kg', () => {
    expect(workoutVolumeKg([vset(lb(100), 10)]).kg).toBeCloseTo(1000 * KG_PER_LB, 9)
  })

  it('workoutVolumeKg reports partial when a working set has no load', () => {
    expect(workoutVolumeKg([vset(kg(100), 5), vset(null, 5)])).toEqual({ kg: 500, partial: true })
    expect(workoutVolumeKg([vset(kg(100), null)])).toEqual({ kg: 0, partial: true })
    expect(workoutVolumeKg([])).toEqual({ kg: 0, partial: false })
  })

  it('volume counts done working sets only', () => {
    const sets = [vset(kg(100), 5), vset(kg(100), 5, { completedAt: null })]
    expect(workoutVolumeKg(sets).kg).toBe(500)
  })

  it('volume counts both sides', () => {
    // A per-side set is a left and a right row; each row counts once (S17).
    const sets = [vset(kg(20), 8), vset(kg(20), 7)]
    expect(workoutVolumeKg(sets, () => vex('external', { perSide: true })).kg).toBe(300)
  })

  it('an unloaded bodyweight set is not partial when the exercise is known', () => {
    expect(workoutVolumeKg([vset(null, 10)], () => vex('bodyweight'))).toEqual({
      kg: 0,
      partial: false,
    })
  })
})

describe('sessionVolumeKg', () => {
  it('dumbbell each loads count twice on bilateral exercises and once on one-arm exercises', () => {
    const sets = [vset(kg(20), 10)]
    expect(sessionVolumeKg({ sets }, () => vex('external', { loadMeans: 'each' }))).toBe(400)
    expect(
      sessionVolumeKg({ sets }, () => vex('external', { loadMeans: 'each', perSide: true })),
    ).toBe(200)
    expect(sessionVolumeKg({ sets }, () => vex('external', { loadMeans: 'total' }))).toBe(200)
    expect(sessionVolumeKg({ sets }, () => vex())).toBe(200)
  })

  it("a set's own load meaning wins over the exercise's", () => {
    const each = vex('external', { loadMeans: 'each' })
    expect(sessionVolumeKg({ sets: [vset(kg(20), 10, { loadMeans: 'total' })] }, () => each)).toBe(
      200,
    )
    expect(sessionVolumeKg({ sets: [vset(kg(20), 10, { loadMeans: 'each' })] }, () => vex())).toBe(
      400,
    )
    expect(sessionVolumeKg({ sets: [vset(kg(20), 10, { loadMeans: null })] }, () => each)).toBe(400)
  })

  it('drops and bursts add to volume', () => {
    const sets = [
      vset(kg(100), 5),
      vset(kg(80), 4, { kind: 'drop' }),
      vset(kg(100), 2, { kind: 'burst' }),
    ]
    expect(sessionVolumeKg({ sets }, () => vex())).toBe(500 + 320 + 200)
  })

  it('assisted loads add no volume', () => {
    expect(sessionVolumeKg({ sets: [vset(kg(30), 8)] }, () => vex('assisted'))).toBe(0)
    expect(volumeLoadKg(vset(kg(30), 8), vex('assisted'))).toBeNull()
  })

  it('a heavy warm-up moves no PR, e1RM, progression read or volume', () => {
    const squat: Exercise = {
      id: 'squat',
      name: 'Squat',
      equipment: 'barbell',
      primary: ['quads'],
      secondary: [],
      mechanic: 'compound',
      loadKind: 'external',
      perSide: false,
      instructions: [],
      images: [],
      source: 'custom',
    }
    const working = (id: string): SetLog => ({
      id,
      exerciseId: 'squat',
      kind: 'working',
      load: kg(100),
      reps: 5,
      rir: null,
      completedAt: DONE,
    })
    const heavyWarmup: SetLog = { ...working('wu'), kind: 'warmup', load: kg(300) }
    const mk = (sets: SetLog[]): Workout => ({
      id: 'w1',
      routineId: null,
      startedAt: '2026-12-01T10:00:00Z',
      endedAt: '2026-12-01T11:00:00Z',
      name: null,
      note: null,
      sets,
    })
    const base = [working('a'), working('b'), working('c')]
    const plain = mk(base)
    const withWarmup = mk([heavyWarmup, ...base])
    const item: RoutineItem = {
      id: 'ri',
      exerciseId: 'squat',
      targetSets: 3,
      reps: { min: 5, max: 5 },
      targetRir: null,
      restSeconds: null,
      progression: { kind: 'linear', step: kg(2.5), deload: null },
      note: null,
    }
    expect(exercisePRs([withWarmup], squat)).toEqual(exercisePRs([plain], squat))
    expect(bestE1RM(withWarmup.sets, squat)).toEqual(bestE1RM(plain.sets, squat))
    expect(recommendProgression(item, squat, [withWarmup])).toEqual(
      recommendProgression(item, squat, [plain]),
    )
    const entry = { exerciseId: 'squat', load: kg(140), reps: 5 }
    expect(checkSet(entry, { prescribed: null, workouts: [withWarmup], exercise: squat })).toEqual(
      checkSet(entry, { prescribed: null, workouts: [plain], exercise: squat }),
    )
    expect(sessionVolumeKg(withWarmup, () => squat)).toBe(sessionVolumeKg(plain, () => squat))
  })
})

describe('weeklyMuscleSets', () => {
  const muscles = new Map<string, { primary: Muscle[]; secondary: Muscle[] }>([
    ['bench', { primary: ['chest'], secondary: ['triceps', 'shoulders'] }],
    ['row', { primary: ['middle_back', 'lats'], secondary: ['biceps'] }],
  ])
  const lookup = (id: string) => muscles.get(id)
  // 2026-12-07 is a Monday; 2026-12-06 is a Sunday.
  const workouts = [
    { id: 'sun', startedAt: '2026-12-06T10:00:00Z' },
    { id: 'mon', startedAt: '2026-12-07T10:00:00Z' },
    { id: 'next', startedAt: '2026-12-14T10:00:00Z' },
  ]
  const set = (workoutId: string, exerciseId: string, over: Partial<VolumeSet> = {}) => ({
    ...vset(kg(50), 8, { exerciseId, ...over }),
    workoutId,
  })
  const sets = [
    set('mon', 'bench'),
    set('mon', 'bench'),
    set('mon', 'bench', { kind: 'warmup' }),
    set('mon', 'bench', { completedAt: null }),
    set('mon', 'row'),
    set('sun', 'bench'),
    set('next', 'row'),
  ]
  const now = Date.parse('2026-12-09T12:00:00Z')

  it('weeklyMuscleSets counts primary as 1 and secondary as 0.5, excluding warm-ups', () => {
    expect(weeklyMuscleSets(workouts, sets, { weekStart: 'monday', now, lookup })).toEqual({
      chest: 2,
      triceps: 1,
      shoulders: 1,
      middle_back: 1,
      lats: 1,
      biceps: 0.5,
    })
  })

  it('weeklyMuscleSets respects a sunday week start', () => {
    expect(weeklyMuscleSets(workouts, sets, { weekStart: 'sunday', now, lookup })).toEqual({
      chest: 3,
      triceps: 1.5,
      shoulders: 1.5,
      middle_back: 1,
      lats: 1,
      biceps: 0.5,
    })
  })

  it('places workouts in local weeks using the offset', () => {
    // 2026-12-07T02:00Z is still Sunday evening at UTC-5, so it belongs to the previous week.
    const late = [{ id: 'mon', startedAt: '2026-12-07T02:00:00Z' }]
    expect(
      weeklyMuscleSets(late, [set('mon', 'bench')], {
        weekStart: 'monday',
        now,
        lookup,
        utcOffsetMinutes: -300,
      }),
    ).toEqual({})
  })
})

describe('volumeLoadKg load meaning', () => {
  const lb = (value: number) => ({ value, unit: 'lb' as const })
  const set = (load: { value: number; unit: 'lb' | 'kg' } | null) => ({
    exerciseId: 'x',
    kind: 'working' as const,
    load,
    reps: 1,
    completedAt: '2026-12-01T12:00:00Z',
  })
  const ex = (loadMeans: 'each' | 'total', perSide: boolean) => ({
    loadKind: 'external' as const,
    perSide,
    loadMeans,
  })

  it('each doubles volume on a bilateral lift and not on a one-arm lift', () => {
    expect(volumeLoadKg(set(lb(20)), ex('each', false))).toBe(2 * toKg(20, 'lb'))
    expect(volumeLoadKg(set(lb(20)), ex('each', true))).toBe(toKg(20, 'lb'))
    expect(volumeLoadKg(set(lb(20)), ex('total', false))).toBe(toKg(20, 'lb'))
  })

  it('is null for an unknown load and 0 for a zero load', () => {
    expect(volumeLoadKg(set(null), ex('each', false))).toBeNull()
    expect(volumeLoadKg(set({ value: 0, unit: 'kg' }), ex('each', false))).toBe(0)
  })
})
