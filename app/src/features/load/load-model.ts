// Training load on the phone: a one-tap effort rating after any session, and weekly totals of
// sessions, minutes, session load (rating x minutes) and time in heart-rate zones. Totals only:
// no acute:chronic ratio and no alert built on one (core load.ts says why).
import {
  cardioSessionRow,
  dayIndex,
  type LoadSession,
  localDayOf,
  type RowReader,
  type SyncEngine,
  sessionMinutes,
  type Unit,
  type WeekStart,
  weeklyLoad,
  workoutRow,
} from '@gym-next/core'
import { cardioRows } from '../cardio/cardio-model.ts'

export interface RateTarget {
  table: 'workouts' | 'cardio_sessions'
  id: string
}

interface Rated extends LoadSession {
  target: RateTarget
  name: string | null
}

function ratedSessions(view: RowReader): Rated[] {
  const lifts = view.list('workouts').flatMap((raw): Rated[] => {
    const parsed = workoutRow.safeParse(raw)
    if (!parsed.success) return []
    const w = parsed.data
    return [
      {
        target: { table: 'workouts', id: w.id },
        name: w.name,
        kind: 'lift',
        startedAt: w.startedAt,
        endedAt: w.endedAt,
        movingS: null,
        rpe: w.rpe,
        zoneS: null,
        zoneSource: null,
      },
    ]
  })
  const cardio = view.list('cardio_sessions').flatMap((raw): Rated[] => {
    const parsed = cardioSessionRow.safeParse(raw)
    if (!parsed.success) return []
    const c = parsed.data
    return [
      {
        target: { table: 'cardio_sessions', id: c.id },
        name: null,
        kind: 'cardio',
        startedAt: c.startedAt,
        endedAt: c.endedAt,
        movingS: c.durationS,
        rpe: c.rpe,
        zoneS: c.zoneS,
        zoneSource: c.zoneS === null ? null : c.intensitySource,
      },
    ]
  })
  return [...lifts, ...cardio].sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt))
}

/** Every workout and cardio session as core's load sessions, oldest first. */
export function loadSessionsOf(view: RowReader): LoadSession[] {
  return ratedSessions(view).map(({ target: _target, name: _name, ...session }) => session)
}

/** The session's rating, null when not rated, undefined when the session is gone. */
export function effortOf(view: RowReader, target: RateTarget): number | null | undefined {
  const row = view.read(target.table, target.id)
  if (row === undefined) return undefined
  return typeof row.rpe === 'number' ? row.rpe : null
}

export type Rating = { status: 'saved' } | { status: 'failed'; error: unknown }

/** One tap: store how hard the whole session felt (0 to 10), or clear it with null. */
export function rateSession(engine: SyncEngine, target: RateTarget, rpe: number | null): Rating {
  try {
    engine.mutate(target.table === 'workouts' ? 'updateWorkout' : 'updateCardioSession', {
      id: target.id,
      patch: { rpe },
    })
    return { status: 'saved' }
  } catch (error) {
    return { status: 'failed', error }
  }
}

export interface UnratedSession extends RateTarget {
  title: string
  detail: string
}

/** Finished sessions that started today or yesterday and have no rating yet, newest first. */
export function unratedRecent(
  view: RowReader,
  today: string,
  offsetMinutes: number,
  unit: Unit,
): UnratedSession[] {
  const todayIndex = dayIndex(today)
  if (todayIndex === null) return []
  const cardioTitle = new Map(cardioRows(view, unit).map((row) => [row.id, row.title]))
  return ratedSessions(view)
    .flatMap((session): (UnratedSession & { at: number })[] => {
      if (session.endedAt === null || session.rpe !== null) return []
      const index = dayIndex(localDayOf(session.startedAt, offsetMinutes))
      if (index === null || index > todayIndex || index < todayIndex - 1) return []
      const title =
        session.kind === 'lift'
          ? (session.name ?? 'Workout')
          : (cardioTitle.get(session.target.id) ?? 'Cardio')
      return [
        {
          ...session.target,
          title,
          detail: `${index === todayIndex ? 'Today' : 'Yesterday'} · ${Math.round(sessionMinutes(session))} min`,
          at: Date.parse(session.startedAt),
        },
      ]
    })
    .sort((a, b) => b.at - a.at)
    .map(({ at: _at, ...session }) => session)
}

export interface LoadWeekRow {
  key: string
  title: string
  detail: string
  /** Says how many sessions have no rating, so the load is read as a floor. */
  note: string | null
  zones: string | null
  zonesNote: string | null
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const dayMonth = (day: string) =>
  `${Number(day.slice(8, 10))} ${MONTHS[Number(day.slice(5, 7)) - 1]}`

function weekStartOf(view: RowReader): WeekStart {
  return view.list('settings')[0]?.weekStart === 'sunday' ? 'sunday' : 'monday'
}

/** The last `weeks` weeks, this week first. */
export function loadWeekRows(
  view: RowReader,
  today: string,
  offsetMinutes: number,
  weeks = 8,
): LoadWeekRow[] {
  const totals = weeklyLoad(loadSessionsOf(view), {
    today,
    weekStart: weekStartOf(view),
    weeks,
    offsetMinutes,
  })
  const thisWeek = totals.at(-1)?.weekStart
  return totals.reverse().map((week) => {
    const zoneMinutes = week.zoneS?.slice(1).map((seconds) => Math.round(seconds / 60)) ?? null
    return {
      key: week.weekStart,
      title:
        week.weekStart === thisWeek ? 'This week so far' : `Week of ${dayMonth(week.weekStart)}`,
      detail:
        week.sessions === 0
          ? 'No sessions'
          : `${week.sessions} ${week.sessions === 1 ? 'session' : 'sessions'} · ${week.minutes} min · load ${week.load}`,
      note:
        week.unrated === 0
          ? null
          : `${week.unrated} ${week.unrated === 1 ? 'session' : 'sessions'} not rated, so this load is too low.`,
      zones: zoneMinutes === null ? null : `Minutes in zones 1 to 5: ${zoneMinutes.join(', ')}`,
      zonesNote:
        week.zoneSources.length > 1
          ? 'Adds WHOOP zones and zones counted from heart rate. The two may not use the same cutoffs.'
          : null,
    }
  })
}
