// One line per workout for listing: when, how long, how much, and which PRs it set.

import { type ExerciseLookup, findPrEvents, type PrEvent } from './prs.ts'
import { workoutVolumeKg } from './volume.ts'
import { compareWorkouts, isDone, type Workout } from './workout.ts'

export interface WorkoutSummary {
  id: string
  routineId: string | null
  name: string | null
  /** The local date the workout started on (the date part of its offset timestamp). */
  day: string
  startedAt: string
  endedAt: string | null
  finished: boolean
  /** Null while the workout is open. */
  durationMinutes: number | null
  /** Done sets of every kind, warm-ups included. */
  doneSets: number
  workingSets: number
  /** Load × reps over done working, drop and burst sets. */
  volumeKg: number
  /** True when a counted set lacked a load or reps. */
  volumePartial: boolean
  exercises: { exerciseId: string; name: string; workingSets: number }[]
  /** PRs this workout set against earlier finished workouts (a first session sets none). */
  prs: PrEvent[]
}

/**
 * The date written in a timestamp. Writers are expected to use the lifter's local offset (the MCP
 * server tells agents to), which makes this the local day; a `Z` timestamp counts as UTC.
 */
const dayOf = (iso: string) => iso.slice(0, 10)

/** Newest first. */
export function listWorkoutSummaries(
  workouts: readonly Workout[],
  lookup: ExerciseLookup,
): WorkoutSummary[] {
  const prs = findPrEvents(workouts, lookup)
  return [...workouts]
    .sort((a, b) => compareWorkouts(b, a))
    .map((workout) => {
      const done = workout.sets.filter(isDone)
      const working = done.filter((set) => set.kind === 'working')
      const exercises = new Map<string, { exerciseId: string; name: string; workingSets: number }>()
      for (const set of workout.sets) {
        const entry = exercises.get(set.exerciseId) ?? {
          exerciseId: set.exerciseId,
          name: lookup(set.exerciseId)?.name ?? set.exerciseId,
          workingSets: 0,
        }
        if (isDone(set) && set.kind === 'working') entry.workingSets++
        exercises.set(set.exerciseId, entry)
      }
      const volume = workoutVolumeKg(workout.sets, lookup)
      const durationMs =
        workout.endedAt === null
          ? null
          : Date.parse(workout.endedAt) - Date.parse(workout.startedAt)
      return {
        id: workout.id,
        routineId: workout.routineId,
        name: workout.name,
        day: dayOf(workout.startedAt),
        startedAt: workout.startedAt,
        endedAt: workout.endedAt,
        finished: workout.endedAt !== null,
        durationMinutes: durationMs === null ? null : durationMs / 60_000,
        doneSets: done.length,
        workingSets: working.length,
        volumeKg: volume.kg,
        volumePartial: volume.partial,
        exercises: [...exercises.values()],
        prs: prs.filter((event) => event.workoutId === workout.id),
      }
    })
}

/** Every workout started on the local `day`, in start order. Never picks one for the caller. */
export function workoutIdsOn(workouts: readonly Workout[], day: string): string[] {
  return workouts
    .filter((workout) => dayOf(workout.startedAt) === day)
    .sort(compareWorkouts)
    .map((workout) => workout.id)
}
