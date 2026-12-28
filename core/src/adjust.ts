// Future adjustments: lay the rest of the current loop pass on the dates you have, as date
// overrides you accept or undo. Nothing here rewrites workouts or routines, generates splits, or
// marks a day missed on its own.

import { dayIndex } from './local-day.ts'
import {
  currentPass,
  OVERRIDE_WINDOW_DAYS,
  type Plan,
  type PlanEdit,
  pruneOverrides,
  type ScheduleWorkout,
} from './schedule.ts'
import { REGISTER, type Register, ruleValue } from './science.ts'

/** The routine item fields a duration estimate reads (pyramid sets are optional). */
export interface DurationItem {
  id: string
  exerciseId: string
  targetSets: number
  restSeconds: number | null
  stationId?: string | null
  pyramid?: readonly { restSeconds: number | null }[] | null
}

export type MechanicLookup = (
  exerciseId: string,
) => { mechanic: 'compound' | 'isolation' | null } | undefined

/** Every part of the estimate is editable; omitted parts come from the register. */
export interface DurationOptions {
  secondsPerSet?: number
  compoundRestS?: number
  isolationRestS?: number
  transitionS?: number
  warmupS?: number
  register?: Register
}

export interface DurationParts {
  setsS: number
  restS: number
  transitionS: number
  warmupS: number
}

export interface DurationEstimate {
  totalS: number
  parts: DurationParts
  /** Per item, including the transition into it. */
  items: { itemId: string; setsS: number; restS: number; transitionS: number }[]
}

const value = (key: string, register: Register) => ruleValue('session-duration', key, register)

/**
 * Working sets × set time, plus rest between working sets (never after an exercise's last set),
 * plus a transition per change of exercise or station, plus planned warm-up time. An item without
 * rest uses the compound or isolation default (isolation when the mechanic is unknown).
 */
export function estimateDuration(
  routine: { items: readonly DurationItem[] },
  lookup: MechanicLookup,
  opts: DurationOptions = {},
): DurationEstimate {
  const register = opts.register ?? REGISTER
  const perSet = opts.secondsPerSet ?? value('secondsPerSet', register)
  const compoundRest = opts.compoundRestS ?? value('compoundRestSeconds', register)
  const isolationRest = opts.isolationRestS ?? value('isolationRestSeconds', register)
  const transition = opts.transitionS ?? value('transitionSeconds', register)
  const warmupS = opts.warmupS ?? 0
  const items: DurationEstimate['items'] = []
  let previous: DurationItem | undefined
  for (const item of routine.items) {
    const fallback = lookup(item.exerciseId)?.mechanic === 'compound' ? compoundRest : isolationRest
    const itemRest = item.restSeconds ?? fallback
    let restS = 0
    for (let set = 0; set < item.targetSets - 1; set++) {
      restS += item.pyramid?.[set]?.restSeconds ?? itemRest
    }
    const changed =
      previous !== undefined &&
      (previous.exerciseId !== item.exerciseId ||
        (previous.stationId ?? null) !== (item.stationId ?? null))
    items.push({
      itemId: item.id,
      setsS: item.targetSets * perSet,
      restS,
      transitionS: changed ? transition : 0,
    })
    previous = item
  }
  return summarize(items, warmupS)
}

function summarize(items: DurationEstimate['items'], warmupS: number): DurationEstimate {
  const parts: DurationParts = { setsS: 0, restS: 0, transitionS: 0, warmupS }
  for (const item of items) {
    parts.setsS += item.setsS
    parts.restS += item.restS
    parts.transitionS += item.transitionS
  }
  return { totalS: parts.setsS + parts.restS + parts.transitionS + warmupS, parts, items }
}

export interface Assignment {
  date: string
  routineId: string
  estimateS: number
  /** Trailing items left out to fit the budget; rest is never shortened. */
  deferredItems: string[]
}

export interface Proposal {
  assignments: Assignment[]
  /** Routines with no date left; the user chooses what to drop. */
  deferredRoutines: string[]
  /** The latest finished workout when the preview was built; a newer one makes it stale. */
  fingerprint: string | null
}

function latestFinishedId(workouts: readonly ScheduleWorkout[]): string | null {
  let latest: { id: string; ms: number } | null = null
  for (const workout of workouts) {
    if (workout.endedAt === null) continue
    const ms = Date.parse(workout.endedAt)
    if (latest === null || ms > latest.ms || (ms === latest.ms && workout.id > latest.id)) {
      latest = { id: workout.id, ms }
    }
  }
  return latest?.id ?? null
}

/**
 * Lays the routines not yet done in the current loop pass onto the available dates (today to
 * today + 13, earliest first) in loop order: one routine per date, the rest listed as deferred.
 * A session over the time budget defers its trailing items, keeping at least the first.
 * `skip` drops routines from this proposal only: they are neither laid out nor deferred, and the
 * pass is not treated as finished because of them.
 */
export function proposeAdjustment(input: {
  plan: Plan
  routines: readonly { id: string; items: readonly DurationItem[] }[]
  workouts: readonly ScheduleWorkout[]
  availableDates: readonly string[]
  budgetMin: number
  today: string
  nowIso: string
  lookup: MechanicLookup
  duration?: DurationOptions
  skip?: readonly string[]
}): Proposal {
  const from = dayIndex(input.today)
  if (from === null) throw new RangeError(`invalid day: ${input.today}`)
  const dates = [...new Set(input.availableDates)]
    .filter((date) => {
      const at = dayIndex(date)
      return at !== null && at >= from && at < from + OVERRIDE_WINDOW_DAYS
    })
    .sort()
  const pass = currentPass(input.plan, input.routines, input.workouts, input.nowIso)
  const skipped = new Set(input.skip ?? [])
  const remaining = pass.loop.filter(
    (routineId) => !pass.done.has(routineId) && !skipped.has(routineId),
  )
  const byId = new Map(input.routines.map((routine) => [routine.id, routine]))
  const budgetS = input.budgetMin * 60
  const assignments = remaining.slice(0, dates.length).map((routineId, i): Assignment => {
    const estimate = estimateDuration(
      byId.get(routineId) ?? { items: [] },
      input.lookup,
      input.duration,
    )
    const kept = [...estimate.items]
    const deferredItems: string[] = []
    while (kept.length > 1 && summarize(kept, estimate.parts.warmupS).totalS > budgetS) {
      deferredItems.unshift((kept.pop() as (typeof kept)[number]).itemId)
    }
    return {
      date: dates[i] as string,
      routineId,
      estimateS: summarize(kept, estimate.parts.warmupS).totalS,
      deferredItems,
    }
  })
  return {
    assignments,
    deferredRoutines: remaining.slice(dates.length),
    fingerprint: latestFinishedId(input.workouts),
  }
}

/**
 * Writes the proposal's dates as overrides and records what they replaced, so undo restores
 * exactly those. Dates the previous adjustment set go back first. Refused while a workout is open
 * or once a workout finished after the preview.
 */
export function acceptAdjustment(
  proposal: Proposal,
  plan: Plan,
  ctx: {
    workouts: readonly ScheduleWorkout[]
    activeWorkoutId: string | null
    nowIso: string
    today: string
  },
): PlanEdit<'open_workout' | 'stale'> {
  if (ctx.activeWorkoutId !== null) return { ok: false, reason: 'open_workout' }
  if (latestFinishedId(ctx.workouts) !== proposal.fingerprint) return { ok: false, reason: 'stale' }
  const before = restored(plan, ctx.today)
  const overrides = { ...before }
  const replacedOverrides: Record<string, string | null> = {}
  for (const { date, routineId } of proposal.assignments) {
    replacedOverrides[date] = before[date] ?? null
    overrides[date] = routineId
  }
  return {
    ok: true,
    patch: {
      overrides: pruneOverrides(overrides, ctx.today),
      adjustment: { acceptedAt: ctx.nowIso, replacedOverrides },
    },
  }
}

/** What the last accepted adjustment replaced, from today on: past dates stay as they were. */
function replacedAhead(plan: Plan, today: string): [string, string | null][] {
  return Object.entries(plan.adjustment?.replacedOverrides ?? {}).filter(([date]) => date >= today)
}

function restored(plan: Plan, today: string): Plan['overrides'] {
  const overrides = { ...plan.overrides }
  for (const [date, previous] of replacedAhead(plan, today)) {
    if (previous === null) delete overrides[date]
    else overrides[date] = previous
  }
  return overrides
}

/** Whether the last accepted adjustment still has a date ahead to restore. */
export function adjustmentAhead(plan: Plan, today: string): boolean {
  return replacedAhead(plan, today).length > 0
}

/** Restores only the overrides the last accepted adjustment replaced, from today on. */
export function undoAdjustment(plan: Plan, today: string): PlanEdit<'nothing_to_undo'> {
  if (!adjustmentAhead(plan, today)) return { ok: false, reason: 'nothing_to_undo' }
  const overrides = pruneOverrides(restored(plan, today), today)
  return { ok: true, patch: { overrides, adjustment: null } }
}

/** The plan row holds at most this many day marks. */
export const MAX_DAY_MARKS = 400

/** Marks a past day missed, rest or trained but not logged; null clears it. Only the user marks. */
export function markDay(
  plan: Plan,
  date: string,
  mark: 'missed' | 'rest' | 'unlogged' | null,
  today: string,
): PlanEdit<'not_past'> {
  const at = dayIndex(date)
  const now = dayIndex(today)
  if (now === null) throw new RangeError(`invalid day: ${today}`)
  if (at === null || at >= now) return { ok: false, reason: 'not_past' }
  const dayMarks = { ...plan.dayMarks }
  if (mark === null) delete dayMarks[date]
  else dayMarks[date] = mark
  // The plan holds at most MAX_DAY_MARKS: the oldest marks go first.
  const days = Object.keys(dayMarks).sort()
  for (const old of days.slice(0, Math.max(0, days.length - MAX_DAY_MARKS))) delete dayMarks[old]
  return { ok: true, patch: { dayMarks } }
}
