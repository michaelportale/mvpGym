import { type E1rmOptions, estimate1RM } from './e1rm.ts'
import type { Exercise } from './exercise.ts'
import {
  compareWorkouts,
  isDone,
  isFinished,
  type Load,
  loadKg,
  type SetLog,
  type Workout,
} from './workout.ts'

/**
 * `assistance` is for assisted exercises (machine pull-ups, dips): the least assistance, where
 * lower is better. Their `load` is the assistance, so it never earns a `load` PR.
 */
export type PrMetric = 'e1rm' | 'load' | 'assistance' | 'reps' | 'volume'

export interface PrRecord {
  workoutId: string
  setId: string
  achievedAt: string
  load: Load | null
  reps: number
  rir: number | null
}

export interface E1rmPr extends PrRecord {
  kg: number
}

export interface LoadPr extends PrRecord {
  load: Load
  kg: number
}

export interface VolumePr extends PrRecord {
  load: Load
  volumeKg: number
}

export interface ExercisePRs {
  exerciseId: string
  bestE1rm: E1rmPr | null
  heaviestLoad: LoadPr | null
  /** Assisted exercises only: the least assistance (kg), on any number of reps. */
  leastAssistance: LoadPr | null
  /**
   * Most reps. On an assisted exercise a set must also use the same or less assistance than the
   * standing record, so more help never buys a reps PR; a set with no assistance logged is skipped.
   */
  mostReps: PrRecord | null
  bestSetVolume: VolumePr | null
}

export interface PrEvent {
  workoutId: string
  setId: string
  exerciseId: string
  metric: PrMetric
  value: number
  previousValue: number | null
  achievedAt: string
  load: Load | null
  reps: number
  rir: number | null
}

export type ExerciseLookup = (id: string) => Exercise | undefined

export interface PrOptions {
  e1rm?: E1rmOptions
  includeFirst?: boolean
}

const FLOAT_EPSILON = 1e-9

function emptyPRs(exerciseId: string): ExercisePRs {
  return {
    exerciseId,
    bestE1rm: null,
    heaviestLoad: null,
    leastAssistance: null,
    mostReps: null,
    bestSetVolume: null,
  }
}

function considerSet(
  target: ExercisePRs,
  workoutId: string,
  set: SetLog,
  exercise: Exercise,
  e1rmOptions?: E1rmOptions,
): void {
  if (!isDone(set) || set.kind !== 'working' || set.exerciseId !== exercise.id) return
  if (set.reps === null || !Number.isInteger(set.reps) || set.reps < 1) return
  if (set.completedAt === null) return

  const kg = loadKg(set.load)
  if (kg !== null && (!Number.isFinite(kg) || kg < 0)) return

  const base: PrRecord = {
    workoutId,
    setId: set.id,
    achievedAt: set.completedAt,
    load: set.load,
    reps: set.reps,
    rir: set.rir,
  }

  if (exercise.loadKind === 'assisted') {
    if (set.load === null || kg === null) return
    if (target.leastAssistance === null || kg < target.leastAssistance.kg - FLOAT_EPSILON) {
      target.leastAssistance = { ...base, load: set.load, kg }
    }
    const recordKg = target.mostReps === null ? null : loadKg(target.mostReps.load)
    if (
      target.mostReps === null ||
      (set.reps > target.mostReps.reps && recordKg !== null && kg <= recordKg + FLOAT_EPSILON)
    ) {
      target.mostReps = base
    }
    return
  }

  if (target.mostReps === null || set.reps > target.mostReps.reps) {
    target.mostReps = base
  }

  if (set.load !== null && kg !== null && kg > 0) {
    if (target.heaviestLoad === null || kg > target.heaviestLoad.kg + FLOAT_EPSILON) {
      target.heaviestLoad = { ...base, load: set.load, kg }
    }

    if (exercise.loadKind === 'external') {
      const estimated = estimate1RM(kg, set.reps, set.rir, e1rmOptions)
      if (
        estimated !== null &&
        (target.bestE1rm === null || estimated > target.bestE1rm.kg + FLOAT_EPSILON)
      ) {
        target.bestE1rm = { ...base, kg: estimated }
      }

      const volumeKg = kg * set.reps
      if (
        target.bestSetVolume === null ||
        volumeKg > target.bestSetVolume.volumeKg + FLOAT_EPSILON
      ) {
        target.bestSetVolume = { ...base, load: set.load, volumeKg }
      }
    }
  }
}

export function exercisePRs(
  workouts: readonly Workout[],
  exercise: Exercise,
  options?: Pick<PrOptions, 'e1rm'>,
): ExercisePRs {
  const best = emptyPRs(exercise.id)
  const ordered = workouts.filter(isFinished).sort(compareWorkouts)
  for (const workout of ordered) {
    for (const set of workout.sets) {
      considerSet(best, workout.id, set, exercise, options?.e1rm)
    }
  }
  return best
}

function recordEvent(
  events: PrEvent[],
  exerciseId: string,
  metric: PrMetric,
  record: PrRecord,
  value: number,
  previousValue: number | null,
  includeFirst: boolean,
): void {
  if (previousValue === null && !includeFirst) return
  events.push({
    workoutId: record.workoutId,
    setId: record.setId,
    exerciseId,
    metric,
    value,
    previousValue,
    achievedAt: record.achievedAt,
    load: record.load,
    reps: record.reps,
    rir: record.rir,
  })
}

export function findPrEvents(
  workouts: readonly Workout[],
  lookupExercise: ExerciseLookup,
  options?: PrOptions,
): PrEvent[] {
  const includeFirst = options?.includeFirst ?? false
  const ordered = workouts.filter(isFinished).sort(compareWorkouts)
  const running = new Map<string, ExercisePRs>()
  const events: PrEvent[] = []

  for (const workout of ordered) {
    const setsByExercise = new Map<string, SetLog[]>()
    for (const set of workout.sets) {
      let group = setsByExercise.get(set.exerciseId)
      if (!group) {
        group = []
        setsByExercise.set(set.exerciseId, group)
      }
      group.push(set)
    }

    for (const [exerciseId, sets] of setsByExercise) {
      const exercise = lookupExercise(exerciseId)
      if (!exercise) continue

      let prev = running.get(exerciseId)
      if (!prev) {
        prev = emptyPRs(exerciseId)
        running.set(exerciseId, prev)
      }

      // Reps start from the standing record: on an assisted exercise each set must beat it at the
      // same or less assistance, so the session's own biggest set is not enough on its own.
      const sessionBest: ExercisePRs = { ...emptyPRs(exerciseId), mostReps: prev.mostReps }
      for (const set of sets) {
        considerSet(sessionBest, workout.id, set, exercise, options?.e1rm)
      }

      if (
        sessionBest.bestE1rm !== null &&
        (prev.bestE1rm === null || sessionBest.bestE1rm.kg > prev.bestE1rm.kg + FLOAT_EPSILON)
      ) {
        recordEvent(
          events,
          exerciseId,
          'e1rm',
          sessionBest.bestE1rm,
          sessionBest.bestE1rm.kg,
          prev.bestE1rm?.kg ?? null,
          includeFirst,
        )
        prev.bestE1rm = sessionBest.bestE1rm
      }

      if (
        sessionBest.heaviestLoad !== null &&
        (prev.heaviestLoad === null ||
          sessionBest.heaviestLoad.kg > prev.heaviestLoad.kg + FLOAT_EPSILON)
      ) {
        recordEvent(
          events,
          exerciseId,
          'load',
          sessionBest.heaviestLoad,
          sessionBest.heaviestLoad.kg,
          prev.heaviestLoad?.kg ?? null,
          includeFirst,
        )
        prev.heaviestLoad = sessionBest.heaviestLoad
      }

      if (
        sessionBest.leastAssistance !== null &&
        (prev.leastAssistance === null ||
          sessionBest.leastAssistance.kg < prev.leastAssistance.kg - FLOAT_EPSILON)
      ) {
        recordEvent(
          events,
          exerciseId,
          'assistance',
          sessionBest.leastAssistance,
          sessionBest.leastAssistance.kg,
          prev.leastAssistance?.kg ?? null,
          includeFirst,
        )
        prev.leastAssistance = sessionBest.leastAssistance
      }

      if (sessionBest.mostReps !== null && sessionBest.mostReps !== prev.mostReps) {
        recordEvent(
          events,
          exerciseId,
          'reps',
          sessionBest.mostReps,
          sessionBest.mostReps.reps,
          prev.mostReps?.reps ?? null,
          includeFirst,
        )
        prev.mostReps = sessionBest.mostReps
      }

      if (
        sessionBest.bestSetVolume !== null &&
        (prev.bestSetVolume === null ||
          sessionBest.bestSetVolume.volumeKg > prev.bestSetVolume.volumeKg + FLOAT_EPSILON)
      ) {
        recordEvent(
          events,
          exerciseId,
          'volume',
          sessionBest.bestSetVolume,
          sessionBest.bestSetVolume.volumeKg,
          prev.bestSetVolume?.volumeKg ?? null,
          includeFirst,
        )
        prev.bestSetVolume = sessionBest.bestSetVolume
      }
    }
  }

  return events
}
