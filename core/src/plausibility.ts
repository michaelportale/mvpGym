import type { Exercise, LoadMeans } from './exercise.ts'
import { setLoadMeans } from './load-meaning.ts'
import { machineOf } from './machine-history.ts'
import { REGISTER, type Register, ruleValue } from './science.ts'
import { toKg } from './units.ts'
import { compareWorkouts, isDone, isFinished, type Load, loadKg, type Workout } from './workout.ts'

export type PlausibilityFlag = 'load_jump' | 'reps_jump' | 'unit_mixup'

/** What the check needs of the exercise: whether it has machines, and what its loads mean. */
export type PlausibilityExercise = Pick<Exercise, 'equipment'> & { loadMeans?: LoadMeans }

export interface PlausibilityEntry {
  exerciseId: string
  load: Load | null
  reps: number | null
  stationId?: string | null
  loadMeans?: LoadMeans | null
}

type SetFilter = (set: Workout['sets'][number]) => boolean

/**
 * Step 3e: the histories a load may be judged against, nearest first; the first that has a load
 * is the baseline. A set at a station is judged on that machine under its load meaning; a
 * machine never used falls back to the same meaning on other machines, which is what planning
 * reads there, so an extra digit or the other unit is still caught on a first visit. A set
 * without a station reads every machine. With `any`, a set with nothing comparable is judged
 * on the exercise's whole history: for sets nobody confirmed, where the meaning itself may be
 * the mistake.
 */
function baselines(
  entry: PlausibilityEntry,
  exercise: PlausibilityExercise | undefined,
  any: boolean,
): SetFilter[] {
  const means = setLoadMeans(entry, exercise)
  const machine = exercise === undefined ? null : machineOf(entry, exercise)
  const sameMeaning: SetFilter = (set) => setLoadMeans(set, exercise) === means
  const tiers: SetFilter[] = []
  if (machine !== null && exercise !== undefined)
    tiers.push((set) => sameMeaning(set) && machineOf(set, exercise) === machine)
  tiers.push(sameMeaning)
  if (any) tiers.push(() => true)
  return tiers
}

function recentBestKg(
  exerciseId: string,
  workouts: readonly Workout[],
  recentWorkouts: number,
  counts: SetFilter,
): number | null {
  const bests: number[] = []
  // `workouts` is newest first, so the older ones need no look once enough have a load.
  for (const workout of workouts) {
    if (bests.length === recentWorkouts) break
    let best: number | null = null
    for (const set of workout.sets) {
      if (set.exerciseId !== exerciseId || set.kind !== 'working' || !isDone(set)) continue
      if (!counts(set)) continue
      const kg = loadKg(set.load)
      if (kg !== null && (best === null || kg > best)) best = kg
    }
    if (best !== null) bests.push(best)
  }
  return bests.length === 0 ? null : Math.max(...bests)
}

export function checkSet(
  entry: PlausibilityEntry,
  context: {
    prescribed: { load: Load | null; reps: number | null } | null
    workouts: readonly Workout[]
    /** The entry's exercise; undefined (not in the library) compares by load meaning alone. */
    exercise: PlausibilityExercise | undefined
    /** `any`: with nothing comparable, judge on the exercise's whole history. */
    baseline?: 'comparable' | 'any'
    /** The workouts are all finished and newest first already: for many checks on one history. */
    newestFirst?: boolean
  },
  register: Register = REGISTER,
): PlausibilityFlag[] {
  const value = (key: string) => ruleValue('plausibility-thresholds', key, register)
  const loadJumpRatio = value('loadJumpRatio')
  const loadDropRatio = value('loadDropRatio')
  const mixupTolerance = value('mixupTolerancePercent') / 100
  const repsJumpRatio = value('repsJumpRatio')
  const flags: PlausibilityFlag[] = []
  let best: number | null = null
  if (entry.load !== null) {
    const history = context.newestFirst
      ? context.workouts
      : context.workouts.filter(isFinished).sort((a, b) => compareWorkouts(b, a))
    for (const counts of baselines(entry, context.exercise, context.baseline === 'any')) {
      best = recentBestKg(entry.exerciseId, history, value('recentWorkouts'), counts)
      if (best !== null) break
    }
  }
  if (entry.load !== null && best !== null && best > 0) {
    const asEntered = toKg(entry.load.value, entry.load.unit)
    const swapped = toKg(entry.load.value, entry.load.unit === 'kg' ? 'lb' : 'kg')
    const offScale = asEntered > best * loadJumpRatio || asEntered < best * loadDropRatio
    if (offScale && Math.abs(swapped - best) <= best * mixupTolerance) flags.push('unit_mixup')
    else if (asEntered > best * loadJumpRatio) flags.push('load_jump')
  }
  const prescribedReps = context.prescribed?.reps ?? null
  if (
    entry.reps !== null &&
    prescribedReps !== null &&
    entry.reps > prescribedReps * repsJumpRatio
  ) {
    flags.push('reps_jump')
  }
  return flags
}
