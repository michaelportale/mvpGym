import type { Exercise } from './exercise.ts'
import { MAX_ITEM_SETS, type Routine, type RoutineItem } from './routine.ts'
import { REGISTER, type Register, ruleValue } from './science.ts'
import { defaultProgression } from './suggestions.ts'
import type { Unit } from './units.ts'

const COPY_SUFFIX = / \(Copy(?: (\d+))?\)$/

/** "<name> (Copy)", then "(Copy 2)", "(Copy 3)"… for the first name not already taken. */
export function copyName(name: string, existingNames: readonly string[]): string {
  const base = name.replace(COPY_SUFFIX, '')
  const taken = new Set(existingNames)
  for (let n = 1; ; n++) {
    const candidate = n === 1 ? `${base} (Copy)` : `${base} (Copy ${n})`
    if (!taken.has(candidate)) return candidate
  }
}

export type RoutineEditMutation = {
  name: 'createRoutine' | 'addRoutineItem'
  args: Record<string, unknown>
}

/**
 * A copy of the routine as a createRoutine followed by one addRoutineItem per item, in order,
 * with fresh ids. The copy has no position, so it lists last until the app reorders it.
 */
export function duplicateRoutine(
  routine: Routine,
  existingNames: readonly string[],
  newId: () => string,
): RoutineEditMutation[] {
  const id = newId()
  const out: RoutineEditMutation[] = [
    {
      name: 'createRoutine',
      args: { id, name: copyName(routine.name, existingNames), note: routine.note },
    },
  ]
  routine.items.forEach((item, position) => {
    const copy = JSON.parse(JSON.stringify(item)) as RoutineItem
    out.push({ name: 'addRoutineItem', args: { ...copy, id: newId(), routineId: id, position } })
  })
  return out
}

/** Plan-tab order: by position, then routines without one, each tie broken by id (time order). */
export function sortRoutines<T extends { id: string; position?: number }>(
  routines: readonly T[],
): T[] {
  return [...routines].sort((a, b) => {
    const pa = a.position ?? Number.POSITIVE_INFINITY
    const pb = b.position ?? Number.POSITIVE_INFINITY
    if (pa !== pb) return pa - pb
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
  })
}

/** Moves `movedId` by `delta` places (clamped to the ends) and numbers the list from 0. */
export function reorderPositions(
  ids: readonly string[],
  movedId: string,
  delta: number,
): { id: string; position: number }[] {
  const order = [...ids]
  const from = order.indexOf(movedId)
  if (from !== -1) {
    const to = Math.min(order.length - 1, Math.max(0, from + Math.trunc(delta)))
    order.splice(from, 1)
    order.splice(to, 0, movedId)
  }
  return order.map((id, position) => ({ id, position }))
}

/** A new routine item for an exercise: the register's starting sets and range, double progression. */
export function defaultItem(
  exercise: Pick<Exercise, 'id' | 'primary'>,
  unit: Unit,
  register: Register = REGISTER,
): Omit<RoutineItem, 'id'> {
  return {
    exerciseId: exercise.id,
    targetSets: ruleValue('item-defaults', 'sets', register),
    reps: {
      min: ruleValue('item-defaults', 'minReps', register),
      max: ruleValue('item-defaults', 'maxReps', register),
    },
    targetRir: null,
    restSeconds: null,
    progression: defaultProgression(exercise, unit),
    note: null,
    group: null,
    intensifier: null,
    stationId: null,
    pyramid: null,
  }
}

/** The ceiling written when Triple is picked: a valid one is kept, else base + 2 up to 10. */
export function tripleCeiling(
  targetSets: number,
  current: number | null,
  register: Register = REGISTER,
): number | null {
  if (current !== null && current > targetSets && current <= MAX_ITEM_SETS) return current
  if (targetSets >= MAX_ITEM_SETS) return null
  return Math.min(
    MAX_ITEM_SETS,
    targetSets + ruleValue('triple-progression', 'defaultExtraSets', register),
  )
}
