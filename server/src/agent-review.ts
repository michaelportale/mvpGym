import type { DatabaseSync } from 'node:sqlite'
import {
  createTrainingTx,
  goalFamily,
  type RowBackend,
  rejectionOf,
  SYNCED_TABLES,
  supplementNameKey,
  type TrainingEntityTable,
  type TrainingTable,
} from '@mvpgym/core'
import { recordAudit } from './audit.ts'
import { type Actor, requireAction } from './auth.ts'
import { transaction } from './db.ts'
import { staleFriendCardAfter } from './friends.ts'
import { HttpError } from './http.ts'
import { changesSince, chargeStorage } from './storage-budget.ts'
import { sqliteBackend } from './training-store.ts'

const SINGLETONS: ReadonlySet<string> = new Set(['settings', 'plan'])
const TABLES: ReadonlySet<string> = new Set(SYNCED_TABLES)
const PARENTS: Readonly<Record<string, readonly [string, string]>> = {
  sets: ['workouts', 'workoutId'],
  routine_items: ['routines', 'routineId'],
}

function conflict(table: string, rowId: string): HttpError {
  return new HttpError(409, 'revert_conflict', { table, rowId })
}

function isConstraintError(error: unknown): error is Error {
  return (
    error instanceof Error &&
    (error as { code?: unknown }).code === 'ERR_SQLITE_ERROR' &&
    /constraint failed/i.test(error.message)
  )
}

/**
 * What the owner reviews here: every write by a token, and every approved proposal. One approved
 * before its before-values were kept has nothing to undo, so it is left out.
 */
const REVIEWED = `(mutations.actor_kind = 'token' OR (mutations.name = 'decideProposal' AND EXISTS (
  SELECT 1 FROM mutation_effects WHERE mutation_effects.user_id = mutations.user_id
    AND mutation_effects.mutation_id = mutations.id)))`

/** One listing stops here, however many were asked for. Shortened as below, 200 fit. */
const LIST_BYTES = 4 * 1024 * 1024
const LIST_TEXT = 1_000
const LIST_ITEMS = 100

/**
 * A mutation's args for reading in a list, with long text and long arrays cut. In full they can be
 * 256 KB each, and a few of those would push the agent's other changes off the list.
 */
function shortened(value: unknown): unknown {
  if (typeof value === 'string')
    return value.length > LIST_TEXT ? `${value.slice(0, LIST_TEXT)}...` : value
  if (Array.isArray(value)) return value.slice(0, LIST_ITEMS).map(shortened)
  if (value === null || typeof value !== 'object') return value
  return Object.fromEntries(Object.entries(value).map(([key, field]) => [key, shortened(field)]))
}

/**
 * Owner review of agent (token) writes and of approved proposals. A revert restores the
 * before-values captured when the mutation ran and appends them to the change feed, so every
 * client pulls the result.
 * It is refused if anything changed one of those rows since, or if undoing would touch a row the
 * mutation did not (for example a set later logged into a workout the agent created).
 */
export function createAgentReview(db: DatabaseSync, now: () => number = Date.now) {
  const listMutations = db.prepare(`
    SELECT mutations.id, mutations.name, mutations.args, mutations.token_id, api_tokens.name AS token_name,
      mutations.applied_at, mutations.applied_seq, mutations.reverted_at, mutations.reason
    FROM mutations LEFT JOIN api_tokens ON api_tokens.id = mutations.token_id
    WHERE mutations.user_id = ? AND ${REVIEWED}
    ORDER BY mutations.applied_seq DESC, mutations.applied_at DESC, mutations.id DESC
    LIMIT ?
  `)
  const effectsOf = db.prepare(`
    SELECT table_name, row_id, before_body, before_deleted_at FROM mutation_effects
    WHERE user_id = ? AND mutation_id = ? ORDER BY ord
  `)
  const findMutation = db.prepare(`
    SELECT name, applied_seq, reverted_at FROM mutations
    WHERE user_id = ? AND id = ? AND ${REVIEWED}
  `)
  const listedRows = db.prepare(`
    SELECT table_name, row_id FROM mutation_effects
    WHERE user_id = ? AND mutation_id = ? ORDER BY ord LIMIT ?
  `)
  const laterChange = db.prepare(`
    SELECT 1 AS later FROM changes
    WHERE user_id = ? AND table_name = ? AND row_id = ? AND seq > ? LIMIT 1
  `)
  const markReverted = db.prepare(
    'UPDATE mutations SET reverted_at = ? WHERE user_id = ? AND id = ?',
  )
  const highSeq = db.prepare('SELECT coalesce(MAX(seq), 0) AS seq FROM changes WHERE user_id = ?')

  function list(actor: Actor, limit: number) {
    requireAction(actor, 'agents:review')
    const listed = []
    let bytes = 0
    for (const row of listMutations.iterate(actor.userId, limit)) {
      const mutation = {
        id: String(row.id),
        name: String(row.name),
        args: shortened(JSON.parse(String(row.args))),
        tokenId: row.token_id === null ? null : String(row.token_id),
        tokenName: row.token_name === null ? null : String(row.token_name),
        appliedAt: row.applied_at === null ? null : String(row.applied_at),
        appliedSeq: Number(row.applied_seq),
        revertedAt: row.reverted_at === null ? null : String(row.reverted_at),
        reason: row.reason === null ? null : String(row.reason),
        rows: listedRows
          .all(actor.userId, String(row.id), LIST_ITEMS)
          .map((effect) => ({ table: String(effect.table_name), id: String(effect.row_id) })),
      }
      bytes += Buffer.byteLength(JSON.stringify(mutation))
      if (listed.length > 0 && bytes > LIST_BYTES) break
      listed.push(mutation)
    }
    return listed
  }

  /**
   * A row coming back live must not point at a row deleted since: a routine item needs a live
   * exercise and station, a drop or burst a live parent set (history keeps archived links), a
   * station a live gym, a supplement a name no live supplement has taken since, and a goal a
   * family slot (body, base) and a primary flag no live goal has taken since.
   */
  function assertLinksLive(
    backend: RowBackend,
    table: TrainingTable,
    row: Record<string, unknown>,
  ) {
    const live = (linked: TrainingTable, id: unknown) => {
      if (typeof id !== 'string') return
      const state = backend.get(linked, id)
      if (!state || state.deletedAt !== null) throw conflict(linked, id)
    }
    const parent = PARENTS[table]
    if (parent) live(parent[0] as TrainingTable, row[parent[1]])
    if (table === 'routine_items') {
      if (!backend.exerciseVisible(String(row.exerciseId)))
        throw conflict('exercises', String(row.exerciseId))
      live('stations', row.stationId)
    }
    if (table === 'sets') live('sets', row.parentId)
    if (table === 'stations') live('gyms', row.gymId)
    // A goal coming back must not double a body or base goal made since, nor the primary flag.
    if (table === 'goals') {
      const family = goalFamily(row)
      const clash = backend
        .list('goals')
        .find(
          (other) =>
            other.id !== row.id &&
            ((family !== 'event' && goalFamily(other) === family) ||
              (row.primary === true && other.primary === true)),
        )
      if (clash) throw conflict('goals', clash.id)
    }
    // A supplement coming back must not share its name with one added since.
    if (table === 'supplements') {
      const key = supplementNameKey(row.name)
      const same = backend
        .list('supplements')
        .find((other) => other.id !== row.id && supplementNameKey(other.name) === key)
      if (same) throw conflict('supplements', same.id)
    }
  }

  function restore(backend: RowBackend, userId: string, effect: Record<string, unknown>) {
    const table = String(effect.table_name) as TrainingTable
    const id = String(effect.row_id)
    const row = JSON.parse(String(effect.before_body))
    const deletedAt = effect.before_deleted_at === null ? null : String(effect.before_deleted_at)
    if (SINGLETONS.has(table)) {
      backend.write(table, row)
      backend.recordChange(table, id, 'put')
      return
    }
    db.prepare(`UPDATE ${table} SET body = ?, deleted_at = ? WHERE owner_id = ? AND id = ?`).run(
      JSON.stringify(row),
      deletedAt,
      userId,
      id,
    )
    backend.recordChange(table, id, deletedAt === null ? 'put' : 'delete')
  }

  function revert(actor: Actor, id: string) {
    requireAction(actor, 'agents:review')
    const userId = actor.userId
    let committed = () => {}
    const reverted = transaction(db, () => {
      const startSeq = Number(highSeq.get(userId)?.seq)
      const mutation = findMutation.get(userId, id)
      if (!mutation) throw new HttpError(404, 'not_found')
      if (mutation.reverted_at !== null) throw new HttpError(409, 'already_reverted')
      const effects = effectsOf.all(userId, id)
      for (const effect of effects) {
        const table = String(effect.table_name)
        const rowId = String(effect.row_id)
        // Table names reach SQL text below, so only known synced tables pass.
        if (!TABLES.has(table)) throw new Error('Unknown table in mutation effects')
        if (laterChange.get(userId, table, rowId, Number(mutation.applied_seq)))
          throw conflict(table, rowId)
      }

      const at = new Date(now()).toISOString()
      const backend = sqliteBackend(db, userId)
      const owned = new Set(effects.map((e) => `${e.table_name}:${e.row_id}`))
      // Archiving a created row goes through the store rules; any cascade beyond the
      // mutation's own rows means later work depends on it.
      const guarded: RowBackend = {
        ...backend,
        recordChange(table, rowId, op) {
          if (!owned.has(`${table}:${rowId}`)) throw conflict(table, rowId)
          backend.recordChange(table, rowId, op)
        },
      }
      const store = createTrainingTx(guarded, at)
      try {
        for (const effect of [...effects].reverse()) {
          if (effect.before_body !== null) {
            restore(backend, userId, effect)
            // An undone approval is answered: put back as pending, it would ask again.
            if (mutation.name === 'decideProposal' && effect.table_name === 'proposals') {
              const row = JSON.parse(String(effect.before_body))
              backend.write('proposals', { ...row, status: 'declined', decidedAt: at })
            }
            continue
          }
          const table = String(effect.table_name) as TrainingEntityTable
          const state = backend.get(table, String(effect.row_id))
          if (state && state.deletedAt === null) store.remove(table, String(effect.row_id))
        }
        // The links are checked once every row is back: one row may need another of the same undo.
        const drops = effects.some((effect) => effect.table_name === 'sets')
          ? backend.list('sets').filter((row) => typeof row.parentId === 'string')
          : []
        for (const effect of effects) {
          const table = String(effect.table_name) as TrainingTable
          const rowId = String(effect.row_id)
          const state = backend.get(table, rowId)
          const live = state && state.deletedAt === null ? state.row : null
          if (live) assertLinksLive(backend, table, live)
          if (table !== 'sets') continue
          // A drop or burst logged since would be left without its set, or under another exercise.
          const child = drops.find(
            (row) => row.parentId === rowId && row.exerciseId !== live?.exerciseId,
          )
          if (child) throw conflict('sets', child.id)
        }
      } catch (error) {
        if (error instanceof HttpError) throw error
        if (rejectionOf(error) || isConstraintError(error))
          throw new HttpError(409, 'revert_conflict')
        throw error
      }
      markReverted.run(at, userId, id)
      staleFriendCardAfter(db, userId, Number(mutation.applied_seq))
      recordAudit(db, at, userId, 'mutation.reverted', {
        mutationId: id,
        name: String(mutation.name),
      })
      // The rows it brought back, and its changes, count like any write. Over the limit nothing
      // is undone, and it can be tried again once there is room.
      const bytes = effects.reduce(
        (sum, { before_body }) => sum + Buffer.byteLength(String(before_body ?? '')),
        0,
      )
      committed = chargeStorage(db, userId, bytes, changesSince(db, userId, startSeq))
      return { id, revertedAt: at, appliedSeq: Number(highSeq.get(userId)?.seq) }
    })
    committed()
    return reverted
  }

  return { list, revert }
}
