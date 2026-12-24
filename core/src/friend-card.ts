import type { E1rmOptions } from './e1rm.ts'
import { checkSet } from './plausibility.ts'
import { type ExerciseLookup, exercisePRs, findPrEvents, type PrMetric } from './prs.ts'
import { compareWorkouts, isFinished, type Workout } from './workout.ts'

/** The lifts a friend card shows an e1RM for: the four main barbell lifts of the catalogue. */
export const FRIEND_CARD_MAIN_LIFTS: readonly string[] = [
  'Barbell_Squat',
  'Barbell_Bench_Press_-_Medium_Grip',
  'Barbell_Deadlift',
  'Standing_Military_Press',
]

/**
 * The history a friend card is built from: no warm-ups, and no working set that nobody confirmed
 * (`isUnconfirmed`) when the plausibility check flags it against the history kept before it. A
 * dropped set never becomes the baseline for a later one. Finished workouts come back in order;
 * unfinished ones are left out (a card counts only finished sessions).
 */
export function friendCardWorkouts(
  workouts: readonly Workout[],
  isUnconfirmed: (setId: string) => boolean,
  lookup: ExerciseLookup,
): Workout[] {
  const kept: Workout[] = []
  // Per exercise, the kept workouts that have it, newest first and with only its sets.
  const histories = new Map<string, Workout[]>()
  for (const workout of [...workouts].filter(isFinished).sort(compareWorkouts)) {
    const sets = workout.sets.filter(
      (set) =>
        set.kind !== 'warmup' &&
        !(
          set.kind === 'working' &&
          isUnconfirmed(set.id) &&
          checkSet(set, {
            prescribed: null,
            workouts: histories.get(set.exerciseId) ?? [],
            newestFirst: true,
            exercise: lookup(set.exerciseId),
            // Nobody confirmed it, so even its load meaning may be the mistake.
            baseline: 'any',
          }).length > 0
        ),
    )
    kept.push({ ...workout, sets })
    for (const exerciseId of new Set(sets.map((set) => set.exerciseId))) {
      const history = histories.get(exerciseId) ?? []
      history.unshift({ ...workout, sets: sets.filter((set) => set.exerciseId === exerciseId) })
      histories.set(exerciseId, history)
    }
  }
  return kept
}

export interface MainLiftSummary {
  exerciseId: string
  exerciseName: string
  e1rmKg: number
  achievedAt: string
}

export interface FriendCardPr {
  exerciseId: string
  exerciseName: string
  metric: PrMetric
  value: number
  achievedAt: string
}

export interface FriendCard {
  computedAt: string
  mainLifts: MainLiftSummary[]
  recentPrs: FriendCardPr[]
  weeklyStreak: number
  sessionsPerWeek: number
  totalWorkouts: number
}

export interface FriendCardOptions {
  now: string
  mainLiftIds: readonly string[]
  recentPrDays?: number
  maxRecentPrs?: number
  weeksWindow?: number
  utcOffsetMinutes?: number
  e1rm?: E1rmOptions
}

const PR_PRIORITY: Record<PrMetric, number> = {
  e1rm: 0,
  load: 1,
  assistance: 2,
  reps: 3,
  volume: 4,
}

const MS_PER_MINUTE = 60_000
const MS_PER_DAY = 86_400_000
const MS_PER_WEEK = 7 * MS_PER_DAY
// 1970-01-01T00:00:00Z was Thursday (day 3 of a Monday-anchored week).
const EPOCH_MONDAY_SHIFT_MS = 3 * MS_PER_DAY

function isoWeekIndex(ms: number, utcOffsetMinutes: number): number {
  return Math.floor((ms + utcOffsetMinutes * MS_PER_MINUTE + EPOCH_MONDAY_SHIFT_MS) / MS_PER_WEEK)
}

function computeWeeklyStreak(
  workouts: readonly Workout[],
  nowMs: number,
  utcOffsetMinutes: number,
): number {
  const weeks = new Set<number>()
  for (const workout of workouts) {
    const startMs = Date.parse(workout.startedAt)
    if (Number.isFinite(startMs)) {
      weeks.add(isoWeekIndex(startMs, utcOffsetMinutes))
    }
  }
  const currentWeek = isoWeekIndex(nowMs, utcOffsetMinutes)
  let week = weeks.has(currentWeek)
    ? currentWeek
    : weeks.has(currentWeek - 1)
      ? currentWeek - 1
      : null
  if (week === null) return 0
  let streak = 0
  while (weeks.has(week)) {
    streak++
    week--
  }
  return streak
}

export function buildFriendCard(
  workouts: readonly Workout[],
  lookupAnyExercise: ExerciseLookup,
  options: FriendCardOptions,
): FriendCard {
  // Only catalogue exercises reach a friend: a custom exercise's name is the owner's (or an
  // agent's) free text, and its id is the owner's row id. Neither may leave the account.
  const lookupExercise: ExerciseLookup = (id) => {
    const exercise = lookupAnyExercise(id)
    return exercise?.source === 'catalogue' ? exercise : undefined
  }
  const nowMs = Date.parse(options.now)
  if (!Number.isFinite(nowMs)) {
    throw new RangeError(`now must be a valid ISO timestamp, got ${options.now}`)
  }

  const recentPrDays = options.recentPrDays ?? 30
  if (!Number.isFinite(recentPrDays) || recentPrDays < 0) {
    throw new RangeError(`recentPrDays must be a finite number >= 0, got ${recentPrDays}`)
  }

  const maxRecentPrs = options.maxRecentPrs ?? 5
  if (!Number.isInteger(maxRecentPrs) || maxRecentPrs < 0) {
    throw new RangeError(`maxRecentPrs must be an integer >= 0, got ${maxRecentPrs}`)
  }

  const weeksWindow = options.weeksWindow ?? 4
  if (!Number.isInteger(weeksWindow) || weeksWindow < 1) {
    throw new RangeError(`weeksWindow must be an integer >= 1, got ${weeksWindow}`)
  }

  const utcOffsetMinutes = options.utcOffsetMinutes ?? 0
  if (!Number.isInteger(utcOffsetMinutes) || utcOffsetMinutes < -720 || utcOffsetMinutes > 840) {
    throw new RangeError(
      `utcOffsetMinutes must be an integer in -720..840, got ${utcOffsetMinutes}`,
    )
  }

  const eligible = workouts
    .filter((workout) => {
      if (!isFinished(workout) || workout.endedAt === null) return false
      const startMs = Date.parse(workout.startedAt)
      const endMs = Date.parse(workout.endedAt)
      return (
        Number.isFinite(startMs) && Number.isFinite(endMs) && startMs <= nowMs && endMs <= nowMs
      )
    })
    .map((workout) => ({
      ...workout,
      sets: workout.sets.filter(
        (set) => set.completedAt !== null && Date.parse(set.completedAt) <= nowMs,
      ),
    }))

  const mainLifts: MainLiftSummary[] = []
  const seenLiftIds = new Set<string>()
  for (const exerciseId of options.mainLiftIds) {
    if (seenLiftIds.has(exerciseId)) continue
    seenLiftIds.add(exerciseId)
    const exercise = lookupExercise(exerciseId)
    if (!exercise) continue
    const prs = exercisePRs(eligible, exercise, { e1rm: options.e1rm })
    if (prs.bestE1rm !== null) {
      mainLifts.push({
        exerciseId,
        exerciseName: exercise.name,
        e1rmKg: prs.bestE1rm.kg,
        achievedAt: prs.bestE1rm.achievedAt,
      })
    }
  }

  const prCutoffMs = nowMs - recentPrDays * MS_PER_DAY
  const prEvents = findPrEvents(eligible, lookupExercise, {
    e1rm: options.e1rm,
    includeFirst: false,
  })
  const bestPerWorkoutExercise = new Map<
    string,
    { event: (typeof prEvents)[number]; index: number; ms: number }
  >()
  for (let index = 0; index < prEvents.length; index++) {
    const event = prEvents[index]
    if (!event) continue
    const ms = Date.parse(event.achievedAt)
    if (!Number.isFinite(ms) || ms < prCutoffMs || ms > nowMs) continue
    const key = `${event.workoutId}:${event.exerciseId}`
    const existing = bestPerWorkoutExercise.get(key)
    if (!existing || PR_PRIORITY[event.metric] < PR_PRIORITY[existing.event.metric]) {
      bestPerWorkoutExercise.set(key, { event, index, ms })
    }
  }
  const recentPrs: FriendCardPr[] = Array.from(bestPerWorkoutExercise.values())
    .sort((a, b) => (b.ms !== a.ms ? b.ms - a.ms : b.index - a.index))
    .slice(0, maxRecentPrs)
    .flatMap(({ event }) => {
      const exercise = lookupExercise(event.exerciseId)
      if (!exercise) return []
      return [
        {
          exerciseId: event.exerciseId,
          exerciseName: exercise.name,
          metric: event.metric,
          value: event.value,
          achievedAt: event.achievedAt,
        },
      ]
    })

  const windowStartMs = nowMs - weeksWindow * MS_PER_WEEK
  let recentSessions = 0
  for (const workout of eligible) {
    const startMs = Date.parse(workout.startedAt)
    if (startMs > windowStartMs && startMs <= nowMs) {
      recentSessions++
    }
  }

  return {
    computedAt: options.now,
    mainLifts,
    recentPrs,
    weeklyStreak: computeWeeklyStreak(eligible, nowMs, utcOffsetMinutes),
    sessionsPerWeek: Math.round((recentSessions / weeksWindow) * 10) / 10,
    totalWorkouts: eligible.length,
  }
}
