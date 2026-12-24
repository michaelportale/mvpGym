import type { DatabaseSync } from 'node:sqlite'

/**
 * Security events. Details never hold secrets, passwords, codes, login names, IPs or user
 * agents.
 */
export type AuditKind =
  | 'login.ok'
  | 'login.failed'
  | 'logout'
  | 'session.renewed'
  | 'session.revoked'
  | 'token.created'
  | 'token.revoked'
  | 'mutation.reverted'
  | 'account.disabled'
  | 'account.enabled'
  | 'account.invited'
  | 'account.setup'
  | 'account.signup'
  | 'friend.added'
  | 'friend.removed'
  | 'whoop.connected'
  | 'whoop.connect_failed'
  | 'whoop.disconnected'
  | 'whoop.refresh_revoked'
  | 'pruned'

export interface AuditEvent {
  seq: number
  at: string
  userId: string | null
  kind: string
  detail: Record<string, unknown>
}

export const AUDIT_RETENTION = { maxAgeDays: 90, maxEvents: 10_000 }
/** Retention runs every this many events, so a burst of failed logins cannot grow it unbounded. */
const PRUNE_EVERY = 256
const DAY_MS = 24 * 60 * 60 * 1000

export function recordAudit(
  db: DatabaseSync,
  at: string,
  userId: string | null,
  kind: AuditKind,
  detail: Record<string, string | number | readonly string[]> = {},
): void {
  const { lastInsertRowid } = db
    .prepare('INSERT INTO audit_events (at, user_id, kind, detail) VALUES (?, ?, ?, ?)')
    .run(at, userId, kind, JSON.stringify(detail))
  if (Number(lastInsertRowid) % PRUNE_EVERY === 0) pruneAudit(db, at)
}

/**
 * Drops events older than `maxAgeDays` or beyond the newest `maxEvents` of their account, then
 * records how many went. The cap is per account (events with no account share one), so failed
 * logins for unknown names cannot push anyone's history out. Failed sign-ins are capped apart
 * from the rest, because anyone who knows a login can cause them. `seq` is AUTOINCREMENT, so numbers
 * are never reused and the gap stays visible.
 */
export function pruneAudit(db: DatabaseSync, at: string, retention = AUDIT_RETENTION): number {
  const cutoff = new Date(Date.parse(at) - retention.maxAgeDays * DAY_MS).toISOString()
  const { changes } = db
    .prepare(`
      DELETE FROM audit_events WHERE at < ? OR seq IN (
        SELECT seq FROM (
          SELECT seq, row_number() OVER (PARTITION BY user_id, kind = 'login.failed' ORDER BY seq DESC) AS n
          FROM audit_events
        ) WHERE n > ?
      )`)
    .run(cutoff, retention.maxEvents)
  const count = Number(changes)
  if (count > 0) {
    db.prepare('INSERT INTO audit_events (at, user_id, kind, detail) VALUES (?, NULL, ?, ?)').run(
      at,
      'pruned',
      JSON.stringify({ count }),
    )
  }
  return count
}

function toEvent(row: Record<string, unknown>): AuditEvent {
  return {
    seq: Number(row.seq),
    at: String(row.at),
    userId: row.user_id === null ? null : String(row.user_id),
    kind: String(row.kind),
    detail: JSON.parse(String(row.detail)),
  }
}

/** Newest first. `userId` null lists every account (operator CLI only). */
export function listAudit(db: DatabaseSync, userId: string | null, limit: number): AuditEvent[] {
  const rows =
    userId === null
      ? db.prepare('SELECT * FROM audit_events ORDER BY seq DESC LIMIT ?').all(limit)
      : db
          .prepare('SELECT * FROM audit_events WHERE user_id = ? ORDER BY seq DESC LIMIT ?')
          .all(userId, limit)
  return rows.map(toEvent)
}
