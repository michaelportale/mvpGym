import type { E1rmOptions } from './e1rm.ts'
import type { Exercise } from './exercise.ts'
import { exerciseSeries, type LiftBest, type SeriesPoint, yourLifts } from './lift-history.ts'
import { machinesOf, scopeWorkouts } from './machine-history.ts'
import type { ExerciseLookup } from './prs.ts'
import { loadKg, type SetLog, type Workout } from './workout.ts'

/** How many recent sessions the exercise detail lists. */
export const HISTORY_SESSIONS = 10

export interface HistorySession {
  workoutId: string
  startedAt: string
  /** The session's done working sets for this exercise, in logged order. */
  sets: SetLog[]
  /** True on the first session that holds the best set. */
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
  /**
   * Step 3e: the machine this history is read on: a station id, or null for free weights and
   * sets without a station. Nothing above mixes two machines.
   */
  machine: string | null
  /** Every machine the exercise has history on, newest first; empty for a free weight. */
  machines: (string | null)[]
}

const FLOAT_EPSILON = 1e-9

/** Is this set the best set (same weight and reps, or same reps for unloaded work)? */
function isBestSet(set: SetLog, best: LiftBest, exercise: Exercise): boolean {
  if (set.reps !== best.reps) return false
  const kg = loadKg(set.load) ?? 0
  if (best.kind === 'reps') return !(exercise.loadKind === 'external' && kg > 0)
  return Math.abs(kg - best.kg) <= FLOAT_EPSILON
}

/**
 * One exercise's history from finished workouts: best set, last session, recent sessions with the
 * PR session marked, and chart series. Warm-ups and unfinished sets never count. Null when there is
 * no history (the detail screen then shows nothing) or the exercise does not resolve.
 *
 * Step 3e: a machine's numbers are read on that machine only. `machine` picks one (a station id,
 * or null for sets without a station); without a valid pick it is the no-station sets when there
 * are any, else the machine used most recently.
 */
export function exerciseHistory(
  exerciseId: string,
  allWorkouts: readonly Workout[],
  lookup: ExerciseLookup,
  e1rmOptions?: E1rmOptions,
  machine?: string | null,
): ExerciseHistory | null {
  const exercise = lookup(exerciseId)
  if (exercise === undefined) return null
  const machines = machinesOf(allWorkouts, exercise)
  const chosen =
    machine !== undefined && machines.includes(machine)
      ? machine
      : machines.includes(null)
        ? null
        : (machines[0] ?? null)
  const workouts = scopeWorkouts(allWorkouts, exercise, chosen)
  const series = exerciseSeries(exerciseId, workouts, lookup, 'top', e1rmOptions)
  const best = yourLifts(workouts, lookup).find((row) => row.exerciseId === exerciseId)?.best
  if (series.length === 0 || best === undefined) return null
  // The PR session is the first to hold the best set, so a tie on weight goes to more reps.
  const prId = series.find((p) => p.sets.some((set) => isBestSet(set, best, exercise)))?.workoutId
  const top = series.map((point) => ({ ...point, pr: point.workoutId === prId }))
  const sessions = top
    .map(({ workoutId, startedAt, sets, pr }) => ({ workoutId, startedAt, sets, pr }))
    .reverse()
  return {
    best,
    last: sessions[0] as HistorySession,
    sessions: sessions.slice(0, HISTORY_SESSIONS),
    chart: { top, e1rm: exerciseSeries(exerciseId, workouts, lookup, 'e1rm', e1rmOptions) },
    machine: chosen,
    machines,
  }
}
