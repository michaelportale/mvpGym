// The Plan tab's sheets without their looks: which step shows, what a day offers, the words, and
// making a workout and planning it as one write. Dates in a sheet are the tapped ones, so a sheet
// left open past midnight still writes the day the user chose (or says why it cannot).
import {
  addDays,
  type PlanMode,
  type RowReader,
  type SyncEngine,
  switchMode,
  type Unit,
  weekdayOf,
} from '@mvpgym/core'
import type { ConfirmOptions } from '../../ui/confirm.ts'
import { createRoutine, routineOf } from './plan-model.ts'
import {
  DAY_NAME,
  dateLabel,
  longDayLabel,
  MODE_NAMES,
  planOf,
  type ScheduleCtx,
  type ScheduleWrite,
} from './schedule-model.ts'
import { createStarter } from './starter-model.ts'
import { type DayScope, defaultScope, routineUses, type WeekDay } from './week-model.ts'

/**
 * Lets one submit through at a time, and none after one that saved: a double tap, or a tap while
 * the sheet slides away, does nothing. Each opening of a sheet takes a new guard.
 */
export type SubmitGuard = (submit: () => boolean | Promise<boolean>) => void

export function createSubmitGuard(): SubmitGuard {
  let busy = false
  const settle = (saved: boolean) => {
    busy = saved
  }
  return (submit) => {
    if (busy) return
    busy = true
    try {
      const result = submit()
      if (typeof result === 'boolean') settle(result)
      else void result.then(settle, () => settle(false))
    } catch (error) {
      settle(false)
      throw error
    }
  }
}

export type SheetStep = 'day' | 'pick' | 'name' | 'rest' | 'move'

export interface DaySheetState {
  open: boolean
  /** The tapped date. */
  date: string
  /** What the day held when tapped, so its deletion elsewhere can be told. */
  routineId: string | null
  name: string
  /** Already past when tapped: only "every week" can be planned from it. */
  past: boolean
  /** The way here; the last one shows. */
  steps: readonly SheetStep[]
  scope: DayScope
  submit: SubmitGuard
}

/** A tapped day: the picker when nothing is planned, else what the day holds. */
export function openDay(day: WeekDay): DaySheetState {
  return {
    open: true,
    date: day.date,
    routineId: day.routineId,
    name: day.name,
    past: day.past,
    steps: [day.unplanned ? 'pick' : 'day'],
    scope: defaultScope(day, 'add'),
    submit: createSubmitGuard(),
  }
}

export const stepOf = (sheet: DaySheetState): SheetStep => sheet.steps.at(-1) ?? 'day'

/** Closed sheets take no steps: they are sliding away, still showing the last one. */
export function toStep(sheet: DaySheetState, step: SheetStep): DaySheetState {
  return sheet.open ? { ...sheet, steps: [...sheet.steps, step] } : sheet
}

export function back(sheet: DaySheetState): DaySheetState {
  return sheet.open && sheet.steps.length > 1
    ? { ...sheet, steps: sheet.steps.slice(0, -1) }
    : sheet
}

export const closeSheet = (sheet: DaySheetState): DaySheetState => ({ ...sheet, open: false })

export function sheetTitle(sheet: DaySheetState): string {
  const { name } = sheet
  switch (stepOf(sheet)) {
    case 'day':
      return longDayLabel(sheet.date)
    case 'pick':
      return sheet.routineId === null ? 'Add workout' : `Swap ${name}`
    case 'name':
      return 'Name your workout'
    case 'rest':
      return `Rest instead of ${name}`
    case 'move':
      return `Move ${name}`
  }
}

/** What the day sheet offers. A past day is history: it can be trained now, moved or edited. */
export function dayActions(day: WeekDay) {
  const planned = day.routineId !== null
  return {
    start: planned && day.count > 0,
    swap: planned && !day.past,
    move: planned && !day.done,
    rest: planned && !day.past,
    edit: planned,
    add: !planned,
    backToPlan: day.changed,
  }
}

/** The first date from today on that falls on the date's weekday; the date itself if not past. */
function firstDate(date: string, today: string): string {
  let first = date
  while (first < today) first = addDays(first, 7)
  return first
}

/** The scope choices for a date. A past one has no "just", and names the date "every" starts. */
export function scopeLabels(
  date: string,
  today: string,
): { every: string; just: string | null; starts: string | null } {
  const past = date < today
  return {
    every: `Every ${DAY_NAME[weekdayOf(date)]}`,
    just: past ? null : `Just ${dateLabel(date)}`,
    starts: past ? dateLabel(firstDate(date, today)) : null,
  }
}

/** "Push, every Wednesday", "Rest, just Wed 30 Dec". */
export function assignedText(name: string, date: string, scope: DayScope, today: string): string {
  if (scope === 'just') return `${name}, just ${dateLabel(date)}`
  const from = date < today ? ` from ${dateLabel(firstDate(date, today))}` : ''
  return `${name}, every ${DAY_NAME[weekdayOf(date)]}${from}`
}

/** Both days as they were before the move. Two days from today on swap. */
export function movedText(from: WeekDay, to: WeekDay): string {
  const moved = `${from.name} moved to ${dateLabel(to.date)}`
  return from.past || to.routineId === null
    ? moved
    : `${moved}, and ${to.name} to ${dateLabel(from.date)}`
}

/** The day as it reads once it is back to plan. */
export const backToPlanText = (day: WeekDay): string =>
  `Back to plan: ${day.name} on ${dateLabel(day.date)}`

export type WorkoutChoice =
  | { kind: 'routine'; id: string }
  | { kind: 'starter'; id: string }
  | { kind: 'new'; name: string }
  | { kind: 'rest' }

export type Placed =
  | { status: 'saved'; value: string | 'rest'; name: string }
  | Exclude<ScheduleWrite, { status: 'saved' }>

/**
 * Makes the chosen workout if it is a starter or a new one, then hands its id to `assign`, all or
 * nothing: a refused plan leaves no unused workout behind, so a retry can never make a second.
 */
export function placeWorkout(
  engine: SyncEngine,
  choice: WorkoutChoice,
  assign: (value: string | 'rest') => ScheduleWrite,
  deps: { unit: Unit; newId: () => string },
): Placed {
  if (choice.kind === 'new' && choice.name.trim() === '')
    return { status: 'refused', reason: 'Enter a name for the workout.' }
  let stopped = null as Placed | null
  try {
    return engine.transaction(() => {
      const value = make(engine, choice, deps)
      const outcome = assign(value)
      if (outcome.status !== 'saved') {
        stopped = outcome
        throw new Error('not planned') // rolls back the workout just made
      }
      const name = value === 'rest' ? 'Rest' : (routineOf(engine.view(), value)?.name ?? 'Workout')
      return { status: 'saved', value, name }
    })
  } catch (error) {
    return stopped ?? { status: 'failed', error }
  }
}

function make(
  engine: SyncEngine,
  choice: WorkoutChoice,
  deps: { unit: Unit; newId: () => string },
): string | 'rest' {
  if (choice.kind === 'rest') return 'rest'
  if (choice.kind === 'routine') return choice.id
  const made =
    choice.kind === 'starter'
      ? createStarter(engine, choice.id, deps.unit, deps)
      : createRoutine(engine, choice.name, deps)
  if (made.status === 'saved') return made.id
  throw made.status === 'failed' ? made.error : new RangeError(made.reason)
}

/** "a", "a and b", "a, b and c" */
function listed(words: readonly string[]): string {
  return words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`
}

/** What deleting a routine takes with it; dates already past are history and not mentioned. */
export function deleteText(view: RowReader, routineId: string, today: string): string {
  const { days, inLoop, dates } = routineUses(view, routineId)
  const ahead = dates.filter((date) => date >= today)
  return [
    days.length > 0 &&
      `In your fixed week, ${listed(days.map((day) => DAY_NAME[day]))} ${days.length === 1 ? 'becomes' : 'become'} Rest.`,
    inLoop && 'It leaves your rotation.',
    ahead.length > 0 &&
      `${listed(ahead.map(dateLabel))} ${ahead.length === 1 ? 'goes' : 'go'} back to your usual plan.`,
    'Its exercises are deleted too. Past workouts stay in your history.',
  ]
    .filter((part) => part !== false)
    .join(' ')
}

/** What to ask before switching how you train; null when nothing running or dated is given up. */
export function modeQuestion(
  view: RowReader,
  mode: PlanMode,
  ctx: ScheduleCtx,
): ConfirmOptions | null {
  const plan = planOf(view)
  if (plan === null) return null
  const { confirm, clearsDates } = switchMode(plan, mode, ctx.today)
  if (!confirm) return null
  return {
    title: `Switch to ${MODE_NAMES[mode]}?`,
    message: `${clearsDates ? 'Dates you changed from today on are cleared. ' : ''}Your weekdays and rotation are kept, so you can switch back.`,
    confirmLabel: 'Switch',
  }
}
