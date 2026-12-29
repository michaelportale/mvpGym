import { ZodError } from 'zod'
import { createMemoryStore, type MemoryStore } from './memory-store.ts'
import {
  createTrainingTx,
  type RowBackend,
  type RowState,
  TrainingStoreError,
} from './store-rules.ts'
import { type Change, SYNCED_TABLES, type TrainingMutationName } from './sync-wire.ts'
import {
  type TrainingEntityTable,
  type TrainingRow,
  type TrainingTable,
  type TrainingTx,
  trainingMutations,
} from './training-mutations.ts'

export type PendingState = 'queued' | 'acked' | 'quarantined'

export interface PendingMutation {
  id: string
  name: TrainingMutationName
  args: unknown
  state: PendingState
  appliedSeq: number | null
  error: string | null
}

/** Base rows are server truth; the queue holds local mutations not yet reflected in the base. */
export interface ReplicaStorage extends RowBackend {
  /** Enqueue order. Entries are copies: changing them, or what was enqueued, changes nothing. */
  pending(): PendingMutation[]
  enqueue(m: PendingMutation): void
  /** Replace by id. */
  setPending(m: PendingMutation): void
  drop(ids: readonly string[]): void
  /** Server history shared by the base cursor and all outstanding receipts. */
  historyId(): string | null
  setHistoryId(id: string): void
  cursor(): number
  setCursor(cursor: number): void
  /**
   * put = upsert body, clear deletedAt; delete = mark deleted (archivedRow becomes the body). A
   * delete of a row the base never had leaves a tombstone (body `{ id }`), so `get` still knows
   * the server has that id: the engine tells a lost ack from a created-then-deleted row by it.
   */
  applyChange(change: Change): void
  /** Forget all base rows (live and deleted) and set the cursor to 0; the queue is kept. */
  resetBase(): void
  /** If `fn` throws, base, queue, cursor and user id are left unchanged. */
  transaction<T>(fn: () => T): T
  /** The account this replica's base and queue belong to, or null before the first login. */
  userId(): string | null
  setUserId(id: string): void
  /**
   * The app version that dropped something it could not read from a pull page, or null when the
   * base holds everything. A later version then reloads the base once to get it.
   */
  skippedBy(): string | null
  setSkippedBy(appVersion: string | null): void
}

export interface RowReader {
  read(table: TrainingTable, id: string): TrainingRow | undefined
  /** Like read, but also resolves a deleted (archived) row: history keeps its name. */
  readArchived(table: TrainingTable, id: string): TrainingRow | undefined
  list(table: TrainingTable): TrainingRow[]
}

const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value))

/** Any replay error is reported, so one corrupt queued entry can never wedge the view. */
function failureCode(error: unknown): string {
  if (error instanceof TrainingStoreError) return error.code
  if (error instanceof ZodError) return 'invalid'
  const code = (error as { code?: unknown } | null)?.code
  return typeof code === 'string' ? code : 'replay_error'
}

/**
 * Run `fn` against `store` through an undo journal: each key's state before its first write, and
 * the number of change-log entries added. If `fn` throws, only those keys and entries are put
 * back, so a failed mutation costs what it touched rather than a copy of the whole store.
 */
export function applyUndoable<T>(store: MemoryStore, fn: (backend: RowBackend) => T): T {
  const prior = new Map<string, { table: TrainingTable; id: string; state: RowState | undefined }>()
  let recorded = 0
  const remember = (table: TrainingTable, id: string) => {
    const k = `${table}\0${id}`
    if (!prior.has(k)) prior.set(k, { table, id, state: store.get(table, id) })
  }
  const backend: RowBackend = {
    get: (table, id) => store.get(table, id),
    list: (table) => store.list(table),
    exerciseVisible: (id) => store.exerciseVisible(id),
    liveChildIds: (table, parentId) => store.liveChildIds(table, parentId),
    insert(table, row) {
      remember(table, row.id)
      store.insert(table, row)
    },
    write(table, row) {
      remember(table, row.id)
      store.write(table, row)
    },
    softDelete(table, id, deletedAt) {
      remember(table, id)
      store.softDelete(table, id, deletedAt)
    },
    recordChange(table, id, op) {
      recorded += 1
      store.recordChange(table, id, op)
    },
  }
  try {
    return fn(backend)
  } catch (error) {
    for (const { table, id, state } of prior.values()) store.restore(table, id, state)
    store.dropChanges(recorded)
    throw error
  }
}

/** The user-visible state: base overlaid with a replay of the queue. Never touches the base. */
export function buildView(
  storage: ReplicaStorage,
  now: string,
): {
  view: RowReader
  tx: TrainingTx
  /** The replayed overlay itself, for callers that cache and extend it. */
  overlay: MemoryStore
  failed: { id: string; code: string }[]
} {
  // The base is copied once per build (one JSON round trip per table). Soft-deleted base rows are
  // not visible through RowBackend.list, so they are not copied.
  const overlay: MemoryStore = createMemoryStore()
  // MemoryStore.insert accepts every table at runtime; its type only excludes settings.
  for (const table of SYNCED_TABLES)
    for (const row of copy(storage.list(table))) overlay.insert(table as TrainingEntityTable, row)

  const cursor = storage.cursor()
  const failed: { id: string; code: string }[] = []
  for (const m of storage.pending()) {
    const replays = m.state === 'queued' || (m.state === 'acked' && (m.appliedSeq ?? 0) > cursor)
    if (!replays) continue
    const definition = trainingMutations.find((d) => d.name === m.name)
    if (!definition) {
      failed.push({ id: m.id, code: 'unknown_mutation' })
      continue
    }
    try {
      // A throw undoes the failed mutation's partial writes and nothing else.
      applyUndoable(overlay, (backend) =>
        (definition.run as (tx: TrainingTx, input: unknown, ctx: undefined) => unknown)(
          createTrainingTx(backend, now),
          copy(m.args),
          undefined,
        ),
      )
    } catch (error) {
      failed.push({ id: m.id, code: failureCode(error) })
    }
  }
  const built = overlay
  return {
    view: {
      read: (table, id) => {
        const state = built.get(table, id)
        return state && state.deletedAt === null ? state.row : undefined
      },
      readArchived: (table, id) => built.get(table, id)?.row,
      list: (table) => built.list(table),
    },
    tx: createTrainingTx(built, now),
    overlay: built,
    failed,
  }
}

export function createMemoryReplicaStorage(): ReplicaStorage {
  let base = createMemoryStore()
  let queue: PendingMutation[] = []
  let historyId: string | null = null
  let cursor = 0
  let userId: string | null = null
  let skippedBy: string | null = null

  return {
    get: (table, id) => base.get(table, id),
    list: (table) => base.list(table),
    exerciseVisible: (id) => base.exerciseVisible(id),
    insert: (table, row) => base.insert(table, row),
    write: (table, row) => base.write(table, row),
    softDelete: (table, id, deletedAt) => base.softDelete(table, id, deletedAt),
    liveChildIds: (table, parentId) => base.liveChildIds(table, parentId),
    recordChange: () => {}, // the base mirrors the server; local change logs are not kept
    pending: () => queue.map((m) => copy(m)),
    enqueue: (m) => {
      queue.push(copy(m))
    },
    setPending: (m) => {
      queue = queue.map((q) => (q.id === m.id ? copy(m) : q))
    },
    drop: (ids) => {
      queue = queue.filter((m) => !ids.includes(m.id))
    },
    historyId: () => historyId,
    setHistoryId: (id) => {
      historyId = id
    },
    cursor: () => cursor,
    setCursor: (next) => {
      cursor = next
    },
    applyChange(change) {
      const table = change.table as TrainingEntityTable // insert/softDelete accept settings at runtime
      if (change.op === 'put') {
        base.insert(table, copy({ ...change.row, id: change.id })) // overwrites, clearing deletedAt
        return
      }
      if ('archivedRow' in change)
        base.insert(table, copy({ ...change.archivedRow, id: change.id }))
      else if (!base.get(change.table, change.id)) base.insert(table, { id: change.id })
      base.softDelete(table, change.id, change.deletedAt)
    },
    userId: () => userId,
    setUserId: (id) => {
      userId = id
    },
    skippedBy: () => skippedBy,
    setSkippedBy: (version) => {
      skippedBy = version
    },
    resetBase() {
      base = createMemoryStore()
      cursor = 0
    },
    transaction(fn) {
      const saved = { base: base.clone(), queue: [...queue], cursor, historyId, userId, skippedBy } // entries are never mutated
      try {
        return fn()
      } catch (error) {
        base = saved.base
        queue = saved.queue
        historyId = saved.historyId
        cursor = saved.cursor
        userId = saved.userId
        skippedBy = saved.skippedBy
        throw error
      }
    },
  }
}
