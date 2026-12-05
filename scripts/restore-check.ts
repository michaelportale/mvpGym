import { DatabaseSync } from 'node:sqlite'
import { SYNCED_TABLES } from '@gym-next/core'
import { schemaVersion } from '../server/src/db.ts'

// Every table the sync contract carries, so a table added there is counted here automatically.
// `settings` and `plan` are views over `users`, so the base table is counted instead.
export const SNAPSHOT_TABLES: readonly string[] = [
  ...new Set(
    SYNCED_TABLES.map((table) => (table === 'settings' || table === 'plan' ? 'users' : table)),
  ),
]

export interface SnapshotReport {
  integrity: 'ok'
  schemaVersion: number
  counts: Record<string, number>
}

/** Opens `file` read-only and throws unless SQLite's integrity check passes. */
export function verifySnapshot(file: string): SnapshotReport {
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    const rows = db.prepare('PRAGMA integrity_check').all()
    const messages = rows.map((row) => String(row.integrity_check))
    if (messages.length !== 1 || messages[0] !== 'ok') {
      throw new Error(`integrity_check failed: ${messages.slice(0, 5).join('; ')}`)
    }
    const counts: Record<string, number> = {}
    for (const table of SNAPSHOT_TABLES) {
      const columns = db.prepare(`PRAGMA table_info("${table}")`).all()
      if (columns.length === 0) throw new Error(`missing table ${table}`)
      const live = columns.some((c) => c.name === 'deleted_at') ? ' WHERE deleted_at IS NULL' : ''
      counts[table] = Number(db.prepare(`SELECT count(*) AS n FROM "${table}"${live}`).get()?.n)
    }
    return { integrity: 'ok', schemaVersion: schemaVersion(db), counts }
  } finally {
    db.close()
  }
}

function differences(a: SnapshotReport, b: SnapshotReport): string[] {
  const out: string[] = []
  if (a.schemaVersion !== b.schemaVersion) {
    out.push(`schemaVersion ${a.schemaVersion} != ${b.schemaVersion}`)
  }
  for (const table of SNAPSHOT_TABLES) {
    if (a.counts[table] !== b.counts[table]) {
      out.push(`${table} ${a.counts[table]} != ${b.counts[table]}`)
    }
  }
  return out
}

if (import.meta.main) {
  const [snapshot, flag, live, ...extra] = process.argv.slice(2)
  const compare = flag === '--compare' && live !== undefined
  if (!snapshot || (flag !== undefined && !compare) || extra.length > 0) {
    console.error('Usage: node scripts/restore-check.ts <snapshot> [--compare <live-db>]')
    process.exitCode = 1
  } else {
    try {
      const report = verifySnapshot(snapshot)
      console.log(JSON.stringify(report, null, 2))
      if (compare) {
        const diff = differences(report, verifySnapshot(live))
        if (diff.length > 0) {
          console.error(`restore check: counts differ from live: ${diff.join(', ')}`)
          process.exitCode = 1
        }
      }
    } catch (error) {
      console.error(`restore check failed: ${error instanceof Error ? error.message : error}`)
      process.exitCode = 1
    }
  }
}
