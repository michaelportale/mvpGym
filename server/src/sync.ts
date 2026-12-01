import type { DatabaseSync } from 'node:sqlite'
import { isDeepStrictEqual } from 'node:util'
import { type TrainingTable, trainingMutations } from '@gym-next/core'
import { type Actor, can } from './auth.ts'
import { transaction } from './db.ts'
import { HttpError } from './http.ts'
import { trainingStore } from './training-store.ts'
import { maxPage, pushBody } from './wire.ts'

interface Receipt {
  id: string
  appliedSeq: number
  result: { id: string }
}
export function pushMutations(db: DatabaseSync, actor: Actor, incoming: unknown): Receipt[] {
  const { mutations } = pushBody.parse({ mutations: incoming })
  return transaction(db, () => {
    const store = trainingStore(db, actor.userId, new Date().toISOString())
    const lookup = db.prepare(
      'SELECT name,args,result,applied_seq FROM mutations WHERE user_id=? AND id=?',
    )
    const save = db.prepare(
      'INSERT INTO mutations(user_id,id,name,args,result,applied_seq) VALUES(?,?,?,?,?,?)',
    )
    return mutations.map(({ id, name, args }) => {
      const definition = trainingMutations.find((m) => m.name === name)
      if (!definition) throw new HttpError(400, 'unknown_mutation')
      if (!can(actor, definition.scope, actor.userId)) throw new HttpError(403, 'forbidden')
      const previous = lookup.get(actor.userId, id)
      if (previous) {
        if (previous.name !== name || !isDeepStrictEqual(JSON.parse(String(previous.args)), args))
          throw new HttpError(409, 'mutation_conflict')
        return {
          id,
          appliedSeq: Number(previous.applied_seq),
          result: JSON.parse(String(previous.result)),
        }
      }
      const result = definition.run(store, args, undefined)
      const appliedSeq = Number(
        db.prepare('SELECT MAX(seq) AS seq FROM changes WHERE user_id=?').get(actor.userId)?.seq,
      )
      save.run(actor.userId, id, name, JSON.stringify(args), JSON.stringify(result), appliedSeq)
      return { id, appliedSeq, result }
    })
  })
}

type Change = { table: TrainingTable; id: string } & (
  | { op: 'put'; row: Record<string, unknown> }
  | { op: 'delete'; deletedAt: string }
)
const allTables = new Set<TrainingTable>([
  'exercises',
  'routines',
  'routine_items',
  'workouts',
  'sets',
  'settings',
])
export function pullChanges(db: DatabaseSync, actor: Actor, cursor: number, limit: number) {
  if (!can(actor, 'training:read', actor.userId)) throw new HttpError(403, 'forbidden')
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
        .all(actor.userId, cursor, limit + 1)
      const hasMore = page.length > limit
      if (hasMore) page.pop()
      const touched = new Map<string, Change>()
      for (const event of page) {
        const table = String(event.table_name) as TrainingTable
        if (!allTables.has(table)) throw new Error('Unknown table in change feed')
        const id = String(event.row_id)
        const key = `${table}:${id}`
        if (touched.has(key)) continue
        const current = db
          .prepare(`SELECT body,deleted_at FROM ${table} WHERE owner_id=? AND id=?`)
          .get(actor.userId, id)
        if (!current) throw new Error('Change refers to a missing row')
        const change: Change =
          current.deleted_at === null
            ? { table, id, op: 'put', row: JSON.parse(String(current.body)) }
            : { table, id, op: 'delete', deletedAt: String(current.deleted_at) }
        touched.set(key, change)
      }
      return { cursor: Number(page.at(-1)?.seq ?? cursor), hasMore, changes: [...touched.values()] }
    },
    'read',
  )
}
