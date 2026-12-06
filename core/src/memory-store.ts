import { exerciseById } from './catalogue.ts'
import type { RowBackend, RowState } from './store-rules.ts'
import type { TrainingRow, TrainingTable } from './training-mutations.ts'

export type MemoryChange = { table: TrainingTable; id: string; op: 'put' | 'delete' }

export interface MemoryStore extends RowBackend {
  changes(): readonly MemoryChange[]
  /** Deep copy, used by the fake server. */
  clone(): MemoryStore
  /** Put back a state captured with `get` (`undefined` removes the key). Undo support only. */
  restore(table: TrainingTable, id: string, state: RowState | undefined): void
  /** Remove the newest `count` entries of the change log. Undo support only. */
  dropChanges(count: number): void
}

/** Rows are JSON-compatible wire data, so a JSON round trip is a faithful deep copy. */
const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value))
const key = (table: TrainingTable, id: string) => `${table}\0${id}`
const byPositionThenId = (a: TrainingRow, b: TrainingRow) =>
  Number(a.position) - Number(b.position) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)

function build(states: Map<string, RowState & { table: TrainingTable }>, log: MemoryChange[]) {
  const store: MemoryStore = {
    get: (table, id) => states.get(key(table, id)),
    list: (table) =>
      [...states.values()]
        .filter((s) => s.table === table && s.deletedAt === null)
        .map((s) => s.row),
    exerciseVisible: (id) =>
      exerciseById(id) !== undefined || states.get(key('exercises', id))?.deletedAt === null,
    insert: (table, row) => {
      states.set(key(table, row.id), { table, row, deletedAt: null })
    },
    write: (table, row) => {
      const state = states.get(key(table, row.id))
      states.set(key(table, row.id), { table, row, deletedAt: state?.deletedAt ?? null })
    },
    softDelete: (table, id, deletedAt) => {
      const state = states.get(key(table, id))
      if (state) states.set(key(table, id), { ...state, deletedAt })
    },
    liveChildIds: (table, parentId) => {
      const parent = table === 'sets' ? 'workoutId' : 'routineId'
      return store
        .list(table)
        .filter((row) => row[parent] === parentId)
        .sort(byPositionThenId)
        .map((row) => row.id)
    },
    recordChange: (table, id, op) => {
      log.push({ table, id, op })
    },
    changes: () => log.map((change) => ({ ...change })),
    restore: (table, id, state) => {
      if (state) states.set(key(table, id), { table, row: state.row, deletedAt: state.deletedAt })
      else states.delete(key(table, id))
    },
    dropChanges: (count) => {
      log.length = Math.max(0, log.length - count)
    },
    clone: () =>
      build(
        new Map(copy([...states])),
        log.map((change) => ({ ...change })),
      ),
  }
  return store
}

/** `settings` and `plan` are per-account rows a real server creates with the account. */
export function createMemoryStore(
  options: { settings?: TrainingRow; plan?: TrainingRow } = {},
): MemoryStore {
  const states = new Map<string, RowState & { table: TrainingTable }>()
  for (const table of ['settings', 'plan'] as const) {
    const row = options[table]
    if (row) states.set(key(table, row.id), { table, row: copy(row), deletedAt: null })
  }
  return build(states, [])
}
