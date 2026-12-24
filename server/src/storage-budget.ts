import type { DatabaseSync } from 'node:sqlite'
import { SYNCED_TABLES } from '@mvpgym/core'
import { HttpError } from './http.ts'

/**
 * How much one account may store. Decades of training is a small part of it; what it stops is one
 * account filling the host's disk, or its memory when a friend card reads every workout.
 */
export const ACCOUNT_BYTES = 100 * 1024 * 1024
/** Roughly what a change, or a mutation, costs in rows and indexes beside its JSON. */
const ENTRY_BYTES = 512

/**
 * Bytes per account, counted once and then added to, so a push does not scan the account. The sum
 * runs ahead of the truth (a rewritten row is added again), so it is counted afresh before
 * anything is refused.
 */
const counted = new WeakMap<DatabaseSync, Map<string, number>>()

function count(db: DatabaseSync, userId: string): number {
  const sum = (sql: string) => Number(db.prepare(sql).get(userId)?.n ?? 0)
  // A database from before a table existed holds nothing in it.
  // Settings and the plan are views over the account's own row.
  const tables = new Set(
    db
      .prepare("SELECT name FROM sqlite_master WHERE type IN ('table', 'view')")
      .all()
      .map(({ name }) => name),
  )
  const rows = SYNCED_TABLES.filter((table) => tables.has(table)).map((table) =>
    sum(`SELECT sum(octet_length(body)) AS n FROM ${table} WHERE owner_id = ?`),
  )
  return (
    rows.reduce((total, bytes) => total + bytes, 0) +
    sum(`
      SELECT sum(octet_length(args) + coalesce(octet_length(reason), 0)) AS n
      FROM mutations WHERE user_id = ?`) +
    sum('SELECT sum(octet_length(before_body)) AS n FROM mutation_effects WHERE user_id = ?') +
    ENTRY_BYTES * sum('SELECT count(*) AS n FROM mutations WHERE user_id = ?') +
    ENTRY_BYTES * sum('SELECT count(*) AS n FROM changes WHERE user_id = ?')
  )
}

/**
 * Call at the end of the transaction that wrote `bytes` of JSON and text, and `entries` changes
 * and mutations: throws 507 when the account is over its
 * budget, which rolls the write back. The phone treats a 5xx as "try later", so what it could
 * not send stays queued on it. Returns what to call once the transaction has committed.
 */
export function chargeStorage(
  db: DatabaseSync,
  userId: string,
  bytes: number,
  entries: number,
  budget = ACCOUNT_BYTES,
): () => void {
  const totals = counted.get(db) ?? new Map<string, number>()
  counted.set(db, totals)
  const known = totals.get(userId)
  let total = known === undefined ? count(db, userId) : known + bytes + ENTRY_BYTES * entries
  if (total > budget && known !== undefined) total = count(db, userId)
  if (total > budget) throw new HttpError(507, 'storage_full')
  return () => totals.set(userId, total)
}
