import { describe, expect, it } from 'vitest'
import { estimate1RM } from './e1rm.ts'
import type { Exercise } from './exercise.ts'
import { exercisePRs, findPrEvents } from './prs.ts'
import { toKg } from './units.ts'
import type { Load, SetLog, Workout } from './workout.ts'

const mkExercise = (id: string, loadKind: Exercise['loadKind'] = 'external'): Exercise => ({
  id,
  name: id,
  equipment: loadKind === 'bodyweight' ? 'bodyweight' : 'barbell',
  primary: ['chest'],
  secondary: [],
  mechanic: 'compound',
  loadKind,
  perSide: false,
  instructions: [],
  images: [],
  source: 'custom',
})

const bench = mkExercise('bench', 'external')
const pullup = mkExercise('pullup', 'bodyweight')
const assisted = mkExercise('assisted-pullup', 'assisted')
const exercises = new Map<string, Exercise>([
  [bench.id, bench],
  [pullup.id, pullup],
  [assisted.id, assisted],
])
const lookup = (id: string) => exercises.get(id)

const kg = (value: number): Load => ({ value, unit: 'kg' })
const lb = (value: number): Load => ({ value, unit: 'lb' })

const mkSet = (
  id: string,
  exerciseId: string,
  load: Load | null,
  reps: number | null,
  completedAt: string | null = '2026-11-17T10:15:00Z',
  over: Partial<SetLog> = {},
): SetLog => ({
  id,
  exerciseId,
  kind: 'working',
  load,
  reps,
  rir: null,
  completedAt,
  ...over,
})

const mkWorkout = (
  id: string,
  startedAt: string,
  sets: SetLog[],
  endedAt: string | null = startedAt,
): Workout => ({
  id,
  routineId: null,
  startedAt,
  endedAt,
  name: null,
  note: null,
  sets,
})

describe('exercisePRs', () => {
  it('computes all-time e1RM, heaviest load, most reps, and best set volume across mixed units', () => {
    const w1 = mkWorkout('w1', '2026-11-01T10:00:00Z', [
      mkSet('s1', 'bench', kg(100), 5, '2026-11-01T10:10:00Z'),
      mkSet('s2', 'bench', kg(70), 15, '2026-11-01T10:15:00Z'), // > 12 reps: counts for reps & volume, not e1RM
    ])
    const w2 = mkWorkout('w2', '2026-11-08T10:00:00Z', [
      mkSet('s3', 'bench', lb(250), 2, '2026-11-08T10:10:00Z'), // ~113.4 kg heaviest load & highest e1RM
      mkSet('s4', 'bench', kg(300), 1, '2026-11-08T10:12:00Z', { kind: 'warmup' }),
      mkSet('s5', 'bench', kg(300), 1, null),
    ])
    const open = mkWorkout(
      'w3',
      '2026-11-15T10:00:00Z',
      [mkSet('s6', 'bench', kg(200), 5, '2026-11-15T10:10:00Z')],
      null,
    )

    const prs = exercisePRs([w2, open, w1], bench)
    const lb250Kg = toKg(250, 'lb')
    expect(prs.bestE1rm).toMatchObject({
      workoutId: 'w2',
      setId: 's3',
      kg: estimate1RM(lb250Kg, 2),
    })
    expect(prs.heaviestLoad).toMatchObject({
      workoutId: 'w2',
      setId: 's3',
      load: lb(250),
      kg: lb250Kg,
    })
    expect(prs.mostReps).toMatchObject({
      workoutId: 'w1',
      setId: 's2',
      reps: 15,
    })
    expect(prs.bestSetVolume).toMatchObject({
      workoutId: 'w1',
      setId: 's2',
      volumeKg: 1050,
    })
  })

  it('keeps the earliest set on ties', () => {
    const w1 = mkWorkout('w1', '2026-11-01T10:00:00Z', [
      mkSet('s1', 'bench', kg(100), 5, '2026-11-01T10:10:00Z'),
    ])
    const w2 = mkWorkout('w2', '2026-11-08T10:00:00Z', [
      mkSet('s2', 'bench', kg(100), 5, '2026-11-08T10:10:00Z'),
    ])
    const prs = exercisePRs([w2, w1], bench)
    expect(prs.bestE1rm?.setId).toBe('s1')
    expect(prs.heaviestLoad?.setId).toBe('s1')
    expect(prs.mostReps?.setId).toBe('s1')
    expect(prs.bestSetVolume?.setId).toBe('s1')
  })

  it('handles bodyweight and assisted load kinds cleanly', () => {
    const bwWorkout = mkWorkout('w1', '2026-11-01T10:00:00Z', [
      mkSet('s1', 'pullup', null, 12, '2026-11-01T10:10:00Z'),
      mkSet('s2', 'pullup', kg(15), 6, '2026-11-01T10:15:00Z'),
      mkSet('s3', 'assisted-pullup', lb(40), 10, '2026-11-01T10:20:00Z'),
    ])

    const bwPrs = exercisePRs([bwWorkout], pullup)
    expect(bwPrs.bestE1rm).toBeNull()
    expect(bwPrs.bestSetVolume).toBeNull()
    expect(bwPrs.heaviestLoad).toMatchObject({ setId: 's2', kg: 15 })
    expect(bwPrs.mostReps).toMatchObject({ setId: 's1', reps: 12 })

    const assistedPrs = exercisePRs([bwWorkout], assisted)
    expect(assistedPrs.bestE1rm).toBeNull()
    expect(assistedPrs.heaviestLoad).toBeNull()
    expect(assistedPrs.bestSetVolume).toBeNull()
    expect(assistedPrs.mostReps).toMatchObject({ setId: 's3', reps: 10 })
    expect(assistedPrs.leastAssistance).toMatchObject({ setId: 's3', kg: toKg(40, 'lb') })
    expect(bwPrs.leastAssistance).toBeNull()
  })

  it('assisted: least assistance is the record, and more reps count only at the same or less', () => {
    const w1 = mkWorkout('w1', '2026-11-01T10:00:00Z', [
      mkSet('s1', 'assisted-pullup', kg(40), 10, '2026-11-01T10:10:00Z'),
      mkSet('s2', 'assisted-pullup', kg(60), 15, '2026-11-01T10:12:00Z'), // more help: no reps PR
      mkSet('s3', 'assisted-pullup', null, 20, '2026-11-01T10:14:00Z'), // unknown help: ignored
    ])
    const w2 = mkWorkout('w2', '2026-11-08T10:00:00Z', [
      mkSet('s4', 'assisted-pullup', kg(30), 8, '2026-11-08T10:10:00Z'),
      mkSet('s5', 'assisted-pullup', kg(40), 11, '2026-11-08T10:12:00Z'),
    ])
    const prs = exercisePRs([w2, w1], assisted)
    expect(prs.leastAssistance).toMatchObject({ setId: 's4', kg: 30 })
    expect(prs.mostReps).toMatchObject({ setId: 's5', reps: 11 })
    expect(prs.heaviestLoad).toBeNull()
  })
})

describe('findPrEvents', () => {
  it('omits first-time baselines by default and emits one event per workout per metric', () => {
    const w1 = mkWorkout('w1', '2026-11-01T10:00:00Z', [
      mkSet('s1', 'bench', kg(100), 5, '2026-11-01T10:10:00Z'),
    ])
    const w2 = mkWorkout('w2', '2026-11-08T10:00:00Z', [
      // Both sets beat w1; only the best (s3) should be emitted per metric.
      mkSet('s2', 'bench', kg(105), 5, '2026-11-08T10:10:00Z'),
      mkSet('s3', 'bench', kg(110), 5, '2026-11-08T10:15:00Z'),
    ])
    const w3 = mkWorkout('w3', '2026-11-15T10:00:00Z', [
      // Ties w2: should emit nothing.
      mkSet('s4', 'bench', kg(110), 5, '2026-11-15T10:10:00Z'),
    ])

    const events = findPrEvents([w3, w1, w2], lookup)
    expect(
      events.map((e) => ({ workoutId: e.workoutId, setId: e.setId, metric: e.metric })),
    ).toEqual([
      { workoutId: 'w2', setId: 's3', metric: 'e1rm' },
      { workoutId: 'w2', setId: 's3', metric: 'load' },
      { workoutId: 'w2', setId: 's3', metric: 'volume' },
    ])
    expect(events[1]?.previousValue).toBe(100)
    expect(events[1]?.value).toBe(110)

    // Final event values agree with exercisePRs.
    const allTime = exercisePRs([w1, w2, w3], bench)
    expect(events.find((e) => e.metric === 'e1rm')?.value).toBe(allTime.bestE1rm?.kg)
    expect(events.find((e) => e.metric === 'load')?.value).toBe(allTime.heaviestLoad?.kg)
    expect(events.find((e) => e.metric === 'volume')?.value).toBe(allTime.bestSetVolume?.volumeKg)
  })

  it('includes baseline records when includeFirst is true and ignores unknown exercises', () => {
    const w1 = mkWorkout('w1', '2026-11-01T10:00:00Z', [
      mkSet('s1', 'pullup', null, 10, '2026-11-01T10:10:00Z'),
      mkSet('s2', 'unknown-id', kg(50), 5, '2026-11-01T10:12:00Z'),
    ])
    const events = findPrEvents([w1], lookup, { includeFirst: true })
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({
      exerciseId: 'pullup',
      metric: 'reps',
      value: 10,
      previousValue: null,
    })
  })

  it('assisted: less assistance is a PR, heavier assistance never is', () => {
    const w1 = mkWorkout('w1', '2026-11-01T10:00:00Z', [
      mkSet('s1', 'assisted-pullup', kg(40), 10, '2026-11-01T10:10:00Z'),
    ])
    const w2 = mkWorkout('w2', '2026-11-08T10:00:00Z', [
      // Heavier assistance, more reps: neither a load, an assistance nor a reps PR.
      mkSet('s2', 'assisted-pullup', kg(60), 14, '2026-11-08T10:10:00Z'),
    ])
    const w3 = mkWorkout('w3', '2026-11-15T10:00:00Z', [
      mkSet('s3', 'assisted-pullup', kg(60), 16, '2026-11-15T10:10:00Z'),
      // Same assistance as the record, more reps: a reps PR even after a bigger set above.
      mkSet('s4', 'assisted-pullup', kg(40), 11, '2026-11-15T10:12:00Z'),
    ])
    const w4 = mkWorkout('w4', '2026-11-22T10:00:00Z', [
      mkSet('s5', 'assisted-pullup', lb(55), 6, '2026-11-22T10:10:00Z'),
    ])
    const events = findPrEvents([w4, w3, w2, w1], lookup)
    expect(events.map((e) => [e.workoutId, e.setId, e.metric, e.value, e.previousValue])).toEqual([
      ['w3', 's4', 'reps', 11, 10],
      ['w4', 's5', 'assistance', toKg(55, 'lb'), 40],
    ])
    expect(events.some((e) => e.metric === 'load')).toBe(false)
  })
})
