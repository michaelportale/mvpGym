import { type E1rmOptions, estimate1RM } from './e1rm.ts'
import type { Exercise } from './exercise.ts'
import { machineOf } from './machine-history.ts'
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

/** Least assistance; `load` is null for an assisted set logged with none (read as 0 kg). */
export interface AssistancePr extends PrRecord {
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
  /**
   * Assisted exercises only: the least assistance (kg), on any number of reps. A set with no
   * assistance logged counts as 0 kg (unassisted), as Your lifts and the exercise history read it.
   */
  leastAssistance: AssistancePr | null
  /**
   * Most reps; on an assisted exercise a tie goes to less assistance. Reps PR events on an assisted
   * exercise are stricter (see findPrEvents): more help never buys one.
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
    const assist = kg ?? 0
    if (target.leastAssistance === null || assist < target.leastAssistance.kg - FLOAT_EPSILON) {
      target.leastAssistance = { ...base, kg: assist }
    }
    const record = target.mostReps
    if (
      record === null ||
      set.reps > record.reps ||
      (set.reps === record.reps && assist < (loadKg(record.load) ?? 0) - FLOAT_EPSILON)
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
      // Step 3e: an all-time best never mixes machines; it counts free weights and sets
      // without a station.
      if (machineOf(set, exercise) !== null) continue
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

interface AssistedPoint {
  kg: number
  reps: number
  record: PrRecord
}

/** a is at least as good as b: as many reps or more, on the same assistance or less. */
const covers = (a: AssistedPoint, b: AssistedPoint) =>
  a.reps >= b.reps && a.kg <= b.kg + FLOAT_EPSILON
/** a covers b and is better in at least one way. */
const beats = (a: AssistedPoint, b: AssistedPoint) =>
  covers(a, b) && (a.reps > b.reps || a.kg < b.kg - FLOAT_EPSILON)

function assistedPoints(workoutId: string, sets: readonly SetLog[], exercise: Exercise) {
  return sets.flatMap((set): AssistedPoint[] => {
    const one = emptyPRs(exercise.id)
    considerSet(one, workoutId, set, exercise)
    return one.leastAssistance === null || one.mostReps === null
      ? []
      : [{ kg: one.leastAssistance.kg, reps: one.mostReps.reps, record: one.mostReps }]
  })
}

/** The points nothing else beats (one of each identical pair kept). */
function frontier(points: readonly AssistedPoint[]): AssistedPoint[] {
  return points.filter(
    (p, i) => !points.some((q, j) => beats(q, p) || (j < i && covers(q, p) && covers(p, q))),
  )
}

/**
 * An assisted session's reps PR. A set counts when no earlier set covers it (as many reps on the
 * same or less assistance) and no other set this session beats it, so set order does not matter
 * and more help never wins. Of those, the most reps (then least help) is reported; previous is
 * the best earlier reps on the same or less assistance, and a set with none is a first.
 */
function assistedRepsPr(
  seen: readonly AssistedPoint[],
  session: readonly AssistedPoint[],
  includeFirst: boolean,
): { record: PrRecord; previous: number | null } | null {
  let best: { point: AssistedPoint; previous: number | null } | null = null
  for (const point of session) {
    if (seen.some((q) => covers(q, point)) || session.some((q) => beats(q, point))) continue
    const under = seen.filter((q) => q.kg <= point.kg + FLOAT_EPSILON).map((q) => q.reps)
    const previous = under.length === 0 ? null : Math.max(...under)
    if (previous === null && !includeFirst) continue
    if (
      best === null ||
      point.reps > best.point.reps ||
      (point.reps === best.point.reps && point.kg < best.point.kg - FLOAT_EPSILON)
    )
      best = { point, previous }
  }
  return best === null ? null : { record: best.point.record, previous: best.previous }
}

export function findPrEvents(
  workouts: readonly Workout[],
  lookupExercise: ExerciseLookup,
  options?: PrOptions,
): PrEvent[] {
  const includeFirst = options?.includeFirst ?? false
  const ordered = workouts.filter(isFinished).sort(compareWorkouts)
  const running = new Map<string, ExercisePRs>()
  /** Assisted exercises: the (assistance, reps) sets no other earlier set beats. */
  const assistedSeen = new Map<string, AssistedPoint[]>()
  const events: PrEvent[] = []

  for (const workout of ordered) {
    // Step 3e: a record compares only with the same machine (`machineOf`), so sets group by
    // exercise and machine; a first set on a new machine starts its own line of records.
    const groups = new Map<string, { exercise: Exercise; sets: SetLog[] }>()
    for (const set of workout.sets) {
      const exercise = lookupExercise(set.exerciseId)
      if (!exercise) continue
      const key = `${set.exerciseId}\u0000${machineOf(set, exercise) ?? ''}`
      let group = groups.get(key)
      if (!group) {
        group = { exercise, sets: [] }
        groups.set(key, group)
      }
      group.sets.push(set)
    }

    for (const [key, { exercise, sets }] of groups) {
      const exerciseId = exercise.id

      let prev = running.get(key)
      if (!prev) {
        prev = emptyPRs(exerciseId)
        running.set(key, prev)
      }

      const sessionBest = emptyPRs(exerciseId)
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

      if (exercise.loadKind === 'assisted') {
        const seen = assistedSeen.get(key) ?? []
        const points = assistedPoints(workout.id, sets, exercise)
        const pr = assistedRepsPr(seen, points, includeFirst)
        if (pr !== null)
          recordEvent(events, exerciseId, 'reps', pr.record, pr.record.reps, pr.previous, true)
        assistedSeen.set(key, frontier([...seen, ...points]))
      } else if (
        sessionBest.mostReps !== null &&
        (prev.mostReps === null || sessionBest.mostReps.reps > prev.mostReps.reps)
      ) {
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
