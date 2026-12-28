// Schedule edits that name only what they change. The whole schedule is one row, so an edit that
// carried all of it would undo what another device changed in the meantime.

import type { z } from 'zod'
import { MAX_DAY_MARKS } from './adjust.ts'
import { MAX_OVERRIDES, type Plan, type PlanPatch, withoutEditedDates } from './schedule.ts'
import type { planEditPatch } from './training-schemas.ts'

export type PlanEditPatch = z.output<typeof planEditPatch>

/** Equality of plain JSON values, whatever the order of their keys. */
function same(a: unknown, b: unknown): boolean {
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return a === b
  const x = a as Record<string, unknown>
  const y = b as Record<string, unknown>
  return [...new Set([...Object.keys(x), ...Object.keys(y)])].every((key) => same(x[key], y[key]))
}

/** The keys whose value differs, with the new value, or null for a key that is gone. */
function changedKeys(before: object, after: object): Record<string, unknown> | undefined {
  const old = before as Record<string, unknown>
  const next = after as Record<string, unknown>
  const changed = [...new Set([...Object.keys(old), ...Object.keys(next)])].filter(
    (key) => !same(old[key], next[key]),
  )
  if (changed.length === 0) return undefined
  return Object.fromEntries(changed.map((key) => [key, next[key] ?? null]))
}

/** What `patch` changes in `plan`, or null when it changes nothing. */
export function planChanges(plan: Plan, patch: PlanPatch): PlanEditPatch | null {
  const next: Plan = { ...plan, ...patch }
  const edit: PlanEditPatch = {}
  for (const field of ['week', 'overrides', 'dayMarks', 'aims'] as const) {
    const changed = changedKeys(plan[field], next[field])
    if (changed !== undefined) Object.assign(edit, { [field]: changed })
  }
  if (next.mode !== plan.mode) edit.mode = next.mode
  if (!same(next.loop, plan.loop)) edit.loop = next.loop
  const listed = Object.keys(plan.adjustment?.replacedOverrides ?? {})
  const kept = next.adjustment?.replacedOverrides ?? {}
  const accepted =
    next.adjustment !== null && next.adjustment.acceptedAt !== plan.adjustment?.acceptedAt
  // Undo clears the list and puts dates back. It names only those, or it would rewrite a day it
  // does not change, such as a past one moved on another device.
  const undone =
    next.adjustment === null && listed.some((date) => plan.overrides[date] !== next.overrides[date])
  // Dates to name even when they look unchanged. A new undo list holds only if its dates do, and
  // another device may have changed one. A date leaving the old list says so by itself, without
  // replacing a list another device may have accepted since.
  const named = accepted
    ? Object.keys(kept)
    : next.mode === plan.mode && !undone
      ? listed.filter((date) => !Object.hasOwn(kept, date))
      : []
  for (const date of named)
    edit.overrides = { ...edit.overrides, [date]: next.overrides[date] ?? null }
  // Applying the dates already takes them off the undo list. The adjustment is sent only when that
  // is not the result wanted, because it replaces the whole list.
  if (!same(applyPlanEdit(plan, edit).adjustment, next.adjustment))
    edit.adjustment = next.adjustment
  return Object.keys(edit).length === 0 ? null : edit
}

/** The map with each named key replaced, or deleted for null. */
function merged<V>(
  held: Readonly<Record<string, V>>,
  changes: Readonly<Record<string, V | null | undefined>> = {},
): Record<string, V> {
  const next = { ...held }
  for (const [key, value] of Object.entries(changes)) {
    if (value === null) delete next[key]
    else if (value !== undefined) next[key] = value
  }
  return next
}

/** The latest `max` dates: another device's dates must never get an edit refused. */
function latest<V>(byDate: Record<string, V>, max: number): Record<string, V> {
  const dates = Object.keys(byDate).sort()
  for (const date of dates.slice(0, Math.max(0, dates.length - max))) delete byDate[date]
  return byDate
}

/** Merges an edit into whatever plan is there. */
export function applyPlanEdit(plan: Plan, edit: PlanEditPatch): Plan {
  const weekdays = Object.entries(edit.week ?? {}).filter(([, value]) => value !== undefined)
  return {
    ...plan,
    mode: edit.mode ?? plan.mode,
    week: { ...plan.week, ...Object.fromEntries(weekdays) },
    loop: edit.loop ?? plan.loop,
    overrides: latest(merged(plan.overrides, edit.overrides), MAX_OVERRIDES),
    aims: merged(plan.aims as Record<string, object>, edit.aims),
    dayMarks: latest(merged(plan.dayMarks, edit.dayMarks), MAX_DAY_MARKS),
    adjustment:
      edit.adjustment === undefined
        ? withoutEditedDates(plan.adjustment, Object.keys(edit.overrides ?? {}))
        : edit.adjustment,
  }
}
