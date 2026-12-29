import type { DatabaseSync } from 'node:sqlite'
import { isDeepStrictEqual } from 'node:util'
import {
  type Change,
  createTrainingTx,
  isArchiveTable,
  READ_SCOPE_OF_WRITE,
  type RowBackend,
  rejectionOf,
  SYNCED_TABLES,
  settingsRow,
  type TrainingTable,
  trainingMutations,
} from '@mvpgym/core'
import { type Actor, can, mutationActions, requireAction } from './auth.ts'
import { transaction } from './db.ts'
import { highSeq, staleFriendCardAfter } from './friends.ts'
import { HttpError } from './http.ts'
import { changesSince, chargeStorage } from './storage-budget.ts'
import { sqliteBackend } from './training-store.ts'
import { maxPage, pushBody } from './wire.ts'

interface Receipt {
  id: string
  appliedSeq: number
  result: { id: string | null }
}

/** A row's state before the first write a mutation made to it; `before` null means it was new. */
interface Effect {
  table: string
  id: string
  before: string | null
  deletedAt: string | null
}

/** Records each touched row's prior state once, so the owner can revert an agent's mutation. */
function capturing(backend: RowBackend, effects: () => Map<string, Effect> | null): RowBackend {
  const capture = (table: string, id: string) => {
    const current = effects()
    const key = `${table}:${id}`
    if (!current || current.has(key)) return
    const found = backend.get(table as TrainingTable, id)
    current.set(key, {
      table,
      id,
      before: found ? JSON.stringify(found.row) : null,
      deletedAt: found?.deletedAt ?? null,
    })
  }
  return {
    ...backend,
    insert(table, row) {
      capture(table, row.id)
      backend.insert(table, row)
    },
    write(table, row) {
      capture(table, row.id)
      backend.write(table, row)
    },
    softDelete(table, id, deletedAt) {
      capture(table, id)
      backend.softDelete(table, id, deletedAt)
    },
  }
}

/**
 * Rows one push may change. Deleting a workout or a routine changes every row in it, and nobody
 * else is served meanwhile. The largest real push, 100 whole workouts deleted, is about 3,000.
 * The phone answers a 413 by sending the batch in halves.
 */
export const MAX_PUSH_CHANGES = 5_000
/**
 * Rows one push may look through. Some mutations check a whole table, such as a new supplement
 * whose name must be free. Real tables hold at most a few hundred such rows. One mutation is
 * always allowed its own scan.
 */
export const MAX_PUSH_SCAN = 500_000
const HIDDEN_SCAN = 1_000
/**
 * Milliseconds one push may hold everybody up before it is refused like the limits above. It
 * covers what they do not count, such as thousands of edits of one very large row. An ordinary
 * push of 100 takes about 10. The first mutation always finishes, so halving always ends.
 */
const MAX_PUSH_MS = 250

/**
 * Reports the size of every row written, for the account's storage budget, and stops a push that
 * changes or scans too many rows. A table the caller may not read (`hidden`) costs the same however
 * many rows it has, so the limit cannot be used to count them.
 */
function measuring(
  backend: RowBackend,
  wrote: (bytes: number) => void,
  hidden: (table: TrainingTable) => boolean,
): RowBackend {
  let changes = 0
  let scanned = 0
  const measure = (row: unknown) => wrote(Buffer.byteLength(JSON.stringify(row)))
  return {
    ...backend,
    insert(table, row) {
      measure(row)
      backend.insert(table, row)
    },
    write(table, row) {
      measure(row)
      backend.write(table, row)
    },
    list(table) {
      if (scanned > MAX_PUSH_SCAN) throw new HttpError(413, 'payload_too_large')
      const rows = backend.list(table)
      scanned += hidden(table) ? HIDDEN_SCAN : rows.length
      return rows
    },
    recordChange(table, id, op) {
      if (++changes > MAX_PUSH_CHANGES) throw new HttpError(413, 'payload_too_large')
      backend.recordChange(table, id, op)
    },
  }
}

export function pushMutations(
  db: DatabaseSync,
  actor: Actor,
  incoming: unknown,
  storageBudget?: number,
): Receipt[] {
  const { mutations } = pushBody.parse({ mutations: incoming })
  let committed = () => {}
  const applied = transaction(db, () => {
    const began = performance.now()
    let bytes = 0
    let saved = 0
    const now = new Date().toISOString()
    const tokenId = actor.kind === 'token' ? actor.tokenId : null
    // Agent writes keep before-values, and so does approving a proposal: the owner can undo both.
    let effects: Map<string, Effect> | null = null
    const backend = measuring(
      sqliteBackend(db, actor.userId, { keepLists: true }),
      (written) => {
        bytes += written
      },
      (table) => {
        const scope = READ_SCOPE[table]
        return scope !== undefined && !can(actor, scope, actor.userId)
      },
    )
    const store = createTrainingTx(
      capturing(backend, () => effects),
      now,
    )
    const lookup = db.prepare(
      'SELECT name,args,result,applied_seq FROM mutations WHERE user_id=? AND id=?',
    )
    const save = db.prepare(`
      INSERT INTO mutations(user_id,id,name,args,result,applied_seq,actor_kind,token_id,applied_at,reason)
      VALUES(?,?,?,?,?,?,?,?,?,?)
    `)
    const saveEffect = db.prepare(`
      INSERT INTO mutation_effects(user_id,mutation_id,ord,table_name,row_id,before_body,before_deleted_at)
      VALUES(?,?,?,?,?,?,?)
    `)
    const startSeq = highSeq(db, actor.userId)
    const receipts = mutations.map(({ id, name, args, reason }, index) => {
      if (index > 0 && performance.now() - began > MAX_PUSH_MS)
        throw new HttpError(413, 'payload_too_large')
      const definition = trainingMutations.find((m) => m.name === name)
      if (!definition) throw new HttpError(400, 'unknown_mutation')
      for (const action of mutationActions(name, definition.scope, args))
        requireAction(actor, action)
      const previous = lookup.get(actor.userId, id)
      if (previous && previous.name !== name) throw new HttpError(409, 'mutation_conflict')
      const argsJson = JSON.stringify(definition.args.parse(args))
      if (previous) {
        const previousArgs = definition.args.parse(JSON.parse(String(previous.args)))
        // Compare JSON values so object key order and the sign on zero do not affect replay.
        if (!isDeepStrictEqual(JSON.parse(JSON.stringify(previousArgs)), JSON.parse(argsJson))) {
          throw new HttpError(409, 'mutation_conflict')
        }
        // The reason is not part of the mutation: a retry that rewords it is the same write and
        // keeps the first reason.
        return {
          id,
          appliedSeq: Number(previous.applied_seq),
          result: JSON.parse(String(previous.result)) as { id: string | null },
        }
      }
      let result: unknown
      const approval =
        name === 'decideProposal' && (args as { decision?: unknown }).decision === 'approve'
      effects = tokenId || approval ? new Map() : null
      try {
        result = definition.run(store, args, undefined)
      } catch (error) {
        const rejection = rejectionOf(error)
        if (rejection) throw new HttpError(rejection.status, rejection.code)
        throw error
      }
      const appliedSeq = Number(
        db.prepare('SELECT MAX(seq) AS seq FROM changes WHERE user_id=?').get(actor.userId)?.seq,
      )
      save.run(
        actor.userId,
        id,
        name,
        argsJson,
        JSON.stringify(result),
        appliedSeq,
        actor.kind,
        tokenId,
        now,
        reason ?? null,
      )
      // A mutation that changed nothing is still stored, with its reason.
      saved++
      bytes += Buffer.byteLength(argsJson) + Buffer.byteLength(reason ?? '')
      let ord = 0
      for (const effect of effects?.values() ?? []) {
        bytes += Buffer.byteLength(effect.before ?? '')
        saveEffect.run(
          actor.userId,
          id,
          ord++,
          effect.table,
          effect.id,
          effect.before,
          effect.deletedAt,
        )
      }
      return { id, appliedSeq, result: result as { id: string | null } }
    })
    // F13: the friend card follows every write that touches workouts, sets or exercises.
    staleFriendCardAfter(db, actor.userId, startSeq)
    // A retry of writes already applied stores nothing, so it is answered even at the limit.
    if (saved > 0) {
      const changes = changesSince(db, actor.userId, startSeq)
      committed = chargeStorage(db, actor.userId, bytes, saved + changes, storageBudget)
    }
    return receipts
  })
  committed()
  return applied
}

const maxChangeBytes = 1024 * 1024
const allTables = new Set<TrainingTable>(SYNCED_TABLES)

function currentChange(db: DatabaseSync, userId: string, table: TrainingTable, id: string): Change {
  const current = db
    .prepare(`SELECT body,deleted_at FROM ${table} WHERE owner_id=? AND id=?`)
    .get(userId, id)
  if (!current) throw new Error('Change refers to a missing row')
  if (current.deleted_at === null) {
    return { table, id, op: 'put', row: JSON.parse(String(current.body)) }
  }

  const deletedAt = String(current.deleted_at)
  const archivedRow = JSON.parse(String(current.body))
  return (
    isArchiveTable(table)
      ? { table, id, op: 'delete', deletedAt, archivedRow }
      : { table, id, op: 'delete', deletedAt }
  ) as Change
}

/** Tables beyond `training:read` need their own read scope; the cursor still passes them. */
const READ_SCOPE: Partial<Record<TrainingTable, string>> = {
  weigh_ins: 'body:read',
  measurements: 'body:read',
  goals: 'body:read',
  plan_versions: 'body:read',
  nutrition_days: 'nutrition:read',
  supplements: 'nutrition:read',
}
const DEFAULT_NUTRITION_TARGETS = settingsRow.shape.nutritionTargets.parse(undefined)
const EMPTY_PROFILE = settingsRow.shape.profile.parse(undefined)

/**
 * A proposal carries the arguments of the changes it proposes, so reading it reads them: a
 * proposed weigh-in holds a body weight. It is shown only to an actor holding the read side of
 * every write scope its changes need. A change this build does not know hides it from tokens.
 */
function proposalVisible(actor: Actor, row: Record<string, unknown>): boolean {
  if (actor.kind !== 'token') return true
  const changes = Array.isArray(row.changes) ? (row.changes as unknown[]) : []
  return changes.every((change) => {
    const { name, args } = (change ?? {}) as { name?: unknown; args?: unknown }
    const definition = trainingMutations.find((m) => m.name === name)
    if (!definition) return false
    return mutationActions(definition.name, definition.scope, args).every((action) => {
      const read = READ_SCOPE_OF_WRITE[action]
      return read === undefined || can(actor, read, actor.userId)
    })
  })
}

/** The change as this actor may see it, or null when its table is out of scope. */
function visibleChange(actor: Actor, change: Change): Change | null {
  const scope = READ_SCOPE[change.table]
  if (scope !== undefined && !can(actor, scope, actor.userId)) return null
  if (change.table === 'proposals' && change.op === 'put' && !proposalVisible(actor, change.row))
    return null
  // Heart-rate data stays with the owner's own sessions, whichever way it arrived (heart rate
  // counted from Apple Health is usually the wearable's too): an agent token gets the session
  // without it until the owner opts in to sharing it with an AI (step 8).
  if (
    change.table === 'cardio_sessions' &&
    change.op === 'put' &&
    actor.kind === 'token' &&
    change.row.intensitySource !== null
  )
    return {
      ...change,
      row: {
        ...change.row,
        avgHr: null,
        maxHr: null,
        zoneS: null,
        strain: null,
        intensitySource: null,
      },
    }
  if (change.table !== 'settings' || change.op !== 'put') return change
  // Settings fields that belong to a read scope read as their defaults without it.
  const row = { ...change.row }
  if (!can(actor, 'nutrition:read', actor.userId)) row.nutritionTargets = DEFAULT_NUTRITION_TARGETS
  if (!can(actor, 'body:read', actor.userId)) {
    row.goalWeight = null
    row.profile = EMPTY_PROFILE
    row.noLossTargets = false
  }
  return { ...change, row }
}

export function pullChanges(db: DatabaseSync, actor: Actor, cursor: number, limit: number) {
  requireAction(actor, 'training:read')
  if (
    !Number.isSafeInteger(cursor) ||
    cursor < 0 ||
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > maxPage
  )
    throw new HttpError(400, 'invalid_cursor_or_limit')
  return transaction(
    db,
    () => {
      const high = Number(
        db
          .prepare('SELECT coalesce(MAX(seq),0) AS seq FROM changes WHERE user_id=?')
          .get(actor.userId)?.seq,
      )
      if (cursor > high) throw new HttpError(400, 'invalid_cursor')
      const page = db
        .prepare(
          'SELECT seq,table_name,row_id FROM changes WHERE user_id=? AND seq>? ORDER BY seq LIMIT ?',
        )
        .all(actor.userId, cursor, limit)
      const touched = new Map<string, Change>()
      let nextCursor = cursor
      let bytes = 2 // JSON array brackets
      for (const event of page) {
        const table = String(event.table_name) as TrainingTable
        if (!allTables.has(table)) throw new Error('Unknown table in change feed')
        const id = String(event.row_id)
        const key = `${table}:${id}`
        if (!touched.has(key)) {
          const change = visibleChange(actor, currentChange(db, actor.userId, table, id))
          if (change === null) {
            nextCursor = Number(event.seq)
            continue
          }
          const nextBytes =
            bytes + Buffer.byteLength(JSON.stringify(change)) + (touched.size ? 1 : 0)
          // Leave the first unreturned event beyond the cursor. A large first event can stand alone.
          if (touched.size > 0 && nextBytes > maxChangeBytes) break
          touched.set(key, change)
          bytes = nextBytes
        }
        nextCursor = Number(event.seq)
      }
      return { cursor: nextCursor, hasMore: nextCursor < high, changes: [...touched.values()] }
    },
    'read',
  )
}
