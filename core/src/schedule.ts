// The plan schedule: a fixed week or a rotating loop, read from the plan row and workout history.
// The loop's pass is derived by replaying finished workouts; nothing about it is stored but its
// start. Dates are local 'YYYY-MM-DD' strings with UTC arithmetic; core never reads a clock.

import type { z } from 'zod'
import { dayFromIndex, dayIndex, offsetMinutesOf, type WeekStart } from './local-day.ts'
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

/** The local date a timestamp was written in: its date part, read with its own offset. */
function dayOf(iso: string): string {
  return iso.slice(0, 10)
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
function countable(
  workouts: readonly ScheduleWorkout[],
  nowMs: number,
  activeWorkoutId: string | null = null,
): (ScheduleWorkout & { endedAt: string })[] {
  return workouts.filter(
    (w): w is ScheduleWorkout & { endedAt: string } =>
      w.endedAt !== null &&
      w.id !== activeWorkoutId &&
      Date.parse(w.endedAt) <= nowMs &&
      Date.parse(w.startedAt) <= nowMs,
  )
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

/** What to train next, or null when nothing is scheduled. Never throws on dangling ids. */
export function nextSession(
  plan: Plan,
  routines: readonly { id: string }[],
  workouts: readonly ScheduleWorkout[],
  ctx: ScheduleContext,
): NextSession | null {
  if (dayIndex(ctx.today) === null) throw new RangeError(`invalid day: ${ctx.today}`)
  const live = new Set(routines.map((r) => r.id))
  if (plan.mode === 'week') {
    const finished = countable(workouts, Date.parse(ctx.nowIso), ctx.activeWorkoutId)
    let doneToday = false
    for (let d = 0; d < OVERRIDE_WINDOW_DAYS; d++) {
      const on = addDays(ctx.today, d)
      const { routineId, pinned } = weekRoutineOn(plan, on, live)
      if (routineId === null) continue
      if (d === 0) {
        doneToday = finished.some((w) => w.routineId === routineId && dayOf(w.startedAt) === on)
        if (!doneToday) return { routineId, reason: pinned ? 'override' : 'weekday', on, doneToday }
        continue
      }
      return { routineId, reason: 'rest', on, doneToday }
    }
    return null
  }
  if (plan.mode === 'rotation') {
    const pass = currentPass(plan, routines, workouts, ctx.nowIso, ctx.activeWorkoutId)
    const pinnedLater = new Set<string>()
    let earliestPin: { routineId: string; on: string } | null = null
    for (const [on, value] of Object.entries(plan.overrides).sort(([a], [b]) => (a < b ? -1 : 1))) {
      if (value === 'rest' || on < ctx.today || !pass.loop.includes(value)) continue
      if (pass.done.has(value)) continue
      if (on === ctx.today) return { routineId: value, reason: 'override', on, doneToday: false }
      pinnedLater.add(value)
      earliestPin ??= { routineId: value, on }
    }
    const next = pass.loop.find((r) => !pass.done.has(r) && !pinnedLater.has(r))
    if (next !== undefined)
      return { routineId: next, reason: 'loop', on: ctx.today, doneToday: false }
    return earliestPin && { ...earliestPin, reason: 'override', doneToday: false }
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
  const trained = new Set(
    countable(workouts, Date.parse(opts.nowIso))
      .map((w) => dayOf(w.startedAt))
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

/** One routine (or none, a rest day) per weekday (owner decision D11). */
export function setWeekday(plan: Plan, day: Weekday, routineId: string | null): PlanPatch {
  return { week: { ...plan.week, [day]: routineId } }
}

/**
 * Sets a date to a routine, rest, or back to as planned (null). Only today through today + 13;
 * overrides for past dates are pruned.
 */
export function setOverride(
  plan: Plan,
  date: string,
  value: string | 'rest' | null,
  today: string,
): PlanEdit<'outside_window'> {
  const from = dayIndex(today)
  const at = dayIndex(date)
  if (from === null) throw new RangeError(`invalid day: ${today}`)
  if (at === null || at < from || at >= from + OVERRIDE_WINDOW_DAYS) {
    return { ok: false, reason: 'outside_window' }
  }
  const overrides = Object.fromEntries(
    Object.entries(plan.overrides).filter(([day]) => day >= today && day !== date),
  )
  if (value !== null) overrides[date] = value
  return { ok: true, patch: { overrides } }
}

/** Switching keeps the saved loop and weekdays; leaving a running loop should ask first. */
export function switchMode(plan: Plan, mode: PlanMode): { patch: PlanPatch; confirm: boolean } {
  const leavingLoop =
    plan.mode === 'rotation' && mode !== 'rotation' && plan.loop.routineIds.length > 0
  return { patch: { mode }, confirm: leavingLoop }
}
