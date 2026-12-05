import { toKg } from './units.ts'
import { compareWorkouts, isDone, isFinished, type Load, loadKg, type Workout } from './workout.ts'

export type PlausibilityFlag = 'load_jump' | 'reps_jump' | 'unit_mixup'

const RECENT_WORKOUTS = 5
const LOAD_JUMP_RATIO = 1.5
const LOAD_DROP_RATIO = 0.6
const MIXUP_TOLERANCE = 0.1
const REPS_JUMP_RATIO = 3

function recentBestKg(exerciseId: string, workouts: readonly Workout[]): number | null {
  const bests: { workout: Workout; best: number }[] = []
  for (const workout of workouts) {
    if (!isFinished(workout)) continue
    let best: number | null = null
    for (const set of workout.sets) {
      if (set.exerciseId !== exerciseId || set.kind !== 'working' || !isDone(set)) continue
      const kg = loadKg(set.load)
      if (kg !== null && (best === null || kg > best)) best = kg
    }
    if (best !== null) bests.push({ workout, best })
  }
  if (bests.length === 0) return null
  bests.sort((a, b) => compareWorkouts(b.workout, a.workout))
  return Math.max(...bests.slice(0, RECENT_WORKOUTS).map((entry) => entry.best))
}

export function checkSet(
  entry: { exerciseId: string; load: Load | null; reps: number | null },
  context: {
    prescribed: { load: Load | null; reps: number | null } | null
    workouts: readonly Workout[]
  },
): PlausibilityFlag[] {
  const flags: PlausibilityFlag[] = []
  const best = entry.load === null ? null : recentBestKg(entry.exerciseId, context.workouts)
  if (entry.load !== null && best !== null && best > 0) {
    const asEntered = toKg(entry.load.value, entry.load.unit)
    const swapped = toKg(entry.load.value, entry.load.unit === 'kg' ? 'lb' : 'kg')
    const offScale = asEntered > best * LOAD_JUMP_RATIO || asEntered < best * LOAD_DROP_RATIO
    if (offScale && Math.abs(swapped - best) <= best * MIXUP_TOLERANCE) flags.push('unit_mixup')
    else if (asEntered > best * LOAD_JUMP_RATIO) flags.push('load_jump')
  }
  const prescribedReps = context.prescribed?.reps ?? null
  if (
    entry.reps !== null &&
    prescribedReps !== null &&
    entry.reps > prescribedReps * REPS_JUMP_RATIO
  ) {
    flags.push('reps_jump')
  }
  return flags
}
