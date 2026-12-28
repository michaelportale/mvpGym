// Adjust ahead (plan-and-exercises §9, D12): tick the dates you have and a time budget, see the
// rest of this loop pass laid on them, and accept it as date overrides (Undo restores only those).
// It never generates splits, squeezes two sessions into one, or marks a day missed by itself.
// Everything up to Accept is a draft held by the screen; nothing is written until then.
import {
  acceptAdjustment,
  addDays,
  adjustmentAhead,
  type DurationOptions,
  dayIndex,
  estimateDuration,
  localDayOf,
  markDay,
  OVERRIDE_WINDOW_DAYS,
  offsetMinutesOf,
  type Proposal,
  proposeAdjustment,
  type RowReader,
  ruleValue,
  type SyncEngine,
  scheduledOn,
  undoAdjustment,
  weekdayOf,
  withoutSpentDates,
} from '@mvpgym/core'
import { DAY_NAME, planOf, type ScheduleWrite, writePlan } from '../plan/schedule-model.ts'
import { activeWorkoutId, lookupOf, routinesOf, workoutsOf } from '../train/session-model.ts'
import { type HomeCtx, minutesText } from './today-text.ts'

export interface AdjustDraft {
  /** Available dates, today to today + 13. */
  dates: string[]
  /** Time budget per session, minutes. */
  budgetMin: number
  /** Routines you chose to drop from this preview (when there are fewer dates than routines). */
  skipped: string[]
  /** The editable parts of the duration estimate. */
  secondsPerSet: number
  transitionS: number
  warmupMin: number
}

export type AdjustAction =
  | { kind: 'date'; date: string }
  | { kind: 'budget'; minutes: number }
  | { kind: 'skip'; routineId: string }
  | { kind: 'secondsPerSet'; value: number }
  | { kind: 'transitionS'; value: number }
  | { kind: 'warmupMin'; value: number }

const rule = (key: string) => ruleValue('session-duration', key)

export function adjustInit(): AdjustDraft {
  return {
    dates: [],
    budgetMin: rule('budgetMinutes'),
    skipped: [],
    secondsPerSet: rule('secondsPerSet'),
    transitionS: rule('transitionSeconds'),
    warmupMin: 0,
  }
}

const toggle = (list: readonly string[], value: string) =>
  list.includes(value) ? list.filter((x) => x !== value) : [...list, value]
const bounded = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, Math.round(value)))

export function reduceAdjust(draft: AdjustDraft, action: AdjustAction): AdjustDraft {
  switch (action.kind) {
    case 'date':
      return { ...draft, dates: toggle(draft.dates, action.date).sort() }
    case 'budget':
      return { ...draft, budgetMin: bounded(action.minutes, 15, 240) }
    case 'skip':
      return { ...draft, skipped: toggle(draft.skipped, action.routineId) }
    case 'secondsPerSet':
      return { ...draft, secondsPerSet: bounded(action.value, 10, 180) }
    case 'transitionS':
      return { ...draft, transitionS: bounded(action.value, 0, 600) }
    case 'warmupMin':
      return { ...draft, warmupMin: bounded(action.value, 0, 60) }
  }
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** "Mon 7 Dec" */
export function shortDate(date: string): string {
  return `${DAY_NAME[weekdayOf(date)].slice(0, 3)} ${Number(date.slice(8, 10))} ${MONTHS[Number(date.slice(5, 7)) - 1] ?? ''}`
}

/** The 14 dates you can tick, today first. */
export function adjustDates(ctx: HomeCtx): { date: string; label: string }[] {
  return Array.from({ length: OVERRIDE_WINDOW_DAYS }, (_, d) => {
    const date = addDays(ctx.today, d)
    return { date, label: d === 0 ? 'Today' : shortDate(date) }
  })
}

export interface AdjustRow {
  date: string
  label: string
  routineId: string
  name: string
  estimate: string
  /** "Sets 2 min · Rest 2 min · Changes 0 min · Warm-up 0 min" */
  parts: string
  /** Trailing exercises left out to fit the budget; rest is never cut. */
  deferredItems: string[]
}

export interface AdjustPreview {
  proposal: Proposal
  rows: AdjustRow[]
  /** Routines left without a date: pick which to drop, or tick more dates. */
  deferred: { routineId: string; name: string }[]
  /** Routines remaining this pass, for the drop choice. */
  remaining: { routineId: string; name: string; skipped: boolean }[]
}

const mins = (seconds: number) => `${Math.round(seconds / 60)} min`

function durationOpts(draft: AdjustDraft): DurationOptions {
  return {
    secondsPerSet: draft.secondsPerSet,
    transitionS: draft.transitionS,
    warmupS: draft.warmupMin * 60,
  }
}

/** The preview for the draft, or null when the plan is not a rotation loop (or not synced). */
export function adjustPreview(
  view: RowReader,
  draft: AdjustDraft,
  ctx: HomeCtx,
): AdjustPreview | null {
  const plan = planOf(view)
  if (plan === null || plan.mode !== 'rotation') return null
  const routines = routinesOf(view)
  const nameOf = (id: string) => routines.find((r) => r.id === id)?.name ?? 'Untitled routine'
  const lookup = lookupOf(view)
  const mechanic = (id: string) => lookup(id)
  const workouts = workoutsOf(view)
  const input = {
    routines,
    workouts,
    availableDates: draft.dates,
    budgetMin: draft.budgetMin,
    today: ctx.today,
    nowIso: ctx.nowIso,
    lookup: mechanic,
    duration: durationOpts(draft),
  }
  const all = proposeAdjustment({ ...input, plan, availableDates: [] })
  const skipped = new Set(draft.skipped)
  // Dropped for this preview only: skipped, never counted as done (the loop is unchanged).
  const proposal = proposeAdjustment({ ...input, plan, skip: draft.skipped })
  const rows = proposal.assignments.map((a): AdjustRow => {
    const routine = routines.find((r) => r.id === a.routineId) ?? { items: [] }
    const deferred = new Set(a.deferredItems)
    const { parts } = estimateDuration(
      { items: routine.items.filter((item) => !deferred.has(item.id)) },
      mechanic,
      durationOpts(draft),
    )
    return {
      date: a.date,
      label: a.date === ctx.today ? 'Today' : shortDate(a.date),
      routineId: a.routineId,
      name: nameOf(a.routineId),
      estimate: minutesText(a.estimateS),
      parts: `Sets ${mins(parts.setsS)} · Rest ${mins(parts.restS)} · Changes ${mins(parts.transitionS)} · Warm-up ${mins(parts.warmupS)}`,
      deferredItems: a.deferredItems.map((itemId) => {
        const item = routine.items.find((i) => i.id === itemId)
        return item === undefined ? 'An exercise' : (lookup(item.exerciseId)?.name ?? 'An exercise')
      }),
    }
  })
  return {
    proposal,
    rows,
    deferred: proposal.deferredRoutines.map((routineId) => ({
      routineId,
      name: nameOf(routineId),
    })),
    remaining: all.deferredRoutines.map((routineId) => ({
      routineId,
      name: nameOf(routineId),
      skipped: skipped.has(routineId),
    })),
  }
}

const REFUSED: Record<'open_workout' | 'stale', string> = {
  open_workout: 'Finish or discard the open workout first.',
  stale: 'A workout finished since this preview. Check it again before accepting.',
}

/** Accept: writes the dates as overrides and records what they replaced, so Undo can restore. */
export function acceptPreview(
  engine: SyncEngine,
  preview: AdjustPreview,
  ctx: HomeCtx,
): ScheduleWrite {
  return writePlan(engine, (plan) => {
    const view = engine.view()
    const result = acceptAdjustment(preview.proposal, plan, {
      workouts: workoutsOf(view),
      activeWorkoutId: activeWorkoutId(view),
      nowIso: ctx.nowIso,
      today: ctx.today,
    })
    return result.ok ? result.patch : { status: 'refused', reason: REFUSED[result.reason] }
  })
}

/** Undo the last accepted adjustment: only the overrides it replaced come back. */
export function undoAccepted(engine: SyncEngine, ctx: HomeCtx): ScheduleWrite {
  return writePlan(engine, (plan) => {
    const result = undoAdjustment(plan, ctx.today)
    return result.ok ? result.patch : { status: 'refused', reason: 'Nothing to undo.' }
  })
}

/** An accepted adjustment still has dates ahead to undo. */
export function canUndoAdjustment(view: RowReader, ctx: HomeCtx): boolean {
  const plan = planOf(view)
  return plan !== null && adjustmentAhead(plan, ctx.today)
}

export type DayMark = 'missed' | 'rest' | 'unlogged'

export const DAY_MARK_NAMES: Readonly<Record<DayMark, string>> = {
  missed: 'Missed',
  rest: 'Rest',
  unlogged: 'Trained, not logged',
}

/**
 * Planned days in the last 7 with no workout, plus any day already marked. A day with no log is
 * listed for you to mark; it is never assumed missed.
 */
export function pastDays(
  view: RowReader,
  ctx: HomeCtx,
): { date: string; label: string; name: string; mark: DayMark | null }[] {
  const saved = planOf(view)
  if (saved === null) return []
  // A workout trained before its date leaves nothing to mark there.
  const plan = withoutSpentDates(saved, workoutsOf(view), ctx.nowIso)
  const routines = routinesOf(view)
  const live = new Set(routines.map((r) => r.id))
  const trained = new Set(
    workoutsOf(view).map((w) => localDayOf(w.startedAt, offsetMinutesOf(ctx.nowIso) ?? 0)),
  )
  const out: { date: string; label: string; name: string; mark: DayMark | null }[] = []
  for (let d = 7; d >= 1; d--) {
    const date = addDays(ctx.today, -d)
    const routineId = scheduledOn(plan, date, live)
    const mark = plan.dayMarks[date] ?? null
    if ((routineId === null || trained.has(date)) && mark === null) continue
    out.push({
      date,
      label: shortDate(date),
      name:
        routineId === null
          ? 'Not planned'
          : (routines.find((r) => r.id === routineId)?.name ?? 'Untitled routine'),
      mark,
    })
  }
  return out
}

/** Marks a past day (saved on tap); null clears the mark. */
export function markPastDay(
  engine: SyncEngine,
  date: string,
  mark: DayMark | null,
  ctx: HomeCtx,
): ScheduleWrite {
  if (dayIndex(date) === null) return { status: 'refused', reason: 'Pick a past day.' }
  return writePlan(engine, (plan) => {
    const result = markDay(plan, date, mark, ctx.today)
    return result.ok ? result.patch : { status: 'refused', reason: 'Pick a past day.' }
  })
}

/**
 * Today shows the Adjust entry when there is something to do there: a rotation loop to lay out,
 * or past planned days to mark (week mode). An open workout does not hide it: marks still save
 * and Accept explains that the workout must be finished first.
 */
export function adjustOffered(view: RowReader, ctx: HomeCtx): boolean {
  const plan = planOf(view)
  if (plan === null) return false
  if (plan.mode === 'rotation') {
    const live = new Set(routinesOf(view).map((r) => r.id))
    if (plan.loop.routineIds.some((id) => live.has(id))) return true
  }
  return pastDays(view, ctx).length > 0
}
