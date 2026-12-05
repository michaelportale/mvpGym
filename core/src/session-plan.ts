import { type ProgressionRecommendation, recommendProgression } from './progression.ts'
import type { ExerciseLookup } from './prs.ts'
import type { Routine, RoutineItem } from './routine.ts'
import type { Load, SetLog, Workout } from './workout.ts'

export interface PlannedSet {
  exerciseId: string
  kind: 'working'
  load: Load | null
  reps: number
  rir: number | null
}

export interface PlannedExercise {
  item: RoutineItem
  recommendation: ProgressionRecommendation
  sets: PlannedSet[]
}

export function planSession(
  routine: Routine,
  exercises: ExerciseLookup,
  workouts: readonly Workout[],
): PlannedExercise[] {
  const plan: PlannedExercise[] = []
  for (const item of routine.items) {
    const exercise = exercises(item.exerciseId)
    if (exercise === undefined) continue
    const recommendation = recommendProgression(item, exercise, workouts)
    const sets: PlannedSet[] = Array.from({ length: recommendation.targetSets }, () => ({
      exerciseId: item.exerciseId,
      kind: 'working',
      load: recommendation.load,
      reps: recommendation.targetReps,
      rir: item.targetRir,
    }))
    plan.push({ item, recommendation, sets })
  }
  return plan
}

export function startSessionMutations(
  routine: Routine,
  plan: readonly PlannedExercise[],
  opts: { workoutId: string; startedAt: string; newId: () => string },
): { name: 'startWorkout' | 'logSet'; args: Record<string, unknown> }[] {
  const out: { name: 'startWorkout' | 'logSet'; args: Record<string, unknown> }[] = [
    {
      name: 'startWorkout',
      args: {
        id: opts.workoutId,
        routineId: routine.id,
        startedAt: opts.startedAt,
        endedAt: null,
        name: routine.name,
        note: null,
      },
    },
  ]
  let position = 0
  for (const { sets } of plan) {
    for (const set of sets) {
      out.push({
        name: 'logSet',
        args: {
          id: opts.newId(),
          workoutId: opts.workoutId,
          position: position++,
          exerciseId: set.exerciseId,
          kind: 'working',
          load: set.load,
          reps: set.reps,
          rir: set.rir,
          completedAt: null,
        },
      })
    }
  }
  return out
}

export function fillForwardPatches(
  sets: readonly (SetLog & { position: number })[],
  completed: SetLog,
): { id: string; patch: { load?: Load; reps?: number } }[] {
  const completedPosition = sets.find((set) => set.id === completed.id)?.position
  if (completedPosition === undefined) return []
  const patches: { id: string; patch: { load?: Load; reps?: number } }[] = []
  for (const set of sets) {
    if (
      set.id === completed.id ||
      set.exerciseId !== completed.exerciseId ||
      set.completedAt !== null ||
      set.position <= completedPosition
    ) {
      continue
    }
    const patch: { load?: Load; reps?: number } = {}
    if (set.load === null && completed.load !== null) patch.load = completed.load
    if (set.reps === null && completed.reps !== null) patch.reps = completed.reps
    if (Object.keys(patch).length > 0) patches.push({ id: set.id, patch })
  }
  return patches
}
