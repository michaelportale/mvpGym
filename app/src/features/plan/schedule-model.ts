// "How you train" (plan-and-exercises §3): fixed week, rotation loop or none, plus the next 14
// days. Every rule is core's (schedule.ts); this module reads the plan row and writes updatePlan
// patches. The plan row arrives with the first sync; until then writes are refused with a reason.
import {
  addDays,
  saveLoop as coreSaveLoop,
  currentPass,
  OVERRIDE_WINDOW_DAYS,
  type Plan,
  type PlanMode,
  type PlanPatch,
  planRow,
  type RowReader,
  type SyncEngine,
  scheduledOn,
  setOverride,
  setWeekday,
  startOver,
  switchMode,
  type Weekday,
  weekdayOf,
} from '@mvpgym/core'
import { activeWorkoutId, workoutsOf } from '../train/session-model.ts'
import { planRoutines } from './plan-model.ts'

export interface ScheduleCtx {
  /** Now, ISO with the device offset. */
  nowIso: string
  /** The device's local date, 'YYYY-MM-DD'. */
  today: string
}

export type ScheduleWrite =
  | { status: 'saved' }
  | { status: 'refused'; reason: string }
  | { status: 'failed'; error: unknown }

const NO_PLAN = 'Your plan arrives with the first sync. Try again once you are online.'

export function planOf(view: RowReader): Plan | null {
  const row = view.list('plan')[0]
  return row === undefined ? null : planRow.parse(row)
}

/** One updatePlan from a patch builder; refused until the plan row has synced. */
export function writePlan(
  engine: SyncEngine,
  patch: (plan: Plan) => PlanPatch | ScheduleWrite,
): ScheduleWrite {
  const plan = planOf(engine.view())
  if (plan === null) return { status: 'refused', reason: NO_PLAN }
  try {
    const result = patch(plan)
    if ('status' in result) return result
    engine.mutate('updatePlan', { id: plan.id, patch: result })
    return { status: 'saved' }
  } catch (error) {
    return { status: 'failed', error }
  }
}

const WEEK_FROM_MONDAY: readonly Weekday[] = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']
const WEEK_FROM_SUNDAY: readonly Weekday[] = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']
const DAY_LABEL: Readonly<Record<Weekday, string>> = {
  mon: 'Mon',
  tue: 'Tue',
  wed: 'Wed',
  thu: 'Thu',
  fri: 'Fri',
  sat: 'Sat',
  sun: 'Sun',
}
export const DAY_NAME: Readonly<Record<Weekday, string>> = {
  mon: 'Monday',
  tue: 'Tuesday',
  wed: 'Wednesday',
  thu: 'Thursday',
  fri: 'Friday',
  sat: 'Saturday',
  sun: 'Sunday',
}
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

export const MODE_NAMES: Readonly<Record<PlanMode, string>> = {
  week: 'Fixed week',
  rotation: 'Rotation',
  none: 'None',
}

export interface LoopEntry {
  id: string
  name: string
  next: boolean
  done: boolean
}
export interface WeekEntry {
  day: Weekday
  label: string
  routineId: string | null
  /** The routine's name, or "Rest". */
  name: string
}
export interface DayEntry {
  date: string
  /** "Today", else "Sun 6 Dec". */
  label: string
  /** The routine dated for the day, "Rest", or in rotation "Next in the loop". */
  line: string
  /** A date override is set (shown with "Back to plan"). */
  pinned: boolean
  value: string | 'rest' | null
}

export interface ScheduleView {
  mode: PlanMode
  summary: string
  loop: LoopEntry[]
  week: WeekEntry[]
  days: DayEntry[]
  /** The loop has a pass to start over. */
  loopStarted: boolean
}

function dayLabel(date: string, today: string): string {
  if (date === today) return 'Today'
  const month = MONTHS[Number(date.slice(5, 7)) - 1] ?? ''
  return `${DAY_LABEL[weekdayOf(date)]} ${Number(date.slice(8, 10))} ${month}`
}

export function scheduleView(view: RowReader, ctx: ScheduleCtx): ScheduleView | null {
  const plan = planOf(view)
  if (plan === null) return null
  const routines = planRoutines(view)
  const nameOf = (id: string | null) =>
    id === null ? 'Rest' : (routines.find((r) => r.id === id)?.name ?? 'Rest')
  const live = new Set(routines.map((r) => r.id))
  const pass = currentPass(plan, routines, workoutsOf(view), ctx.nowIso, activeWorkoutId(view))
  const loop = pass.loop.map((id) => ({
    id,
    name: nameOf(id),
    next: id === pass.next,
    done: pass.done.has(id),
  }))
  const weekStart = view.list('settings')[0]?.weekStart === 'sunday' ? 'sunday' : 'monday'
  const week = (weekStart === 'sunday' ? WEEK_FROM_SUNDAY : WEEK_FROM_MONDAY).map((day) => {
    const routineId = plan.week[day] !== null && live.has(plan.week[day]) ? plan.week[day] : null
    return { day, label: DAY_LABEL[day], routineId, name: nameOf(routineId) }
  })
  const days = Array.from({ length: OVERRIDE_WINDOW_DAYS }, (_, d) => {
    const date = addDays(ctx.today, d)
    const override = plan.overrides[date]
    const value =
      override === undefined || (override !== 'rest' && !live.has(override)) ? null : override
    const routineId = scheduledOn(plan, date, live)
    const line =
      plan.mode === 'rotation' && value === null
        ? 'Next in the loop'
        : value === 'rest'
          ? 'Rest'
          : nameOf(routineId)
    return { date, label: dayLabel(date, ctx.today), line, pinned: value !== null, value }
  })
  let summary = 'No schedule'
  if (plan.mode === 'week') {
    const planned = week.filter((d) => d.routineId !== null).length
    summary = `Fixed week · ${planned} training ${planned === 1 ? 'day' : 'days'}`
  } else if (plan.mode === 'rotation') {
    summary =
      loop.length === 0
        ? 'Rotation · no routines in the loop'
        : `Rotation · ${pass.done.size} of ${loop.length} this pass${pass.next === null ? '' : ` · next ${nameOf(pass.next)}`}`
  }
  return {
    mode: plan.mode,
    summary,
    loop,
    week,
    days,
    loopStarted: plan.loop.passStartedAt !== null,
  }
}

/**
 * Switches how you train; the saved loop and weekdays are kept. Leaving a running loop, or
 * clearing dates set from today on, returns `confirm` until called again with `confirmed`.
 */
export function setMode(
  engine: SyncEngine,
  mode: PlanMode,
  opts: { confirmed: boolean },
  ctx: ScheduleCtx,
): ScheduleWrite | { status: 'confirm' } {
  const plan = planOf(engine.view())
  if (plan !== null && plan.mode === mode) return { status: 'saved' }
  if (plan !== null && switchMode(plan, mode, ctx.today).confirm && !opts.confirmed)
    return { status: 'confirm' }
  return writePlan(engine, (p) => switchMode(p, mode, ctx.today).patch)
}

/** Saves the loop in order; a first save starts the pass at the start of today. */
export function saveLoop(engine: SyncEngine, routineIds: readonly string[], ctx: ScheduleCtx) {
  return writePlan(engine, (plan) =>
    coreSaveLoop(plan, routineIds, {
      routines: planRoutines(engine.view()),
      workouts: workoutsOf(engine.view()),
      nowIso: ctx.nowIso,
      today: ctx.today,
    }),
  )
}

function loopIds(view: RowReader): string[] {
  const plan = planOf(view)
  if (plan === null) return []
  const live = new Set(planRoutines(view).map((r) => r.id))
  return [...new Set(plan.loop.routineIds)].filter((id) => live.has(id))
}

/** Routines not already in the loop (a routine appears at most once). */
export function loopChoices(view: RowReader) {
  const inLoop = new Set(loopIds(view))
  return planRoutines(view).filter((r) => !inLoop.has(r.id))
}

export function addToLoop(engine: SyncEngine, routineId: string, ctx: ScheduleCtx) {
  return saveLoop(engine, [...loopIds(engine.view()), routineId], ctx)
}

export function removeFromLoop(engine: SyncEngine, routineId: string, ctx: ScheduleCtx) {
  return saveLoop(
    engine,
    loopIds(engine.view()).filter((id) => id !== routineId),
    ctx,
  )
}

export function moveInLoop(engine: SyncEngine, routineId: string, delta: number, ctx: ScheduleCtx) {
  const ids = loopIds(engine.view())
  const from = ids.indexOf(routineId)
  const to = Math.min(ids.length - 1, Math.max(0, from + delta))
  if (from === -1 || from === to) return { status: 'saved' as const }
  ids.splice(from, 1)
  ids.splice(to, 0, routineId)
  return saveLoop(engine, ids, ctx)
}

/** "Start the loop over": a new pass from now; nothing earlier today counts. */
export function restartLoop(engine: SyncEngine, ctx: ScheduleCtx): ScheduleWrite {
  return writePlan(engine, (plan) => {
    const result = startOver(plan, {
      nowIso: ctx.nowIso,
      activeWorkoutId: activeWorkoutId(engine.view()),
    })
    return result.ok
      ? result.patch
      : { status: 'refused', reason: 'Finish or discard the open workout first.' }
  })
}

export function setWeekdayRoutine(
  engine: SyncEngine,
  day: Weekday,
  routineId: string | null,
  ctx: ScheduleCtx,
) {
  const live = new Set(planRoutines(engine.view()).map((r) => r.id))
  return writePlan(engine, (plan) => setWeekday(plan, day, routineId, live, ctx.today))
}

/** A day in the next 14: a routine, rest, or back to as planned (null). */
export function setDay(
  engine: SyncEngine,
  date: string,
  value: string | 'rest' | null,
  ctx: ScheduleCtx,
): ScheduleWrite {
  return writePlan(engine, (plan) => {
    const result = setOverride(plan, date, value, ctx.today)
    return result.ok
      ? result.patch
      : { status: 'refused', reason: 'Pick a day in the next two weeks.' }
  })
}
