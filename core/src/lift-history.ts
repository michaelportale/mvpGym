import { bestE1RM, type E1rmOptions } from './e1rm.ts'
import type { Exercise } from './exercise.ts'
import { machineOf } from './machine-history.ts'
import type { ExerciseLookup } from './prs.ts'
import {
  compareWorkouts,
  isDone,
  isFinished,
  type Load,
  loadKg,
  type SetLog,
  type Workout,
} from './workout.ts'

export type LiftBest =
  | { kind: 'load'; load: Load; kg: number; reps: number }
  | { kind: 'assisted'; load: Load | null; kg: number; reps: number }
  | { kind: 'reps'; reps: number }

export interface LiftRow {
  exerciseId: string
  name: string
  best: LiftBest
  /**
   * Step 3e: null when the best counts free-weight and no-station sets; a station id when the
   * exercise has only been logged on machines, and the best is the newest machine's own.
   */
  stationId: string | null
}

export type SeriesMetric = 'top' | 'e1rm'

export interface SeriesPoint {
  workoutId: string
  startedAt: string
  /** kg for loaded and assisted exercises (assistance for assisted), reps for unloaded work. */
  value: number
  /** True on the first session that reached the best value. */
  pr: boolean
  /** The session's done working sets for this exercise. */
  sets: SetLog[]
}

const FLOAT_EPSILON = 1e-9

function workingSets(workout: Workout, exerciseId: string): SetLog[] {
  return workout.sets.filter(
    (set) =>
      set.exerciseId === exerciseId && set.kind === 'working' && isDone(set) && set.reps !== null,
  )
}

/** Is a better than b? Heavier wins (least assistance for assisted), then more reps. */
function better(exercise: Exercise, a: LiftBest, b: LiftBest | null): boolean {
  if (b === null) return true
  if (a.kind === 'reps' || b.kind === 'reps') {
    if (a.kind !== b.kind) return a.kind !== 'reps'
    return a.reps > b.reps
  }
  const byKg = exercise.loadKind === 'assisted' ? b.kg - a.kg : a.kg - b.kg
  if (Math.abs(byKg) > FLOAT_EPSILON) return byKg > 0
  return a.reps > b.reps
}

function setBest(exercise: Exercise, set: SetLog): LiftBest | null {
  const reps = set.reps
  if (reps === null) return null
  const kg = loadKg(set.load)
  if (exercise.loadKind === 'assisted')
    return { kind: 'assisted', load: set.load, kg: kg ?? 0, reps }
  if (exercise.loadKind === 'external' && set.load !== null && kg !== null && kg > 0) {
    return { kind: 'load', load: set.load, kg, reps }
  }
  return { kind: 'reps', reps }
}

/**
 * Every exercise with logged working sets: heaviest best load first, then by name. Step 3e: a
 * best never mixes machines. It counts free weights and sets without a station; an exercise
 * logged only at machine stations shows the best on the machine used most recently.
 */
export function yourLifts(workouts: readonly Workout[], lookup: ExerciseLookup): LiftRow[] {
  interface Bucket {
    best: LiftBest | null
    /** The newest workout that holds a set of this bucket. */
    latest: Workout
  }
  const lifts = new Map<string, { exercise: Exercise; buckets: Map<string | null, Bucket> }>()
  for (const workout of workouts) {
    if (!isFinished(workout)) continue
    for (const set of workout.sets) {
      if (set.kind !== 'working' || !isDone(set)) continue
      const exercise = lookup(set.exerciseId)
      if (exercise === undefined) continue
      const entry = lifts.get(exercise.id) ?? { exercise, buckets: new Map() }
      lifts.set(exercise.id, entry)
      const machine = machineOf(set, exercise)
      const bucket = entry.buckets.get(machine) ?? { best: null, latest: workout }
      entry.buckets.set(machine, bucket)
      if (compareWorkouts(workout, bucket.latest) > 0) bucket.latest = workout
      const candidate = setBest(exercise, set)
      if (candidate !== null && better(exercise, candidate, bucket.best)) bucket.best = candidate
    }
  }
  const rows: LiftRow[] = []
  for (const { exercise, buckets } of lifts.values()) {
    let stationId: string | null = null
    let chosen = buckets.get(null)
    if (chosen === undefined || chosen.best === null) {
      chosen = undefined
      for (const [machine, bucket] of buckets) {
        if (machine === null || bucket.best === null) continue
        if (chosen === undefined || compareWorkouts(bucket.latest, chosen.latest) > 0) {
          chosen = bucket
          stationId = machine
        }
      }
    }
    if (chosen?.best != null)
      rows.push({ exerciseId: exercise.id, name: exercise.name, best: chosen.best, stationId })
  }
  const loadKgOf = (row: LiftRow) => (row.best.kind === 'load' ? row.best.kg : null)
  return rows.sort((a, b) => {
    const aKg = loadKgOf(a)
    const bKg = loadKgOf(b)
    if (aKg !== bKg) {
      if (aKg === null) return 1
      if (bKg === null) return -1
      return bKg - aKg
    }
    return a.name < b.name ? -1 : a.name > b.name ? 1 : 0
  })
}

/**
 * One point per finished session, oldest first: the top set ('top') or the best e1RM ('e1rm', loaded
 * exercises only). Warm-ups and undone sets never count.
 */
export function exerciseSeries(
  exerciseId: string,
  workouts: readonly Workout[],
  lookup: ExerciseLookup,
  metric: SeriesMetric,
  e1rmOptions?: E1rmOptions,
): SeriesPoint[] {
  const exercise = lookup(exerciseId)
  if (exercise === undefined) return []
  if (metric === 'e1rm' && exercise.loadKind !== 'external') return []

  const points: SeriesPoint[] = []
  for (const workout of workouts.filter(isFinished).sort(compareWorkouts)) {
    const sets = workingSets(workout, exerciseId)
    let value: number | null = null
    if (metric === 'e1rm') {
      value = bestE1RM(sets, exercise, e1rmOptions)?.kg ?? null
    } else {
      let best: LiftBest | null = null
      for (const set of sets) {
        const candidate = setBest(exercise, set)
        if (candidate !== null && better(exercise, candidate, best)) best = candidate
      }
      value = best === null ? null : best.kind === 'reps' ? best.reps : best.kg
    }
    if (value !== null) {
      points.push({ workoutId: workout.id, startedAt: workout.startedAt, value, pr: false, sets })
    }
  }

  const lowerIsBetter = metric === 'top' && exercise.loadKind === 'assisted'
  const values = points.map((point) => point.value)
  const best = lowerIsBetter ? Math.min(...values) : Math.max(...values)
  const first = points.find((point) => Math.abs(point.value - best) <= FLOAT_EPSILON)
  if (first !== undefined) first.pr = true
  return points
}
