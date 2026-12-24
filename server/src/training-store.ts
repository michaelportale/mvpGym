import type { DatabaseSync, StatementSync } from 'node:sqlite'
import { createTrainingTx, type RowBackend, type TrainingRow, type TrainingTx } from '@mvpgym/core'

/** Fields of a singleton row kept in the `users` JSON column rather than its own columns. */
function jsonFields(row: Record<string, unknown>, own: readonly string[]): string {
  return JSON.stringify(
    Object.fromEntries(Object.entries(row).filter(([key]) => !own.includes(key))),
  )
}

/**
 * `keepLists`: read each listed table once and keep it in step with the writes made through this
 * backend. For one push, where up to 100 mutations may each check a whole table; only safe while
 * nothing else writes the account's rows.
 */
export function sqliteBackend(
  db: DatabaseSync,
  userId: string,
  { keepLists = false } = {},
): RowBackend {
  const lists = new Map<string, Map<string, TrainingRow>>()
  const statements = new Map<string, StatementSync>()
  // Kept for this backend: deleting a workout runs the same few statements once for every set.
  function prepared(sql: string): StatementSync {
    const kept = statements.get(sql)
    if (kept) return kept
    const made = db.prepare(sql)
    statements.set(sql, made)
    return made
  }
  const changed = db.prepare('INSERT INTO changes(user_id,table_name,row_id,op) VALUES(?,?,?,?)')
  return {
    get(table, id) {
      const found = prepared(`SELECT body, deleted_at FROM ${table} WHERE owner_id=? AND id=?`).get(
        userId,
        id,
      )
      if (!found) return undefined
      return {
        row: JSON.parse(String(found.body)),
        deletedAt: found.deleted_at === null ? null : String(found.deleted_at),
      }
    },
    list(table) {
      const kept = lists.get(table)
      if (kept) return [...kept.values()]
      const rows: TrainingRow[] = prepared(
        `SELECT body FROM ${table} WHERE owner_id=? AND deleted_at IS NULL`,
      )
        .all(userId)
        .map((found) => JSON.parse(String(found.body)))
      if (keepLists) lists.set(table, new Map(rows.map((row) => [row.id, row])))
      return rows
    },
    exerciseVisible(id) {
      return !!prepared(
        `SELECT 1 FROM exercises WHERE id=? AND (owner_id IS NULL OR owner_id=?) AND deleted_at IS NULL`,
      ).get(id, userId)
    },
    insert(table, row) {
      lists.get(table)?.set(row.id, row)
      prepared(`INSERT INTO ${table}(owner_id,id,body) VALUES(?,?,?)`).run(
        userId,
        row.id,
        JSON.stringify(row),
      )
    },
    write(table, row) {
      lists.get(table)?.set(row.id, row)
      if (table === 'settings') {
        prepared('UPDATE users SET display_name=?, unit=?, preferences=? WHERE id=?').run(
          String(row.displayName),
          String(row.unit),
          jsonFields(row, ['id', 'displayName', 'unit']),
          userId,
        )
      } else if (table === 'plan') {
        prepared('UPDATE users SET plan_body=? WHERE id=?').run(jsonFields(row, ['id']), userId)
      } else {
        prepared(`UPDATE ${table} SET body=? WHERE owner_id=? AND id=?`).run(
          JSON.stringify(row),
          userId,
          row.id,
        )
      }
    },
    softDelete(table, id, deletedAt) {
      lists.get(table)?.delete(id)
      prepared(`UPDATE ${table} SET deleted_at=? WHERE owner_id=? AND id=?`).run(
        deletedAt,
        userId,
        id,
      )
    },
    liveChildIds(table, parentId) {
      const parent = table === 'sets' ? 'workout_id' : 'routine_id'
      return prepared(
        `SELECT id FROM ${table} WHERE owner_id=? AND ${parent}=? AND deleted_at IS NULL ORDER BY position,id`,
      )
        .all(userId, parentId)
        .map((found) => String(found.id))
    },
    recordChange(table, id, op) {
      changed.run(userId, table, id, op)
    },
  }
}

export function trainingStore(db: DatabaseSync, userId: string, now: string): TrainingTx {
  return createTrainingTx(sqliteBackend(db, userId), now)
}
