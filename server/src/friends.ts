import { randomBytes } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import {
  assembleWorkouts,
  buildFriendCard,
  exerciseLookup,
  FRIEND_CARD_MAIN_LIFTS,
  type FriendCard,
  friendCardWorkouts,
  uuidv7,
} from '@mvpgym/core'
import { recordAudit } from './audit.ts'
import { type Actor, can, requireAction } from './auth.ts'
import { transaction } from './db.ts'
import { HttpError } from './http.ts'
import { formatOneTimeCode, newOneTimeCode, normalizeOneTimeCode, tokenHash } from './secrets.ts'
import { sqliteBackend } from './training-store.ts'

/** A code lives this long, then it is refused. */
export const FRIEND_CODE_TTL_MS = 15 * 60 * 1000
/** Wrong codes an account may try per window before it is refused for the rest of it. */
const MAX_FAILED_ACCEPTS = 5
/** A card older than this is rebuilt when read, so the weekly streak never goes stale. */
const CARD_MAX_AGE_MS = 60 * 60 * 1000
/** Rows that feed a card: a change to any of them rebuilds it. */
const CARD_TABLES = ['workouts', 'sets', 'exercises']

const iso = (ms: number) => new Date(ms).toISOString()

/**
 * Set rows whose current version an agent token wrote: nobody confirmed them. An owner's undo of
 * an agent mutation restores the version before it, so it also restores that version's writer:
 * undoing an agent's edit of an agent's set leaves it unconfirmed. Only the owner's own write
 * confirms a set.
 *
 * No column records who wrote a change, so it is derived per row from the change feed and the
 * token mutations that touched the row (no write touches a set twice in one mutation):
 * - a token mutation's write is the row's last change at or before its `applied_seq`;
 * - an undo's write is the row's first change after the undone mutation's `applied_seq` (an
 *   undo is refused once anything else changed the row since);
 * - any other change is the owner's.
 */
function agentWrittenSets(db: DatabaseSync, userId: string): Set<string> {
  const touched = db
    .prepare(`
      SELECT e.row_id, m.applied_seq, m.reverted_at FROM mutation_effects e
      JOIN mutations m ON m.user_id = e.user_id AND m.id = e.mutation_id
      WHERE e.user_id = ? AND e.table_name = 'sets' AND m.actor_kind = 'token'
    `)
    .all(userId)
  const agentWrites = new Map<string, { seq: number; reverted: boolean }[]>()
  for (const row of touched) {
    const id = String(row.row_id)
    const writes = agentWrites.get(id) ?? []
    writes.push({ seq: Number(row.applied_seq), reverted: row.reverted_at !== null })
    agentWrites.set(id, writes)
  }
  const changes = new Map<string, number[]>()
  const changed = db
    .prepare(`
      SELECT row_id, seq FROM changes WHERE user_id = ? AND table_name = 'sets' AND row_id IN (
        SELECT e.row_id FROM mutation_effects e
        JOIN mutations m ON m.user_id = e.user_id AND m.id = e.mutation_id
        WHERE e.user_id = ? AND e.table_name = 'sets' AND m.actor_kind = 'token'
      ) ORDER BY row_id, seq
    `)
    .all(userId, userId)
  for (const change of changed) {
    const id = String(change.row_id)
    const seqs = changes.get(id) ?? []
    seqs.push(Number(change.seq))
    changes.set(id, seqs)
  }
  const unconfirmed = new Set<string>()
  for (const [id, writes] of agentWrites) {
    const seqs = changes.get(id) ?? []
    // The change each token mutation made, and the change each undo made, keyed by seq.
    const writer = new Map<number, number>()
    const undoOf = new Map<number, number>()
    writes.forEach(({ seq, reverted }, mutation) => {
      const made = seqs.findLast((change) => change <= seq)
      if (made !== undefined) writer.set(made, mutation)
      const undo = reverted ? seqs.find((change) => change > seq) : undefined
      if (undo !== undefined) undoOf.set(undo, mutation)
    })
    // Who wrote each version still in force, oldest first; an undo drops the version it undid.
    const versions: (number | 'owner')[] = []
    for (const seq of seqs) {
      const undone = undoOf.get(seq)
      if (undone !== undefined) {
        if (versions.at(-1) === undone) versions.pop()
      } else versions.push(writer.get(seq) ?? 'owner')
    }
    const current = versions.at(-1)
    if (current !== undefined && current !== 'owner') unconfirmed.add(id)
  }
  return unconfirmed
}

function hasFriends(db: DatabaseSync, userId: string): boolean {
  return !!db
    .prepare("SELECT 1 FROM friendships WHERE status = 'accepted' AND (user_a = ? OR user_b = ?)")
    .get(userId, userId)
}

/** The owner's card as of `nowMs`, from live rows with core's rules, without unconfirmed agent sets. */
function buildCard(db: DatabaseSync, userId: string, nowMs: number): FriendCard {
  const backend = sqliteBackend(db, userId)
  const unconfirmed = agentWrittenSets(db, userId)
  const lookup = exerciseLookup(backend.list('exercises'))
  const workouts = friendCardWorkouts(
    assembleWorkouts(backend.list('workouts'), backend.list('sets')),
    (setId) => unconfirmed.has(setId),
    lookup,
  )
  return buildFriendCard(workouts, lookup, {
    now: iso(nowMs),
    mainLiftIds: FRIEND_CARD_MAIN_LIFTS,
  })
}

export interface BuiltCard {
  card: FriendCard
  /** The account's newest change when the card was read. */
  seq: number
}
export type BuildCard = (userId: string, nowMs: number) => Promise<BuiltCard>

/** Reads and builds a card in one snapshot. Slow for a large account: see `card-builder.ts`. */
export function buildCardNow(db: DatabaseSync, userId: string, nowMs: number): BuiltCard {
  return transaction(
    db,
    () => ({ seq: highSeq(db, userId), card: buildCard(db, userId, nowMs) }),
    'read',
  )
}

function changedSince(db: DatabaseSync, userId: string, seq: number): boolean {
  return !!db
    .prepare(
      `SELECT 1 FROM changes WHERE user_id = ? AND seq > ? AND table_name IN (${CARD_TABLES.map(() => '?').join(',')}) LIMIT 1`,
    )
    .get(userId, seq, ...CARD_TABLES)
}

/** The age of a card that must be rebuilt before it is read. */
const STALE = iso(0)

/**
 * Store the one card a friend can read. Only people with a friend keep a card; without one the
 * stored card is removed. A card that missed a write made since it was read is stored as stale.
 */
export function refreshFriendCard(
  db: DatabaseSync,
  userId: string,
  nowMs: number,
  built: Pick<BuiltCard, 'card' | 'seq'> = buildCardNow(db, userId, nowMs),
): void {
  transaction(db, () => {
    if (!hasFriends(db, userId)) {
      db.prepare('DELETE FROM friend_cards WHERE user_id = ?').run(userId)
      return
    }
    const at = changedSince(db, userId, built.seq) ? STALE : iso(nowMs)
    db.prepare(`
      INSERT INTO friend_cards (user_id, card, computed_at) VALUES (?, ?, ?)
      ON CONFLICT(user_id) DO UPDATE SET card = excluded.card, computed_at = excluded.computed_at
    `).run(userId, JSON.stringify(built.card), at)
  })
}

/** The stored card no longer matches: the next friend to read it has it rebuilt first. */
function markCardStale(db: DatabaseSync, userId: string): void {
  if (!hasFriends(db, userId)) return
  // An empty card stands for one never built; it is never shown.
  db.prepare(`
    INSERT INTO friend_cards (user_id, card, computed_at) VALUES (?, '{}', ?)
    ON CONFLICT(user_id) DO UPDATE SET computed_at = excluded.computed_at
  `).run(userId, STALE)
}

/**
 * Mark the card stale when anything a card reads changed after `sinceSeq` (run inside the write).
 * Building it here would hold up every other request, so that waits until a friend reads it. A
 * failure is logged and does not fail the write it follows, unless SQLite rolled that write's
 * transaction back.
 */
export function staleFriendCardAfter(db: DatabaseSync, userId: string, sinceSeq: number): void {
  if (!changedSince(db, userId, sinceSeq)) return
  try {
    markCardStale(db, userId)
  } catch (error) {
    // SQLite itself rolled the write back (a full disk, an I/O error): the write must fail too,
    // or what runs after this would commit on its own.
    if (!db.isTransaction) throw error
    console.error('mvpGym could not mark a friend card stale; it is rebuilt within the hour')
  }
}

export function highSeq(db: DatabaseSync, userId: string): number {
  return Number(
    db.prepare('SELECT coalesce(MAX(seq), 0) AS seq FROM changes WHERE user_id = ?').get(userId)
      ?.seq,
  )
}

export interface FriendSummary {
  id: string
  displayName: string
  since: string
}

/**
 * Friends (F13), owner sessions only (`friends:manage` is never a token scope). A friend reaches
 * the precomputed card and the display name, nothing else.
 */
export function createFriends(
  db: DatabaseSync,
  now: () => number = Date.now,
  build: BuildCard = async (userId, nowMs) => buildCardNow(db, userId, nowMs),
) {
  const failures = new Map<string, { count: number; until: number }>()

  function guard(userId: string, t: number): void {
    const entry = failures.get(userId)
    if (entry && entry.until <= t) failures.delete(userId)
    else if (entry && entry.count >= MAX_FAILED_ACCEPTS)
      throw new HttpError(429, 'too_many_attempts')
  }

  function failed(userId: string, t: number): never {
    const entry = failures.get(userId) ?? { count: 0, until: t + FRIEND_CODE_TTL_MS }
    entry.count += 1
    failures.set(userId, entry)
    throw new HttpError(404, 'invalid_code')
  }

  function friendshipOf(id: string, userId: string) {
    return db
      .prepare(
        "SELECT id, user_a, user_b FROM friendships WHERE id = ? AND status = 'accepted' AND (user_a = ? OR user_b = ?)",
      )
      .get(id, userId, userId)
  }

  /** Leaves the last card, or none, in place as if it were built at `nowMs`. */
  function keepCard(userId: string, nowMs: number): void {
    if (!hasFriends(db, userId)) return
    try {
      db.prepare(`
        INSERT INTO friend_cards (user_id, card, computed_at) VALUES (?, '{}', ?)
        ON CONFLICT(user_id) DO UPDATE SET computed_at = excluded.computed_at
      `).run(userId, iso(nowMs))
    } catch {} // the card stays stale, so the next read tries again
  }

  /** The people whose card this actor may read. */
  function friendsOf(actor: Actor) {
    return db
      .prepare(`
        SELECT f.id, f.created_at, u.id AS friend_id, u.display_name FROM friendships f
        JOIN users u ON u.id = CASE WHEN f.user_a = ? THEN f.user_b ELSE f.user_a END
          AND u.disabled_at IS NULL
        WHERE f.status = 'accepted' AND (f.user_a = ? OR f.user_b = ?)
        ORDER BY u.display_name, f.id
      `)
      .all(actor.userId, actor.userId, actor.userId)
      .filter((row) => can(actor, 'friend_card:read', String(row.friend_id), { friend: true }))
      .map((row) => ({
        friendId: String(row.friend_id),
        id: String(row.id),
        displayName: String(row.display_name),
        since: String(row.created_at),
      }))
  }

  function audit(
    at: string,
    users: readonly string[],
    kind: 'friend.added' | 'friend.removed',
    id: string,
  ) {
    for (const userId of users) recordAudit(db, at, userId, kind, { friendshipId: id })
  }

  return {
    /** A new code; any older unused code of yours stops working. Only its hash is stored. */
    createCode(actor: Actor): { code: string; expiresAt: string } {
      requireAction(actor, 'friends:manage')
      const t = now()
      const code = newOneTimeCode()
      const expiresAt = iso(t + FRIEND_CODE_TTL_MS)
      transaction(db, () => {
        db.prepare(
          'DELETE FROM friend_codes WHERE (user_id = ? AND used_at IS NULL) OR expires_at <= ?',
        ).run(actor.userId, iso(t))
        db.prepare(
          'INSERT INTO friend_codes (code_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)',
        ).run(tokenHash(code), actor.userId, iso(t), expiresAt)
      })
      return { code: formatOneTimeCode(code), expiresAt }
    },

    /** Unknown, expired and used codes read alike; wrong guesses lock the account out a while. */
    accept(actor: Actor, raw: string): FriendSummary {
      requireAction(actor, 'friends:manage')
      const userId = actor.userId
      const t = now()
      guard(userId, t)
      const code = normalizeOneTimeCode(raw)
      if (code === null) return failed(userId, t)
      return transaction(db, () => {
        const hash = tokenHash(code)
        // A disabled account's code reads like any dead code.
        const row = db
          .prepare(`
            SELECT c.user_id, c.expires_at, c.used_at FROM friend_codes c
            JOIN users u ON u.id = c.user_id AND u.disabled_at IS NULL
            WHERE c.code_hash = ?
          `)
          .get(hash)
        if (!row || row.used_at !== null || Date.parse(String(row.expires_at)) <= t)
          return failed(userId, t)
        const otherId = String(row.user_id)
        if (otherId === userId) throw new HttpError(409, 'own_code')
        const at = iso(t)
        db.prepare('UPDATE friend_codes SET used_at = ? WHERE code_hash = ?').run(at, hash)
        const [a, b] = userId < otherId ? [userId, otherId] : [otherId, userId]
        const inserted = db
          .prepare(`
            INSERT INTO friendships (id, user_a, user_b, created_at) VALUES (?, ?, ?, ?)
            ON CONFLICT(user_a, user_b) DO NOTHING
          `)
          .run(uuidv7(t, randomBytes(10)), a, b, at)
        const friendship = db
          .prepare('SELECT id, created_at FROM friendships WHERE user_a = ? AND user_b = ?')
          .get(a, b)
        const id = String(friendship?.id)
        if (inserted.changes === 1) {
          audit(at, [userId, otherId], 'friend.added', id)
          markCardStale(db, userId)
          markCardStale(db, otherId)
        }
        const name = db.prepare('SELECT display_name FROM users WHERE id = ?').get(otherId)
        return {
          id,
          displayName: String(name?.display_name),
          since: String(friendship?.created_at),
        }
      })
    },

    /** Either friend ends it; access to both cards stops at once. */
    end(actor: Actor, id: string): void {
      requireAction(actor, 'friends:manage')
      transaction(db, () => {
        const row = friendshipOf(id, actor.userId)
        if (!row) throw new HttpError(404, 'not_found')
        const t = now()
        db.prepare('DELETE FROM friendships WHERE id = ?').run(id)
        const users = [String(row.user_a), String(row.user_b)]
        audit(iso(t), users, 'friend.removed', id)
        for (const userId of users)
          if (!hasFriends(db, userId))
            db.prepare('DELETE FROM friend_cards WHERE user_id = ?').run(userId)
      })
    },

    /**
     * Your own card, built now by the rules of the card friends see; it can be newer than the
     * stored card they read. Only the server knows which sets an
     * agent wrote and you have not confirmed, so the app shows this one rather than its own
     * build. It is built even without a friend (and then not stored).
     */
    async ownCard(actor: Actor): Promise<FriendCard> {
      requireAction(actor, 'friends:manage')
      return (await build(actor.userId, now())).card
    },

    /** Your friends, each with their card, rebuilt first when it is stale or older than an hour. */
    async cards(actor: Actor) {
      requireAction(actor, 'friends:manage')
      const t = now()
      const stored = db.prepare('SELECT card, computed_at FROM friend_cards WHERE user_id = ?')
      const old = friendsOf(actor).filter(({ friendId }) => {
        const row = stored.get(friendId)
        return !row || t - Date.parse(String(row.computed_at)) > CARD_MAX_AGE_MS
      })
      await Promise.all(
        old.map(async ({ friendId }) => {
          const seq = highSeq(db, friendId)
          try {
            refreshFriendCard(db, friendId, t, await build(friendId, t))
          } catch {
            console.error('mvpGym could not rebuild a friend card; the last one is shown')
            // Not tried again on every read: after the next write, or in an hour.
            if (!changedSince(db, friendId, seq)) keepCard(friendId, t)
          }
        }),
      )
      // Looked up again: a friendship may have ended while a card was being built.
      return transaction(
        db,
        () =>
          friendsOf(actor).map(({ friendId, ...friend }) => {
            const card = stored.get(friendId)?.card
            return {
              ...friend,
              card: card === undefined || card === '{}' ? null : JSON.parse(String(card)),
            }
          }),
        'read',
      )
    },
  }
}
