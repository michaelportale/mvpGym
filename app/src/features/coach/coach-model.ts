// The coach on the phone (step 8). The rules are core's (`coach.ts`, read from rows by
// `coach-rows.ts`); this file words them and lists the changes proposed for the owner to
// approve or decline (D35). Nothing here writes on its own, and a proposal changes nothing
// until the owner approves it.
import {
  type CoachSignals,
  coachFromRows,
  proposalRow,
  type RowReader,
  type SyncEngine,
} from '@gym-next/core'
import type { z } from 'zod'
import { describeMutation } from '../../sync/failure-text.ts'

type Described = Parameters<typeof describeMutation>[0]

import { distance, type RunCtx, todayRuns } from '../running/run-plan-model.ts'

export type Proposal = z.output<typeof proposalRow>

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

/** "Routine edit: Legs · name: Legs A" — what the change is, what it touches, and its values. */
function changeLine(change: Proposal['changes'][number], view: RowReader): string {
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
  const details = fields.slice(0, MAX_DETAILS).map(([key, value]) => `${key}: ${short(value)}`)
  if (fields.length > MAX_DETAILS) details.push(`and ${fields.length - MAX_DETAILS} more`)
  return [target === null ? what : `${what}: ${target}`, ...details].join(' · ')
}

function card(proposal: Proposal, view: RowReader): ProposalCard {
  return {
    id: proposal.id,
    title: proposal.title,
    why: proposal.why,
    citation: proposal.citation,
    status: proposal.status,
    version: proposal.version > 1 ? `Version ${proposal.version}` : null,
    changes: proposal.changes.map((change) => changeLine(change, view)),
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
