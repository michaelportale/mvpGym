// F2 storage check: write, read and delete a probe row in the phone's SQLite file. A stale probe
// (left by a crash mid-check) is removed first. Never reports a failed write as passed.
import type { SqlDb } from '../../storage/sql-db.ts'

export const PROBE_TABLE = 'local_storage_probe'

export type StorageCheck = { ok: true } | { ok: false; message: string }

export function storageCheck(db: SqlDb, nowMs: number): StorageCheck {
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS ${PROBE_TABLE} (id TEXT PRIMARY KEY, at INTEGER NOT NULL)`)
    db.run(`DELETE FROM ${PROBE_TABLE}`)
    db.run(`INSERT INTO ${PROBE_TABLE} (id, at) VALUES ('probe', ?)`, nowMs)
    const read = db.get<{ at: number }>(`SELECT at FROM ${PROBE_TABLE} WHERE id = 'probe'`)
    if (read?.at !== nowMs)
      return { ok: false, message: 'This phone saved a row but read back something else.' }
    db.run(`DELETE FROM ${PROBE_TABLE}`)
    if (db.get(`SELECT 1 AS one FROM ${PROBE_TABLE}`) !== undefined)
      return { ok: false, message: 'This phone could not delete from its local storage.' }
    return { ok: true }
  } catch {
    return { ok: false, message: 'This phone could not save to its local storage.' }
  }
}
