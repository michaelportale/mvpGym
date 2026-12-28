// Home tab helpers: what was done today, and the plain lines for the next session and the tally.
// "Today" is the device's local date, passed in; a timestamp falls on its local day (localDayOf).

import { localDayOf } from './local-day.ts'
import { type ExerciseLookup, findPrEvents, type PrEvent } from './prs.ts'
import type { NextSession, WeekTally } from './schedule.ts'
import { weekdayOf } from './schedule.ts'
import { workoutVolumeKg } from './volume.ts'
import { isFinished, type Workout } from './workout.ts'

export interface TodaySummary {
  workouts: { id: string; routineId: string | null; name: string | null; durationS: number }[]
  /** Working sets completed today. */
  workingSets: number
  volumeKg: number
  /** A counted set lacked a load or reps, so the volume is a floor. */
  volumePartial: boolean
  prs: PrEvent[]
}

/** Workouts finished today and the work done in them today, or null when none finished today. */
export function todaySummary(
  workouts: readonly Workout[],
  today: string,
  lookup: ExerciseLookup,
  deviceOffsetMinutes: number,
): TodaySummary | null {
  const isToday = (stamp: string | null) =>
    stamp !== null && localDayOf(stamp, deviceOffsetMinutes) === today
  const finished = workouts.filter((w) => isFinished(w) && isToday(w.endedAt))
  if (finished.length === 0) return null
  const ids = new Set(finished.map((w) => w.id))
  const sets = finished.flatMap((w) => w.sets.filter((s) => isToday(s.completedAt)))
  const volume = workoutVolumeKg(sets, lookup)
  return {
    workouts: finished.map((w) => ({
      id: w.id,
      routineId: w.routineId,
      name: w.name,
      durationS:
        Math.max(0, Math.round((Date.parse(w.endedAt ?? '') - Date.parse(w.startedAt)) / 1000)) ||
        0,
    })),
    workingSets: sets.filter((s) => s.kind === 'working').length,
    volumeKg: volume.kg,
    volumePartial: volume.partial,
    prs: findPrEvents(workouts, lookup).filter((event) => ids.has(event.workoutId)),
  }
}

const DAY_NAMES: Record<ReturnType<typeof weekdayOf>, string> = {
  mon: 'Monday',
  tue: 'Tuesday',
  wed: 'Wednesday',
  thu: 'Thursday',
  fri: 'Friday',
  sat: 'Saturday',
  sun: 'Sunday',
}
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** "Thursday" within the coming week, "Thursday 17 Dec" further out. */
function dayLabel(day: string, today: string): string {
  const name = DAY_NAMES[weekdayOf(day)]
  const ahead = (Date.parse(day) - Date.parse(today)) / 86_400_000
  if (ahead < 7) return name
  return `${name} ${Number(day.slice(8, 10))} ${MONTHS[Number(day.slice(5, 7)) - 1]}`
}

/** The Home next-session card's title and reason line. */
export function nextSessionLine(
  next: NextSession | null,
  ctx: { today: string; nameOf: (routineId: string) => string | undefined; hasRoutines: boolean },
): { title: string; detail: string } {
  if (next === null) {
    return { title: ctx.hasRoutines ? 'Nothing scheduled' : 'Make your first routine', detail: '' }
  }
  const name = ctx.nameOf(next.routineId) ?? 'Untitled routine'
  const on = dayLabel(next.on, ctx.today)
  switch (next.reason) {
    case 'weekday':
      return { title: `Next: ${name}`, detail: `Today · ${on}` }
    case 'loop':
      return { title: `Next: ${name}`, detail: 'Next in your rotation' }
    case 'override':
      return {
        title: `Next: ${name}`,
        detail: next.on === ctx.today ? 'Pinned for today' : `Pinned for ${on}`,
      }
    case 'rest': {
      const lead = next.doneToday ? 'Done for today.' : 'Rest day.'
      return { title: `${lead} Next: ${name} · ${on}`, detail: '' }
    }
  }
}

const trainedDays = (days: number) => `${days} ${days === 1 ? 'day' : 'days'} trained this week`

/** "3 of 5 this week", "2 of 3 this pass", or trained days when nothing is planned. */
export function tallyLine(tally: WeekTally): string {
  switch (tally.kind) {
    case 'week':
      if (tally.planned > 0) return `${tally.trained} of ${tally.planned} this week`
      return tally.trained === 0 ? 'Nothing planned this week' : trainedDays(tally.trained)
    case 'pass':
      return tally.total === 0
        ? 'Your rotation is empty'
        : `${tally.done} of ${tally.total} this pass`
    case 'none':
      return trainedDays(tally.trained)
  }
}
