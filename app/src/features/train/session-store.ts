// S1/S2 device-local session state in the app's SQLite file: drafts (typed values not logged) and
// per-session UI state (last seen, open editor, Resume). Never synced, so no contract change.
import type { Load, Unit } from '@gym-next/core'
import type { SqlDb } from '../../storage/sql-db.ts'

export interface Draft {
  setId: string
  workoutId: string
  load: Load | null
  reps: number | null
  /** A log of these values failed: the row shows "Not saved" with Retry. */
  notSaved: boolean
  updatedAtMs: number
}

export interface SessionUi {
  workoutId: string
  /** When the app last left the session (backgrounded). */
  lastSeenMs: number | null
  /** The set whose editor was open when the app left. */
  keypadSetId: string | null
  /** D2: when the user chose Resume on the overnight prompt. */
  resumedAtMs: number | null
}

export interface SessionStore {
  saveDraft(draft: Draft): void
  draft(setId: string): Draft | null
  draftsFor(workoutId: string): Draft[]
  clearDraft(setId: string): void
  ui(workoutId: string): SessionUi
  setUi(ui: SessionUi): void
  /** Finish or discard: forget the session's drafts and UI state. */
  dropSession(workoutId: string): void
  /** One write for several changes (backgrounding writes the draft and the UI state together). */
  transaction<T>(fn: () => T): T
}

type DraftRecord = {
  set_id: string
  workout_id: string
  load_value: number | null
  load_unit: string | null
  reps: number | null
  not_saved: number
  updated_at: number
}

type UiRecord = {
  last_seen: number | null
  keypad_set_id: string | null
  resumed_at: number | null
}

const fromRecord = (r: DraftRecord): Draft => ({
  setId: r.set_id,
  workoutId: r.workout_id,
  load:
    r.load_value === null || r.load_unit === null
      ? null
      : { value: r.load_value, unit: r.load_unit as Unit },
  reps: r.reps,
  notSaved: r.not_saved === 1,
  updatedAtMs: r.updated_at,
})

export function createSessionStore(db: SqlDb): SessionStore {
  db.exec(`CREATE TABLE IF NOT EXISTS local_drafts (
    set_id TEXT PRIMARY KEY,
    workout_id TEXT NOT NULL,
    load_value REAL,
    load_unit TEXT,
    reps INTEGER,
    not_saved INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`)
  db.exec(`CREATE TABLE IF NOT EXISTS local_session_ui (
    workout_id TEXT PRIMARY KEY,
    last_seen INTEGER,
    keypad_set_id TEXT,
    resumed_at INTEGER
  )`)
  return {
    saveDraft(d) {
      db.run(
        `INSERT INTO local_drafts (set_id, workout_id, load_value, load_unit, reps, not_saved, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(set_id) DO UPDATE SET workout_id = excluded.workout_id,
           load_value = excluded.load_value, load_unit = excluded.load_unit, reps = excluded.reps,
           not_saved = excluded.not_saved, updated_at = excluded.updated_at`,
        d.setId,
        d.workoutId,
        d.load?.value ?? null,
        d.load?.unit ?? null,
        d.reps,
        d.notSaved ? 1 : 0,
        d.updatedAtMs,
      )
    },
    draft(setId) {
      const r = db.get<DraftRecord>('SELECT * FROM local_drafts WHERE set_id = ?', setId)
      return r === undefined ? null : fromRecord(r)
    },
    draftsFor(workoutId) {
      return db
        .all<DraftRecord>(
          'SELECT * FROM local_drafts WHERE workout_id = ? ORDER BY rowid',
          workoutId,
        )
        .map(fromRecord)
    },
    clearDraft(setId) {
      db.run('DELETE FROM local_drafts WHERE set_id = ?', setId)
    },
    ui(workoutId) {
      const r = db.get<UiRecord>(
        'SELECT last_seen, keypad_set_id, resumed_at FROM local_session_ui WHERE workout_id = ?',
        workoutId,
      )
      return {
        workoutId,
        lastSeenMs: r?.last_seen ?? null,
        keypadSetId: r?.keypad_set_id ?? null,
        resumedAtMs: r?.resumed_at ?? null,
      }
    },
    setUi(ui) {
      db.run(
        `INSERT INTO local_session_ui (workout_id, last_seen, keypad_set_id, resumed_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(workout_id) DO UPDATE SET last_seen = excluded.last_seen,
           keypad_set_id = excluded.keypad_set_id, resumed_at = excluded.resumed_at`,
        ui.workoutId,
        ui.lastSeenMs,
        ui.keypadSetId,
        ui.resumedAtMs,
      )
    },
    dropSession(workoutId) {
      db.transaction(() => {
        db.run('DELETE FROM local_drafts WHERE workout_id = ?', workoutId)
        db.run('DELETE FROM local_session_ui WHERE workout_id = ?', workoutId)
      })
    },
    transaction: (fn) => db.transaction(fn),
  }
}
