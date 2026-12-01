import type { DatabaseSync } from 'node:sqlite'
import type { TrainingEntityTable, TrainingRow, TrainingTable, TrainingTx } from '@gym-next/core'
import { HttpError } from './http.ts'

export function trainingStore(db: DatabaseSync, userId: string, now: string): TrainingTx {
  function read(table: TrainingTable, id: string): TrainingRow {
    const row = db
      .prepare(`SELECT body FROM ${table} WHERE owner_id=? AND id=? AND deleted_at IS NULL`)
      .get(userId, id)
    if (!row) throw new HttpError(404, 'row_not_found')
    return JSON.parse(String(row.body))
  }

  function validateLinks(table: TrainingTable, row: TrainingRow, before?: TrainingRow) {
    // Historical rows can retain an archived exercise or routine. New links must be active.
    if (
      table === 'workouts' &&
      typeof row.routineId === 'string' &&
      before?.routineId !== row.routineId
    ) {
      read('routines', row.routineId)
    }
    if (table === 'sets' || table === 'routine_items') {
      if (table === 'sets') read('workouts', String(row.workoutId))
      else read('routines', String(row.routineId))
      if (before?.exerciseId !== row.exerciseId) {
        const visible = db
          .prepare(
            `SELECT 1 FROM exercises WHERE id=? AND (owner_id IS NULL OR owner_id=?) AND deleted_at IS NULL`,
          )
          .get(String(row.exerciseId), userId)
        if (!visible) throw new HttpError(404, 'row_not_found')
      }
    }
  }

  const changed = db.prepare('INSERT INTO changes(user_id,table_name,row_id,op) VALUES(?,?,?,?)')
  function remove(table: TrainingEntityTable, id: string) {
    read(table, id)
    if (table === 'workouts' || table === 'routines') {
      const [child, parent] =
        table === 'workouts'
          ? (['sets', 'workout_id'] as const)
          : (['routine_items', 'routine_id'] as const)
      // Log every tombstone in the same transaction, without materializing a large subtree.
      db.prepare(`INSERT INTO changes(user_id,table_name,row_id,op)
        SELECT owner_id,?,id,'delete' FROM ${child}
        WHERE owner_id=? AND ${parent}=? AND deleted_at IS NULL ORDER BY position,id`).run(
        child,
        userId,
        id,
      )
      db.prepare(
        `UPDATE ${child} SET deleted_at=? WHERE owner_id=? AND ${parent}=? AND deleted_at IS NULL`,
      ).run(now, userId, id)
    }
    db.prepare(`UPDATE ${table} SET deleted_at=? WHERE owner_id=? AND id=?`).run(now, userId, id)
    changed.run(userId, table, id, 'delete')
  }
  return {
    read,
    create(table, row) {
      if (db.prepare(`SELECT 1 FROM ${table} WHERE owner_id=? AND id=?`).get(userId, row.id))
        throw new HttpError(409, 'id_taken')
      validateLinks(table, row)
      db.prepare(`INSERT INTO ${table}(owner_id,id,body) VALUES(?,?,?)`).run(
        userId,
        row.id,
        JSON.stringify(row),
      )
      changed.run(userId, table, row.id, 'put')
    },
    update(table, row) {
      const before = read(table, row.id)
      if (table === 'settings') {
        db.prepare('UPDATE users SET display_name=?, unit=? WHERE id=?').run(
          String(row.displayName),
          String(row.unit),
          userId,
        )
      } else {
        validateLinks(table, row, before)
        db.prepare(`UPDATE ${table} SET body=? WHERE owner_id=? AND id=?`).run(
          JSON.stringify(row),
          userId,
          row.id,
        )
      }
      changed.run(userId, table, row.id, 'put')
    },
    remove,
  }
}
