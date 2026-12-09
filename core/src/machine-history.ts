import type { Exercise, LoadMeans } from './exercise.ts'
import { setLoadMeans } from './load-meaning.ts'
import type { ExerciseLookup } from './prs.ts'
import { compareWorkouts, isDone, isFinished, type SetLog, type Workout } from './workout.ts'

/**
 * Step 3e: a number read off a machine belongs to that machine (another brand's stack or lever
 * is a different load), while a free weight reads the same anywhere. Every history reader
 * compares sets inside one bucket only: a station's id for machine and cable work logged at a
 * station, and null for free weights and for sets without a station.
 */
export function isFreeWeight(exercise: Pick<Exercise, 'equipment'>): boolean {
  return exercise.equipment !== 'machine' && exercise.equipment !== 'cable'
}

/** The bucket a set's numbers compare within: a station id, or null (free weight, no station). */
export function machineOf(
  set: { stationId?: string | null },
  exercise: Pick<Exercise, 'equipment'>,
): string | null {
  return isFreeWeight(exercise) ? null : (set.stationId ?? null)
}

function keepSets(workouts: readonly Workout[], keep: (set: SetLog) => boolean): Workout[] {
  return workouts.map((workout) => ({ ...workout, sets: workout.sets.filter(keep) }))
}

/** The workouts with one exercise's sets narrowed to one machine; other exercises untouched. */
export function scopeWorkouts(
  workouts: readonly Workout[],
  exercise: Pick<Exercise, 'id' | 'equipment'>,
  machine: string | null,
): Workout[] {
  return keepSets(
    workouts,
    (set) => set.exerciseId !== exercise.id || machineOf(set, exercise) === machine,
  )
}

/** The workouts without any set logged on a machine station (strength-balance ratios, bests). */
export function freeWorkouts(workouts: readonly Workout[], lookup: ExerciseLookup): Workout[] {
  return keepSets(workouts, (set) => {
    const exercise = lookup(set.exerciseId)
    return exercise === undefined || machineOf(set, exercise) === null
  })
}

function hasHistory(workouts: readonly Workout[], exerciseId: string): boolean {
  return workouts.some(
    (workout) =>
      isFinished(workout) &&
      workout.sets.some(
        (set) => set.exerciseId === exerciseId && set.kind === 'working' && isDone(set),
      ),
  )
}

/** The machines an exercise has done working sets on in finished workouts, newest first. */
export function machinesOf(
  workouts: readonly Workout[],
  exercise: Pick<Exercise, 'id' | 'equipment'>,
): (string | null)[] {
  if (isFreeWeight(exercise)) return []
  const machines: (string | null)[] = []
  for (const workout of workouts.filter(isFinished).sort(compareWorkouts).reverse()) {
    for (const set of workout.sets) {
      if (set.exerciseId !== exercise.id || set.kind !== 'working' || !isDone(set)) continue
      const machine = machineOf(set, exercise)
      if (!machines.includes(machine)) machines.push(machine)
    }
  }
  return machines
}

export interface MachineScope {
  /** The block's station; null reads the whole history, as before stations. */
  stationId: string | null
  /**
   * The meaning a set at that station is logged under. When given, the fallback to other
   * machines keeps only sets under the same meaning: a per-side number is never read as a total.
   */
  loadMeans?: LoadMeans | null
}

export interface MachineHistory {
  workouts: readonly Workout[]
  /** `same`: this station's own sets. `different`: none there, so the rest of the exercise's. */
  from: 'same' | 'different' | null
}

/**
 * The history a block at a station plans from (next-time load, pre-fill, last time): the same
 * exercise at the same station; when it has none there, the exercise's other history, flagged
 * `different` so the screen can say so. Without a station, or for a free weight, the whole
 * history.
 */
export function machineHistory(
  workouts: readonly Workout[],
  exercise: Pick<Exercise, 'id' | 'equipment' | 'loadMeans'>,
  scope: MachineScope,
): MachineHistory {
  if (scope.stationId === null || isFreeWeight(exercise)) return { workouts, from: null }
  const same = scopeWorkouts(workouts, exercise, scope.stationId)
  if (hasHistory(same, exercise.id)) return { workouts: same, from: 'same' }
  const means = scope.loadMeans
  const rest =
    means == null
      ? workouts
      : keepSets(
          workouts,
          (set) => set.exerciseId !== exercise.id || setLoadMeans(set, exercise) === means,
        )
  return { workouts: rest, from: hasHistory(rest, exercise.id) ? 'different' : null }
}
