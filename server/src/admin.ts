import type { DatabaseSync } from 'node:sqlite'
import { recordAudit } from './audit.ts'
import { transaction } from './db.ts'
import { HttpError } from './http.ts'

/** Operator actions for `scripts/gym-admin.ts`. There is no admin HTTP surface. */

function userIdFor(db: DatabaseSync, login: string): string {
  const row = db.prepare('SELECT id FROM users WHERE login = ?').get(login)
  if (typeof row?.id !== 'string') throw new HttpError(404, 'unknown_login')
  return row.id
}

/** Login names and counts only: no display names, hashes or token material. */
export function listUsers(db: DatabaseSync, now = Date.now()) {
  const at = new Date(now).toISOString()
  return db
    .prepare(`
      SELECT users.id, users.login, users.created_at, users.disabled_at,
        (SELECT count(*) FROM sessions WHERE user_id = users.id AND expires_at > ?) AS live_sessions,
        (SELECT count(*) FROM api_tokens WHERE user_id = users.id AND revoked_at IS NULL
          AND expires_at > ?) AS live_tokens
      FROM users ORDER BY users.login
    `)
    .all(at, at)
    .map((row) => ({
      id: String(row.id),
      login: String(row.login),
      createdAt: String(row.created_at),
      disabledAt: row.disabled_at === null ? null : String(row.disabled_at),
      liveSessions: Number(row.live_sessions),
      liveTokens: Number(row.live_tokens),
    }))
}

/**
 * Disabling signs the account out everywhere: its sessions are deleted and its tokens revoked,
 * and login stays refused until it is enabled again. Enabling restores no old credentials.
 */
export function setDisabled(db: DatabaseSync, login: string, disabled: boolean, now = Date.now()) {
  const at = new Date(now).toISOString()
  return transaction(db, () => {
    const userId = userIdFor(db, login)
    if (!disabled) {
      const changed =
        db
          .prepare('UPDATE users SET disabled_at = NULL WHERE id = ? AND disabled_at IS NOT NULL')
          .run(userId).changes === 1
      if (changed) recordAudit(db, at, userId, 'account.enabled')
      return { userId, changed }
    }
    const changed =
      db
        .prepare('UPDATE users SET disabled_at = ? WHERE id = ? AND disabled_at IS NULL')
        .run(at, userId).changes === 1
    const sessions = Number(
      db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId).changes,
    )
    const tokens = Number(
      db
        .prepare('UPDATE api_tokens SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL')
        .run(at, userId).changes,
    )
    if (changed) recordAudit(db, at, userId, 'account.disabled', { sessions, tokens })
    return { userId, changed }
  })
}

/** Revokes every unrevoked token of one account and returns how many. */
export function revokeAllTokens(db: DatabaseSync, login: string, now = Date.now()): number {
  const at = new Date(now).toISOString()
  return transaction(db, () => {
    const userId = userIdFor(db, login)
    const ids = db
      .prepare('SELECT id FROM api_tokens WHERE user_id = ? AND revoked_at IS NULL ORDER BY id')
      .all(userId)
      .map(({ id }) => String(id))
    const revoke = db.prepare('UPDATE api_tokens SET revoked_at = ? WHERE id = ?')
    for (const id of ids) {
      revoke.run(at, id)
      recordAudit(db, at, userId, 'token.revoked', { tokenId: id, by: 'operator' })
    }
    return ids.length
  })
}
