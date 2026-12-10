// Apple Health's phone-local state (B2): what was written (links), on/off and the import anchor,
// and the cache of body-mass readings. Lives in the app's SQLite file, never synced, kept across
// sign-out; a reinstall loses it (Health is then off until turned on again).
import type { SqlDb } from '../../storage/sql-db.ts'

export type LinkKind = 'w' | 'bw'
export type LinkState = 'pending' | 'exported' | 'skipped'

export interface HealthLink {
  kind: LinkKind
  /** A workout id ('w') or a day ('bw'). */
  key: string
  syncId: string
  /** The version planned for this content; every retry of the plan reuses it. */
  version: number
  /** What Health receives, so an unchanged item writes nothing. */
  hash: string
  state: LinkState
  /** The last failure, in plain words; null when none. */
  error: string | null
  updatedAtMs: number
}

export interface HealthState {
  enabled: boolean
  /** The local day Health was first turned on on this phone: nothing older is exported or read. */
  sinceDay: string | null
  anchor: string | null
  /** Turning on failed (for example access could not be requested). */
  lastError: string | null
  /** "Also remove everything" failed; shown while off, cleared by turning on again. */
  removeError: string | null
  /**
   * Runs, rides and swims are read from Health. False on a phone that turned Health on before
   * this existed: the reads were never asked for there, so turning on again asks.
   */
  cardio: boolean
}

export interface HealthReading {
  sampleId: string
  /** The local day of the sample's start, fixed when it was first read. */
  day: string
  kg: number
  startedAt: string
  /** It became the day's entry once; if that entry is removed elsewhere it is not re-imported. */
  imported: boolean
}

export interface HealthStore {
  state(): HealthState
  setState(patch: Partial<HealthState>): void
  links(kind?: LinkKind): HealthLink[]
  putLink(link: HealthLink): void
  dropLink(kind: LinkKind, key: string): void
  clearLinks(): void
  readings(): HealthReading[]
  putReading(reading: HealthReading): void
  dropReading(sampleId: string): void
  transaction<T>(fn: () => T): T
}

const OFF: HealthState = {
  enabled: false,
  sinceDay: null,
  anchor: null,
  lastError: null,
  removeError: null,
  cardio: false,
}

type StateRecord = { body: string }
type LinkRecord = {
  kind: string
  key: string
  sync_id: string
  version: number
  hash: string
  state: string
  error: string | null
  updated_at: number
}
type ReadingRecord = {
  sample_id: string
  day: string
  kg: number
  started_at: string
  imported: number
}

export function createHealthStore(db: SqlDb): HealthStore {
  db.exec(
    `CREATE TABLE IF NOT EXISTS health_state (id INTEGER PRIMARY KEY CHECK (id = 1), body TEXT NOT NULL)`,
  )
  db.exec(`CREATE TABLE IF NOT EXISTS health_links (
    kind TEXT NOT NULL,
    key TEXT NOT NULL,
    sync_id TEXT NOT NULL,
    version INTEGER NOT NULL,
    hash TEXT NOT NULL,
    state TEXT NOT NULL,
    error TEXT,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (kind, key)
  )`)
  db.exec(`CREATE TABLE IF NOT EXISTS health_readings (
    sample_id TEXT PRIMARY KEY,
    day TEXT NOT NULL,
    kg REAL NOT NULL,
    started_at TEXT NOT NULL,
    imported INTEGER NOT NULL
  )`)

  const state = (): HealthState => {
    const row = db.get<StateRecord>('SELECT body FROM health_state WHERE id = 1')
    return row === undefined ? { ...OFF } : { ...OFF, ...(JSON.parse(row.body) as HealthState) }
  }

  return {
    state,
    setState(patch) {
      db.run(
        'INSERT INTO health_state (id, body) VALUES (1, ?) ON CONFLICT (id) DO UPDATE SET body = excluded.body',
        JSON.stringify({ ...state(), ...patch }),
      )
    },
    links(kind) {
      const rows =
        kind === undefined
          ? db.all<LinkRecord>('SELECT * FROM health_links ORDER BY kind, key')
          : db.all<LinkRecord>('SELECT * FROM health_links WHERE kind = ? ORDER BY key', kind)
      return rows.map((r) => ({
        kind: r.kind as LinkKind,
        key: r.key,
        syncId: r.sync_id,
        version: r.version,
        hash: r.hash,
        state: r.state as LinkState,
        error: r.error,
        updatedAtMs: r.updated_at,
      }))
    },
    putLink(l) {
      db.run(
        `INSERT INTO health_links (kind, key, sync_id, version, hash, state, error, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (kind, key) DO UPDATE SET sync_id = excluded.sync_id, version = excluded.version,
           hash = excluded.hash, state = excluded.state, error = excluded.error,
           updated_at = excluded.updated_at`,
        l.kind,
        l.key,
        l.syncId,
        l.version,
        l.hash,
        l.state,
        l.error,
        l.updatedAtMs,
      )
    },
    dropLink(kind, key) {
      db.run('DELETE FROM health_links WHERE kind = ? AND key = ?', kind, key)
    },
    clearLinks() {
      db.run('DELETE FROM health_links')
    },
    readings() {
      return db.all<ReadingRecord>('SELECT * FROM health_readings ORDER BY sample_id').map((r) => ({
        sampleId: r.sample_id,
        day: r.day,
        kg: r.kg,
        startedAt: r.started_at,
        imported: r.imported === 1,
      }))
    },
    putReading(r) {
      db.run(
        `INSERT INTO health_readings (sample_id, day, kg, started_at, imported) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (sample_id) DO UPDATE SET imported = excluded.imported`,
        r.sampleId,
        r.day,
        r.kg,
        r.startedAt,
        r.imported ? 1 : 0,
      )
    },
    dropReading(sampleId) {
      db.run('DELETE FROM health_readings WHERE sample_id = ?', sampleId)
    },
    transaction: (fn) => db.transaction(fn),
  }
}
