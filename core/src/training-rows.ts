import { exerciseById } from './catalogue.ts'
import type { Exercise } from './exercise.ts'
import type { ExerciseLookup } from './prs.ts'
import type { Routine, RoutineItem } from './routine.ts'
import type { TrainingRow } from './training-mutations.ts'
import { exerciseRow, routineItemRow, routineRow, setRow, workoutRow } from './training-schemas.ts'
import type { SetLog, Workout } from './workout.ts'

const byPositionThenId = (
  a: { position: number; id: string },
  b: { position: number; id: string },
) => a.position - b.position || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)

function group<T extends { position: number; id: string }>(
  rows: readonly T[],
  key: (row: T) => string,
): Map<string, T[]> {
  const groups = new Map<string, T[]>()
  for (const row of rows) {
    const bucket = groups.get(key(row))
    if (bucket) bucket.push(row)
    else groups.set(key(row), [row])
  }
  for (const bucket of groups.values()) bucket.sort(byPositionThenId)
  return groups
}

export function assembleWorkouts(
  workouts: readonly TrainingRow[],
  sets: readonly TrainingRow[],
): Workout[] {
  const parsedSets = sets.map((row) => setRow.parse(row))
  const byWorkout = group(parsedSets, (row) => row.workoutId)
  return workouts.map((row) => {
    const workout = workoutRow.parse(row)
    const nested: SetLog[] = (byWorkout.get(workout.id) ?? []).map(
      ({ workoutId: _workoutId, position: _position, ...set }) => set,
    )
    return { ...workout, sets: nested }
  })
}

export function assembleRoutine(routine: TrainingRow, items: readonly TrainingRow[]): Routine {
  const parsed = routineRow.parse(routine)
  const nested: RoutineItem[] = items
    .map((row) => routineItemRow.parse(row))
    .filter((row) => row.routineId === parsed.id)
    .sort(byPositionThenId)
    .map(({ routineId: _routineId, position: _position, ...item }) => item)
  return { ...parsed, items: nested }
}

/** Exercises by id: the live custom rows first, then the catalogue. */
export function exerciseLookup(customRows: readonly TrainingRow[]): ExerciseLookup {
  const custom = new Map<string, Exercise>(
    customRows.map((row) => {
      const exercise = exerciseRow.parse(row)
      return [exercise.id, exercise]
    }),
  )
  return (id) => custom.get(id) ?? exerciseById(id)
}
