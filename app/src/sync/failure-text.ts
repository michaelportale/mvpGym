// F1 "plain words only": one pure mapping from a held (quarantined) mutation and its code to a
// sentence. Engine and server codes never reach the screen.
import {
  exerciseById,
  type PendingMutation,
  type RowReader,
  type TrainingMutationName,
} from '@mvpgym/core'

/** Codes the phone's own replay can give a queued write (besides the store's and server's). */
export const REPLAY_CODES = ['invalid', 'replay_error'] as const

const REASONS: Readonly<Record<string, string>> = {
  invalid_input: 'the server refused it (the values were not accepted)',
  invalid: 'it no longer fits the rest of your data (the values were not accepted)',
  invalid_json: 'the server could not read it',
  unknown_mutation: 'this server does not know that kind of change (it may need an update)',
  row_not_found: 'the server refused it (something it refers to was deleted)',
  mutation_conflict: 'the server already has a different change under the same name',
  id_taken: 'the server already has that item',
  in_use: 'the server refused it (it is still in use elsewhere)',
  duplicate_name: 'that name is already on your list',
  goal_exists: 'you already have a goal of that kind (edit that one instead)',
  invalid_parent: 'the set it follows is missing or was deleted',
  payload_too_large: 'the server refused it (it was too large)',
  replay_error: 'it could not be applied on this phone',
}

const FALLBACK = 'the server refused it'

const THINGS: Readonly<Record<TrainingMutationName, string>> = {
  createExercise: 'New exercise',
  updateExercise: 'Exercise edit',
  deleteExercise: 'Exercise deletion',
  createRoutine: 'New routine',
  updateRoutine: 'Routine edit',
  deleteRoutine: 'Routine deletion',
  addRoutineItem: 'Exercise added to a routine',
  updateRoutineItem: 'Routine exercise edit',
  deleteRoutineItem: 'Exercise removed from a routine',
  startWorkout: 'Workout start',
  updateWorkout: 'Workout edit',
  deleteWorkout: 'Workout deletion',
  logSet: 'Logged set',
  updateSet: 'Set edit',
  deleteSet: 'Set deletion',
  updateSettings: 'Settings change',
  updatePlan: 'Schedule change',
  editPlan: 'Schedule change',
  createStation: 'New station',
  updateStation: 'Station edit',
  deleteStation: 'Station deletion',
  createGym: 'New gym',
  updateGym: 'Gym edit',
  deleteGym: 'Gym deletion',
  createGoal: 'New goal',
  updateGoal: 'Goal edit',
  deleteGoal: 'Goal deletion',
  logCardioSession: 'Cardio session',
  updateCardioSession: 'Cardio session edit',
  deleteCardioSession: 'Cardio session deletion',
  createPlanVersion: 'Running plan',
  deletePlanVersion: 'Running plan deletion',
  proposeChange: 'Proposed change',
  decideProposal: 'Decision on a proposed change',
  setWeighIn: 'Weigh-in',
  removeWeighIn: 'Weigh-in removal',
  setMeasurement: 'Measurement',
  removeMeasurement: 'Measurement removal',
  setNutritionDay: 'Nutrition entry',
  clearNutritionDay: 'Nutrition entry removal',
  setSupplementTick: 'Supplement tick',
  createSupplement: 'New supplement',
  deleteSupplement: 'Supplement removal',
  setNutritionTarget: 'Nutrition target',
}

function exerciseName(id: unknown, view: RowReader): string | null {
  if (typeof id !== 'string') return null
  const name = exerciseById(id)?.name ?? view.readArchived('exercises', id)?.name
  return typeof name === 'string' ? name : null
}

function amount(args: Record<string, unknown>): string | null {
  const load = args.load as { value?: unknown; unit?: unknown } | null | undefined
  const reps = typeof args.reps === 'number' ? args.reps : null
  const weight =
    load && typeof load.value === 'number' && typeof load.unit === 'string'
      ? `${load.value} ${load.unit}`
      : null
  if (weight !== null && reps !== null) return `${weight} × ${reps}`
  if (weight !== null) return weight
  return reps === null ? null : `${reps} reps`
}

/** The held write in words, such as "Set 3 of Bench Press, 100 kg × 5". */
export function describeMutation(
  m: Pick<PendingMutation, 'name' | 'args'>,
  view: RowReader,
): string {
  const args = (m.args ?? {}) as Record<string, unknown>
  if (m.name === 'logSet' || m.name === 'updateSet') {
    const name = exerciseName(args.exerciseId, view)
    const position = typeof args.position === 'number' ? args.position + 1 : null
    const which =
      position !== null && name !== null
        ? `Set ${position} of ${name}`
        : name !== null
          ? `${THINGS[m.name]} of ${name}`
          : THINGS[m.name]
    const measured = amount((args.patch as Record<string, unknown> | undefined) ?? args)
    return measured === null ? which : `${which}, ${measured}`
  }
  const named = typeof args.name === 'string' ? args.name : exerciseName(args.exerciseId, view)
  return named === null
    ? (THINGS[m.name] ?? 'A change')
    : `${THINGS[m.name] ?? 'A change'}: ${named}`
}

/** "Set 3 of Bench Press, 100 kg × 5: the server refused it (exercise deleted)." */
export function failureText(
  m: Pick<PendingMutation, 'name' | 'args' | 'error'>,
  view: RowReader,
): string {
  // An approval is checked again by the server, against data this phone may not have seen.
  if (m.name === 'decideProposal' && m.error === 'invalid_input')
    return `${describeMutation(m, view)}: it was too old, already answered, not allowed, or your data had changed since. Nothing was applied.`
  const reason = (m.error !== null && REASONS[m.error]) || FALLBACK
  return `${describeMutation(m, view)}: ${reason}.`
}
