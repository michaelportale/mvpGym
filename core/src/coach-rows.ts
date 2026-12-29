// The coach's state, read from the owner's rows (step 8a). Shared by the phone and the MCP
// server so both see the same suggestions. Heart-rate variability and sleep are not rows: the
// phone reads them from WHOOP on demand and passes them in as signals; without them the
// readiness rules stay silent.
import type { z } from 'zod'
import { type CoachState, type CoachWords, coach, type Suggestion } from './coach.ts'
import { BASE_KIND, goalKind } from './goal-kinds.ts'
import { type Goal, liveGoals, safeBodyGoal } from './goal-targets.ts'
import { dayIndex, localDayOf } from './local-day.ts'
import { plannedMeans } from './planned-means.ts'
import type { HrvBand } from './readiness.ts'
import type { RowReader } from './replica.ts'
import { longRunCapKm, missedTraining, type RunDay } from './run-plan.ts'
import { addDays, scheduledOn, weekStartDay, withoutSpentDates } from './schedule.ts'
import { recommendNextTime, routineSlot } from './suggestions.ts'
import { assembleRoutine, assembleWorkouts, exerciseLookup } from './training-rows.ts'
import { cardioSessionRow, planRow, planVersionRow, settingsRow } from './training-schemas.ts'

export type PlanVersion = z.output<typeof planVersionRow>

export interface CoachCtx {
  today: string
  /** Now, ISO with the device offset. */
  nowIso: string
  offsetMinutes: number
}

/** What the rows do not hold: read on demand, never stored. */
export interface CoachSignals {
  hrv?: HrvBand['status']
  sleepHours?: number | null
  /** Today's planned run, when the caller has placed the week. */
  runToday?: CoachState['runToday']
}

const KM_PER_MILE = 1.609344
/** How long a logged run over the 110% cap stays a suggestion. */
const OVER_CAP_DAYS = 7
const index = (day: string) => dayIndex(day) ?? 0

/** Runs with a distance, on their local day. A row this build cannot read is left out. */
export function runDays(view: RowReader, offsetMinutes: number): RunDay[] {
  return view
    .list('cardio_sessions')
    .flatMap((row): RunDay[] => {
      const parsed = cardioSessionRow.safeParse(row)
      if (!parsed.success || parsed.data.sport !== 'run' || parsed.data.distanceM === null)
        return []
      return [
        {
          day: localDayOf(parsed.data.startedAt, offsetMinutes),
          km: parsed.data.distanceM / 1000,
        },
      ]
    })
    .sort((a, b) => a.day.localeCompare(b.day))
}

/** A goal's plan versions, newest first. */
export function planVersionsOf(view: RowReader, goalId: string): PlanVersion[] {
  return view
    .list('plan_versions')
    .flatMap((row) => {
      const parsed = planVersionRow.safeParse(row)
      return parsed.success && parsed.data.goalId === goalId ? [parsed.data] : []
    })
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || b.id.localeCompare(a.id))
}

/** The base goal and the events: the goals running is planned for, the main goal first. */
export function runningGoals(view: RowReader): Goal[] {
  return liveGoals(view).filter((goal) => goalKind(goal.kind)?.family !== 'body')
}

/** The goal no longer matches its plan: another kind or date, or a base ceiling under the plan. */
export function planIsStale(version: PlanVersion, goal: Goal): boolean {
  return (
    version.kind !== goal.kind ||
    version.eventDate !== goal.eventDate ||
    (goal.kind === 'base' &&
      Math.max(...version.weeks.map((week) => week.km)) >
        (goal.ceilingMiles ?? BASE_KIND.ceilingMiles.default) * KM_PER_MILE + 0.5)
  )
}

/** The running plan in force: the first running goal whose newest version still matches it. */
export function currentRunPlan(view: RowReader): { goal: Goal; version: PlanVersion } | null {
  for (const goal of runningGoals(view)) {
    const version = planVersionsOf(view, goal.id)[0]
    if (version !== undefined && !planIsStale(version, goal)) return { goal, version }
  }
  return null
}

export function coachStateFromRows(
  view: RowReader,
  ctx: CoachCtx,
  signals: CoachSignals = {},
): CoachState {
  const settings = settingsRow.safeParse(view.list('settings')[0])
  const weekStart = settings.success ? settings.data.weekStart : 'monday'
  const at = index(ctx.today)
  const thisWeek = index(weekStartDay(ctx.today, weekStart))

  const runs = runDays(view, ctx.offsetMinutes).filter((run) => index(run.day) <= at)
  const total = (from: number, to: number) =>
    runs
      .filter((run) => index(run.day) >= from && index(run.day) < to)
      .reduce((sum, run) => sum + run.km, 0)
  const overCap =
    runs
      .filter((run) => index(run.day) > at - OVER_CAP_DAYS)
      .flatMap((run) => {
        const cap = longRunCapKm(
          runs.filter((other) => index(other.day) < index(run.day)),
          run.day,
        )
        return cap !== null && run.km > cap + 1e-6 ? [{ day: run.day, km: run.km, capKm: cap }] : []
      })
      .at(-1) ?? null

  const running = currentRunPlan(view)
  const madeDay = running ? index(localDayOf(running.version.createdAt, ctx.offsetMinutes)) : 0
  // Only weeks that began on or after the day the plan was made count as missed.
  const missed = running
    ? missedTraining(
        running.version.weeks.filter((week) => index(week.start) >= madeDay),
        runs,
        ctx.today,
      )
    : null
  const planWeek = running?.version.weeks.find(
    (week) => index(week.start) <= at && at < index(week.start) + 7,
  )

  const workouts = assembleWorkouts(view.list('workouts'), view.list('sets'))
  const items = view.list('routine_items')
  const routines = view.list('routines').map((row) => assembleRoutine(row, items))
  const planParsed = planRow.safeParse(view.list('plan')[0])
  const plan = planParsed.success ? withoutSpentDates(planParsed.data, workouts, ctx.nowIso) : null
  const live = new Set(routines.map((routine) => routine.id))
  const finishedDays = workouts
    .filter((workout) => workout.endedAt !== null)
    .map((workout) => index(localDayOf(workout.startedAt, ctx.offsetMinutes)))
  const plannedDay = (day: string) => plan !== null && scheduledOn(plan, day, live) !== null
  const weekDays = Array.from({ length: 7 }, (_, d) =>
    addDays(weekStartDay(ctx.today, weekStart), d),
  )

  const liftsPlanned = weekDays.some(plannedDay) || finishedDays.some((day) => day > at - 14)

  const lookup = exerciseLookup(view.list('exercises'))
  const means = plannedMeans(view)
  const stalled = new Map<string, CoachState['stalled'][number]>()
  for (const routine of routines)
    for (const item of routine.items) {
      const exercise = lookup(item.exerciseId)
      if (exercise === undefined || stalled.has(item.exerciseId)) continue
      const next = recommendNextTime(item, exercise, workouts, undefined, means(item), {
        slot: routineSlot(routine, item.id),
        now: ctx.nowIso,
      })
      if (next.reviewSuggested)
        stalled.set(item.exerciseId, {
          exerciseId: item.exerciseId,
          name: exercise.name,
          consecutiveMisses: next.consecutiveMisses,
        })
    }

  return {
    missedRuns: missed && { missedRuns: missed.missedRuns, emptyWeek: missed.emptyWeek },
    // Only for someone who lifted before last week and has lifting ahead now: a first week has
    // no missed week behind it. Days are the device's, like every other count here.
    liftDaysLastWeek:
      liftsPlanned && finishedDays.some((day) => day < thisWeek - 7)
        ? new Set(finishedDays.filter((day) => day >= thisWeek - 7 && day < thisWeek)).size
        : null,
    hrv: signals.hrv ?? 'unknown',
    runToday: signals.runToday ?? null,
    // A session already finished today is no longer ahead.
    liftToday: plannedDay(ctx.today) && !finishedDays.includes(at),
    sleepHours: signals.sleepHours ?? null,
    body: safeBodyGoal(view, ctx.today),
    runPhase: planWeek?.phase ?? null,
    runKm: [4, 3, 2, 1].map((n) => total(thisWeek - 7 * n, thisWeek - 7 * (n - 1))),
    runKmThisWeek: total(thisWeek, at + 1),
    overCapRun: overCap,
    liftsPlanned,
    stalled: [...stalled.values()],
  }
}

/** The suggestions the owner's rows fire, with any live signals the caller holds. */
export function coachFromRows(
  view: RowReader,
  ctx: CoachCtx,
  signals: CoachSignals = {},
  words?: CoachWords,
): Suggestion[] {
  return coach(coachStateFromRows(view, ctx, signals), words)
}
