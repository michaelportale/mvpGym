import { ZodError } from 'zod'
import { goalKind } from './goal-kinds.ts'
import {
  InvalidMutationError,
  type TrainingEntityTable,
  type TrainingRow,
  type TrainingTable,
  type TrainingTx,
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

export type TrainingStoreErrorCode =
  | 'row_not_found'
  | 'id_taken'
  | 'in_use'
  | 'duplicate_name'
  | 'goal_exists'
  | 'invalid_parent'

export class TrainingStoreError extends Error {
  readonly code: TrainingStoreErrorCode

  constructor(code: TrainingStoreErrorCode) {
    super(code)
    this.name = 'TrainingStoreError'
    this.code = code
  }
}

/** How a mutation failure is reported on the wire, or null if it is not the mutation's fault. */
export function rejectionOf(error: unknown): { status: 400 | 404 | 409; code: string } | null {
  if (error instanceof TrainingStoreError) {
    const status =
      error.code === 'row_not_found' ? 404 : error.code === 'invalid_parent' ? 400 : 409
    return { status, code: error.code }
  }
  if (error instanceof ZodError || error instanceof InvalidMutationError)
    return { status: 400, code: 'invalid_input' }
  return null
}

/** The form two supplement names are compared in: trimmed, case-insensitive. */
export function supplementNameKey(name: unknown): string {
  return String(name).normalize('NFC').trim().toLowerCase()
}

/** The family of a goal row's kind; a kind this build does not know counts as an event. */
export function goalFamily(row: Record<string, unknown>): 'body' | 'base' | 'event' {
  return goalKind(String(row.kind))?.family ?? 'event'
}

export function createTrainingTx(backend: RowBackend, now: string): TrainingTx {
  function read(table: TrainingTable, id: string): TrainingRow {
    const state = backend.get(table, id)
    if (!state || state.deletedAt !== null) throw new TrainingStoreError('row_not_found')
    return state.row
  }

  /** At most one live goal is primary: the goal newly made primary takes it from the other. */
  function demoteOtherPrimary(table: TrainingTable, row: TrainingRow, before?: TrainingRow) {
    if (table !== 'goals' || row.primary !== true || before?.primary === true) return
    for (const other of backend.list('goals')) {
      if (other.id === row.id || other.primary !== true) continue
      backend.write('goals', { ...other, primary: false })
      backend.recordChange('goals', other.id, 'put')
    }
  }

  /** A supplement's name is unique among the user's live supplements, ignoring case and spaces. */
  function validateUnique(table: TrainingTable, row: TrainingRow) {
    // One live body-composition goal and one live base goal; events are not limited.
    if (table === 'goals') {
      const family = goalFamily(row)
      if (
        family !== 'event' &&
        backend.list(table).some((other) => other.id !== row.id && goalFamily(other) === family)
      )
        throw new TrainingStoreError('goal_exists')
      return
    }
    if (table !== 'supplements') return
    const key = supplementNameKey(row.name)
    if (
      backend
        .list(table)
        .some((other) => other.id !== row.id && supplementNameKey(other.name) === key)
    )
      throw new TrainingStoreError('duplicate_name')
  }

  function validateLinks(table: TrainingTable, row: TrainingRow, before?: TrainingRow) {
    // A newly linked station must be live; history keeps an archived one.
    if (
      (table === 'sets' || table === 'routine_items') &&
      typeof row.stationId === 'string' &&
      before?.stationId !== row.stationId
    )
      read('stations', row.stationId)
    // A station's gym and the current gym must be live when newly set. A deleted gym's stations
    // are freed by deleteGym; a setting that still names it reads as no gym.
    if (table === 'stations' && typeof row.gymId === 'string' && before?.gymId !== row.gymId)
      read('gyms', row.gymId)
    if (
      table === 'settings' &&
      typeof row.currentGymId === 'string' &&
      before?.currentGymId !== row.currentGymId
    )
      read('gyms', row.currentGymId)
    if (table === 'sets') validateParent(row, before)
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

  /**
   * A drop or burst hangs off a working set, and the right row of a per-side pair off its left
   * row; either way the parent is a live set of the same workout and exercise. A missing or
   * unusable parent is `invalid_parent`, so the caller learns what to fix.
   */
  function validateParent(row: TrainingRow, before?: TrainingRow) {
    const kind = row.kind
    const parentId = row.parentId ?? null
    if ((kind === 'drop' || kind === 'burst') && parentId === null)
      throw new TrainingStoreError('invalid_parent')
    if (parentId === null) return
    if (
      before &&
      before.parentId === parentId &&
      before.workoutId === row.workoutId &&
      before.exerciseId === row.exerciseId
    )
      return
    if (parentId === row.id) throw new TrainingStoreError('invalid_parent')
    const parent = backend.get('sets', String(parentId))
    if (
      !parent ||
      parent.deletedAt !== null ||
      parent.row.workoutId !== row.workoutId ||
      parent.row.exerciseId !== row.exerciseId
    )
      throw new TrainingStoreError('invalid_parent')
  }

  function remove(table: TrainingEntityTable, id: string) {
    read(table, id)
    // A routine still prescribing an exercise would lose it; past workouts keep it.
    if (table === 'exercises' && backend.list('routine_items').some((i) => i.exerciseId === id))
      throw new TrainingStoreError('in_use')
    if (table === 'workouts' || table === 'routines') {
      const child = table === 'workouts' ? 'sets' : 'routine_items'
      for (const childId of backend.liveChildIds(child, id)) {
        backend.recordChange(child, childId, 'delete')
        backend.softDelete(child, childId, now)
      }
    }
    // A deleted gym's stations stay, at no gym (any gym), so nothing that names them changes.
    if (table === 'gyms') {
      for (const station of backend.list('stations')) {
        if (station.gymId !== id) continue
        backend.write('stations', { ...station, gymId: null })
        backend.recordChange('stations', station.id, 'put')
      }
    }
    backend.softDelete(table, id, now)
    backend.recordChange(table, id, 'delete')
  }

  return {
    now,
    read,
    list: (table) => backend.list(table),
    create(table, row) {
      if (backend.get(table, row.id)) throw new TrainingStoreError('id_taken')
      validateLinks(table, row)
      validateUnique(table, row)
      demoteOtherPrimary(table, row)
      backend.insert(table, row)
      backend.recordChange(table, row.id, 'put')
    },
    update(table, row) {
      const before = read(table, row.id)
      validateLinks(table, row, before)
      validateUnique(table, row)
      demoteOtherPrimary(table, row, before)
      backend.write(table, row)
      backend.recordChange(table, row.id, 'put')
    },
    remove,
  }
}
