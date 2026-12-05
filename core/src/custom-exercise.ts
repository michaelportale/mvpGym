import type { Exercise, Muscle } from './exercise.ts'

/** Longest custom exercise name, after trimming (the contract's exercise name limit). */
export const CUSTOM_NAME_MAX = 80

export interface CustomDraft {
  name: string
  primary: readonly Muscle[]
  secondary: readonly Muscle[]
}

export interface CustomDraftErrors {
  name?: 'blank' | 'too_long' | 'duplicate'
  primary?: 'required'
}

/** Names compare ignoring case and every space. */
function nameKey(name: string): string {
  return name.toLowerCase().replace(/\s+/g, '')
}

/**
 * Field errors for a custom exercise form, plus the cleaned draft: the name trimmed, and muscles
 * de-duplicated with any primary muscle dropped from secondary. A name equal to a catalogue name or
 * another of your own is refused; `editingId` may keep its own name.
 */
export function checkCustomDraft<Draft extends CustomDraft>(
  draft: Draft,
  catalogue: readonly Pick<Exercise, 'id' | 'name'>[],
  own: readonly Pick<Exercise, 'id' | 'name'>[],
  editingId: string | null,
): { errors: CustomDraftErrors; draft: Draft } {
  const name = draft.name.trim()
  const primary = [...new Set(draft.primary)]
  const secondary = [...new Set(draft.secondary)].filter((muscle) => !primary.includes(muscle))
  const errors: CustomDraftErrors = {}
  const key = nameKey(name)
  if (name === '') errors.name = 'blank'
  else if (name.length > CUSTOM_NAME_MAX) errors.name = 'too_long'
  else if (
    catalogue.some((exercise) => nameKey(exercise.name) === key) ||
    own.some((exercise) => exercise.id !== editingId && nameKey(exercise.name) === key)
  ) {
    errors.name = 'duplicate'
  }
  if (primary.length === 0) errors.primary = 'required'
  return { errors, draft: { ...draft, name, primary, secondary } }
}

/** The live routines that use an exercise, for the in-use delete guard. */
export function customUsage(
  exerciseId: string,
  routines: readonly { name: string; items: readonly { exerciseId: string }[] }[],
): { count: number; names: string[] } {
  const names = routines
    .filter((routine) => routine.items.some((item) => item.exerciseId === exerciseId))
    .map((routine) => routine.name)
  return { count: names.length, names }
}
