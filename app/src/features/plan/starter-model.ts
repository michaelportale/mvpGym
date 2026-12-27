// Starter workouts (core STARTERS) as the workout picker offers and creates them.
import {
  defaultItem,
  exerciseById,
  type RowReader,
  STARTERS,
  type Starter,
  type SyncEngine,
  type Unit,
} from '@mvpgym/core'
import { addItem, attempt, createRoutine, planRoutines } from './plan-model.ts'

const key = (name: string) => name.trim().toLowerCase()

/** The starters not already made: one named like a live routine is hidden. */
export function starterChoices(view: RowReader): Starter[] {
  const taken = new Set(planRoutines(view).map((r) => key(r.name)))
  return STARTERS.filter((s) => !taken.has(key(s.name)))
}

/**
 * Makes a starter into a routine, last in the list, or gives the live routine that already has its
 * name. All or nothing: a half-made one would hide the starter it came from.
 */
export function createStarter(
  engine: SyncEngine,
  starterId: string,
  unit: Unit,
  deps: { newId: () => string },
): { status: 'saved'; id: string } | { status: 'failed'; error: unknown } {
  return attempt(() =>
    engine.transaction(() => {
      const starter = STARTERS.find((s) => s.id === starterId)
      if (starter === undefined) throw new RangeError(`no starter ${starterId}`)
      const mine = planRoutines(engine.view()).find((r) => key(r.name) === key(starter.name))
      if (mine !== undefined) return { status: 'saved' as const, id: mine.id }
      const made = createRoutine(engine, starter.name, deps)
      if (made.status === 'failed') throw made.error
      if (made.status === 'refused') throw new RangeError(`starter ${starterId} has no name`)
      for (const exerciseId of starter.exerciseIds) {
        const exercise = exerciseById(exerciseId)
        if (exercise === undefined) throw new RangeError(`no exercise ${exerciseId}`)
        addItem(engine, made.id, defaultItem(exercise, unit), deps)
      }
      return made
    }),
  )
}
