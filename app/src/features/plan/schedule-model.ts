// How you train: the mode, the rotation loop and dates set to something else, with the day names
// every Plan screen uses (the fixed week is week-model.ts). Every rule is core's (schedule.ts); this
// module reads the plan row and sends what a rule changed in it. The plan row arrives with the first
// sync; until then writes are refused with a reason.
import {
  clearRoutine,
  saveLoop as coreSaveLoop,
  currentPass,
  nextSession,
  nextSessionLine,
  type Plan,
  type PlanMode,
  type PlanPatch,
  planChanges,
  planRow,
  type RowReader,
  type SyncEngine,
  setOverride,
  startOver,
  switchMode,
  tallyLine,
  type Weekday,
  type WeekStart,
  weekdayOf,
} from '@mvpgym/core'
import { activeWorkoutId, routinesOf, workoutsOf } from '../train/session-model.ts'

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

export const OUTSIDE_WINDOW = 'Pick a day in the next two weeks.'
export const WORKOUT_DELETED = 'That workout was deleted. Pick another one.'
const NEW_DAY = 'A new day has started. Check today and try again.'
const NO_PLAN = 'Your plan arrives with the first sync. Try again once you are online.'

export function planOf(view: RowReader): Plan | null {
  const row = view.list('plan')[0]
  return row === undefined ? null : planRow.parse(row)
}

/**
 * The one way the app writes the plan. The rules build whole fields; only what differs from the plan
 * is sent, as one editPlan, so another device's days stay. No difference sends nothing. Refused until
 * the plan row has synced.
 */
export function writePlan(
  engine: SyncEngine,
  patch: (plan: Plan) => PlanPatch | ScheduleWrite,
): ScheduleWrite {
  const plan = planOf(engine.view())
  if (plan === null) return { status: 'refused', reason: NO_PLAN }
  try {
    const result = patch(plan)
    if ('status' in result) return result
    const changes = planChanges(plan, result)
    if (changes !== null) engine.mutate('editPlan', { id: plan.id, patch: changes })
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
/** "Mon" */
export const weekdayLabel = (day: Weekday): string => DAY_LABEL[day]
export const DAY_NAME: Readonly<Record<Weekday, string>> = {
  mon: 'Monday',
  tue: 'Tuesday',
  wed: 'Wednesday',
  thu: 'Thursday',
  fri: 'Friday',
  sat: 'Saturday',
  sun: 'Sunday',
}
const MONTH_NAME = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
]

export const MODE_NAMES: Readonly<Record<PlanMode, string>> = {
  week: 'Fixed week',
  rotation: 'Rotation',
  none: 'No schedule',
}

export interface LoopEntry {
  id: string
  name: string
  next: boolean
  done: boolean
}

/** The one word for a loop workout. Next wins: one done this pass can be set for today again. */
export const loopState = (entry: Pick<LoopEntry, 'next' | 'done'>): 'next' | 'done' | null =>
  entry.next ? 'next' : entry.done ? 'done' : null

export const LOOP_STATE = { next: 'Next', done: 'Done this pass' } as const

export interface RotationView {
  loop: LoopEntry[]
  /** "1 of 3 this pass" */
  tally: string
  /** Today's line when a date decides what is next rather than the loop, else null. */
  dated: string | null
  /** Today is set to Rest. */
  resting: boolean
  /** Something in this pass is done, so starting over would change it. */
  canStartOver: boolean
}

/** "Mon 28" */
export function shortDayLabel(date: string): string {
  return `${DAY_LABEL[weekdayOf(date)]} ${Number(date.slice(8, 10))}`
}

const monthName = (date: string) => MONTH_NAME[Number(date.slice(5, 7)) - 1] ?? ''

/** "Mon 28 Dec" */
export const dateLabel = (date: string): string =>
  `${shortDayLabel(date)} ${monthName(date).slice(0, 3)}`

/** "Monday 28 December" */
export const longDayLabel = (date: string): string =>
  `${DAY_NAME[weekdayOf(date)]} ${Number(date.slice(8, 10))} ${monthName(date)}`

/** "Today", else "Mon 28 Dec" */
export const dayLabel = (date: string, today: string): string =>
  date === today ? 'Today' : dateLabel(date)

export function weekStartOf(view: RowReader): WeekStart {
  return view.list('settings')[0]?.weekStart === 'sunday' ? 'sunday' : 'monday'
}

/** The weekdays from the user's first day of the week. */
export function weekdaysOf(view: RowReader): readonly Weekday[] {
  return weekStartOf(view) === 'sunday' ? WEEK_FROM_SUNDAY : WEEK_FROM_MONDAY
}

/**
 * The loop in order. "Next" is the session Today names, so a workout held for a later date, or one
 * set for today, moves it. Null until the plan has synced.
 */
export function rotationView(view: RowReader, ctx: ScheduleCtx): RotationView | null {
  const plan = planOf(view)
  if (plan === null) return null
  const routines = routinesOf(view)
  const workouts = workoutsOf(view)
  const nameOf = (id: string) => routines.find((r) => r.id === id)?.name
  const pass = currentPass(plan, routines, workouts, ctx.nowIso, activeWorkoutId(view))
  const next = nextSession(plan, routines, workouts, { ...ctx, activeWorkoutId: null })
  const line = nextSessionLine(next, { today: ctx.today, nameOf, hasRoutines: true })
  return {
    loop: pass.loop.map((id) => ({
      id,
      name: nameOf(id) ?? 'Untitled routine',
      next: id === next?.routineId,
      done: pass.done.has(id),
    })),
    tally: tallyLine({ kind: 'pass', done: pass.done.size, total: pass.loop.length }),
    dated:
      next === null || next.reason === 'loop'
        ? null
        : [line.title, line.detail].filter((part) => part !== '').join('. '),
    resting: plan.overrides[ctx.today] === 'rest',
    canStartOver: pass.done.size > 0,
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
  const at = { ...ctx, workouts: workoutsOf(engine.view()) }
  if (plan !== null && switchMode(plan, mode, at).confirm && !opts.confirmed)
    return { status: 'confirm' }
  return writePlan(engine, (p) => switchMode(p, mode, at).patch)
}

function loopPatch(
  view: RowReader,
  plan: Plan,
  routineIds: readonly string[],
  ctx: ScheduleCtx,
): PlanPatch {
  return coreSaveLoop(plan, routineIds, {
    routines: routinesOf(view),
    workouts: workoutsOf(view),
    nowIso: ctx.nowIso,
    today: ctx.today,
  })
}

/** Saves the loop in order; a first save starts the pass at the start of today. */
export function saveLoop(engine: SyncEngine, routineIds: readonly string[], ctx: ScheduleCtx) {
  return writePlan(engine, (plan) => loopPatch(engine.view(), plan, routineIds, ctx))
}

/**
 * Takes a routine about to be deleted out of the loop, weekdays and dates. It must still be live:
 * the loop's pass is replayed with it, so the others keep their credit.
 */
export function unscheduleRoutine(engine: SyncEngine, routineId: string, ctx: ScheduleCtx) {
  return writePlan(engine, (plan) => {
    const ids = plan.loop.routineIds
    const rest = ids.filter((id) => id !== routineId)
    return {
      ...(rest.length < ids.length ? loopPatch(engine.view(), plan, rest, ctx) : {}),
      ...clearRoutine(plan, routineId, ctx.today),
    }
  })
}

function loopIds(view: RowReader): string[] {
  const plan = planOf(view)
  if (plan === null) return []
  const live = new Set(routinesOf(view).map((r) => r.id))
  return [...new Set(plan.loop.routineIds)].filter((id) => live.has(id))
}

/** Adds a workout at the end of the loop, where it appears at most once. */
export function addToLoop(engine: SyncEngine, routineId: string, ctx: ScheduleCtx): ScheduleWrite {
  const view = engine.view()
  // Without a plan the write itself says so; that reason comes first.
  if (planOf(view) !== null && !routinesOf(view).some((r) => r.id === routineId))
    return { status: 'refused', reason: WORKOUT_DELETED }
  return saveLoop(engine, [...loopIds(view), routineId], ctx)
}

export function removeFromLoop(engine: SyncEngine, routineId: string, ctx: ScheduleCtx) {
  return saveLoop(
    engine,
    loopIds(engine.view()).filter((id) => id !== routineId),
    ctx,
  )
}

export function moveInLoop(
  engine: SyncEngine,
  routineId: string,
  delta: number,
  ctx: ScheduleCtx,
):
  | { status: 'saved'; position: number }
  | { status: 'unchanged' }
  | Exclude<ScheduleWrite, { status: 'saved' }> {
  const ids = loopIds(engine.view())
  const from = ids.indexOf(routineId)
  const to = Math.min(ids.length - 1, Math.max(0, from + delta))
  if (from === -1 || from === to) return { status: 'unchanged' }
  ids.splice(from, 1)
  ids.splice(to, 0, routineId)
  const outcome = saveLoop(engine, ids, ctx)
  return outcome.status === 'saved' ? { status: 'saved', position: to } : outcome
}

/** "Start the rotation over": a new pass from now; nothing earlier today counts. */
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

/** A day in the next 14: a routine, rest, or back to as planned (null). */
export function setDay(
  engine: SyncEngine,
  date: string,
  value: string | 'rest' | null,
  ctx: ScheduleCtx,
): ScheduleWrite {
  return writePlan(engine, (plan) => {
    const result = setOverride(plan, date, value, ctx.today)
    return result.ok ? result.patch : { status: 'refused', reason: OUTSIDE_WINDOW }
  })
}

/**
 * Rests today, or goes back to the rotation; the loop keeps its place either way. `date` is the day
 * the user saw, so a button left on screen past midnight never changes the new day. Resting over a
 * workout set for today returns `confirm` until called again with that workout as `replacing`; one
 * already trained today is spent, so there is nothing to ask.
 */
export function restToday(
  engine: SyncEngine,
  { date, rest, replacing }: { date: string; rest: boolean; replacing?: string },
  ctx: ScheduleCtx,
):
  | ScheduleWrite
  | { status: 'unchanged' }
  | { status: 'confirm'; replacing: { id: string; name: string } } {
  const plan = planOf(engine.view())
  // Without a plan the write itself says so; that reason comes first.
  if (plan !== null) {
    if (date !== ctx.today) return { status: 'refused', reason: NEW_DAY }
    if ((plan.overrides[date] === 'rest') === rest) return { status: 'unchanged' }
    const view = engine.view()
    const routines = routinesOf(view)
    const next = nextSession(plan, routines, workoutsOf(view), { ...ctx, activeWorkoutId: null })
    const set = next?.reason === 'override' && next.on === date ? next.routineId : null
    const workout = routines.find((r) => r.id === set)
    if (rest && workout !== undefined && workout.id !== replacing)
      return { status: 'confirm', replacing: { id: workout.id, name: workout.name } }
  }
  return setDay(engine, date, rest ? 'rest' : null, ctx)
}
