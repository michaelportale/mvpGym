// Local training reminders and the missed-workout nudge (F11, D24 local only, D34 one neutral
// tone). Pure: the app passes the clock and the device's UTC offset per day, plans the next 14
// days, and replaces what is scheduled on every sync and schedule edit.
//
// Rules:
// - A reminder fires at the chosen local time on each planned day: in week mode a day with a
//   routine, in rotation a day Today names a session for, with what is logged by now.
//   None mode plans nothing.
// - The nudge fires on a planned day with nothing logged, at the later of 20:00 or the reminder
//   time + 2 h, and only if that is no later than 21:30.
// - Never on a rest day, on a day already logged, or today while a workout is open.
// - Rotation: only the second day off in a row is a miss (and nudged).
// - After three misses in a row, nudges stop until a workout is logged. With no workout ever
//   logged there is no streak to count. Past days are judged by the plan as it is now, so setting
//   a rotation's workout for a later date can start nudges again.
// - An alert time already passed is never planned.

import { dayIndex, isoAtOffset, localDate, localDayOf, MS_PER_DAY } from './local-day.ts'
import { addDays, nextSession, type Plan, type ScheduleWorkout, scheduledOn } from './schedule.ts'

export interface ReminderSettings {
  on: boolean
  /** Local 'HH:MM'. */
  time: string
  nudge: boolean
}

export const DEFAULT_REMINDER_SETTINGS: ReminderSettings = {
  on: false,
  time: '18:00',
  nudge: false,
}
export const REMINDER_DAYS = 14
export const NUDGE_EARLIEST = '20:00'
export const NUDGE_LATEST = '21:30'
/** Nudges stop after this many misses in a row. */
export const MAX_NUDGED_MISSES = 3
const LOOKBACK_DAYS = 60
const MINUTE = 60_000

export interface PlannedAlert {
  /** `reminder:<day>` or `nudge:<day>`: stable per day, so rescheduling replaces in place. */
  id: string
  kind: 'reminder' | 'nudge'
  day: string
  fireAtMs: number
  title: string
  body: string
}

export interface ReminderInput {
  plan: Plan
  routines: readonly { id: string; name: string }[]
  workouts: readonly ScheduleWorkout[]
  settings: ReminderSettings
  nowMs: number
  /** The device's UTC offset in minutes on a local day (follows time zone and DST changes). */
  offsetOn: (day: string) => number
  activeWorkoutId: string | null
}

export const ALERT_PREFIXES = ['reminder:', 'nudge:'] as const

const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/

/** Minutes after midnight for 'HH:MM'; RangeError otherwise. */
export function minutesOfTime(time: string): number {
  const match = TIME_RE.exec(time)
  if (!match) throw new RangeError(`invalid time: ${time}`)
  return Number(match[1]) * 60 + Number(match[2])
}

export function isReminderTime(time: string): boolean {
  return TIME_RE.test(time)
}

export function planReminders(input: ReminderInput): PlannedAlert[] {
  const { plan, settings } = input
  const reminderMinutes = minutesOfTime(settings.time)
  if (!settings.on || plan.mode === 'none') return []
  const offset = input.offsetOn(localDate(input.nowMs, 0))
  const today = localDate(input.nowMs, offset)
  const nowIso = isoAtOffset(input.nowMs, offset)
  const live = new Set(input.routines.map((r) => r.id))
  const names = new Map(input.routines.map((r) => [r.id, r.name]))
  const logged = new Set(input.workouts.map((w) => localDayOf(w.startedAt, offset)))
  const at = (day: string, minutes: number) =>
    (dayIndex(day) as number) * MS_PER_DAY + minutes * MINUTE - input.offsetOn(day) * MINUTE

  /** The routine a day is planned for, or null for none. */
  const plannedOn = (day: string): string | null => {
    if (plan.mode === 'week') return scheduledOn(plan, day, live)
    if (plan.overrides[day] === 'rest') return null
    const next = nextSession(plan, input.routines, input.workouts, {
      today: day,
      nowIso,
      activeWorkoutId: input.activeWorkoutId,
    })
    return next?.on === day ? next.routineId : null
  }
  const isMiss = (day: string): boolean => {
    if (plannedOn(day) === null || logged.has(day)) return false
    return plan.mode !== 'rotation' || !logged.has(addDays(day, -1))
  }

  // Misses in a row before today, back to the latest logged workout.
  let misses = 0
  if (logged.size > 0) {
    for (let back = 1; back <= LOOKBACK_DAYS; back++) {
      const day = addDays(today, -back)
      if (logged.has(day)) break
      if (isMiss(day)) misses++
    }
  }

  const nudgeMinutes = Math.max(minutesOfTime(NUDGE_EARLIEST), reminderMinutes + 120)
  const nudgeFits = nudgeMinutes <= minutesOfTime(NUDGE_LATEST)
  const alerts: PlannedAlert[] = []
  for (let d = 0; d < REMINDER_DAYS; d++) {
    const day = addDays(today, d)
    if (logged.has(day)) misses = 0 // a logged workout ends the streak
    const planned = plannedOn(day)
    if (planned === null) continue
    const busy = logged.has(day) || (d === 0 && input.activeWorkoutId !== null)
    const what = names.get(planned) ?? 'Your next session'
    const reminderAt = at(day, reminderMinutes)
    if (!busy && reminderAt > input.nowMs) {
      alerts.push({
        id: `reminder:${day}`,
        kind: 'reminder',
        day,
        fireAtMs: reminderAt,
        title: 'Training today',
        body: `${what} is planned for today.`,
      })
    }
    if (busy || !isMiss(day)) continue
    const nudged = settings.nudge && nudgeFits && misses < MAX_NUDGED_MISSES
    misses++
    const nudgeAt = at(day, nudgeMinutes)
    if (nudged && nudgeAt > input.nowMs) {
      alerts.push({
        id: `nudge:${day}`,
        kind: 'nudge',
        day,
        fireAtMs: nudgeAt,
        title: 'Nothing logged today',
        body: `${what} is still planned. Log it, or mark the day as rest in Plan.`,
      })
    }
  }
  return alerts
}

/**
 * What to change so the scheduled reminder alerts become `planned`: cancel the reminder and
 * nudge ids no longer planned (other alerts, such as rest, are left alone) and schedule every
 * planned one. Scheduling an id that exists replaces it, so nothing is ever duplicated.
 */
export function rescheduleDiff(
  scheduledIds: readonly string[],
  planned: readonly PlannedAlert[],
): { cancel: string[]; schedule: PlannedAlert[] } {
  const keep = new Set(planned.map((a) => a.id))
  const ours = (id: string) => ALERT_PREFIXES.some((prefix) => id.startsWith(prefix))
  return {
    cancel: scheduledIds.filter((id) => ours(id) && !keep.has(id)),
    schedule: [...planned],
  }
}
