// Your own exercises (plan-and-exercises §4): the form, its checks (core checkCustomDraft), and
// create, edit and delete. Delete is refused while a live routine uses the exercise; history
// keeps an archived one. Writes go through createExercise, updateExercise and deleteExercise.
import {
  CATALOGUE,
  checkCustomDraft,
  customUsage,
  type Equipment,
  type Exercise,
  exerciseRow,
  type LoadKind,
  type LoadMeans,
  type MovementRole,
  type Muscle,
  type RowReader,
  type SyncEngine,
  TrainingStoreError,
} from '@mvpgym/core'
import { planRoutines } from './plan-model.ts'

export interface CustomForm {
  name: string
  equipment: Equipment
  primary: Muscle[]
  secondary: Muscle[]
  mechanic: 'compound' | 'isolation' | null
  loadKind: LoadKind
  perSide: boolean
  loadMeans: LoadMeans
  /** Free-text steps, one per line. */
  steps: string
  role: MovementRole | null
}

export interface CustomFormErrors {
  name?: string
  primary?: string
}

export function blankForm(): CustomForm {
  return {
    name: '',
    equipment: 'other',
    primary: [],
    secondary: [],
    mechanic: null,
    loadKind: 'external',
    perSide: false,
    loadMeans: 'total',
    steps: '',
    role: null,
  }
}

export function formOf(exercise: Exercise): CustomForm {
  return {
    name: exercise.name,
    equipment: exercise.equipment,
    primary: [...exercise.primary],
    secondary: [...exercise.secondary],
    mechanic: exercise.mechanic,
    loadKind: exercise.loadKind,
    perSide: exercise.perSide,
    loadMeans: exercise.loadMeans ?? 'total',
    steps: exercise.instructions.join('\n'),
    role: exercise.role ?? null,
  }
}

/** Your live custom exercises, by name. */
export function ownExercises(view: RowReader): Exercise[] {
  return view
    .list('exercises')
    .map((row) => exerciseRow.parse(row))
    .sort((a, b) => a.name.localeCompare(b.name))
}

const NAME_ERRORS = {
  blank: 'Enter a name.',
  too_long: 'Keep the name to 80 characters.',
  duplicate: 'That name is already in your library.',
} as const

function checked(view: RowReader, form: CustomForm, editingId: string | null) {
  return checkCustomDraft(form, CATALOGUE, ownExercises(view), editingId)
}

export function checkForm(
  view: RowReader,
  form: CustomForm,
  editingId: string | null,
): CustomFormErrors {
  const { errors } = checked(view, form, editingId)
  const out: CustomFormErrors = {}
  if (errors.name !== undefined) out.name = NAME_ERRORS[errors.name]
  if (errors.primary !== undefined) out.primary = 'Pick at least one main muscle.'
  return out
}

function fieldsOf(form: CustomForm) {
  return {
    name: form.name,
    equipment: form.equipment,
    primary: form.primary,
    secondary: form.secondary,
    mechanic: form.mechanic,
    loadKind: form.loadKind,
    perSide: form.perSide,
    loadMeans: form.loadMeans,
    role: form.role,
    instructions: form.steps
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line !== ''),
  }
}

/** Whether leaving now would lose something: what a save would store differs from what was opened. */
export function isFormEdited(opened: CustomForm, form: CustomForm): boolean {
  const stored = (f: CustomForm) =>
    JSON.stringify({
      ...fieldsOf(f),
      name: f.name.trim(),
      // Ticked again in another order is no change; the order of the main ones is, the first leads.
      secondary: f.secondary.filter((m) => !f.primary.includes(m)).sort(),
    })
  return stored(opened) !== stored(form)
}

/** Creates (editingId null) or edits an exercise; an edit writes only the touched fields. */
export function saveCustom(
  engine: SyncEngine,
  form: CustomForm,
  editingId: string | null,
  deps: { newId: () => string },
):
  | { status: 'saved'; id: string }
  | { status: 'invalid'; errors: CustomFormErrors }
  | { status: 'failed'; error: unknown } {
  const view = engine.view()
  const errors = checkForm(view, form, editingId)
  if (Object.keys(errors).length > 0) return { status: 'invalid', errors }
  const fields = fieldsOf(checked(view, form, editingId).draft)
  try {
    if (editingId === null) {
      const id = deps.newId()
      engine.mutate('createExercise', { id, ...fields, images: [] })
      return { status: 'saved', id }
    }
    const before = view.read('exercises', editingId)
    if (before === undefined) throw new RangeError(`no exercise ${editingId}`)
    const stored = fieldsOf(formOf(exerciseRow.parse(before)))
    const patch = Object.fromEntries(
      Object.entries(fields).filter(
        ([key, value]) =>
          JSON.stringify(value) !== JSON.stringify(stored[key as keyof typeof stored]),
      ),
    )
    if (Object.keys(patch).length > 0) engine.mutate('updateExercise', { id: editingId, patch })
    return { status: 'saved', id: editingId }
  } catch (error) {
    return { status: 'failed', error }
  }
}

function inUseMessage(count: number): string {
  return `In ${count} ${count === 1 ? 'routine' : 'routines'}. Remove it from ${count === 1 ? 'that routine' : 'those routines'} first.`
}

/** Archives the exercise; refused while a live routine uses it. History keeps it. */
export function deleteCustom(
  engine: SyncEngine,
  exerciseId: string,
):
  | { status: 'saved' }
  | { status: 'in_use'; message: string }
  | { status: 'failed'; error: unknown } {
  const usage = customUsage(exerciseId, planRoutines(engine.view()))
  if (usage.count > 0) return { status: 'in_use', message: inUseMessage(usage.count) }
  try {
    engine.mutate('deleteExercise', { id: exerciseId })
    return { status: 'saved' }
  } catch (error) {
    if (error instanceof TrainingStoreError && error.code === 'in_use')
      return { status: 'in_use', message: inUseMessage(1) }
    return { status: 'failed', error }
  }
}

export const EQUIPMENT_NAMES: Readonly<Record<Equipment, string>> = {
  barbell: 'Barbell',
  dumbbell: 'Dumbbell',
  machine: 'Machine',
  cable: 'Cable',
  bodyweight: 'Bodyweight',
  kettlebell: 'Kettlebell',
  band: 'Band',
  ez_bar: 'EZ bar',
  other: 'Other',
}

/** "lower_back" → "Lower back". */
export function words(id: string): string {
  const text = id.replaceAll('_', ' ')
  return text.charAt(0).toUpperCase() + text.slice(1)
}
