// The Plan tab's week: seven dated days with what each holds, and the changes a day offers. The
// rules are core's (schedule.ts); every change is one updatePlan.
import {
  addDays,
  assignEvery,
  finishedOn,
  moveSession,
  OVERRIDE_WINDOW_DAYS,
  type Plan,
  type RowReader,
  type SyncEngine,
  scheduledOn,
  type Weekday,
  weekdayOf,
  weekStartDay,
  withoutSpentDates,
} from '@mvpgym/core'
import { workoutsOf } from '../train/session-model.ts'
import { planRoutines } from './plan-model.ts'
import {
  DAY_NAME,
  dayLabel,
  OUTSIDE_WINDOW,
  planOf,
  type ScheduleCtx,
  type ScheduleWrite,
  setDay,
  shortDayLabel,
  WORKOUT_DELETED,
  weekdaysOf,
  weekStartOf,
  writePlan,
} from './schedule-model.ts'

/** Every week on that weekday, or just that date. */
export type DayScope = 'every' | 'just'

export interface WeekDay {
  date: string
  weekday: Weekday
  /** "Mon 28" */
  label: string
  routineId: string | null
  /** The routine's name, or "Rest". */
  name: string
  /** Exercises in the routine. */
  count: number
  /** The one state the row shows: done, else today, else changed. */
  state: 'done' | 'today' | 'changed' | null
  isToday: boolean
  past: boolean
  /** A workout on the day's routine was finished that day. */
  done: boolean
  /** Set for this date, today or later. Past dates are history, not changes. */
  changed: boolean
  /** Nothing planned and not changed to Rest. */
  unplanned: boolean
}

export interface PlanWeek {
  days: WeekDay[]
  /** Nothing in this week and no weekday planned either: the rows ask for a first workout. */
  empty: boolean
}

/** Whether a date has its own change, which wins over the plan. One to a deleted workout does not. */
function isSet(plan: Plan, date: string, live: { has(id: string): boolean }): boolean {
  const override = plan.overrides[date]
  return override !== undefined && (override === 'rest' || live.has(override))
}

const liveIds = (view: RowReader) => new Set(planRoutines(view).map((r) => r.id))

/** Reads any date of the plan as a row; null until the plan has synced. */
function dayReader(view: RowReader, ctx: ScheduleCtx): ((date: string) => WeekDay) | null {
  const saved = planOf(view)
  if (saved === null) return null
  const plan = withoutSpentDates(saved, workoutsOf(view), ctx.nowIso)
  const routines = new Map(planRoutines(view).map((r) => [r.id, r]))
  const live = new Set(routines.keys())
  const finished = finishedOn(workoutsOf(view), ctx.nowIso)
  return (date) => {
    const routineId = scheduledOn(plan, date, live)
    const routine = routineId === null ? undefined : routines.get(routineId)
    const isToday = date === ctx.today
    const past = date < ctx.today
    const done = routineId !== null && finished(routineId, date)
    const changed = !past && isSet(plan, date, live)
    return {
      date,
      weekday: weekdayOf(date),
      label: shortDayLabel(date),
      routineId,
      name: routine?.name ?? 'Rest',
      count: routine?.items.length ?? 0,
      state: done ? 'done' : isToday ? 'today' : changed ? 'changed' : null,
      isToday,
      past,
      done,
      changed,
      unplanned: routineId === null && !changed,
    }
  }
}

/** This week (0) or next week (1), from the user's first day; null until the plan has synced. */
export function planWeek(view: RowReader, ctx: ScheduleCtx, which: 0 | 1): PlanWeek | null {
  const dayOf = dayReader(view, ctx)
  if (dayOf === null) return null
  const first = addDays(weekStartDay(ctx.today, weekStartOf(view)), which * 7)
  const days = Array.from({ length: 7 }, (_, d) => dayOf(addDays(first, d)))
  // A weekday first planned from a date already past starts next week, so this week's rows alone
  // would still ask for a workout.
  const empty = days.every((day) => day.unplanned && weekdayHolds(view, day.date) === null)
  return { days, empty }
}

/** One date as its week row reads; null until the plan has synced. */
export function planDay(view: RowReader, date: string, ctx: ScheduleCtx): WeekDay | null {
  return dayReader(view, ctx)?.(date) ?? null
}

/** What the date's weekday holds every week, whatever that one date was changed to. */
export function weekdayHolds(view: RowReader, date: string): { id: string; name: string } | null {
  const id = planOf(view)?.week[weekdayOf(date)] ?? null
  const routine = planRoutines(view).find((r) => r.id === id)
  return routine === undefined ? null : { id: routine.id, name: routine.name }
}

/**
 * The first date a choice for every week shows: the date itself if still to come, else its weekday
 * from today on. Dates with their own change keep it, so those are passed over; once the choice is
 * saved, today has one only when it was already trained.
 */
export function firstDate(view: RowReader, date: string, today: string): string {
  if (date > today) return date
  const plan = planOf(view)
  const live = liveIds(view)
  let first = date
  while (first < today || (plan !== null && isSet(plan, first, live))) first = addDays(first, 7)
  return first
}

/** The week, this or next, where a change to a date first shows; null when neither does. */
export function weekShowing(
  view: RowReader,
  date: string,
  scope: DayScope,
  today: string,
): 0 | 1 | null {
  const first = scope === 'every' ? firstDate(view, date, today) : date
  const week = weekStartDay(today, weekStartOf(view))
  return first < addDays(week, 7) ? 0 : first < addDays(week, 14) ? 1 : null
}

/** Whether tapping a row fills an empty day, and what the tap does in words. */
export function rowOpens(
  day: WeekDay,
  holds: ReturnType<typeof weekdayHolds>,
): { adds: boolean; hint: string } {
  if (!day.unplanned) return { adds: false, hint: 'Shows the day and its changes' }
  // A past Rest over a planned weekday: a choice there replaces that weekday's workout.
  if (holds !== null) return { adds: false, hint: `Changes every ${DAY_NAME[day.weekday]}` }
  return { adds: true, hint: 'Adds a workout' }
}

/** The row's word for its state. Today keeps its word when done, so colour is not its only mark. */
export function stateText(day: WeekDay): string | null {
  if (day.done) return day.isToday ? 'Today, done' : 'Done'
  return day.isToday ? 'Today' : day.changed ? 'Changed' : null
}

/** The scope the picker starts on: every week when filling an unplanned day, else just the date. */
export function defaultScope(day: WeekDay, action: 'add' | 'swap' | 'rest'): DayScope {
  return action === 'add' && day.unplanned ? 'every' : 'just'
}

/** Plans a routine or Rest on the date's weekday every week, or on just that date. */
export function assignDay(
  engine: SyncEngine,
  date: string,
  value: string | 'rest',
  scope: DayScope,
  ctx: ScheduleCtx,
): ScheduleWrite {
  const live = liveIds(engine.view())
  const plan = planOf(engine.view())
  // Without a plan the write itself says so; that reason comes first.
  if (plan !== null && value !== 'rest' && !live.has(value))
    return { status: 'refused', reason: WORKOUT_DELETED }
  if (scope === 'every')
    return writePlan(engine, (plan) =>
      assignEvery(plan, date, value === 'rest' ? null : value, live, {
        ...ctx,
        workouts: workoutsOf(engine.view()),
      }),
    )
  if (plan !== null && value !== 'rest' && date === ctx.today) {
    // A rotation counts a finished workout as spent, and a week already shows it.
    const trained = finishedOn(workoutsOf(engine.view()), ctx.nowIso)(value, date)
    if (trained && (plan.mode === 'rotation' || scheduledOn(plan, date, live) === value)) {
      const name = planRoutines(engine.view()).find((r) => r.id === value)?.name
      return { status: 'refused', reason: `${name} is already done today.` }
    }
  }
  // The weekday's own routine is the plan again, not a change to it.
  const planned = plan?.mode === 'week' && scheduledOn({ ...plan, overrides: {} }, date, live)
  return setDay(engine, date, value === planned ? null : value, ctx)
}

export function backToPlan(engine: SyncEngine, date: string, ctx: ScheduleCtx): ScheduleWrite {
  return setDay(engine, date, null, ctx)
}

/**
 * The dates a day's workout can move to: today to today + 13, without itself and done days. Two
 * days from today on swap; a past workout replaces the target's, so a planned one asks first.
 */
export function moveTargets(
  view: RowReader,
  from: string,
  ctx: ScheduleCtx,
): { date: string; label: string; name: string; needsConfirm: boolean }[] {
  const dayOf = dayReader(view, ctx)
  const source = dayOf?.(from)
  if (dayOf === null || source === undefined || source.done || source.routineId === null) return []
  return Array.from({ length: OVERRIDE_WINDOW_DAYS }, (_, d) => dayOf(addDays(ctx.today, d)))
    .filter((day) => day.date !== from && !day.done)
    .map(({ date, name, routineId }) => ({
      date,
      label: dayLabel(date, ctx.today),
      name,
      needsConfirm: source.past && routineId !== null,
    }))
}

/** Moves a day's workout. The screen confirms a `needsConfirm` target first; this only writes. */
export function moveDay(
  engine: SyncEngine,
  from: string,
  to: string,
  ctx: ScheduleCtx,
): ScheduleWrite {
  const view = engine.view()
  const dayOf = dayReader(view, ctx)
  if (dayOf?.(from).done || dayOf?.(to).done)
    return { status: 'refused', reason: 'That day is already done, so it stays as it is.' }
  return writePlan(engine, (plan) => {
    const result = moveSession(plan, from, to, liveIds(view), ctx.today)
    if (result.ok) return result.patch
    return {
      status: 'refused',
      reason:
        result.reason === 'outside_window'
          ? OUTSIDE_WINDOW
          : 'There is no workout to move on that day.',
    }
  })
}

/**
 * The dates set to a routine or Rest, today onward: a rotation's "Set for a date". One whose workout
 * is done is spent, so there is nothing left to drop.
 */
export function pinnedDates(
  view: RowReader,
  ctx: ScheduleCtx,
): { date: string; label: string; name: string }[] {
  const dayOf = dayReader(view, ctx)
  if (dayOf === null) return []
  return Object.keys(planOf(view)?.overrides ?? {})
    .sort()
    .map(dayOf)
    .filter((day) => day.changed && !day.done)
    .map(({ date, name }) => ({ date, label: dayLabel(date, ctx.today), name }))
}

/** The dates that can be set, today to today + 13, with what each is set to already. */
export function setDates(
  view: RowReader,
  ctx: ScheduleCtx,
): { date: string; label: string; name: string | null }[] {
  const dayOf = dayReader(view, ctx)
  if (dayOf === null) return []
  return Array.from({ length: OVERRIDE_WINDOW_DAYS }, (_, d) => dayOf(addDays(ctx.today, d))).map(
    ({ date, name, changed }) => ({
      date,
      label: dayLabel(date, ctx.today),
      name: changed ? name : null,
    }),
  )
}

/**
 * Where the saved plan names a routine, whatever the mode. `dates` includes past ones, which are
 * kept as history; a caller showing what is coming up drops those before today.
 */
export function routineUses(
  view: RowReader,
  routineId: string,
): { days: Weekday[]; inLoop: boolean; dates: string[] } {
  const plan = planOf(view)
  if (plan === null) return { days: [], inLoop: false, dates: [] }
  return {
    days: weekdaysOf(view).filter((day) => plan.week[day] === routineId),
    inLoop: plan.loop.routineIds.includes(routineId),
    dates: Object.keys(plan.overrides)
      .filter((date) => plan.overrides[date] === routineId)
      .sort(),
  }
}
