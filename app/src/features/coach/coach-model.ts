// The coach on the phone (step 8). The rules are core's (`coach.ts`, read from rows by
// `coach-rows.ts`); this file words them and lists the changes proposed for the owner to
// approve or decline (D35). Nothing here writes on its own, and a proposal changes nothing
// until the owner approves it.
import {
  type CoachSignals,
  coachFromRows,
  exerciseById,
  type FieldChange,
  fieldChanges,
  InvalidMutationError,
  MUSCLES,
  type PlanEditPatch,
  previewChanges,
  proposalBlocked,
  proposalRow,
  type RowEffect,
  type RowReader,
  type SyncEngine,
  TrainingStoreError,
  type TrainingStoreErrorCode,
  trainingMutations,
} from '@mvpgym/core'
import type { z } from 'zod'
import { describeMutation } from '../../sync/failure-text.ts'
import { words } from '../plan/custom-exercise-model.ts'
import { dateLabel, MODE_NAMES, planOf, weekdayLabel, weekdaysOf } from '../plan/schedule-model.ts'
import { DAY_MARK_NAMES } from '../today/adjust-model.ts'
import { sessionView } from '../train/session-model.ts'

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
  /** One line per change, deletions first, each with all it does to the data as it is now. */
  changes: string[]
  /** True when a change deletes something. */
  deletes: boolean
  /** Why a waiting one can no longer be approved, or null when it can. */
  blocked: string | null
}

const NAMED_TABLES = ['routines', 'exercises', 'stations', 'gyms', 'goals', 'supplements'] as const
/** What such a row is named by: once changed, its name now is not what the change was about. */
const NAMING = [
  'exerciseId',
  'routineId',
  'position',
  'startedAt',
  'kind',
  'side',
  'eventDate',
  'sport',
]
/** Rows without a name of their own. */
const PLACED_TABLES = ['sets', 'routine_items', 'workouts', 'cardio_sessions', 'goals'] as const
const DELETES = /^(delete|remove|clear)/

/** A value in full: whatever is cut here would be approved unseen. */
function plain(value: unknown, nameFor: (id: string) => string | null): string {
  if (value === null || value === undefined) return 'none'
  if (typeof value === 'string') return nameFor(value) ?? value
  if (typeof value === 'boolean') return value ? 'yes' : 'no'
  if (typeof value !== 'object') return String(value)
  if (Array.isArray(value)) return value.map((v) => plain(v, nameFor)).join(', ') || 'none'
  const { value: amount, unit, min, max, ...rest } = value as Record<string, unknown>
  if (Object.keys(rest).length === 0) {
    if (amount !== undefined && unit !== undefined && min === undefined) return `${amount} ${unit}`
    if (min !== undefined && max !== undefined && amount === undefined)
      return min === max ? `${min}` : `${min} to ${max}`
  }
  const parts = Object.entries(value).map(([key, field]) => {
    const words = plain(field, nameFor)
    return `${key} ${typeof field === 'object' && field !== null ? `(${words})` : words}`
  })
  return parts.join(', ') || 'none'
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
  was: (path: string[], word: (value: unknown) => string) => string,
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
  const rotation = (of: { routineIds: string[] }) =>
    of.routineIds.map(nameOf).join(', ') || 'no workouts'
  const aimWords = (aim: { days?: number; sets?: number } | null) =>
    [
      ...(aim?.days === undefined ? [] : [count(aim.days, 'day')]),
      ...(aim?.sets === undefined ? [] : [count(aim.sets, 'set')]),
    ].join(', ') || 'default'
  const routineName = (id: unknown) => (id === 'rest' ? 'Rest' : nameOf(String(id)))
  if (mode !== undefined)
    details.push(
      `How you train: ${MODE_NAMES[mode]}${was(['mode'], (old) => MODE_NAMES[old as typeof mode])}`,
    )
  for (const day of weekdaysOf(view)) {
    const id = week[day]
    if (id !== undefined)
      details.push(
        `${weekdayLabel(day)}: ${id === null ? 'Rest day' : nameOf(id)}${was(['week', day], routineName)}`,
      )
  }
  if (loop !== undefined)
    details.push(
      `Rotation: ${rotation(loop)}${was(['loop'], (old) => rotation(old as typeof loop))}`,
    )
  const byDate = <V>(days: Record<string, V> = {}) =>
    Object.entries(days).sort(([a], [b]) => a.localeCompare(b))
  for (const [date, id] of byDate(overrides)) {
    const what = id === null ? 'as planned' : id === 'rest' ? 'Rest' : nameOf(id)
    details.push(`${dateLabel(date)}: ${what}${was(['overrides', date], routineName)}`)
  }
  for (const [date, mark] of byDate(dayMarks))
    details.push(
      `${dateLabel(date)}: ${mark === null ? 'mark cleared' : `marked ${DAY_MARK_NAMES[mark]}`}${was(['dayMarks', date], (old) => DAY_MARK_NAMES[old as NonNullable<typeof mark>])}`,
    )
  for (const muscle of MUSCLES) {
    const aim = aims?.[muscle]
    if (aim === undefined) continue
    details.push(
      `${words(muscle)} aim: ${aimWords(aim)}${was(['aims', muscle], (old) => aimWords(old as typeof aim))}`,
    )
  }
  if (adjustment !== undefined)
    details.push(`Adjust ahead: ${adjustment === null ? 'nothing to undo' : 'can be undone'}`)
  for (const [what, map = {}] of replaced)
    if (Object.keys(map).length === 0)
      details.push(`${what.charAt(0).toUpperCase()}${what.slice(1)}: none`)
  return details
}

/** "set 2, drop 1": a set's number as the workout screen shows it. */
function setName(view: RowReader, workoutId: string, setId: string): string | null {
  const groups = sessionView(view, workoutId)?.groups ?? []
  const at = groups.findIndex((group) => group.sets.some((set) => set.id === setId))
  const group = groups[at]
  const set = group?.sets.find((one) => one.id === setId)
  if (group === undefined || set === undefined) return null
  // Each block of an exercise starts again at 1.
  const twice = groups.filter((other) => other.exerciseId === group.exerciseId).length > 1
  return [
    `${set.kind === 'warmup' ? 'warm-up' : 'set'} ${set.number}`,
    set.sub === null ? '' : `, ${set.kind} ${set.sub}`,
    set.side === null ? '' : `, ${set.side}`,
    twice ? ` of exercise ${at + 1}` : '',
  ].join('')
}

/** What a row is called: as the phone shows it now, before the proposal renames it. */
function rowName(
  { table, before, after }: RowEffect,
  view: RowReader,
  nameFor: (id: string) => string | null,
  now: string,
  /** Without a set's own weight and reps, which may not be what they were. */
  brief = false,
): string | null {
  const id = (before ?? after)?.id
  const row = (id === undefined ? undefined : view.read(table, id)) ?? before ?? after
  if (row === null) return null
  const named = (id: unknown) => (typeof id === 'string' ? nameFor(id) : null)
  const date = (day: string) =>
    `${dateLabel(day)}${day.slice(0, 4) === now.slice(0, 4) ? '' : ` ${day.slice(0, 4)}`}`
  const on = (time: unknown) => (typeof time === 'string' ? date(time.slice(0, 10)) : '')
  if (typeof row.name === 'string') return row.name
  if (typeof row.day === 'string') return date(row.day)
  switch (table) {
    case 'routine_items': {
      const twice = view
        .list('routine_items')
        .some(
          (other) =>
            other.id !== row.id &&
            other.routineId === row.routineId &&
            other.exerciseId === row.exerciseId,
        )
      const place = twice ? ` (place ${Number(row.position) + 1})` : ''
      return `${named(row.exerciseId) ?? 'an exercise'}${place} in ${named(row.routineId) ?? 'a workout'}`
    }
    case 'sets':
      return [
        named(row.exerciseId) ?? 'an exercise',
        setName(view, String(row.workoutId), String(row.id)) ?? 'a set',
        ...(brief || row.load == null ? [] : [plain(row.load, nameFor)]),
        ...(!brief && typeof row.reps === 'number' ? [`${row.reps} reps`] : []),
        on(view.read('workouts', String(row.workoutId))?.startedAt),
      ]
        .filter((part) => part !== '')
        .join(', ')
    case 'workouts':
      return on(row.startedAt)
    case 'cardio_sessions':
      return `${row.sport}, ${on(row.startedAt)}`
    case 'goals':
      return `${row.kind}${row.eventDate == null ? '' : `, ${date(String(row.eventDate))}`}`
    default:
      return null
  }
}

/** Where the schedule uses a workout: deleting it leaves those days without one. */
function scheduled(view: RowReader, routineId: string, now: string): string[] {
  const plan = planOf(view)
  if (plan === null) return []
  const uses = [
    ...weekdaysOf(view)
      .filter((day) => plan.week[day] === routineId)
      .map(weekdayLabel),
    ...Object.keys(plan.overrides)
      .filter((date) => plan.overrides[date] === routineId && date >= now.slice(0, 10))
      .sort()
      .map(dateLabel),
    ...(plan.loop.routineIds.includes(routineId) ? ['in the rotation'] : []),
  ]
  return uses.length === 0 ? [] : [`scheduled ${uses.join(', ')}`]
}

/** What goes with a deleted row, by table. */
const PARTS: Readonly<Partial<Record<string, string>>> = { routine_items: 'exercise', sets: 'set' }
/** Fields that say nothing to a person. */
const UNSAID: readonly string[] = ['id', 'name', 'day']

/**
 * "Routine edit: Legs · name: Legs A (was Legs)": what the change is, what it touches, and all it
 * does, found by trying it out on the data as it is now. `effects` is null for a change that was
 * decided already or cannot be tried out; it then shows what was asked for.
 */
function changeLine(
  change: Change,
  effects: readonly RowEffect[] | null,
  view: RowReader,
  nameOf: (routineId: string) => string,
  nameFor: (id: string) => string | null,
  now: string,
): string {
  const { args } = change
  const show = (key: string, value: unknown) => `${key}: ${plain(value, nameFor)}`
  const said = ({ path, before, after }: FieldChange) =>
    `${show(path.map((part) => nameFor(part) ?? part).join(' '), after)}${before === null ? '' : ` (was ${plain(before, nameFor)})`}`
  const told = (effect: RowEffect) =>
    fieldChanges(effect).filter(
      ({ path }) =>
        !['id', 'instructions', 'images'].includes(path[0] ?? '') || effect.after !== null,
    )

  /** A row known by its place or its day, such as a set, as the phone holds it now. */
  const unnamed = (rowId: string): string | null => {
    const { patch } = args
    if (typeof patch === 'object' && patch !== null && NAMING.some((key) => key in patch))
      return null
    for (const table of PLACED_TABLES) {
      const row = view.read(table, rowId) ?? view.readArchived(table, rowId)
      if (row != null)
        return rowName({ table, id: rowId, before: null, after: row }, view, nameFor, now, true)
    }
    return null
  }

  const id = typeof args.id === 'string' ? args.id.toLowerCase() : null
  const main =
    effects?.find((effect) => effect.id === id) ??
    effects?.find((effect) => effect.before === null || effect.after === null) ??
    effects?.[0] ??
    null
  // A name this build does not know is worded as "A change".
  const what = describeMutation({ name: change.name, args } as Described, view)
  // A new set or routine exercise is named by `what`, and the rest of it is listed.
  const added = main?.before === null && ['sets', 'routine_items'].includes(main.table)
  let target: string | null = null
  if (main !== null && !added) target = rowName(main, view, nameFor, now)
  else if (main === null && id !== null)
    target = nameFor(id) ?? (/^(update|delete)/.test(change.name) ? unnamed(id) : null)
  const plan = PLAN_CHANGES.includes(change.name)
  const head = target === null || plan || what.includes(target) ? what : `${what}: ${target}`
  const line = (details: string[]) => [head, ...details].join(' · ')

  if (plan) {
    const olds = new Map(
      (main === null ? [] : fieldChanges(main)).map((field) => [
        field.path.join(' '),
        field.before,
      ]),
    )
    const days = planDetails(change, view, nameOf, (path, word) => {
      const old = olds.get(path.join(' ')) ?? null
      const words = old === null ? 'no workouts' : word(old)
      return words === 'no workouts' ? '' : ` (was ${words})`
    })
    if (days !== null) return line(days)
  }
  if (effects === null) {
    const { patch } = args
    const given = typeof patch === 'object' && patch !== null ? patch : args
    return line(
      Object.entries(given)
        .filter(([key]) => !UNSAID.includes(key))
        .map(([key, value]) => show(key, value)),
    )
  }
  if (main === null) return line(['changes nothing'])

  let details: string[]
  if (main.after === null)
    // Known by its name or date, a deleted row needs no more words; its size is told below.
    details =
      target === null ? told(main).map(({ path, before }) => show(path.join(' '), before)) : []
  else if (main.before === null)
    details = Object.entries(main.after)
      .filter(
        ([key, value]) => !UNSAID.includes(key) && (Object.hasOwn(args, key) || value !== null),
      )
      .map(([key, value]) => show(key, value))
  else details = told(main).map(said)
  const parts = new Map<string, number>()
  for (const effect of effects) {
    if (effect === main) continue
    const part = PARTS[effect.table]
    if (effect.after === null && part !== undefined) parts.set(part, (parts.get(part) ?? 0) + 1)
    else
      details.push(
        `also changes ${rowName(effect, view, nameFor, now) ?? 'another entry'}: ${told(effect).map(said).join(', ')}`,
      )
  }
  for (const [part, n] of parts) details.push(`with its ${count(n, part)}`)
  if (main.table === 'routines' && main.after === null)
    details.push(...scheduled(view, main.id, now))
  if (details.length === 0 && main.before !== null && main.after !== null)
    details.push('changes nothing')
  return line(details)
}

function card(proposal: Proposal, view: RowReader, now: string): ProposalCard {
  const pending = proposal.status === 'pending'
  const preview = pending ? previewChanges(view, proposal.changes, now) : null
  // What this proposal makes is not on the phone until it is approved.
  const made = new Map(
    proposal.changes
      .filter(({ name, args }) => name.startsWith('create') && typeof args.name === 'string')
      .map(({ args }) => [String(args.id).toLowerCase(), String(args.name)]),
  )
  const nameFor = (id: string) =>
    made.get(id) ?? targetName(view, id) ?? exerciseById(id)?.name ?? null
  const nameOf = (id: string) => {
    const name = view.read('routines', id)?.name ?? made.get(id)
    if (name !== undefined) return String(name)
    // Approving leaves that day empty, so the name alone would mislead.
    const deleted = view.readArchived('routines', id)?.name
    return deleted === undefined ? 'a deleted workout' : `${deleted} (deleted)`
  }
  const deletes = (change: Change) => DELETES.test(change.name)
  const lines = proposal.changes.map((change, i) => ({
    first: deletes(change),
    text: changeLine(change, preview?.steps[i] ?? null, view, nameOf, nameFor, now),
  }))
  const blocked = preview === null ? null : proposalBlocked(view, proposal, now, { preview })
  return {
    id: proposal.id,
    title: proposal.title,
    why: proposal.why,
    citation: proposal.citation,
    status: proposal.status,
    version: proposal.version > 1 ? `Version ${proposal.version}` : null,
    changes: [...lines.filter((l) => l.first), ...lines.filter((l) => !l.first)].map((l) => l.text),
    deletes: proposal.changes.some(deletes),
    blocked: blocked?.message ?? null,
  }
}

const DECIDED_SHOWN = 20

/** Proposals waiting for a decision, oldest first, and the latest decided ones. */
export function proposalCards(
  view: RowReader,
  now: string,
): {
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
      .map((p) => card(p, view, now)),
    decided: all
      .filter((p) => p.status === 'approved' || p.status === 'declined')
      .sort((a, b) => when(b) - when(a) || b.id.localeCompare(a.id))
      .slice(0, DECIDED_SHOWN)
      .map((p) => card(p, view, now)),
  }
}

/** How many wait for an answer; one that can no longer be approved does not. */
export const pendingProposals = (view: RowReader, now: string): number =>
  proposalCards(view, now).pending.filter((p) => p.blocked === null).length

/** Why the store refuses a change, where the general words would not say it. */
const STORE_REFUSED: Readonly<Partial<Record<TrainingStoreErrorCode, string>>> = {
  goal_exists: 'You already have a goal of that kind.',
  duplicate_name: 'That name is already on your list.',
  in_use: 'Something it deletes is still in use.',
}

export type Decided = { status: 'done' } | { status: 'failed'; message: string }

/**
 * Approve or decline. Approving applies every change through its normal mutation in one go; if
 * one no longer applies, nothing is applied and the proposal stays pending.
 */
export function decide(engine: SyncEngine, id: string, decision: 'approve' | 'decline'): Decided {
  try {
    engine.mutate('decideProposal', { id, decision })
    return { status: 'done' }
  } catch (error) {
    // Core's own refusals are written for the owner: which limit, or that the data has changed.
    if (error instanceof InvalidMutationError)
      return { status: 'failed', message: `${error.message} Nothing was applied.` }
    const known = error instanceof TrainingStoreError ? STORE_REFUSED[error.code] : undefined
    if (known !== undefined) return { status: 'failed', message: `${known} Nothing was applied.` }
    return {
      status: 'failed',
      message:
        decision === 'approve'
          ? 'This change no longer fits your data, so nothing was applied. Decline it, or ask for a new one.'
          : 'That did not save. Try again.',
    }
  }
}
