import type { E1rmOptions } from './e1rm.ts'
import { exerciseSeries, type LiftBest, type SeriesPoint, yourLifts } from './lift-history.ts'
import type { ExerciseLookup } from './prs.ts'
import type { SetLog, Workout } from './workout.ts'

/** How many recent sessions the exercise detail lists. */
export const HISTORY_SESSIONS = 10

export interface HistorySession {
  workoutId: string
  startedAt: string
  /** The session's done working sets for this exercise, in logged order. */
  sets: SetLog[]
  /** True on the first session that reached the best top set. */
  pr: boolean
}

export interface ExerciseHistory {
  /** Heaviest set, most reps breaking a tie; least assistance for assisted exercises. */
  best: LiftBest
  /** The newest session. */
  last: HistorySession
  /** Up to HISTORY_SESSIONS sessions, newest first. */
  sessions: HistorySession[]
  /** Every session, oldest first: the top set, and e1RM (loaded exercises only, else empty). */
  chart: { top: SeriesPoint[]; e1rm: SeriesPoint[] }
}

/**
 * One exercise's history from finished workouts: best set, last session, recent sessions with the
 * PR session marked, and chart series. Warm-ups and unfinished sets never count. Null when there is
 * no history (the detail screen then shows nothing) or the exercise does not resolve.
 */
export function exerciseHistory(
  exerciseId: string,
  workouts: readonly Workout[],
  lookup: ExerciseLookup,
  e1rmOptions?: E1rmOptions,
): ExerciseHistory | null {
  const top = exerciseSeries(exerciseId, workouts, lookup, 'top', e1rmOptions)
  const best = yourLifts(workouts, lookup).find((row) => row.exerciseId === exerciseId)?.best
  if (top.length === 0 || best === undefined) return null
  const sessions = top
    .map(({ workoutId, startedAt, sets, pr }) => ({ workoutId, startedAt, sets, pr }))
    .reverse()
  return {
    best,
    last: sessions[0] as HistorySession,
    sessions: sessions.slice(0, HISTORY_SESSIONS),
    chart: { top, e1rm: exerciseSeries(exerciseId, workouts, lookup, 'e1rm', e1rmOptions) },
  }
}
