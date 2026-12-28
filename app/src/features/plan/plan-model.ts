// The Plan tab's routine model (plan-and-exercises §1; app-track Task 5). Rules come from core
// (sortRoutines, reorderPositions, duplicateRoutine, defaultItem); every write goes through
// engine.mutate with a training mutation, so edits apply locally at once and sync later.
import {
  assembleRoutine,
  defaultItem,
  duplicateRoutine as duplicateMutations,
  exerciseLookup,
  type PendingMutation,
  type Routine,
  type RoutineItem,
  type RowReader,
  reorderPositions,
  type SyncEngine,
  type Unit,
} from '@mvpgym/core'
import { routinesOf } from '../train/session-model.ts'
import { type ScheduleCtx, unscheduleRoutine } from './schedule-model.ts'

export type PlanWrite =
  | { status: 'saved' }
  /** A local write failed (for example storage full); the sync badge shows anything held. */
  | { status: 'failed'; error: unknown }

export type NameRefusal = { status: 'refused'; reason: 'blank' }

/** Every live routine in the owner's order (unpositioned ones last, by id). */
export const planRoutines: (view: RowReader) => Routine[] = routinesOf

export function routineOf(view: RowReader, routineId: string): Routine | null {
  const row = view.read('routines', routineId)
  if (row === undefined) return null
  return assembleRoutine(
    row,
    view.list('routine_items').filter((item) => item.routineId === routineId),
  )
}

export function exerciseCountText(count: number): string {
  return `${count} ${count === 1 ? 'exercise' : 'exercises'}`
}

/** Runs local writes, turning a throw into `failed`. */
export function attempt<T extends object>(run: () => T): T | { status: 'failed'; error: unknown } {
  try {
    return run()
  } catch (error) {
    return { status: 'failed', error }
  }
}

/** Writes `position` on each routine whose place in `ids` differs from what it stores. */
function renumber(engine: SyncEngine, ids: readonly string[]): void {
  const view = engine.view()
  ids.forEach((id, position) => {
    if (view.read('routines', id)?.position !== position)
      engine.mutate('updateRoutine', { id, patch: { position } })
  })
}

/** A new empty routine at the end of the list. A blank name is refused. */
export function createRoutine(
  engine: SyncEngine,
  name: string,
  deps: { newId: () => string },
): { status: 'saved'; id: string } | NameRefusal | { status: 'failed'; error: unknown } {
  const trimmed = name.trim()
  if (trimmed === '') return { status: 'refused', reason: 'blank' }
  return attempt(() => {
    const order = planRoutines(engine.view()).map((r) => r.id)
    const id = deps.newId()
    engine.mutate('createRoutine', { id, name: trimmed, note: null, position: order.length })
    renumber(engine, [...order, id])
    return { status: 'saved' as const, id }
  })
}

export function renameRoutine(
  engine: SyncEngine,
  routineId: string,
  name: string,
): PlanWrite | NameRefusal {
  const trimmed = name.trim()
  if (trimmed === '') return { status: 'refused', reason: 'blank' }
  return attempt(() => {
    engine.mutate('updateRoutine', { id: routineId, patch: { name: trimmed } })
    return { status: 'saved' as const }
  })
}

/**
 * A copy with fresh ids and every setting, named "<name> (Copy)" (then "(Copy 2)"…), placed
 * directly after the source. The source is never changed.
 */
export function duplicateRoutine(
  engine: SyncEngine,
  routineId: string,
  deps: { newId: () => string },
): { status: 'saved'; id: string } | { status: 'failed'; error: unknown } {
  return attempt(() => {
    const list = planRoutines(engine.view())
    const source = list.find((r) => r.id === routineId)
    if (source === undefined) throw new RangeError(`no routine ${routineId}`)
    const writes = duplicateMutations(
      source,
      list.map((r) => r.name),
      deps.newId,
    )
    for (const { name, args } of writes) engine.mutate(name, args)
    const id = String(writes[0]?.args.id)
    const order = list.map((r) => r.id)
    order.splice(order.indexOf(routineId) + 1, 0, id)
    renumber(engine, order)
    return { status: 'saved' as const, id }
  })
}

/**
 * Clears the routine from the schedule, then removes it and its items, all or nothing. History
 * keeps its workouts. A plan that has not synced yet has nothing to clear, so its refusal is no
 * reason to stop.
 */
export function deleteRoutine(engine: SyncEngine, routineId: string, ctx: ScheduleCtx): PlanWrite {
  return attempt(() =>
    engine.transaction(() => {
      const cleared = unscheduleRoutine(engine, routineId, ctx)
      if (cleared.status === 'failed') throw cleared.error
      engine.mutate('deleteRoutine', { id: routineId })
      return { status: 'saved' as const }
    }),
  )
}

/** Moves a routine up (-1) or down (+1); at an edge nothing is written. */
export function moveRoutine(
  engine: SyncEngine,
  routineId: string,
  delta: number,
): { status: 'saved'; position: number } | { status: 'unchanged' } | PlanWrite {
  const ids = planRoutines(engine.view()).map((r) => r.id)
  const order = reorderPositions(ids, routineId, delta).map((entry) => entry.id)
  if (order.every((id, i) => id === ids[i])) return { status: 'unchanged' }
  return attempt(() => {
    renumber(engine, order)
    return { status: 'saved' as const, position: order.indexOf(routineId) }
  })
}

function itemsOf(view: RowReader, routineId: string): RoutineItem[] {
  return routineOf(view, routineId)?.items ?? []
}

/** Appends an item (position = current max + 1). Throws if the store refuses it. */
export function addItem(
  engine: SyncEngine,
  routineId: string,
  item: Omit<RoutineItem, 'id'>,
  deps: { newId: () => string },
): string {
  const view = engine.view()
  const positions = view
    .list('routine_items')
    .filter((row) => row.routineId === routineId)
    .map((row) => Number(row.position))
  const id = deps.newId()
  engine.mutate('addRoutineItem', {
    ...item,
    id,
    routineId,
    position: positions.length === 0 ? 0 : Math.max(...positions) + 1,
  })
  return id
}

/** Adds an exercise with the register's defaults (3 × 8–12, double progression on its step). */
export function addExerciseItem(
  engine: SyncEngine,
  routineId: string,
  exerciseId: string,
  unit: Unit,
  deps: { newId: () => string },
): { status: 'saved'; id: string } | { status: 'failed'; error: unknown } {
  return attempt(() => {
    const exercise = exerciseLookup(engine.view().list('exercises'))(exerciseId)
    if (exercise === undefined) throw new RangeError(`no exercise ${exerciseId}`)
    return {
      status: 'saved' as const,
      id: addItem(engine, routineId, defaultItem(exercise, unit), deps),
    }
  })
}

/**
 * Adds exercises in the given order after what is there, all or none, so trying again after a
 * failure adds nothing twice.
 */
export function addExerciseItems(
  engine: SyncEngine,
  routineId: string,
  exerciseIds: readonly string[],
  unit: Unit,
  deps: { newId: () => string },
): PlanWrite | { status: 'unchanged' } {
  if (exerciseIds.length === 0) return { status: 'unchanged' }
  return attempt(() =>
    engine.transaction(() => {
      for (const exerciseId of exerciseIds) {
        const added = addExerciseItem(engine, routineId, exerciseId, unit, deps)
        if (added.status === 'failed') throw added.error
      }
      return { status: 'saved' as const }
    }),
  )
}

/** Moves an item to `toPosition` and numbers the routine's items 0..n. */
export function moveItem(engine: SyncEngine, itemId: string, toPosition: number): PlanWrite {
  return attempt(() => {
    const view = engine.view()
    const routineId = view.read('routine_items', itemId)?.routineId
    if (typeof routineId !== 'string') throw new RangeError(`no item ${itemId}`)
    const ids = itemsOf(view, routineId).map((item) => item.id)
    const order = reorderPositions(ids, itemId, toPosition - ids.indexOf(itemId))
    for (const { id, position } of order)
      if (view.read('routine_items', id)?.position !== position)
        engine.mutate('updateRoutineItem', { id, patch: { position } })
    return { status: 'saved' as const }
  })
}

/** Moves an item up (-1) or down (+1); at an edge nothing is written. */
export function moveItemBy(
  engine: SyncEngine,
  itemId: string,
  delta: number,
): ReturnType<typeof moveRoutine> {
  const view = engine.view()
  const ids = itemsOf(view, String(view.read('routine_items', itemId)?.routineId)).map((i) => i.id)
  const position = ids.indexOf(itemId) + delta
  if (position < 0 || position >= ids.length) return { status: 'unchanged' }
  const moved = moveItem(engine, itemId, position)
  return moved.status === 'saved' ? { ...moved, position } : moved
}

export function removeItem(engine: SyncEngine, itemId: string): PlanWrite {
  return attempt(() => {
    engine.mutate('deleteRoutineItem', { id: itemId })
    return { status: 'saved' as const }
  })
}

const PLAN_MUTATIONS = new Set([
  'createRoutine',
  'updateRoutine',
  'deleteRoutine',
  'addRoutineItem',
  'updateRoutineItem',
  'deleteRoutineItem',
  'editPlan',
  // Queued by an app version from before editPlan.
  'updatePlan',
  'createStation',
  'updateStation',
  'deleteStation',
])

function routineNameFor(m: PendingMutation, view: RowReader): string {
  if (m.name === 'editPlan' || m.name === 'updatePlan') return 'your schedule'
  if (m.name.endsWith('Station')) return 'a station'
  const args = (m.args ?? {}) as Record<string, unknown>
  if (typeof args.name === 'string' && m.name === 'createRoutine') return args.name
  const itemRoutine =
    typeof args.id === 'string' ? view.read('routine_items', args.id)?.routineId : undefined
  const routineId =
    typeof args.routineId === 'string'
      ? args.routineId
      : typeof itemRoutine === 'string'
        ? itemRoutine
        : typeof args.id === 'string'
          ? args.id
          : null
  const name = routineId === null ? undefined : view.read('routines', routineId)?.name
  return typeof name === 'string' ? name : 'a routine'
}

/** Plan edits the server refused, each with the sentence the Plan tab shows above Discard. */
export function heldPlanEdits(engine: SyncEngine): { id: string; text: string }[] {
  const view = engine.view()
  return engine
    .pending()
    .filter((m) => m.state === 'quarantined' && PLAN_MUTATIONS.has(m.name))
    .map((m) => ({
      id: m.id,
      text: `Your change to ${routineNameFor(m, view)} wasn't saved by the server: ${m.error ?? 'refused'}`,
    }))
}
