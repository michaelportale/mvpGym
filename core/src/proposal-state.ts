// What a proposal would do to the data as it is now, found by running its changes on a copy with the
// normal store rules. The approval screen shows that result, side effects included, and a
// fingerprint of the values it would replace tells whether they changed since it was written.
import { exerciseById } from './catalogue.ts'
import { sha256Hex } from './sha256.ts'
import { createTrainingTx, type RowBackend, rejectionOf } from './store-rules.ts'
import { TABLE_ROWS } from './sync-wire.ts'
import {
  CARDIO_INTENSITY_FIELDS,
  checkedChange,
  InvalidMutationError,
  type TrainingRow,
  type TrainingTable,
} from './training-mutations.ts'

export const PROPOSAL_DAYS = 14
/** An approval made offline on the last day may reach the server a day later. */
export const PROPOSAL_GRACE_DAYS = 1

const EXPIRED = `This was proposed more than ${PROPOSAL_DAYS} days ago, so it can no longer be approved. Ask for a new one.`
const CHANGED =
  'Your data changed after this was written, so it can no longer be approved. Ask for a new one.'
const REFUSED = 'It no longer fits your data, so it cannot be approved now.'

export interface LiveRows {
  read(table: TrainingTable, id: string): TrainingRow | undefined
  list(table: TrainingTable): TrainingRow[]
}
interface Change {
  name: string
  args: unknown
}

/** One row a change writes: null before for a new row, null after for a deleted one. */
export interface RowEffect {
  table: TrainingTable
  id: string
  before: TrainingRow | null
  after: TrainingRow | null
}

export interface ChangePreview {
  /** The rows each change writes, in the changes' order; null for a refused one. */
  steps: (RowEffect[] | null)[]
  /** Why the first refused change cannot be applied, or null when all can. */
  error: Error | null
}

/** A store over `rows` that keeps its writes to itself. */
function overlay(rows: LiveRows) {
  const written = new Map<string, TrainingRow | null>()
  const tables = new Map<TrainingTable, Map<string, TrainingRow>>()
  let step = new Map<string, RowEffect>()
  const live = (table: TrainingTable, id: string): TrainingRow | null => {
    const own = written.get(`${table}:${id}`)
    return own === undefined ? (rows.read(table, id) ?? null) : own
  }
  /** Each table is read once, then kept in step with the writes. */
  const listed = (table: TrainingTable) => {
    let found = tables.get(table)
    if (found === undefined) {
      found = new Map(rows.list(table).map((row) => [row.id, row]))
      for (const [key, row] of written) {
        const [owner, id = ''] = key.split(':')
        if (owner !== table) continue
        if (row === null) found.delete(id)
        else found.set(id, row)
      }
      tables.set(table, found)
    }
    return found
  }
  const put = (table: TrainingTable, id: string, row: TrainingRow | null) => {
    const key = `${table}:${id}`
    const before = step.get(key)?.before
    step.set(key, {
      table,
      id,
      before: before === undefined ? live(table, id) : before,
      after: row,
    })
    written.set(key, row)
    if (row === null) tables.get(table)?.delete(id)
    else tables.get(table)?.set(id, row)
  }
  const backend: RowBackend = {
    get(table, id) {
      const row = live(table, id)
      return row === null ? undefined : { row, deletedAt: null }
    },
    list: (table) => [...listed(table).values()],
    exerciseVisible: (id) => exerciseById(id) !== undefined || live('exercises', id) !== null,
    insert: (table, row) => put(table, row.id, row),
    write: (table, row) => put(table, row.id, row),
    softDelete: (table, id) => put(table, id, null),
    liveChildIds(table, parentId) {
      const parent = table === 'sets' ? 'workoutId' : 'routineId'
      return [...listed(table).values()]
        .filter((row) => row[parent] === parentId)
        .sort((a, b) => Number(a.position) - Number(b.position) || a.id.localeCompare(b.id))
        .map((row) => row.id)
    },
    recordChange() {},
  }
  const taken = () => {
    const effects = [...step.values()]
    step = new Map()
    return effects
  }
  const undone = () => {
    for (const { table, id, before } of taken()) put(table, id, before)
    step = new Map()
  }
  return { backend, taken, undone }
}

/**
 * Runs the changes on a copy of the rows and says what each would write. Nothing is applied. A
 * refused change writes nothing and the others are still tried.
 */
export function previewChanges(
  rows: LiveRows,
  changes: readonly Change[],
  now: string,
  { skipsPersonLimits = false } = {},
): ChangePreview {
  const { backend, taken, undone } = overlay(rows)
  const tx = { ...createTrainingTx(backend, now), skipsPersonLimits }
  const steps: ChangePreview['steps'] = []
  let refused: Error | null = null
  for (const change of changes) {
    try {
      const checked = checkedChange(change)
      checked.apply(tx, checked.args, undefined)
    } catch (error) {
      // Anything else (a push that reads too much, a bug) is not this change's fault.
      if (rejectionOf(error) === null) throw error
      refused ??= error as Error
      undone()
      steps.push(null)
      continue
    }
    steps.push(taken())
  }
  return { steps, error: refused }
}

/** Fields that are edited entry by entry, with how deep their entries lie. */
const MAPS: Readonly<Record<string, number>> = {
  nutritionTargets: 2,
  profile: 1,
  values: 1,
  week: 1,
  overrides: 1,
  dayMarks: 1,
  aims: 1,
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

function entries(value: unknown, depth: number, path: string[], out: Map<string, unknown>) {
  if (depth > 0 && isRecord(value))
    for (const [key, field] of Object.entries(value)) entries(field, depth - 1, [...path, key], out)
  else out.set(JSON.stringify(path), value ?? null)
}

/** A row's values by path, with the defaults its schema gives to fields it does not hold yet. */
function valuesOf(table: TrainingTable, row: TrainingRow | null): Map<string, unknown> {
  const out = new Map<string, unknown>()
  if (row === null) return out
  const parsed = TABLE_ROWS[table].safeParse(row)
  // Ticks are added and removed one by one, so each counts for itself.
  for (const [key, value] of Object.entries(parsed.success ? parsed.data : row))
    if (key === 'supplementIds' && Array.isArray(value))
      for (const id of value) out.set(JSON.stringify([key, id]), true)
    else entries(value, MAPS[key] ?? 0, [key], out)
  return out
}

const sorted = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(sorted)
    : isRecord(value)
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((key) => [key, sorted(value[key])]),
        )
      : value
const text = (value: unknown) => JSON.stringify(sorted(value ?? null))

export interface FieldChange {
  /** The field, then the entry inside it: `['week', 'mon']`. */
  path: string[]
  before: unknown
  after: unknown
}

/** Every value a change writes over, sets or removes in one row. */
export function fieldChanges({ table, before, after }: RowEffect): FieldChange[] {
  const old = valuesOf(table, before)
  const next = valuesOf(table, after)
  return [...new Set([...old.keys(), ...next.keys()])]
    .filter((path) => text(old.get(path)) !== text(next.get(path)))
    .map((path) => ({
      path: JSON.parse(path) as string[],
      before: old.get(path) ?? null,
      after: next.get(path) ?? null,
    }))
}

/** What a change to these rows is about: "8 sets" means little once the exercise is another. */
const IDENTITY = ['exerciseId', 'routineId', 'workoutId'] as const
/** Not worth refusing for in a row that is deleted: its place in a list, and an exercise's text. */
const MINOR: readonly string[] = ['position', 'instructions', 'images']

/**
 * A fingerprint of the values a proposal would replace. A value that is not there yet is left out:
 * when the owner sets it later, it is there and differs. So is heart-rate data, since a token may
 * read a proposal but never that. It is made alike whether or not a change is refused, and without
 * asking the limits that depend on the person: neither its length nor the time it takes says so.
 */
export function proposalFingerprint(
  rows: LiveRows,
  changes: readonly Change[],
  now: string,
): string {
  const { steps } = previewChanges(rows, changes, now, { skipsPersonLimits: true })
  const replaced = steps.flatMap((effects, step) =>
    (effects ?? []).flatMap((effect) => {
      const { table, before, after } = effect
      if (before === null) return []
      const uncompared = ['id', ...CARDIO_INTENSITY_FIELDS, ...(after === null ? MINOR : [])]
      const kept = after === null ? [] : IDENTITY.map((key) => [key, before[key] ?? null])
      const values = fieldChanges(effect)
        .filter(({ path, before: old }) => old !== null && !uncompared.includes(path[0] ?? ''))
        .map(({ path, before: old }) => [path, old])
      // One row a day: the same day is the same thing, whatever its row is called.
      const row = before.day ?? before.id
      return values.length === 0
        ? []
        : [text([step, table, row, [...kept, ...values].map(text).sort()])]
    }),
  )
  return sha256Hex(JSON.stringify(replaced.sort()))
}

export interface ProposalBlock {
  reason: 'expired' | 'changed' | 'refused'
  /** Said to the owner. */
  message: string
}

/** Why a waiting proposal cannot be approved now, or null when it can. */
export function proposalBlocked(
  rows: LiveRows,
  proposal: { createdAt: string; changes: readonly Change[]; fingerprint: string | null },
  now: string,
  { graceDays = 0, preview = previewChanges(rows, proposal.changes, now) } = {},
): ProposalBlock | null {
  const age = Date.parse(now) - Date.parse(proposal.createdAt)
  if (age > (PROPOSAL_DAYS + graceDays) * 86_400_000) return { reason: 'expired', message: EXPIRED }
  // One from before fingerprints has nothing to compare with.
  const { fingerprint } = proposal
  if (fingerprint !== null && fingerprint !== proposalFingerprint(rows, proposal.changes, now))
    return { reason: 'changed', message: CHANGED }
  if (preview.error === null) return null
  const message = preview.error instanceof InvalidMutationError ? preview.error.message : REFUSED
  return { reason: 'refused', message }
}
