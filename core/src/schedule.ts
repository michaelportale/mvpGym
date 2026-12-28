// The plan schedule: a fixed week or a rotating loop, read from the plan row and workout history.
// The loop's pass is derived by replaying finished workouts; nothing about it is stored but its
// start. Dates are local 'YYYY-MM-DD' strings with UTC arithmetic; core never reads a clock.

import type { z } from 'zod'
import { dayFromIndex, dayIndex, localDayOf, offsetMinutesOf, type WeekStart } from './local-day.ts'
import type { planRow } from './training-schemas.ts'

export type Plan = z.output<typeof planRow>
export type PlanPatch = Partial<Omit<Plan, 'id'>>
export type Weekday = keyof Plan['week']
export type PlanMode = Plan['mode']

/** The workout fields the schedule reads. */
export interface ScheduleWorkout {
  id: string
  routineId: string | null
  startedAt: string
  endedAt: string | null
}

export type PlanEdit<Reason extends string> =
  | { ok: true; patch: PlanPatch }
  | { ok: false; reason: Reason }

/** Days ahead (today included) a date override may be set. */
export const OVERRIDE_WINDOW_DAYS = 14

/** Days back a date override is kept, so a past day still reads as it was. */
export const OVERRIDE_HISTORY_DAYS = 28

/** The plan row holds at most this many overrides. */
export const MAX_OVERRIDES = 60

/** Indexed by `Date#getUTCDay()`: 0 is Sunday. */
const WEEKDAYS: readonly Weekday[] = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']

export function weekdayOf(day: string): Weekday {
  const index = dayIndex(day)
  if (index === null) throw new RangeError(`invalid day: ${day}`)
  // 1970-01-01 was a Thursday.
  return WEEKDAYS[(index + 4) % 7] as Weekday
}

export function addDays(day: string, days: number): string {
  const index = dayIndex(day)
  if (index === null) throw new RangeError(`invalid day: ${day}`)
  return dayFromIndex(index + days)
}

function formatOffset(minutes: number): string {
  const sign = minutes < 0 ? '-' : '+'
  const abs = Math.abs(minutes)
  const hh = String(Math.floor(abs / 60)).padStart(2, '0')
  const mm = String(abs % 60).padStart(2, '0')
  return `${sign}${hh}:${mm}`
}

/** Local midnight of `day`, written at the offset `nowIso` carries. */
export function startOfDayIso(day: string, nowIso: string): string {
  return `${day}T00:00:00${formatOffset(offsetMinutesOf(nowIso) ?? 0)}`
}

/** Finished workouts that may count: ended, not open, and not stamped later than now. */
export function countable<W extends ScheduleWorkout>(
  workouts: readonly W[],
  nowMs: number,
  activeWorkoutId: string | null = null,
): (W & { endedAt: string })[] {
  return workouts.filter(
    (w): w is W & { endedAt: string } =>
      w.endedAt !== null &&
      w.id !== activeWorkoutId &&
      Date.parse(w.endedAt) <= nowMs &&
      Date.parse(w.startedAt) <= nowMs,
  )
}

/** Whether a workout on a routine was finished on a local day. */
export function finishedOn(
  workouts: readonly ScheduleWorkout[],
  nowIso: string,
  activeWorkoutId: string | null = null,
): (routineId: string, day: string) => boolean {
  const offset = offsetMinutesOf(nowIso) ?? 0
  const finished = new Set(
    countable(workouts, Date.parse(nowIso), activeWorkoutId).map(
      (w) => `${localDayOf(w.startedAt, offset)} ${w.routineId}`,
    ),
  )
  return (routineId, day) => finished.has(`${day} ${routineId}`)
}

/** Loop ids in order, first occurrence only, with routines that no longer exist dropped. */
function liveLoop(plan: Plan, routines: readonly { id: string }[]): string[] {
  const live = new Set(routines.map((r) => r.id))
  return [...new Set(plan.loop.routineIds)].filter((routineId) => live.has(routineId))
}

export interface Pass {
  /** Live loop routines in order. */
  loop: string[]
  /** When the current pass started; null only when the loop has never been saved. */
  passStartedAt: string | null
  done: Set<string>
  /** The first routine not done in loop order, ignoring date pins. */
  next: string | null
}

/**
 * Replays finished workouts against the loop. A routine is done when a finished workout on it
 * started at or after the pass start; when every live routine is done, a new pass starts at the
 * closing workout's end.
 */
export function currentPass(
  plan: Plan,
  routines: readonly { id: string }[],
  workouts: readonly ScheduleWorkout[],
  nowIso: string,
  activeWorkoutId: string | null = null,
): Pass {
  const loop = liveLoop(plan, routines)
  const inLoop = new Set(loop)
  let passStartedAt = plan.loop.passStartedAt
  let startMs = passStartedAt === null ? Number.NEGATIVE_INFINITY : Date.parse(passStartedAt)
  let done = new Set<string>()
  const ordered = countable(workouts, Date.parse(nowIso), activeWorkoutId)
    .filter((w) => w.routineId !== null && inLoop.has(w.routineId))
    .sort((a, b) => Date.parse(a.endedAt) - Date.parse(b.endedAt) || (a.id < b.id ? -1 : 1))
  for (const workout of ordered) {
    if (Date.parse(workout.startedAt) < startMs) continue
    done.add(workout.routineId as string)
    if (done.size === loop.length) {
      passStartedAt = workout.endedAt
      startMs = Date.parse(workout.endedAt)
      done = new Set()
    }
  }
  return { loop, passStartedAt, done, next: loop.find((r) => !done.has(r)) ?? null }
}

export interface NextSession {
  routineId: string
  /** `rest`: today is a rest day (or today's session is done) and this is the next one. */
  reason: 'override' | 'weekday' | 'loop' | 'rest'
  on: string
  /** Today's planned routine already has a finished workout today. */
  doneToday: boolean
}

export interface ScheduleContext {
  today: string
  nowIso: string
  activeWorkoutId: string | null
}

function weekRoutineOn(plan: Plan, day: string, live: ReadonlySet<string>) {
  const override = plan.overrides[day]
  if (override === 'rest') return { routineId: null, pinned: true }
  if (override !== undefined && live.has(override)) return { routineId: override, pinned: true }
  const routineId = plan.week[weekdayOf(day)]
  return { routineId: routineId !== null && live.has(routineId) ? routineId : null, pinned: false }
}

/**
 * The routine dated for a day: in week mode the override or the weekday, in rotation only a pin
 * (loop sessions carry no date), in none mode nothing. Dangling ids read as nothing.
 */
export function scheduledOn(plan: Plan, day: string, live: ReadonlySet<string>): string | null {
  if (plan.mode === 'week') return weekRoutineOn(plan, day, live).routineId
  const pin = plan.overrides[day]
  return plan.mode === 'rotation' && pin !== undefined && pin !== 'rest' && live.has(pin)
    ? pin
    : null
}

/**
 * The plan without the rotation dates Adjust ahead set whose workout was trained on an earlier day
 * since: they are spent, and would offer it twice. A date set by hand stays, before or after it.
 */
export function withoutSpentDates(
  plan: Plan,
  workouts: readonly ScheduleWorkout[],
  nowIso: string,
  activeWorkoutId: string | null = null,
): Plan {
  const { adjustment } = plan
  if (plan.mode !== 'rotation' || adjustment === null) return plan
  const accepted = Date.parse(adjustment.acceptedAt)
  const offset = offsetMinutesOf(nowIso) ?? 0
  const since = countable(workouts, Date.parse(nowIso), activeWorkoutId).filter(
    (w) => Date.parse(w.startedAt) >= accepted,
  )
  const spent = ([date, value]: [string, string]) => {
    const replaced = adjustment.replacedOverrides[date]
    // Off the list, or the same workout as before: the user set it.
    if (replaced === undefined || replaced === value) return false
    return since.some((w) => w.routineId === value && localDayOf(w.startedAt, offset) < date)
  }
  const overrides = Object.entries(plan.overrides).filter((entry) => !spent(entry))
  return { ...plan, overrides: Object.fromEntries(overrides) }
}

/**
 * The rotation session for `day`: its pin, else the first loop routine not done and not held for
 * a later pin, else the earliest later pin.
 */
function rotationSession(
  plan: Plan,
  pass: Pass,
  live: ReadonlySet<string>,
  day: string,
  ignorePin: boolean,
): Omit<NextSession, 'doneToday'> | null {
  const pin = scheduledOn(plan, day, live)
  if (pin !== null && !ignorePin) return { routineId: pin, reason: 'override', on: day }
  const later = Object.keys(plan.overrides)
    .filter((on) => on > day)
    .sort()
    .flatMap((on) => {
      const routineId = scheduledOn(plan, on, live)
      return routineId === null ? [] : [{ routineId, on }]
    })
  const held = new Set(later.map((l) => l.routineId))
  const next = pass.loop.find((r) => !pass.done.has(r) && !held.has(r))
  if (next !== undefined) return { routineId: next, reason: 'loop', on: day }
  return later[0] === undefined ? null : { ...later[0], reason: 'override' }
}

/** What to train next, or null when nothing is scheduled. Never throws on dangling ids. */
export function nextSession(
  saved: Plan,
  routines: readonly { id: string }[],
  workouts: readonly ScheduleWorkout[],
  ctx: ScheduleContext,
): NextSession | null {
  if (dayIndex(ctx.today) === null) throw new RangeError(`invalid day: ${ctx.today}`)
  const live = new Set(routines.map((r) => r.id))
  const plan = withoutSpentDates(saved, workouts, ctx.nowIso, ctx.activeWorkoutId)
  const finished = finishedOn(workouts, ctx.nowIso, ctx.activeWorkoutId)
  const finishedToday = (routineId: string) => finished(routineId, ctx.today)
  if (plan.mode === 'week') {
    let doneToday = false
    for (let d = 0; d < OVERRIDE_WINDOW_DAYS; d++) {
      const on = addDays(ctx.today, d)
      const { routineId, pinned } = weekRoutineOn(plan, on, live)
      if (routineId === null) continue
      if (d === 0) {
        doneToday = finishedToday(routineId)
        if (!doneToday) return { routineId, reason: pinned ? 'override' : 'weekday', on, doneToday }
        continue
      }
      return { routineId, reason: 'rest', on, doneToday }
    }
    return null
  }
  if (plan.mode === 'rotation') {
    const pass = currentPass(plan, routines, workouts, ctx.nowIso, ctx.activeWorkoutId)
    if (plan.overrides[ctx.today] === 'rest') {
      let on = addDays(ctx.today, 1)
      while (plan.overrides[on] === 'rest') on = addDays(on, 1)
      const after = rotationSession(plan, pass, live, on, false)
      return after && { ...after, reason: 'rest', doneToday: false }
    }
    // A finished pin is spent: the loop carries on.
    const pin = scheduledOn(plan, ctx.today, live)
    const session = rotationSession(plan, pass, live, ctx.today, pin !== null && finishedToday(pin))
    return session && { ...session, doneToday: false }
  }
  return null
}

export type WeekTally =
  | { kind: 'week'; trained: number; planned: number }
  | { kind: 'pass'; done: number; total: number }
  | { kind: 'none'; trained: number }

export function weekStartDay(today: string, weekStart: WeekStart): string {
  const index = dayIndex(today)
  if (index === null) throw new RangeError(`invalid day: ${today}`)
  const weekday = (index + 4) % 7
  return dayFromIndex(index - (weekStart === 'monday' ? (weekday + 6) % 7 : weekday))
}

/**
 * Week mode: distinct days with a finished workout this week (off-plan included) over the days
 * planned this week. Rotation: done of total this pass. None: trained days only.
 */
export function weekTally(
  plan: Plan,
  routines: readonly { id: string }[],
  workouts: readonly ScheduleWorkout[],
  opts: { today: string; nowIso: string; weekStart: WeekStart },
): WeekTally {
  if (plan.mode === 'rotation') {
    const pass = currentPass(plan, routines, workouts, opts.nowIso)
    return { kind: 'pass', done: pass.done.size, total: pass.loop.length }
  }
  const first = weekStartDay(opts.today, opts.weekStart)
  const days = Array.from({ length: 7 }, (_, d) => addDays(first, d))
  const inWeek = new Set(days)
  const offset = offsetMinutesOf(opts.nowIso) ?? 0
  const trained = new Set(
    countable(workouts, Date.parse(opts.nowIso))
      .map((w) => localDayOf(w.startedAt, offset))
      .filter((day) => inWeek.has(day)),
  ).size
  if (plan.mode === 'none') return { kind: 'none', trained }
  const live = new Set(routines.map((r) => r.id))
  const planned = days.filter((day) => weekRoutineOn(plan, day, live).routineId !== null).length
  return { kind: 'week', trained, planned }
}

/**
 * Saves the loop (first occurrence of each id kept). A first save starts the pass at local
 * midnight today; an edit keeps the pass unless it completes it, when the next pass starts now.
 */
export function saveLoop(
  plan: Plan,
  routineIds: readonly string[],
  ctx: {
    routines: readonly { id: string }[]
    workouts: readonly ScheduleWorkout[]
    nowIso: string
    today: string
  },
): PlanPatch {
  const ids = [...new Set(routineIds)]
  if (plan.loop.passStartedAt === null) {
    return { loop: { routineIds: ids, passStartedAt: startOfDayIso(ctx.today, ctx.nowIso) } }
  }
  // Pin the current pass's start first: replaying older history under the new loop would close
  // earlier passes differently and drop credit for this one.
  const before = currentPass(plan, ctx.routines, ctx.workouts, ctx.nowIso).passStartedAt
  const edited = { ...plan, loop: { routineIds: ids, passStartedAt: before } }
  const after = currentPass(edited, ctx.routines, ctx.workouts, ctx.nowIso).passStartedAt
  return { loop: { routineIds: ids, passStartedAt: after === before ? before : ctx.nowIso } }
}

/** Starts a new pass now: nothing earlier counts. Refused while a workout is open. */
export function startOver(
  plan: Plan,
  ctx: { nowIso: string; activeWorkoutId: string | null },
): PlanEdit<'open_workout'> {
  if (ctx.activeWorkoutId !== null) return { ok: false, reason: 'open_workout' }
  return { ok: true, patch: { loop: { ...plan.loop, passStartedAt: ctx.nowIso } } }
}

/**
 * Overrides ready to write: history older than OVERRIDE_HISTORY_DAYS is dropped and the row's cap
 * always holds. Over the cap the oldest history goes first, then the farthest dates ahead.
 */
export function pruneOverrides(overrides: Plan['overrides'], today: string): Plan['overrides'] {
  const oldest = addDays(today, -OVERRIDE_HISTORY_DAYS)
  const days = Object.keys(overrides)
    .filter((day) => day >= oldest)
    .sort()
  const spare = [
    ...days.filter((day) => day < today),
    ...days.filter((day) => day >= today).reverse(),
  ]
  const dropped = new Set(spare.slice(0, Math.max(0, days.length - MAX_OVERRIDES)))
  return Object.fromEntries(
    days.filter((day) => !dropped.has(day)).map((day) => [day, overrides[day] as string]),
  )
}

/**
 * The adjustment after its dates were edited by hand. They leave its restore list, so its undo
 * leaves them alone; with no date left there is nothing to undo.
 */
export function withoutEditedDates(
  adjustment: Plan['adjustment'],
  dates: readonly string[],
): Plan['adjustment'] {
  if (adjustment === null) return null
  const all = Object.entries(adjustment.replacedOverrides)
  const kept = all.filter(([day]) => !dates.includes(day))
  if (kept.length === all.length) return adjustment
  return kept.length === 0 ? null : { ...adjustment, replacedOverrides: Object.fromEntries(kept) }
}

/** The dates whose override differs, dropped ones included. */
function changedDates(before: Plan['overrides'], after: Plan['overrides']): string[] {
  return Object.keys({ ...before, ...after }).filter((date) => before[date] !== after[date])
}

/**
 * The patch for dates edited by hand. Dates pruned with them leave the restore list too, as they do
 * when the edit is applied (plan-edit.ts): otherwise the whole list would have to be sent, over one
 * another device may have accepted since.
 */
function editedDates(
  plan: Plan,
  overrides: Plan['overrides'],
  dates: readonly string[],
  today: string,
): PlanPatch {
  const pruned = pruneOverrides(overrides, today)
  const patch: PlanPatch = { overrides: pruned }
  const adjustment = withoutEditedDates(plan.adjustment, [
    ...dates,
    ...changedDates(plan.overrides, pruned),
  ])
  if (adjustment !== plan.adjustment) patch.adjustment = adjustment
  return patch
}

/** What an edit of the schedule reads: today's workout, finished or under way, keeps today. */
export interface WeekdayContext {
  today: string
  nowIso: string
  workouts: readonly ScheduleWorkout[]
}

/** Whether a workout on a routine started today, finished or still open. */
function startedToday(routineId: string, { today, nowIso, workouts }: WeekdayContext): boolean {
  const now = Date.parse(nowIso)
  const offset = offsetMinutesOf(nowIso) ?? 0
  return workouts.some(
    (w) =>
      w.routineId === routineId &&
      Date.parse(w.startedAt) <= now &&
      localDayOf(w.startedAt, offset) === today,
  )
}

/** In week mode, today's workout once it was started and `next` would replace it, else null. */
function trainedToday(
  plan: Plan,
  next: string | null,
  live: ReadonlySet<string>,
  ctx: WeekdayContext,
): string | null {
  const planned = plan.mode === 'week' ? scheduledOn(plan, ctx.today, live) : null
  if (planned === null || planned === next) return null
  return startedToday(planned, ctx) ? planned : null
}

/**
 * One routine (or none, a rest day) per weekday (owner decision D11). In week mode the weekday's
 * past dates, and today once its workout is started, are first recorded as they read now, so a new
 * plan never rewrites history. A deleted routine is recorded as Rest: its id would read as the new
 * weekday plan. If today's workout is then discarded, today still holds it as a date override.
 */
export function setWeekday(
  plan: Plan,
  day: Weekday,
  routineId: string | null,
  live: ReadonlySet<string>,
  ctx: WeekdayContext,
): PlanPatch {
  const { today } = ctx
  const patch: PlanPatch = { week: { ...plan.week, [day]: routineId } }
  if (plan.mode !== 'week') return patch
  const overrides = { ...plan.overrides }
  for (let back = 1; back <= OVERRIDE_HISTORY_DAYS; back++) {
    const date = addDays(today, -back)
    if (weekdayOf(date) === day) overrides[date] = scheduledOn(plan, date, live) ?? 'rest'
  }
  const trained = weekdayOf(today) === day ? trainedToday(plan, routineId, live, ctx) : null
  if (trained !== null) overrides[today] = trained
  return { ...patch, ...editedDates(plan, overrides, trained === null ? [] : [today], today) }
}

/**
 * Plans a date's weekday every week; the date itself goes back to that plan, unless it is past or
 * today with its workout started.
 */
export function assignEvery(
  plan: Plan,
  date: string,
  routineId: string | null,
  live: ReadonlySet<string>,
  ctx: WeekdayContext,
): PlanPatch {
  const { today } = ctx
  const patch = setWeekday(plan, weekdayOf(date), routineId, live, ctx)
  if (date < today) return patch
  if (date === today && trainedToday(plan, routineId, live, ctx) !== null) return patch
  const { [date]: _cleared, ...overrides } = patch.overrides ?? plan.overrides
  return { ...patch, ...editedDates({ ...plan, ...patch }, overrides, [date], today) }
}

/**
 * Sets a date to a routine, rest, or back to as planned (null). Only today through today + 13.
 */
export function setOverride(
  plan: Plan,
  date: string,
  value: string | 'rest' | null,
  today: string,
): PlanEdit<'outside_window'> {
  if (!inWindow(date, today)) return { ok: false, reason: 'outside_window' }
  const { [date]: _replaced, ...overrides } = plan.overrides
  if (value !== null) overrides[date] = value
  return { ok: true, patch: editedDates(plan, overrides, [date], today) }
}

/** Whether `date` is from `back` days before today through today + 13. */
function inWindow(date: string, today: string, back = 0): boolean {
  const from = dayIndex(today)
  const at = dayIndex(date)
  if (from === null) throw new RangeError(`invalid day: ${today}`)
  return at !== null && at >= from - back && at < from + OVERRIDE_WINDOW_DAYS
}

/**
 * Moves a date's session to a date from today through today + 13. Dates from today on swap, an
 * empty target leaving Rest behind; a past date becomes Rest, so it is not also counted as missed.
 */
export function moveSession(
  plan: Plan,
  from: string,
  to: string,
  live: ReadonlySet<string>,
  today: string,
): PlanEdit<'outside_window' | 'nothing_to_move'> {
  if (!inWindow(to, today) || !inWindow(from, today, OVERRIDE_HISTORY_DAYS))
    return { ok: false, reason: 'outside_window' }
  const moved = scheduledOn(plan, from, live)
  if (moved === null || from === to) return { ok: false, reason: 'nothing_to_move' }
  const overrides = { ...plan.overrides }
  const put = (date: string, routineId: string | null) => {
    delete overrides[date]
    // What the weekday already plans needs no override. A past Rest is always recorded.
    const asPlanned =
      plan.mode === 'week' && date >= today && scheduledOn({ ...plan, overrides }, date, live)
    if (asPlanned !== routineId) overrides[date] = routineId ?? 'rest'
  }
  put(from, from < today ? null : scheduledOn(plan, to, live))
  put(to, moved)
  return { ok: true, patch: editedDates(plan, overrides, [from, to], today) }
}

/**
 * Clears a routine about to be deleted from the week, the date overrides and the adjustment, but
 * not the loop (`saveLoop` keeps the pass's credit). Past days it was planned on become Rest.
 * Dates it changes leave the restore list, except those ahead that still have a workout or a Rest
 * to put back. Only what changes is in the patch, so it is empty for a routine used nowhere.
 */
export function clearRoutine(plan: Plan, routineId: string, today: string): PlanPatch {
  const patch: PlanPatch = {}
  const overrides = { ...plan.overrides }
  const weekdays = WEEKDAYS.filter((day) => plan.week[day] === routineId)
  if (weekdays.length > 0) {
    patch.week = { ...plan.week, ...Object.fromEntries(weekdays.map((day) => [day, null])) }
    if (plan.mode === 'week') {
      for (let back = 1; back <= OVERRIDE_HISTORY_DAYS; back++) {
        const date = addDays(today, -back)
        if (weekdays.includes(weekdayOf(date))) overrides[date] ??= 'rest'
      }
    }
  }
  for (const [date, value] of Object.entries(overrides)) {
    if (value !== routineId) continue
    if (date < today) overrides[date] = 'rest'
    else delete overrides[date]
  }
  if (changedDates(plan.overrides, overrides).length > 0)
    patch.overrides = pruneOverrides(overrides, today)
  const restores = (date: string) => {
    const replaced = plan.adjustment?.replacedOverrides[date] ?? null
    return date >= today && replaced !== null && replaced !== routineId
  }
  const settled = changedDates(plan.overrides, patch.overrides ?? plan.overrides).filter(
    (date) => !restores(date),
  )
  const adjustment = withoutEditedDates(plan.adjustment, settled)
  if (adjustment !== plan.adjustment) patch.adjustment = adjustment
  const replaced = Object.entries(adjustment?.replacedOverrides ?? {})
  if (adjustment !== null && replaced.some(([, value]) => value === routineId)) {
    patch.adjustment = {
      ...adjustment,
      replacedOverrides: Object.fromEntries(
        replaced.map(([date, value]) => [date, value === routineId ? null : value]),
      ),
    }
  }
  return patch
}

/**
 * Switching keeps the saved loop, the weekdays, past dates and a date set for today once its
 * workout is started. It clears the other dates set from today on, with the adjustment's undo.
 * Leaving a running loop or clearing dates should ask first.
 */
export function switchMode(
  plan: Plan,
  mode: PlanMode,
  ctx: WeekdayContext,
): { patch: PlanPatch; confirm: boolean; clearsDates: boolean } {
  if (mode === plan.mode) return { patch: {}, confirm: false, clearsDates: false }
  const { today } = ctx
  const kept = Object.entries(plan.overrides).filter(
    ([date, value]) => date < today || (date === today && startedToday(value, ctx)),
  )
  const clearsDates = kept.length < Object.keys(plan.overrides).length
  const patch: PlanPatch = { mode }
  if (clearsDates) patch.overrides = pruneOverrides(Object.fromEntries(kept), today)
  if (plan.adjustment !== null) patch.adjustment = null
  const leavingLoop = plan.mode === 'rotation' && plan.loop.routineIds.length > 0
  return { patch, confirm: leavingLoop || clearsDates, clearsDates }
}
