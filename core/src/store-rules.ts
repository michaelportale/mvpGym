import type {
  TrainingEntityTable,
  TrainingRow,
  TrainingTable,
  TrainingTx,
} from './training-mutations.ts'

export interface RowState {
  row: TrainingRow
  deletedAt: string | null
}

/** Storage primitives. Rules live in `createTrainingTx`; backends only persist. */
export interface RowBackend {
  /** Includes soft-deleted rows. */
  get(table: TrainingTable, id: string): RowState | undefined
  /** Live rows only. */
  list(table: TrainingTable): TrainingRow[]
  /** Catalogue or own exercise, live. */
  exerciseVisible(id: string): boolean
  insert(table: TrainingEntityTable, row: TrainingRow): void
  write(table: TrainingTable, row: TrainingRow): void
  softDelete(table: TrainingEntityTable, id: string, deletedAt: string): void
  /** Live child ids ordered by position, then id. */
  liveChildIds(table: 'sets' | 'routine_items', parentId: string): string[]
  recordChange(table: TrainingTable, id: string, op: 'put' | 'delete'): void
}

export type TrainingStoreErrorCode = 'row_not_found' | 'id_taken'

export class TrainingStoreError extends Error {
  readonly code: TrainingStoreErrorCode

  constructor(code: TrainingStoreErrorCode) {
    super(code)
    this.name = 'TrainingStoreError'
    this.code = code
  }
}

export function createTrainingTx(backend: RowBackend, now: string): TrainingTx {
  function read(table: TrainingTable, id: string): TrainingRow {
    const state = backend.get(table, id)
    if (!state || state.deletedAt !== null) throw new TrainingStoreError('row_not_found')
    return state.row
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
      if (before?.exerciseId !== row.exerciseId && !backend.exerciseVisible(String(row.exerciseId)))
        throw new TrainingStoreError('row_not_found')
    }
  }

  function remove(table: TrainingEntityTable, id: string) {
    read(table, id)
    if (table === 'workouts' || table === 'routines') {
      const child = table === 'workouts' ? 'sets' : 'routine_items'
      for (const childId of backend.liveChildIds(child, id)) {
        backend.recordChange(child, childId, 'delete')
        backend.softDelete(child, childId, now)
      }
    }
    backend.softDelete(table, id, now)
    backend.recordChange(table, id, 'delete')
  }

  return {
    read,
    create(table, row) {
      if (backend.get(table, row.id)) throw new TrainingStoreError('id_taken')
      validateLinks(table, row)
      backend.insert(table, row)
      backend.recordChange(table, row.id, 'put')
    },
    update(table, row) {
      const before = read(table, row.id)
      if (table !== 'settings') validateLinks(table, row, before)
      backend.write(table, row)
      backend.recordChange(table, row.id, 'put')
    },
    remove,
  }
}
