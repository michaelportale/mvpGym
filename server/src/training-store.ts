import type { DatabaseSync } from 'node:sqlite'
import {
  createTrainingTx,
  type RowBackend,
  TrainingStoreError,
  type TrainingTx,
} from '@gym-next/core'
import { HttpError } from './http.ts'

function sqliteBackend(db: DatabaseSync, userId: string): RowBackend {
  const changed = db.prepare('INSERT INTO changes(user_id,table_name,row_id,op) VALUES(?,?,?,?)')
  return {
    get(table, id) {
      const found = db
        .prepare(`SELECT body, deleted_at FROM ${table} WHERE owner_id=? AND id=?`)
        .get(userId, id)
      if (!found) return undefined
      return {
        row: JSON.parse(String(found.body)),
        deletedAt: found.deleted_at === null ? null : String(found.deleted_at),
      }
    },
    list(table) {
      return db
        .prepare(`SELECT body FROM ${table} WHERE owner_id=? AND deleted_at IS NULL`)
        .all(userId)
        .map((found) => JSON.parse(String(found.body)))
    },
    exerciseVisible(id) {
      return !!db
        .prepare(
          `SELECT 1 FROM exercises WHERE id=? AND (owner_id IS NULL OR owner_id=?) AND deleted_at IS NULL`,
        )
        .get(id, userId)
    },
    insert(table, row) {
      db.prepare(`INSERT INTO ${table}(owner_id,id,body) VALUES(?,?,?)`).run(
        userId,
        row.id,
        JSON.stringify(row),
      )
    },
    write(table, row) {
      if (table === 'settings') {
        db.prepare('UPDATE users SET display_name=?, unit=? WHERE id=?').run(
          String(row.displayName),
          String(row.unit),
          userId,
        )
      } else {
        db.prepare(`UPDATE ${table} SET body=? WHERE owner_id=? AND id=?`).run(
          JSON.stringify(row),
          userId,
          row.id,
        )
      }
    },
    softDelete(table, id, deletedAt) {
      db.prepare(`UPDATE ${table} SET deleted_at=? WHERE owner_id=? AND id=?`).run(
        deletedAt,
        userId,
        id,
      )
    },
    liveChildIds(table, parentId) {
      const parent = table === 'sets' ? 'workout_id' : 'routine_id'
      return db
        .prepare(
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

function mapped<Args extends unknown[], Result>(fn: (...args: Args) => Result) {
  return (...args: Args): Result => {
    try {
      return fn(...args)
    } catch (error) {
      if (error instanceof TrainingStoreError)
        throw error.code === 'id_taken'
          ? new HttpError(409, 'id_taken')
          : new HttpError(404, 'row_not_found')
      throw error
    }
  }
}

export function trainingStore(db: DatabaseSync, userId: string, now: string): TrainingTx {
  const tx = createTrainingTx(sqliteBackend(db, userId), now)
  return {
    read: mapped(tx.read),
    create: mapped(tx.create),
    update: mapped(tx.update),
    remove: mapped(tx.remove),
  }
}
