// Training load: session RPE (CR-10 x minutes) for every session, lifting included, and time in
// heart-rate zones for cardio. [E 04#23-26] Weekly totals only: no acute:chronic ratio and no
// alert built on one, because the evidence does not support them. [E 02 bottom line, 04#23-26]
import { dayIndex, localDayOf, type WeekStart } from './local-day.ts'
import { addDays, weekStartDay } from './schedule.ts'

export interface LoadSession {
  kind: 'lift' | 'cardio'
  startedAt: string
  /** Null while the session is still open: it counts for nothing yet. */
  endedAt: string | null
  /** Moving time in seconds when the device reported one; otherwise start to finish is used. */
  movingS: number | null
  /** How hard the whole session felt, 0 (rest) to 10 (maximal), or null when not rated. */
  rpe: number | null
  /** Seconds in heart-rate zones 0 to 5, or null. */
  zoneS: readonly number[] | null
  /** Which method counted the zones; two methods are not known to be comparable. */
  zoneSource: 'whoop' | 'health-hr' | null
}

/** The minutes a session lasted: moving time when known, else start to finish. */
export function sessionMinutes(session: LoadSession): number {
  if (session.movingS !== null) return session.movingS / 60
  if (session.endedAt === null) return 0
  return Math.max(0, (Date.parse(session.endedAt) - Date.parse(session.startedAt)) / 60_000)
}

/** Session RPE load in arbitrary units: the rating times the minutes. Null when not rated. */
export function sessionLoad(rpe: number | null, minutes: number): number | null {
  if (rpe !== null && !(rpe >= 0 && rpe <= 10)) throw new RangeError(`rpe out of range: ${rpe}`)
  if (!(minutes >= 0)) throw new RangeError(`minutes out of range: ${minutes}`)
  return rpe === null ? null : Math.round(rpe * minutes)
}

export interface WeekLoad {
  /** The first day of the week, YYYY-MM-DD. */
  weekStart: string
  sessions: number
  minutes: number
  /** The sum of session loads over the rated sessions only. */
  load: number
  /** Finished sessions with no rating: their load is missing from `load`, not guessed. */
  unrated: number
  /** Seconds in zones 0 to 5 summed over the sessions that have zones, or null when none has. */
  zoneS: number[] | null
  /** The methods behind `zoneS`, sorted; more than one means the sum mixes them. */
  zoneSources: ('whoop' | 'health-hr')[]
}

/**
 * Totals for the last `weeks` weeks, oldest first, the week holding `today` last. A session
 * belongs to the local day it started on; `offsetMinutes` places a session stamped without
 * its own offset.
 */
export function weeklyLoad(
  sessions: readonly LoadSession[],
  opts: { today: string; weekStart: WeekStart; weeks: number; offsetMinutes: number },
): WeekLoad[] {
  if (!Number.isInteger(opts.weeks) || opts.weeks < 1)
    throw new RangeError(`weeks must be a positive integer, got ${opts.weeks}`)
  const todayIndex = dayIndex(opts.today)
  if (todayIndex === null) throw new RangeError(`invalid day: ${opts.today}`)
  const thisWeek = weekStartDay(opts.today, opts.weekStart)
  const weeks: WeekLoad[] = Array.from({ length: opts.weeks }, (_, i) => ({
    weekStart: addDays(thisWeek, -7 * (opts.weeks - 1 - i)),
    sessions: 0,
    minutes: 0,
    load: 0,
    unrated: 0,
    zoneS: null,
    zoneSources: [],
  }))
  const firstIndex = dayIndex(weeks[0]?.weekStart ?? '') ?? todayIndex
  for (const session of sessions) {
    if (session.endedAt === null) continue
    const index = dayIndex(localDayOf(session.startedAt, opts.offsetMinutes))
    if (index === null || index < firstIndex || index > todayIndex) continue
    const week = weeks[Math.floor((index - firstIndex) / 7)]
    if (week === undefined) continue
    const minutes = sessionMinutes(session)
    const load = sessionLoad(session.rpe, minutes)
    week.sessions += 1
    week.minutes += minutes
    if (load === null) week.unrated += 1
    else week.load += load
    if (session.zoneS !== null && session.zoneS.length === 6) {
      const zones = session.zoneS
      week.zoneS = (week.zoneS ?? [0, 0, 0, 0, 0, 0]).map((s, z) => s + (zones[z] ?? 0))
      if (session.zoneSource !== null && !week.zoneSources.includes(session.zoneSource))
        week.zoneSources.push(session.zoneSource)
    }
  }
  for (const week of weeks) {
    week.minutes = Math.round(week.minutes)
    week.zoneSources.sort()
  }
  return weeks
}
