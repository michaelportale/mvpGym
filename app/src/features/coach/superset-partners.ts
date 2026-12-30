// Which exercises a proposed superset change puts together. A row holds only the id of its
// superset; who shares it depends on the other rows, before the proposal and after all of it.
import type { RowEffect, RowReader } from '@mvpgym/core'
import { tableOf } from './change-words.ts'

type Row = Readonly<Record<string, unknown>> & { id: string }
type Rows = Map<string, Row>
interface Change {
  name: string
  args: Record<string, unknown>
}

/** The tables whose rows can be in a superset, with what holds them together. */
const PARENT = { routine_items: 'routineId', sets: 'workoutId' } as const
type Table = keyof typeof PARENT

const rowsNow = (view: RowReader, table: Table): Rows =>
  new Map(view.list(table).map((row) => [row.id, row]))

/** The rows as the tried-out changes leave them. */
function afterEffects(rows: Rows, table: string, effects: readonly RowEffect[]): Rows {
  for (const effect of effects) {
    if (effect.table !== table) continue
    if (effect.after === null) rows.delete(effect.id)
    else rows.set(effect.id, effect.after)
  }
  return rows
}

/** The rows as an answered proposal asked for them, whether or not that was done. */
function afterAsked(rows: Rows, table: Table, changes: readonly Change[], view: RowReader): Rows {
  for (const { name, args } of changes) {
    if (tableOf(name) !== table || typeof args.id !== 'string') continue
    const id = args.id.toLowerCase()
    if (name.startsWith('delete')) rows.delete(id)
    else {
      const { patch, ...given } = args
      const old = rows.get(id) ?? view.readArchived(table, id)
      rows.set(id, { ...old, ...(typeof patch === 'object' ? patch : given), id })
    }
  }
  return rows
}

/**
 * The other exercises this row would take turns with, by the rules of core's `rounds`: only a run
 * of neighbours alternates, a warm-up never does, and a drop, burst or second side goes with the
 * set it follows. Null when the row is not in that superset here.
 */
function partners(rows: Rows, table: Table, id: string, group: unknown): string[] | null {
  const row = rows.get(id)
  if (row === undefined || row.group !== group) return null
  const leads = (one: Row): Row | undefined =>
    typeof one.parentId === 'string' ? rows.get(one.parentId) : undefined
  let own = row
  // A stored parent can be anything, even the row itself.
  for (let up = leads(own), i = 0; up !== undefined && i < 10; up = leads(own), i++) own = up
  if (own.group !== group || own.kind === 'warmup') return []
  const parent = PARENT[table]
  const all = [...rows.values()]
    .filter((one) => one[parent] === own[parent] && (one === own || leads(one) === undefined))
    .sort((a, b) => Number(a.position) - Number(b.position) || a.id.localeCompare(b.id))
  let from = all.indexOf(own)
  let to = from
  while (from > 0 && all[from - 1]?.group === group) from--
  while (to < all.length && all[to]?.group === group) to++
  const ids = all
    .slice(from, to)
    .filter((one) => one.kind !== 'warmup' && one.exerciseId !== own.exerciseId)
    .map((one) => String(one.exerciseId))
  return [...new Set(ids)]
}

/** The exercise ids sharing superset `group` with row `id`; null when there is no telling. */
type Partners = (table: string, id: unknown, group: unknown) => string[] | null

export interface Supersets {
  before: Partners
  /** Once every change of the proposal is made. */
  after: Partners
  /** For a change that was answered or cannot be tried out: only what it asked for is known. */
  asked: Partners
}

export function supersetsOf(
  view: RowReader,
  changes: readonly Change[],
  steps: readonly (readonly RowEffect[] | null)[],
): Supersets {
  const effects = steps.flatMap((step) => step ?? [])
  const partnersIn = (change: (rows: Rows, table: Table) => Rows): Partners => {
    // Every line of a card asks, and there can be thousands of sets.
    const kept = new Map<Table, Rows>()
    return (table, id, group) => {
      if (table !== 'routine_items' && table !== 'sets') return null
      const rows = kept.get(table) ?? change(rowsNow(view, table), table)
      kept.set(table, rows)
      return partners(rows, table, String(id).toLowerCase(), group)
    }
  }
  const asked = partnersIn((rows, table) => afterAsked(rows, table, changes, view))
  return {
    before: partnersIn((rows) => rows),
    after: partnersIn((rows, table) => afterEffects(rows, table, effects)),
    asked: (...of) => {
      const found = asked(...of)
      // Rows may have moved or gone since, so finding none proves nothing.
      return found?.length === 0 ? null : found
    },
  }
}
