// The Plan tab's sheets without their looks: which step shows, what a day offers, the words, and
// making a workout and planning it as one write. Dates in a sheet are the tapped ones, so a sheet
// left open past midnight still writes the day the user chose (or says why it cannot).
import {
  type PlanMode,
  type RowReader,
  type SyncEngine,
  switchMode,
  type Unit,
  weekdayOf,
} from '@mvpgym/core'
import type { ConfirmOptions } from '../../ui/confirm.ts'
import { workoutsOf } from '../train/session-model.ts'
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
import {
  type DayScope,
  defaultScope,
  routineUses,
  type WeekDay,
  type weekdayHolds,
} from './week-model.ts'

/**
 * False: nothing happened. True: done, take no more. 'again': it worked, and more can follow.
 * 'refused': it did not, and saying so can change the button that was tapped.
 */
type Submitted = boolean | 'again' | 'refused'

/**
 * Lets one submit through at a time, and none after one that finished: a double tap, or a tap while
 * the sheet slides away, does nothing. Each opening of a sheet takes a new guard. After 'again' (a
 * step taken, or a change on a card that stays) or 'refused' it only pauses, so the second tap of a
 * double tap does not land on whatever has changed under the finger.
 */
export type SubmitGuard = (submit: () => Submitted | Promise<Submitted>) => void

/** Longer than a double tap, shorter than a second tap that is meant. */
export const TAP_PAUSE_MS = 400

export function createSubmitGuard(): SubmitGuard {
  let busy = false
  let pausedUntil = 0
  const settle = (result: Submitted) => {
    busy = result === true
    if (typeof result === 'string') pausedUntil = performance.now() + TAP_PAUSE_MS
  }
  return (submit) => {
    if (busy || performance.now() < pausedUntil) return
    busy = true
    try {
      const result = submit()
      if (result instanceof Promise) void result.then(settle, () => settle(false))
      else settle(result)
    } catch (error) {
      settle(false)
      throw error
    }
  }
}

/** A sheet that goes from step to step. */
interface Steps<S extends string> {
  open: boolean
  /** The way here; the last one shows. */
  steps: readonly S[]
}

export type SheetStep = 'day' | 'pick' | 'name' | 'rest' | 'move'

export interface DaySheetState extends Steps<SheetStep> {
  /** The tapped date. */
  date: string
  /** What the day held when tapped, so its deletion elsewhere can be told. */
  routineId: string | null
  name: string
  /** Already past when tapped: only "every week" can be planned from it. */
  past: boolean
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

export type RotationStep = 'workout' | 'pick' | 'name' | 'dates'

export interface RotationSheetState extends Steps<RotationStep> {
  /** The tapped workout of the loop, as it was named then. */
  workout: { id: string; name: string } | null
  /** The date being set; null when adding to the loop. */
  date: string | null
  submit: SubmitGuard
}

const rotationSheet = (
  step: RotationStep,
  workout: RotationSheetState['workout'] = null,
): RotationSheetState => ({
  open: true,
  steps: [step],
  workout,
  date: null,
  submit: createSubmitGuard(),
})

export const openLoopWorkout = ({ id, name }: { id: string; name: string }) =>
  rotationSheet('workout', { id, name })
export const openAdd = () => rotationSheet('pick')
export const openDates = () => rotationSheet('dates')

/** `name` is the tapped workout's name now; null once it is deleted. */
export function rotationTitle(sheet: RotationSheetState, name: string | null): string {
  switch (stepOf(sheet)) {
    case 'workout':
      return name ?? sheet.workout?.name ?? ''
    case 'pick':
      return sheet.date === null ? 'Add workout' : longDayLabel(sheet.date)
    case 'name':
      return 'Name your workout'
    case 'dates':
      return 'Set a date'
  }
}

/** The step showing. A sheet always has one: it opens on it, and Back keeps the first. */
export const stepOf = <S extends string>(sheet: Steps<S>): S => sheet.steps.at(-1) as S

/**
 * Closed sheets take no steps: they are sliding away, still showing the last one. Nor is the step
 * showing taken again, which would need Back twice.
 */
export function toStep<T extends Steps<string>>(sheet: T, step: T['steps'][number]): T {
  return sheet.open && stepOf(sheet) !== step ? { ...sheet, steps: [...sheet.steps, step] } : sheet
}

export function back<T extends Steps<string>>(sheet: T): T {
  return sheet.open && sheet.steps.length > 1
    ? { ...sheet, steps: sheet.steps.slice(0, -1) }
    : sheet
}

export const closeSheet = <T extends Steps<string>>(sheet: T): T => ({ ...sheet, open: false })

/** What a date's weekday holds every week. */
type Holds = ReturnType<typeof weekdayHolds>

/**
 * Whether the tapped workout was deleted while the sheet was open, so its step has nothing left
 * to act on. Choosing another workout still works.
 */
export function wasDeleted(view: RowReader, sheet: DaySheetState): boolean {
  const step = stepOf(sheet)
  return (
    sheet.routineId !== null &&
    routineOf(view, sheet.routineId) === null &&
    step !== 'pick' &&
    step !== 'name'
  )
}

/** Names the day as it is now; the tapped name is left for when nothing is there any more. */
export function sheetTitle(sheet: DaySheetState, day: WeekDay | null, holds: Holds): string {
  const planned = day !== null && day.routineId !== null
  const name = planned ? day.name : sheet.name
  switch (stepOf(sheet)) {
    case 'day':
      return longDayLabel(sheet.date)
    case 'pick':
      if (sheet.past && holds !== null) return `Change ${DAY_NAME[weekdayOf(sheet.date)]}`
      return planned ? `Swap ${name}` : 'Add workout'
    case 'name':
      return 'Name your workout'
    case 'rest':
      return `Rest instead of ${name}`
    case 'move':
      return `Move ${name}`
  }
}

/** What the picker ticks: the weekday's workout for every week, else what the date holds. */
export function pickerCurrent(
  sheet: DaySheetState,
  day: WeekDay,
  holds: Holds,
): string | 'rest' | null {
  if (sheet.past || sheet.scope === 'every') return holds?.id ?? null
  return day.routineId ?? (day.changed ? 'rest' : null)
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
    // A finished day stays as it was trained.
    backToPlan: day.changed && !day.done,
  }
}

/**
 * The scope choices for a date, given the date a weekly choice first shows (`firstDate`). When
 * that is later the date has passed: there is no "just", and the start is named.
 */
export function scopeLabels(
  date: string,
  from: string,
): { every: string; just: string | null; starts: string | null } {
  const past = date < from
  return {
    every: `Every ${DAY_NAME[weekdayOf(date)]}`,
    just: past ? null : `Just ${dateLabel(date)}`,
    starts: past ? dateLabel(from) : null,
  }
}

/** For a past date, in place of the scope choices: what its weekday holds and when a choice starts. */
export function passedText(date: string, from: string, holds: Holds): string {
  const { every, starts } = scopeLabels(date, from)
  return holds === null
    ? `${every}, starting ${starts}. This date has passed.`
    : `${every} is ${holds.name} now. A new choice starts ${starts}.`
}

/** "Push, every Wednesday", "Rest, just Wed 30 Dec". */
export function assignedText(name: string, date: string, scope: DayScope, from: string): string {
  if (scope === 'just') return `${name}, just ${dateLabel(date)}`
  const { starts } = scopeLabels(date, from)
  return `${name}, every ${DAY_NAME[weekdayOf(date)]}${starts === null ? '' : ` from ${starts}`}`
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
  const { confirm, clearsDates } = switchMode(plan, mode, {
    ...ctx,
    workouts: workoutsOf(view),
  })
  if (!confirm) return null
  return {
    title: `Switch to ${MODE_NAMES[mode]}?`,
    message: `${clearsDates ? 'Dates you changed from today on are cleared. ' : ''}Your weekdays and rotation are kept, so you can switch back.`,
    confirmLabel: 'Switch',
  }
}
