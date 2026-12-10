import type { LoadMeans } from './exercise.ts'
import { toKg, type Unit } from './units.ts'

export interface Load {
  value: number
  unit: Unit
}

/** `drop` and `burst` rows hang off a working set through `parentId` (S13, S14). */
export type SetKind = 'warmup' | 'working' | 'drop' | 'burst'
export type Side = 'left' | 'right'

export interface SetLog {
  id: string
  exerciseId: string
  kind: SetKind
  load: Load | null
  reps: number | null
  rir: number | null
  completedAt: string | null
  // Contract v2 fields. Absent on rows written before it; the row schema defaults them to null.
  /** The main set of a drop or burst, or the left row of a per-side pair. */
  parentId?: string | null
  side?: Side | null
  /** Superset group shared by adjacent exercises. */
  group?: string | null
  stationId?: string | null
  /**
   * Contract v6: how the load was recorded, snapshotted when the set is logged (`each` is per hand
   * or per side). Null or absent on earlier rows and when a writer omits it; those read as the
   * exercise's own meaning (`setLoadMeans`).
   */
  loadMeans?: LoadMeans | null
}

export interface Workout {
  id: string
  routineId: string | null
  startedAt: string
  endedAt: string | null
  name: string | null
  note: string | null
  /** Session effort, CR-10 (0 to 10); null or absent when not rated. */
  rpe?: number | null
  sets: SetLog[]
}

export function loadKg(load: Load | null): number | null {
  return load === null ? null : toKg(load.value, load.unit)
}

export function isDone(set: SetLog): boolean {
  return set.completedAt !== null
}

/** The fields that place a workout in time; enough to order workouts or find the open one. */
export type WorkoutTiming = Pick<Workout, 'id' | 'startedAt' | 'endedAt'>

export function isFinished(workout: Pick<Workout, 'endedAt'>): boolean {
  return workout.endedAt !== null
}

function compareTimestamps(a: string | null, b: string | null): number {
  if (a === b) return 0
  if (a === null) return 1
  if (b === null) return -1
  const aMs = Date.parse(a)
  const bMs = Date.parse(b)
  if (Number.isFinite(aMs) && Number.isFinite(bMs)) return aMs - bMs
  return a < b ? -1 : a > b ? 1 : 0
}

export function compareWorkouts(a: WorkoutTiming, b: WorkoutTiming): number {
  const byStart = compareTimestamps(a.startedAt, b.startedAt)
  if (byStart !== 0) return byStart
  const byEnd = compareTimestamps(a.endedAt, b.endedAt)
  if (byEnd !== 0) return byEnd
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
}

/** The workout still in progress: the latest (by compareWorkouts) that is not finished. */
export function openWorkoutId(workouts: readonly WorkoutTiming[]): string | null {
  let open: WorkoutTiming | null = null
  for (const workout of workouts) {
    if (isFinished(workout)) continue
    if (open === null || compareWorkouts(workout, open) > 0) open = workout
  }
  return open?.id ?? null
}
