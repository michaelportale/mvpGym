import {
  exerciseById,
  type PendingMutation,
  type ReplicaStorage,
  type RowState,
  SYNCED_TABLES,
  type TrainingRow,
  type TrainingTable,
} from '@mvpgym/core'
import type { SqlDb } from './sql-db.ts'

const SCHEMA_VERSION = 1

// Table names are interpolated into SQL, so they only ever come from this fixed list.
const rowTable = (table: TrainingTable): string => {
  if (!(SYNCED_TABLES as readonly string[]).includes(table))
    throw new RangeError(`unknown table ${table}`)
  return `row_${table}`
}

function migrate(db: SqlDb): void {
  db.transaction(() => {
    // Every synced table gets its row table on each open, so a table core syncs later appears
    // without a version bump.
    for (const table of SYNCED_TABLES)
      db.exec(
        `CREATE TABLE IF NOT EXISTS ${rowTable(table)} (id TEXT PRIMARY KEY, body TEXT NOT NULL, deleted_at TEXT)`,
      )
    const version = db.get<{ user_version: number }>('PRAGMA user_version')?.user_version ?? 0
    if (version >= SCHEMA_VERSION) return
    db.exec(`CREATE TABLE IF NOT EXISTS pending (
      seq INTEGER PRIMARY KEY,
      id TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      args TEXT NOT NULL,
      state TEXT NOT NULL,
      applied_seq INTEGER,
      error TEXT
    )`)
    db.exec('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
    db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`)
  })
}

type RowRecord = { body: string; deleted_at: string | null }
type PendingRecord = {
  id: string
  name: string
  args: string
  state: string
  applied_seq: number | null
  error: string | null
}

const byPositionThenId = (a: TrainingRow, b: TrainingRow) =>
  Number(a.position) - Number(b.position) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)

/**
 * A `ReplicaStorage` persisted in SQLite. All state lives in the database (nothing is cached in
 * memory), so `transaction` rollback and reopening the file both see exactly what was committed.
 */
export function createSqliteReplica(db: SqlDb): ReplicaStorage {
  migrate(db)

  const getMeta = (key: string) =>
    db.get<{ value: string }>('SELECT value FROM meta WHERE key = ?', key)?.value ?? null
  const setMeta = (key: string, value: string) =>
    db.run(
      'INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      key,
      value,
    )

  // Upserts keep the rowid, so list order stays insertion order like the memory store.
  const put = (table: TrainingTable, row: TrainingRow, deletedAt: string | null) =>
    db.run(
      `INSERT INTO ${rowTable(table)} (id, body, deleted_at) VALUES (?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET body = excluded.body, deleted_at = excluded.deleted_at`,
      row.id,
      JSON.stringify(row),
      deletedAt,
    )
  const get = (table: TrainingTable, id: string): RowState | undefined => {
    const found = db.get<RowRecord>(
      `SELECT body, deleted_at FROM ${rowTable(table)} WHERE id = ?`,
      id,
    )
    return found && { row: JSON.parse(found.body), deletedAt: found.deleted_at }
  }
  const list = (table: TrainingTable): TrainingRow[] =>
    db
      .all<{ body: string }>(
        `SELECT body FROM ${rowTable(table)} WHERE deleted_at IS NULL ORDER BY rowid`,
      )
      .map((r) => JSON.parse(r.body))
  const softDelete = (table: TrainingTable, id: string, deletedAt: string) =>
    db.run(`UPDATE ${rowTable(table)} SET deleted_at = ? WHERE id = ?`, deletedAt, id)

  const toPending = (r: PendingRecord): PendingMutation => ({
    id: r.id,
    name: r.name as PendingMutation['name'],
    args: JSON.parse(r.args),
    state: r.state as PendingMutation['state'],
    appliedSeq: r.applied_seq,
    error: r.error,
  })

  return {
    get,
    list,
    exerciseVisible: (id) =>
      exerciseById(id) !== undefined || get('exercises', id)?.deletedAt === null,
    insert: (table, row) => put(table, row, null),
    write: (table, row) => put(table, row, get(table, row.id)?.deletedAt ?? null),
    softDelete,
    liveChildIds: (table, parentId) => {
      const parent = table === 'sets' ? 'workoutId' : 'routineId'
      return list(table)
        .filter((row) => row[parent] === parentId)
        .sort(byPositionThenId)
        .map((row) => row.id)
    },
    recordChange: () => {}, // the base mirrors the server; local change logs are not kept
    pending: () =>
      db
        .all<PendingRecord>(
          'SELECT id, name, args, state, applied_seq, error FROM pending ORDER BY seq',
        )
        .map(toPending),
    enqueue: (m) =>
      db.run(
        'INSERT INTO pending (id, name, args, state, applied_seq, error) VALUES (?, ?, ?, ?, ?, ?)',
        m.id,
        m.name,
        JSON.stringify(m.args),
        m.state,
        m.appliedSeq,
        m.error,
      ),
    setPending: (m) =>
      db.run(
        'UPDATE pending SET name = ?, args = ?, state = ?, applied_seq = ?, error = ? WHERE id = ?',
        m.name,
        JSON.stringify(m.args),
        m.state,
        m.appliedSeq,
        m.error,
        m.id,
      ),
    drop: (ids) =>
      db.transaction(() => {
        for (const id of ids) db.run('DELETE FROM pending WHERE id = ?', id)
      }),
    historyId: () => getMeta('history_id'),
    setHistoryId: (id) => setMeta('history_id', id),
    cursor: () => Number(getMeta('cursor') ?? 0),
    setCursor: (cursor) => setMeta('cursor', String(cursor)),
    applyChange(change) {
      if (change.op === 'put') {
        put(change.table, { ...change.row, id: change.id }, null)
        return
      }
      if ('archivedRow' in change)
        put(change.table, { ...change.archivedRow, id: change.id }, change.deletedAt)
      else if (!get(change.table, change.id)) put(change.table, { id: change.id }, change.deletedAt)
      else softDelete(change.table, change.id, change.deletedAt)
    },
    resetBase: () =>
      db.transaction(() => {
        for (const table of SYNCED_TABLES) db.exec(`DELETE FROM ${rowTable(table)}`)
        setMeta('cursor', '0')
      }),
    transaction: (fn) => db.transaction(fn),
    userId: () => getMeta('user_id'),
    setUserId: (id) => setMeta('user_id', id),
    skippedBy: () => getMeta('skipped_by'),
    setSkippedBy: (version) => {
      if (version === null) db.run('DELETE FROM meta WHERE key = ?', 'skipped_by')
      else setMeta('skipped_by', version)
    },
  }
}
