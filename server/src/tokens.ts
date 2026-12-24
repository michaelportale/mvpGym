import { randomBytes } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { uuidv7 } from '@mvpgym/core'
import type { z } from 'zod'
import { recordAudit } from './audit.ts'
import { type Actor, label, requireAction, TOKEN_SCOPES } from './auth.ts'
import { transaction } from './db.ts'
import { HttpError } from './http.ts'
import { newApiToken, tokenHash } from './secrets.ts'
import type { createTokenBody } from './wire.ts'

const DAY_MS = 24 * 60 * 60 * 1000
/** Live (unrevoked, unexpired) tokens per account. */
const MAX_LIVE_TOKENS = 20
/** Revoked tokens stay on record, so how many are made is limited too. */
const MAX_TOKENS_PER_DAY = 100

export interface TokenSummary {
  id: string
  name: string
  scopes: string[]
  createdAt: string
  expiresAt: string
  lastUsedAt: string | null
  revokedAt: string | null
}

function summary(row: Record<string, unknown>): TokenSummary {
  return {
    id: String(row.id),
    name: String(row.name),
    scopes: JSON.parse(String(row.scopes)),
    createdAt: String(row.created_at),
    expiresAt: String(row.expires_at),
    lastUsedAt: row.last_used_at === null ? null : String(row.last_used_at),
    revokedAt: row.revoked_at === null ? null : String(row.revoked_at),
  }
}

/** Agent token management. Session-only: `tokens:manage` is never a token scope. */
export function createTokens(db: DatabaseSync, now: () => number = Date.now) {
  const insert = db.prepare(`
    INSERT INTO api_tokens (id, token_hash, user_id, name, scopes, created_at, expires_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `)
  const countLive = db.prepare(
    'SELECT count(*) AS n FROM api_tokens WHERE user_id = ? AND revoked_at IS NULL AND expires_at > ?',
  )
  const countSince = db.prepare(
    'SELECT count(*) AS n FROM api_tokens WHERE user_id = ? AND created_at > ?',
  )
  const list = db.prepare(`
    SELECT id, name, scopes, created_at, expires_at, last_used_at, revoked_at FROM api_tokens
    WHERE user_id = ? ORDER BY created_at DESC, id DESC
  `)
  const find = db.prepare('SELECT revoked_at FROM api_tokens WHERE id = ? AND user_id = ?')
  const revoke = db.prepare(
    'UPDATE api_tokens SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL',
  )

  return {
    /** The secret appears only in this result; the database keeps its SHA-256. */
    create(actor: Actor, input: z.output<typeof createTokenBody>) {
      requireAction(actor, 'tokens:manage')
      const name = label(input.name, 64)
      const scopes = TOKEN_SCOPES.filter((scope) => input.scopes.includes(scope))
      const timestamp = now()
      const createdAt = new Date(timestamp).toISOString()
      const expiresAt = new Date(timestamp + input.expiresInDays * DAY_MS).toISOString()
      const id = uuidv7(timestamp, randomBytes(10))
      const token = newApiToken()
      return transaction(db, () => {
        if (Number(countLive.get(actor.userId, createdAt)?.n) >= MAX_LIVE_TOKENS)
          throw new HttpError(409, 'too_many_tokens')
        const dayAgo = new Date(timestamp - DAY_MS).toISOString()
        if (Number(countSince.get(actor.userId, dayAgo)?.n) >= MAX_TOKENS_PER_DAY)
          throw new HttpError(429, 'too_many_attempts')
        insert.run(
          id,
          tokenHash(token),
          actor.userId,
          name,
          JSON.stringify(scopes),
          createdAt,
          expiresAt,
        )
        recordAudit(db, createdAt, actor.userId, 'token.created', { tokenId: id, scopes })
        const created: TokenSummary & { token: string } = {
          id,
          name,
          scopes: [...scopes],
          createdAt,
          expiresAt,
          lastUsedAt: null,
          revokedAt: null,
          token,
        }
        return created
      })
    },

    list(actor: Actor): TokenSummary[] {
      requireAction(actor, 'tokens:manage')
      return list.all(actor.userId).map(summary)
    },

    /** Idempotent for the owner's own tokens; another account's token is simply not found. */
    revoke(actor: Actor, id: string): void {
      requireAction(actor, 'tokens:manage')
      transaction(db, () => {
        if (!find.get(id, actor.userId)) throw new HttpError(404, 'not_found')
        const at = new Date(now()).toISOString()
        if (revoke.run(at, id, actor.userId).changes === 1)
          recordAudit(db, at, actor.userId, 'token.revoked', { tokenId: id })
      })
    },
  }
}
