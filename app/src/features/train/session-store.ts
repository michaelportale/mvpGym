// S1/S2/S4 device-local session state in the app's SQLite file: drafts (typed values not logged),
// per-session UI state (last seen, open editor, Resume), the rest timer and once-per-session
// flags. Never synced, so no contract change.
import type { Load, Rest, Unit } from '@mvpgym/core'
import type { SqlDb } from '../../storage/sql-db.ts'

export interface Draft {
  setId: string
  workoutId: string
  load: Load | null
  reps: number | null
  /** A picked RIR chip (S9); null when none was picked. */
  rir: number | null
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

/** S19: the session screen's layout. */
export type SessionLayout = 'list' | 'focus'

/** Training settings for this phone only (S16 steppers, S19 default layout). */
export interface TrainPrefs {
  showSteppers: boolean
  sessionView: SessionLayout
  /** Step 9: the microphone in the set editor. Off until the owner turns the field test on. */
  voice: boolean
}

const DEFAULT_PREFS: TrainPrefs = { showSteppers: true, sessionView: 'list', voice: false }

/** How one spoken set ended (core `VoiceOutcome`). Only these counts are kept, never the words. */
export type VoiceCounts = Record<'exact' | 'one-fix' | 'many-fixes' | 'rejected', number>
const VOICE_OUTCOMES = ['exact', 'one-fix', 'many-fixes', 'rejected'] as const

/** Why a planned set's load is what it is, kept from when the session was planned. */
export interface LoadNote {
  setId: string
  exerciseId: string
  load: Load | null
  text: string
}

export interface SessionStore {
  saveDraft(draft: Draft): void
  draft(setId: string): Draft | null
  draftsFor(workoutId: string): Draft[]
  clearDraft(setId: string): void
  ui(workoutId: string): SessionUi
  setUi(ui: SessionUi): void
  /** S4: the session's one rest, running or paused; null when none. */
  rest(workoutId: string): Rest | null
  saveRest(rest: Rest): void
  clearRest(workoutId: string): void
  /** A once-per-session flag, such as "the alerts-off notice was shown". */
  flag(workoutId: string, name: SessionFlag): boolean
  setFlag(workoutId: string, name: SessionFlag): void
  /** S19: the layout chosen for this session only, or null when it follows the default. */
  layout(workoutId: string): SessionLayout | null
  setLayout(workoutId: string, layout: SessionLayout): void
  /** Device-local training settings. */
  prefs(): TrainPrefs
  setPrefs(patch: Partial<TrainPrefs>): void
  /** Step 9c: the voice field test's counts, for the kill criterion. */
  voiceCounts(): VoiceCounts
  countVoice(outcome: keyof VoiceCounts): void
  resetVoiceCounts(): void
  /**
   * C2, S20: the exercise a this-workout swap replaced on this set (the first swap's, if swapped
   * again); null when the set was never swapped.
   */
  swappedFrom(setId: string): string | null
  /** Records `fromExerciseId` on sets with no record yet; returns the set ids it recorded. */
  recordSwap(workoutId: string, setIds: readonly string[], fromExerciseId: string): string[]
  /** Forgets the swap record of these sets (an undone swap). */
  clearSwaps(setIds: readonly string[]): void
  /** This session's swap records as [setId, fromExerciseId] (kept on a finish's Undo). */
  swapsFor(workoutId: string): [string, string][]
  /**
   * The exercise block (routine item or added exercise) each set of this session was made for,
   * by set id, so two adjacent blocks of the same exercise stay apart. Sets added to a block
   * later have none and join their neighbour. Never synced: on another device such blocks read
   * as one.
   */
  setBlocks(workoutId: string): Map<string, string>
  /** Records the block of each set; a set already recorded is overwritten. */
  assignBlocks(workoutId: string, entries: readonly (readonly [string, string])[]): void
  /** The notes of this session's planned loads. */
  loadNotes(workoutId: string): LoadNote[]
  saveLoadNotes(workoutId: string, notes: readonly LoadNote[]): void
  /** Today: the newest agent change (applied seq) the owner has seen; 0 when none. */
  agentSeenSeq(): number
  setAgentSeenSeq(seq: number): void
  /**
   * Finish or discard: forget the session's drafts, UI state, rest, flags, layout, swaps and
   * blocks. A finish keeps the blocks and load notes (`keepBlocks`), so the finished workout still reads as the
   * same blocks when it is corrected later.
   */
  dropSession(workoutId: string, opts?: { keepBlocks?: boolean }): void
  /** Every workout this store holds anything for (to forget the ones that are gone). */
  workoutIds(): string[]
  /** One write for several changes (backgrounding writes the draft and the UI state together). */
  transaction<T>(fn: () => T): T
}

export type SessionFlag = 'alerts-off-shown'

type RestRecord = {
  workout_id: string
  set_id: string
  deadline_ms: number | null
  paused_remaining_ms: number | null
}

type DraftRecord = {
  set_id: string
  workout_id: string
  load_value: number | null
  load_unit: string | null
  reps: number | null
  rir: number | null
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
  rir: r.rir ?? null,
  notSaved: r.not_saved === 1,
  updatedAtMs: r.updated_at,
})

/**
 * The store's own schema version, kept in its own table (the replica owns PRAGMA user_version).
 * 1: drafts, UI state, rest, flags. 2: drafts gain `rir`. 3: swap records per set
 * (`local_set_swaps`) replace the per-exercise `local_session_swaps`. Additive tables created
 * with IF NOT EXISTS need no bump: `local_set_blocks` (the block each set was made for, kept after
 * a finish until the workout is gone) was added that way.
 */
const STORE_VERSION = 3

function migrate(db: SqlDb): void {
  db.exec('CREATE TABLE IF NOT EXISTS local_store_version (version INTEGER NOT NULL)')
  const version = db.get<{ version: number }>('SELECT version FROM local_store_version')?.version
  db.exec(`CREATE TABLE IF NOT EXISTS local_drafts (
    set_id TEXT PRIMARY KEY,
    workout_id TEXT NOT NULL,
    load_value REAL,
    load_unit TEXT,
    reps INTEGER,
    not_saved INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`)
  if (version === STORE_VERSION) return
  db.transaction(() => {
    // A store from before versioning (or v1) lacks the rir column; a fresh table too.
    const columns = db.all<{ name: string }>('PRAGMA table_info(local_drafts)')
    if (!columns.some((c) => c.name === 'rir'))
      db.exec('ALTER TABLE local_drafts ADD COLUMN rir INTEGER')
    // Per-exercise records cannot tell which rows were swapped; an open session loses its hint.
    db.exec('DROP TABLE IF EXISTS local_session_swaps')
    db.exec('DELETE FROM local_store_version')
    db.run('INSERT INTO local_store_version (version) VALUES (?)', STORE_VERSION)
  })
}

export function createSessionStore(db: SqlDb): SessionStore {
  migrate(db)
  db.exec(`CREATE TABLE IF NOT EXISTS local_session_ui (
    workout_id TEXT PRIMARY KEY,
    last_seen INTEGER,
    keypad_set_id TEXT,
    resumed_at INTEGER
  )`)
  db.exec(`CREATE TABLE IF NOT EXISTS local_rest (
    workout_id TEXT PRIMARY KEY,
    set_id TEXT NOT NULL,
    deadline_ms INTEGER,
    paused_remaining_ms INTEGER
  )`)
  db.exec(`CREATE TABLE IF NOT EXISTS local_session_flags (
    workout_id TEXT NOT NULL,
    name TEXT NOT NULL,
    PRIMARY KEY (workout_id, name)
  )`)
  db.exec(`CREATE TABLE IF NOT EXISTS local_session_layout (
    workout_id TEXT PRIMARY KEY,
    layout TEXT NOT NULL
  )`)
  db.exec('CREATE TABLE IF NOT EXISTS local_prefs (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
  db.exec(`CREATE TABLE IF NOT EXISTS local_set_swaps (
    set_id TEXT PRIMARY KEY,
    workout_id TEXT NOT NULL,
    from_exercise_id TEXT NOT NULL
  )`)
  db.exec(`CREATE TABLE IF NOT EXISTS local_set_blocks (
    set_id TEXT PRIMARY KEY,
    workout_id TEXT NOT NULL,
    block_id TEXT NOT NULL
  )`)
  db.exec(`CREATE TABLE IF NOT EXISTS local_load_notes (
    set_id TEXT PRIMARY KEY,
    workout_id TEXT NOT NULL,
    body TEXT NOT NULL
  )`)
  const pref = (key: string) =>
    db.get<{ value: string }>('SELECT value FROM local_prefs WHERE key = ?', key)?.value
  return {
    saveDraft(d) {
      db.run(
        `INSERT INTO local_drafts (set_id, workout_id, load_value, load_unit, reps, rir, not_saved, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(set_id) DO UPDATE SET workout_id = excluded.workout_id,
           load_value = excluded.load_value, load_unit = excluded.load_unit, reps = excluded.reps,
           rir = excluded.rir, not_saved = excluded.not_saved, updated_at = excluded.updated_at`,
        d.setId,
        d.workoutId,
        d.load?.value ?? null,
        d.load?.unit ?? null,
        d.reps,
        d.rir,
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
    rest(workoutId) {
      const r = db.get<RestRecord>('SELECT * FROM local_rest WHERE workout_id = ?', workoutId)
      return r === undefined
        ? null
        : {
            workoutId: r.workout_id,
            setId: r.set_id,
            deadlineMs: r.deadline_ms,
            pausedRemainingMs: r.paused_remaining_ms,
          }
    },
    saveRest(rest) {
      db.run(
        `INSERT INTO local_rest (workout_id, set_id, deadline_ms, paused_remaining_ms)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(workout_id) DO UPDATE SET set_id = excluded.set_id,
           deadline_ms = excluded.deadline_ms, paused_remaining_ms = excluded.paused_remaining_ms`,
        rest.workoutId,
        rest.setId,
        rest.deadlineMs,
        rest.pausedRemainingMs,
      )
    },
    clearRest(workoutId) {
      db.run('DELETE FROM local_rest WHERE workout_id = ?', workoutId)
    },
    flag(workoutId, name) {
      return (
        db.get<{ name: string }>(
          'SELECT name FROM local_session_flags WHERE workout_id = ? AND name = ?',
          workoutId,
          name,
        ) !== undefined
      )
    },
    setFlag(workoutId, name) {
      db.run(
        'INSERT OR IGNORE INTO local_session_flags (workout_id, name) VALUES (?, ?)',
        workoutId,
        name,
      )
    },
    layout(workoutId) {
      const layout = db.get<{ layout: string }>(
        'SELECT layout FROM local_session_layout WHERE workout_id = ?',
        workoutId,
      )?.layout
      return layout === 'list' || layout === 'focus' ? layout : null
    },
    setLayout(workoutId, layout) {
      db.run(
        `INSERT INTO local_session_layout (workout_id, layout) VALUES (?, ?)
         ON CONFLICT(workout_id) DO UPDATE SET layout = excluded.layout`,
        workoutId,
        layout,
      )
    },
    prefs() {
      const steppers = pref('showSteppers')
      const view = pref('sessionView')
      return {
        showSteppers: steppers === undefined ? DEFAULT_PREFS.showSteppers : steppers === 'true',
        sessionView: view === 'list' || view === 'focus' ? view : DEFAULT_PREFS.sessionView,
        voice: pref('voice') === 'true',
      }
    },
    voiceCounts() {
      const count = (outcome: string) => {
        const n = Number(pref(`voice.${outcome}`) ?? 0)
        return Number.isInteger(n) && n > 0 ? n : 0
      }
      return {
        exact: count('exact'),
        'one-fix': count('one-fix'),
        'many-fixes': count('many-fixes'),
        rejected: count('rejected'),
      }
    },
    countVoice(outcome) {
      db.run(
        `INSERT INTO local_prefs (key, value) VALUES (?, '1')
         ON CONFLICT(key) DO UPDATE SET value = CAST(CAST(value AS INTEGER) + 1 AS TEXT)`,
        `voice.${outcome}`,
      )
    },
    resetVoiceCounts() {
      db.transaction(() => {
        for (const outcome of VOICE_OUTCOMES)
          db.run('DELETE FROM local_prefs WHERE key = ?', `voice.${outcome}`)
      })
    },
    setPrefs(patch) {
      db.transaction(() => {
        for (const [key, value] of Object.entries(patch))
          db.run(
            `INSERT INTO local_prefs (key, value) VALUES (?, ?)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
            key,
            String(value),
          )
      })
    },
    swappedFrom(setId) {
      return (
        db.get<{ from_exercise_id: string }>(
          'SELECT from_exercise_id FROM local_set_swaps WHERE set_id = ?',
          setId,
        )?.from_exercise_id ?? null
      )
    },
    recordSwap(workoutId, setIds, fromExerciseId) {
      return db.transaction(() =>
        setIds.filter((setId) => {
          const known = db.get('SELECT 1 AS x FROM local_set_swaps WHERE set_id = ?', setId)
          if (known !== undefined) return false
          db.run(
            'INSERT INTO local_set_swaps (set_id, workout_id, from_exercise_id) VALUES (?, ?, ?)',
            setId,
            workoutId,
            fromExerciseId,
          )
          return true
        }),
      )
    },
    clearSwaps(setIds) {
      db.transaction(() => {
        for (const setId of setIds) db.run('DELETE FROM local_set_swaps WHERE set_id = ?', setId)
      })
    },
    setBlocks(workoutId) {
      const rows = db.all<{ set_id: string; block_id: string }>(
        'SELECT set_id, block_id FROM local_set_blocks WHERE workout_id = ?',
        workoutId,
      )
      return new Map(rows.map((r) => [r.set_id, r.block_id]))
    },
    assignBlocks(workoutId, entries) {
      db.transaction(() => {
        for (const [setId, blockId] of entries)
          db.run(
            `INSERT INTO local_set_blocks (set_id, workout_id, block_id) VALUES (?, ?, ?)
             ON CONFLICT(set_id) DO UPDATE SET block_id = excluded.block_id`,
            setId,
            workoutId,
            blockId,
          )
      })
    },
    agentSeenSeq() {
      const seq = Number(pref('agentSeenSeq') ?? 0)
      return Number.isFinite(seq) ? seq : 0
    },
    setAgentSeenSeq(seq) {
      db.run(
        `INSERT INTO local_prefs (key, value) VALUES ('agentSeenSeq', ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
        String(seq),
      )
    },
    swapsFor(workoutId) {
      return db
        .all<{ set_id: string; from_exercise_id: string }>(
          'SELECT set_id, from_exercise_id FROM local_set_swaps WHERE workout_id = ? ORDER BY rowid',
          workoutId,
        )
        .map((r) => [r.set_id, r.from_exercise_id])
    },
    loadNotes(workoutId) {
      return db
        .all<{ body: string }>('SELECT body FROM local_load_notes WHERE workout_id = ?', workoutId)
        .map(({ body }) => JSON.parse(body) as LoadNote)
    },
    saveLoadNotes(workoutId, notes) {
      db.transaction(() => {
        for (const note of notes)
          db.run(
            'INSERT OR REPLACE INTO local_load_notes (set_id, workout_id, body) VALUES (?, ?, ?)',
            note.setId,
            workoutId,
            JSON.stringify(note),
          )
      })
    },
    workoutIds() {
      return db
        .all<{ workout_id: string }>(
          `SELECT workout_id FROM local_drafts UNION SELECT workout_id FROM local_session_ui
           UNION SELECT workout_id FROM local_rest UNION SELECT workout_id FROM local_session_flags
           UNION SELECT workout_id FROM local_session_layout
           UNION SELECT workout_id FROM local_set_swaps UNION SELECT workout_id FROM local_set_blocks
           UNION SELECT workout_id FROM local_load_notes`,
        )
        .map((r) => r.workout_id)
    },
    dropSession(workoutId, opts) {
      db.transaction(() => {
        if (opts?.keepBlocks !== true) {
          db.run('DELETE FROM local_set_blocks WHERE workout_id = ?', workoutId)
          db.run('DELETE FROM local_load_notes WHERE workout_id = ?', workoutId)
        }
        db.run('DELETE FROM local_set_swaps WHERE workout_id = ?', workoutId)
        db.run('DELETE FROM local_session_layout WHERE workout_id = ?', workoutId)
        db.run('DELETE FROM local_drafts WHERE workout_id = ?', workoutId)
        db.run('DELETE FROM local_session_ui WHERE workout_id = ?', workoutId)
        db.run('DELETE FROM local_rest WHERE workout_id = ?', workoutId)
        db.run('DELETE FROM local_session_flags WHERE workout_id = ?', workoutId)
      })
    },
    transaction: (fn) => db.transaction(fn),
  }
}
