import { z } from 'zod'
import { defineMutation } from './mutation.ts'
import {
  exerciseInput,
  exerciseRow,
  routineItemRow,
  routineRow,
  rowId,
  setRow,
  settingsRow,
  workoutInput,
  workoutRow,
} from './training-schemas.ts'

export type TrainingEntityTable = 'exercises' | 'routines' | 'routine_items' | 'workouts' | 'sets'
export type TrainingTable = TrainingEntityTable | 'settings'
export type TrainingRow = Record<string, unknown> & { id: string }
export type TrainingWriteScope =
  | 'exercises:write'
  | 'routines:write'
  | 'workouts:write'
  | 'settings:write'

export interface TrainingTx {
  read(table: TrainingTable, id: string): TrainingRow
  create(table: TrainingEntityTable, row: TrainingRow): void
  update(table: TrainingTable, row: TrainingRow): void
  remove(table: TrainingEntityTable, id: string): void
}

const idArgs = z.strictObject({ id: rowId })

function createMutation<
  Name extends string,
  Scope extends TrainingWriteScope,
  Args extends z.ZodObject & z.ZodType<TrainingRow>,
>(name: Name, scope: Scope, table: TrainingEntityTable, args: Args) {
  return defineMutation({
    name,
    scope,
    args,
    apply(tx: TrainingTx, row) {
      tx.create(table, row)
      return { id: row.id }
    },
  })
}

function updateMutation<
  Name extends string,
  Scope extends TrainingWriteScope,
  PatchShape extends z.core.$ZodShape,
>(
  name: Name,
  scope: Scope,
  table: TrainingTable,
  patch: z.ZodObject<PatchShape>,
  rowSchema: z.ZodType<TrainingRow>,
) {
  const args = z.strictObject({
    id: rowId,
    patch: patch
      .refine((changes) => Object.keys(changes).length > 0, { message: 'Supply fields to update' })
      .meta({ minProperties: 1 }),
  })
  return defineMutation({
    name,
    scope,
    args,
    apply(tx: TrainingTx, { id, patch }) {
      const row = rowSchema.parse({ ...tx.read(table, id), ...patch, id })
      tx.update(table, row)
      return { id }
    },
  })
}

function deleteMutation<Name extends string, Scope extends TrainingWriteScope>(
  name: Name,
  scope: Scope,
  table: TrainingEntityTable,
) {
  return defineMutation({
    name,
    scope,
    args: idArgs,
    apply(tx: TrainingTx, { id }) {
      tx.remove(table, id)
      return { id }
    },
  })
}

export const trainingMutations = [
  defineMutation({
    name: 'createExercise',
    scope: 'exercises:write',
    args: exerciseInput,
    apply(tx: TrainingTx, input) {
      tx.create('exercises', { ...input, source: 'custom' })
      return { id: input.id }
    },
  }),
  updateMutation(
    'updateExercise',
    'exercises:write',
    'exercises',
    exerciseInput.omit({ id: true }).partial(),
    exerciseRow,
  ),
  deleteMutation('deleteExercise', 'exercises:write', 'exercises'),
  createMutation('createRoutine', 'routines:write', 'routines', routineRow),
  updateMutation(
    'updateRoutine',
    'routines:write',
    'routines',
    routineRow.omit({ id: true }).partial(),
    routineRow,
  ),
  deleteMutation('deleteRoutine', 'routines:write', 'routines'),
  createMutation('addRoutineItem', 'routines:write', 'routine_items', routineItemRow),
  updateMutation(
    'updateRoutineItem',
    'routines:write',
    'routine_items',
    routineItemRow.omit({ id: true, routineId: true }).partial(),
    routineItemRow,
  ),
  deleteMutation('deleteRoutineItem', 'routines:write', 'routine_items'),
  createMutation('startWorkout', 'workouts:write', 'workouts', workoutRow),
  updateMutation(
    'updateWorkout',
    'workouts:write',
    'workouts',
    workoutInput.omit({ id: true }).partial(),
    workoutRow,
  ),
  deleteMutation('deleteWorkout', 'workouts:write', 'workouts'),
  createMutation('logSet', 'workouts:write', 'sets', setRow),
  updateMutation(
    'updateSet',
    'workouts:write',
    'sets',
    setRow.omit({ id: true, workoutId: true }).partial(),
    setRow,
  ),
  deleteMutation('deleteSet', 'workouts:write', 'sets'),
  updateMutation(
    'updateSettings',
    'settings:write',
    'settings',
    settingsRow.omit({ id: true }).partial(),
    settingsRow,
  ),
] as const
