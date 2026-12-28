// The coach on the phone (step 8). The rules are core's (`coach.ts`, read from rows by
// `coach-rows.ts`); this file words them and lists the changes proposed for the owner to
// approve or decline (D35). Nothing here writes on its own, and a proposal changes nothing
// until the owner approves it.
import {
  type CoachSignals,
  coachFromRows,
  MUSCLES,
  type PlanEditPatch,
  proposalRow,
  type RowReader,
  type SyncEngine,
  trainingMutations,
} from '@mvpgym/core'
import type { z } from 'zod'
import { describeMutation } from '../../sync/failure-text.ts'
import { words } from '../plan/custom-exercise-model.ts'
import { dateLabel, MODE_NAMES, weekdayLabel, weekdaysOf } from '../plan/schedule-model.ts'
import { DAY_MARK_NAMES } from '../today/adjust-model.ts'

type Described = Parameters<typeof describeMutation>[0]

import { distance, type RunCtx, todayRuns } from '../running/run-plan-model.ts'

export type Proposal = z.output<typeof proposalRow>
type Change = Proposal['changes'][number]

/** The plan's evidence tags in words. */
const TAG = {
  E: 'Evidence',
  O: 'Observed, not tested',
  H: 'Rule of thumb',
  F: 'How the app works',
} as const

export interface SuggestionCard {
  id: string
  title: string
  reason: string
  /** "Observed, not tested: Weekly distance more than 30% over two weeks earlier…" */
  sources: string[]
}

/**
 * What the rules fire. Without signals (HRV, sleep) the readiness rules stay silent; the
 * readiness card passes them and shows `readinessCards`.
 */
export function coachCards(
  view: RowReader,
  ctx: RunCtx,
  signals: CoachSignals = {},
): SuggestionCard[] {
  // Distances as the rest of the app shows them: miles on a lb account.
  const unit = view.list('settings')[0]?.unit === 'lb' ? 'lb' : 'kg'
  return coachFromRows(
    view,
    ctx,
    { ...signals, runToday: todayRuns(view, ctx)?.today ?? null },
    { distance: (km) => distance(km, unit) },
  ).map((s) => ({
    id: s.id,
    title: s.title,
    reason: s.reason,
    sources: s.citations.map((c) => `${TAG[c.tag]}: ${c.text}`),
  }))
}

/** Today's plan against HRV and sleep read on demand: only the readiness suggestions. */
export function readinessCards(
  view: RowReader,
  ctx: RunCtx,
  signals: CoachSignals,
): SuggestionCard[] {
  return coachCards(view, ctx, signals).filter((card) => card.id.startsWith('readiness-swap'))
}

export interface ProposalCard {
  id: string
  title: string
  why: string
  citation: string
  status: Proposal['status']
  /** "Version 2" for a proposal that replaced an earlier one. */
  version: string | null
  /** One line per change, in the order it would be applied. */
  changes: string[]
  /** True when a change deletes something. */
  deletes: boolean
}

const NAMED_TABLES = ['routines', 'exercises', 'stations', 'gyms', 'goals', 'supplements'] as const
const DELETES = /^(delete|remove|clear)/
const MAX_DETAILS = 8

function short(value: unknown): string {
  if (value === null) return 'none'
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean')
    return String(value)
  const text = JSON.stringify(value)
  return text.length > 60 ? `${text.slice(0, 59)}…` : text
}

/** The row a change points at, by name, when the phone holds it. */
function targetName(view: RowReader, id: unknown): string | null {
  if (typeof id !== 'string') return null
  for (const table of NAMED_TABLES) {
    const name = (view.read(table, id) ?? view.readArchived(table, id))?.name
    if (typeof name === 'string') return name
  }
  return null
}

const count = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`

const PLAN_CHANGES: readonly string[] = ['editPlan', 'updatePlan']

/**
 * A schedule patch in words, one part per day, or null for one this build cannot read. It is read
 * as approving it would: a week in `updatePlan` rests the weekdays it leaves out, and its other maps
 * replace all that was there.
 */
function planDetails(
  change: Change,
  view: RowReader,
  nameOf: (routineId: string) => string,
): string[] | null {
  const parsed = trainingMutations
    .find((mutation) => mutation.name === change.name)
    ?.args.safeParse(change.args)
  if (parsed?.success !== true) return null
  // Both plan mutations take these fields; only which of them may be left out differs.
  const args: unknown = parsed.data
  const { patch } = args as { patch: PlanEditPatch }
  const { mode, week = {}, loop, overrides, dayMarks, aims, adjustment } = patch
  const replaced =
    change.name === 'updatePlan'
      ? Object.entries({ 'set dates': overrides, 'day marks': dayMarks, aims }).filter(
          ([, map]) => map !== undefined,
        )
      : []
  const details = replaced.map(([what]) => `Replaces all ${what}`)
  if (mode !== undefined) details.push(`How you train: ${MODE_NAMES[mode]}`)
  for (const day of weekdaysOf(view)) {
    const id = week[day]
    if (id !== undefined)
      details.push(`${weekdayLabel(day)}: ${id === null ? 'Rest day' : nameOf(id)}`)
  }
  if (loop !== undefined)
    details.push(`Rotation: ${loop.routineIds.map(nameOf).join(', ') || 'no workouts'}`)
  const byDate = <V>(days: Record<string, V> = {}) =>
    Object.entries(days).sort(([a], [b]) => a.localeCompare(b))
  for (const [date, id] of byDate(overrides)) {
    const what = id === null ? 'as planned' : id === 'rest' ? 'Rest' : nameOf(id)
    details.push(`${dateLabel(date)}: ${what}`)
  }
  for (const [date, mark] of byDate(dayMarks))
    details.push(
      `${dateLabel(date)}: ${mark === null ? 'mark cleared' : `marked ${DAY_MARK_NAMES[mark]}`}`,
    )
  for (const muscle of MUSCLES) {
    const aim = aims?.[muscle]
    if (aim === undefined) continue
    const parts = [
      ...(aim?.days === undefined ? [] : [count(aim.days, 'day')]),
      ...(aim?.sets === undefined ? [] : [count(aim.sets, 'set')]),
    ]
    details.push(`${words(muscle)} aim: ${parts.join(', ') || 'default'}`)
  }
  if (adjustment !== undefined)
    details.push(`Adjust ahead: ${adjustment === null ? 'nothing to undo' : 'can be undone'}`)
  for (const [what, map = {}] of replaced)
    if (Object.keys(map).length === 0)
      details.push(`${what.charAt(0).toUpperCase()}${what.slice(1)}: none`)
  return details
}

/** "Routine edit: Legs · name: Legs A": what the change is, what it touches, and its values. */
function changeLine(
  change: Change,
  view: RowReader,
  nameOf: (routineId: string) => string,
): string {
  const args = change.args
  // A name this build does not know is worded as "A change".
  const what = describeMutation({ name: change.name, args } as Described, view)
  const target = typeof args.name === 'string' ? null : targetName(view, args.id)
  const patch = args.patch
  // A patch shows every field it sets; a new row's name is already in the first part.
  const fields =
    typeof patch === 'object' && patch !== null
      ? Object.entries(patch as Record<string, unknown>)
      : Object.entries(args).filter(([key]) => key !== 'id' && key !== 'name')
  const plan = PLAN_CHANGES.includes(change.name)
  const all =
    (plan ? planDetails(change, view, nameOf) : null) ??
    fields.map(([key, value]) => `${key}: ${short(value)}`)
  // A hidden day would be approved unseen, so a schedule change lists them all.
  const limit = plan ? all.length : MAX_DETAILS
  const details = all.slice(0, limit)
  if (all.length > limit) details.push(`and ${all.length - limit} more`)
  return [target === null ? what : `${what}: ${target}`, ...details].join(' · ')
}

function card(proposal: Proposal, view: RowReader): ProposalCard {
  // A workout this proposal makes is not on the phone until it is approved.
  const made = new Map(
    proposal.changes
      .filter((change) => change.name === 'createRoutine')
      .map(({ args }) => [args.id, args.name]),
  )
  const nameOf = (id: string) => {
    const name = view.read('routines', id)?.name ?? made.get(id)
    if (name !== undefined) return String(name)
    // Approving leaves that day empty, so the name alone would mislead.
    const deleted = view.readArchived('routines', id)?.name
    return deleted === undefined ? 'a deleted workout' : `${deleted} (deleted)`
  }
  return {
    id: proposal.id,
    title: proposal.title,
    why: proposal.why,
    citation: proposal.citation,
    status: proposal.status,
    version: proposal.version > 1 ? `Version ${proposal.version}` : null,
    changes: proposal.changes.map((change) => changeLine(change, view, nameOf)),
    deletes: proposal.changes.some((change) => DELETES.test(change.name)),
  }
}

const DECIDED_SHOWN = 20

/** Proposals waiting for a decision, oldest first, and the latest decided ones. */
export function proposalCards(view: RowReader): {
  pending: ProposalCard[]
  decided: ProposalCard[]
} {
  const all = view.list('proposals').flatMap((row) => {
    const parsed = proposalRow.safeParse(row)
    return parsed.success ? [parsed.data] : []
  })
  const when = (p: Proposal) => Date.parse(p.decidedAt ?? p.createdAt)
  return {
    pending: all
      .filter((p) => p.status === 'pending')
      .sort((a, b) => when(a) - when(b) || a.id.localeCompare(b.id))
      .map((p) => card(p, view)),
    decided: all
      .filter((p) => p.status === 'approved' || p.status === 'declined')
      .sort((a, b) => when(b) - when(a) || b.id.localeCompare(a.id))
      .slice(0, DECIDED_SHOWN)
      .map((p) => card(p, view)),
  }
}

export const pendingProposals = (view: RowReader): number => proposalCards(view).pending.length

export type Decided = { status: 'done' } | { status: 'failed'; message: string }

/**
 * Approve or decline. Approving applies every change through its normal mutation in one go; if
 * one no longer applies, nothing is applied and the proposal stays pending.
 */
export function decide(engine: SyncEngine, id: string, decision: 'approve' | 'decline'): Decided {
  try {
    engine.mutate('decideProposal', { id, decision })
    return { status: 'done' }
  } catch {
    return {
      status: 'failed',
      message:
        decision === 'approve'
          ? 'This change no longer fits your data, so nothing was applied. Decline it, or ask for a new one.'
          : 'That did not save. Try again.',
    }
  }
}
