// F3, D29: a one-tap "this annoyed me" log, kept on this phone in its own table and never synced.
// Exported as Markdown (newest first) from Diagnostics; clearing needs a confirmation.
import { redactSecrets } from '../export/redact.ts'
import type { SqlDb } from '../storage/sql-db.ts'

export interface SquawkContext {
  workoutId: string | null
  pending: number
  appVersion: string
}

export interface Squawk {
  at: string
  screen: string
  note: string
  context: SquawkContext
}

function ensureTable(db: SqlDb): void {
  db.exec(`CREATE TABLE IF NOT EXISTS local_squawks (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    at TEXT NOT NULL,
    screen TEXT NOT NULL,
    note TEXT NOT NULL,
    context TEXT NOT NULL
  )`)
}

export function recordSquawk(db: SqlDb, s: Squawk): void {
  ensureTable(db)
  db.run(
    'INSERT INTO local_squawks (at, screen, note, context) VALUES (?, ?, ?, ?)',
    s.at,
    s.screen,
    s.note.trim(),
    JSON.stringify(s.context),
  )
}

export function listSquawks(db: SqlDb): Squawk[] {
  ensureTable(db)
  return db
    .all<{ at: string; screen: string; note: string; context: string }>(
      'SELECT at, screen, note, context FROM local_squawks ORDER BY at DESC, seq DESC',
    )
    .map((r) => ({ at: r.at, screen: r.screen, note: r.note, context: JSON.parse(r.context) }))
}

export function exportSquawks(db: SqlDb): string {
  const squawks = listSquawks(db)
  if (squawks.length === 0) return '# Squawks\n\nNo squawks.\n'
  const lines = squawks.map((s) => {
    const where = [
      s.screen,
      s.context.workoutId === null ? null : `workout ${s.context.workoutId}`,
      `${s.context.pending} pending`,
      `app ${s.context.appVersion}`,
    ]
      .filter((part) => part !== null)
      .join(' · ')
    const note = s.note === '' ? '(no note)' : redactSecrets(s.note)
    return `- **${s.at}** ${where}\n  ${note.replaceAll('\n', '\n  ')}`
  })
  return `# Squawks\n\n${lines.join('\n')}\n`
}

export function clearSquawks(
  db: SqlDb,
  opts: { confirmed: boolean },
): 'cleared' | 'needs_confirmation' {
  if (!opts.confirmed) return 'needs_confirmation'
  ensureTable(db)
  db.run('DELETE FROM local_squawks')
  return 'cleared'
}
