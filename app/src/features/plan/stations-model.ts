// Your gym's stations (plan-and-exercises §7): name, maker, model, equipment kind, the exercises
// each supports, and its load convention. A station supports exactly the exercises it lists
// (core stationsFor); writes go through createStation, updateStation and deleteStation.

import {
  currentGymId,
  type Equipment,
  isAtGym,
  machineModelById,
  type RowReader,
  type SyncEngine,
  searchMachineModels,
  stationFieldsOf,
  stationLoadMeans,
  stationRow,
  stationsFor,
} from '@gym-next/core'
import type { SessionStore } from '../train/session-store.ts'

export type Station = ReturnType<typeof stationRow.parse>
export type LoadConvention = Station['loadConvention']

export interface StationForm {
  name: string
  maker: string
  model: string
  equipment: Equipment
  exerciseIds: string[]
  loadConvention: LoadConvention
  /** The gym it is in; null counts at every gym. */
  gymId: string | null
  /** The catalogue model the fields were filled in from, if any. */
  machineModelId: string | null
}

export const LOAD_CONVENTIONS: readonly { id: LoadConvention; name: string }[] = [
  { id: 'total', name: 'Total load' },
  { id: 'perHand', name: 'Per hand' },
  { id: 'perSide', name: 'Per side' },
  { id: 'machineSetting', name: 'Machine setting' },
]

/** The gym you are at, or null when none applies (no gyms, or several and none chosen). */
export function currentGymOf(view: RowReader): string | null {
  const chosen = view.list('settings')[0]?.currentGymId
  return currentGymId(
    { currentGymId: typeof chosen === 'string' ? chosen : null },
    view.list('gyms'),
  )
}

/** A new station's form; given the view, it starts at the gym you are at. */
export function blankStation(view?: RowReader): StationForm {
  return {
    name: '',
    maker: '',
    model: '',
    equipment: 'machine',
    exerciseIds: [],
    loadConvention: 'total',
    gymId: view === undefined ? null : currentGymOf(view),
    machineModelId: null,
  }
}

export function stationForm(station: Station): StationForm {
  return {
    name: station.name,
    maker: station.maker ?? '',
    model: station.model ?? '',
    equipment: station.equipment,
    exerciseIds: [...station.exerciseIds],
    loadConvention: station.loadConvention,
    gymId: station.gymId,
    machineModelId: station.machineModelId,
  }
}

/** Live stations, by name. */
export function stationsOf(view: RowReader): Station[] {
  return view
    .list('stations')
    .map((row) => stationRow.parse(row))
    .sort((a, b) => a.name.localeCompare(b.name))
}

/** A station you can use where you are: at the current gym, at no gym, or no gym applies. */
export function stationsHere(view: RowReader): Station[] {
  const gymId = currentGymOf(view)
  return stationsOf(view).filter((station) => isAtGym(station, gymId))
}

/** A station in a picker; `gymName` is set only when it is at another gym than the current. */
export type StationChoice = Station & { gymName: string | null }

/**
 * The station pickers (routine item, session): only stations that list the exercise, the ones
 * you can use where you are first, then those at other gyms with the gym named.
 */
export function stationChoices(view: RowReader, exerciseId: string): StationChoice[] {
  const gymId = currentGymOf(view)
  const listed = stationsFor(exerciseId, stationsOf(view))
  const here = listed.filter((station) => isAtGym(station, gymId))
  const elsewhere = listed.filter((station) => !isAtGym(station, gymId))
  const nameOf = (id: string | null) => {
    const name = id === null ? undefined : view.read('gyms', id)?.name
    return typeof name === 'string' ? name : 'Another gym'
  }
  return [
    ...here.map((station) => ({ ...station, gymName: null })),
    ...elsewhere.map((station) => ({ ...station, gymName: nameOf(station.gymId) })),
  ]
}

/** A station's name for display, including an archived one (history keeps it). */
export function stationName(view: RowReader, id: string | null | undefined): string | null {
  if (id === null || id === undefined) return null
  const row = view.readArchived('stations', id)
  return typeof row?.name === 'string' ? row.name : null
}

/** Step 3c: catalogue models matching every word typed, as picker rows. */
export function machineModelChoices(
  query: string,
): { id: string; title: string; detail: string }[] {
  return searchMachineModels(query, 20).map((model) => ({
    id: model.id,
    title: `${model.brand} ${model.model}`,
    detail: [model.line, model.code, model.family].filter((part) => part !== null).join(' · '),
  }))
}

/** The picked model's name, for the station form; null for none or one the catalogue dropped. */
export function machineModelName(id: string | null): string | null {
  const model = id === null ? undefined : machineModelById(id)
  return model === undefined ? null : `${model.brand} ${model.model}`
}

/**
 * Picking a model fills in maker, model, kind and load convention (and a blank name); every
 * field stays editable, because the decal on the machine decides. Null clears only the link.
 */
export function applyMachineModel(form: StationForm, modelId: string | null): StationForm {
  if (modelId === null) return { ...form, machineModelId: null }
  const model = machineModelById(modelId)
  if (model === undefined) return form
  return {
    ...form,
    ...stationFieldsOf(model),
    name: form.name.trim() === '' ? model.model.slice(0, 80) : form.name,
    machineModelId: model.id,
  }
}

export function checkStation(form: StationForm): { name?: string; maker?: string; model?: string } {
  const errors: { name?: string; maker?: string; model?: string } = {}
  const name = form.name.trim()
  if (name === '') errors.name = 'Enter a name.'
  else if (name.length > 80) errors.name = 'Keep the name to 80 characters.'
  if (form.maker.trim().length > 80) errors.maker = 'Keep the maker to 80 characters.'
  if (form.model.trim().length > 80) errors.model = 'Keep the model to 80 characters.'
  return errors
}

export function saveStation(
  engine: SyncEngine,
  form: StationForm,
  editingId: string | null,
  deps: { newId: () => string; store?: Pick<SessionStore, 'clearDraft'> },
):
  | { status: 'saved'; id: string }
  | { status: 'invalid'; errors: ReturnType<typeof checkStation> }
  | { status: 'failed'; error: unknown } {
  const errors = checkStation(form)
  if (Object.keys(errors).length > 0) return { status: 'invalid', errors }
  const optional = (text: string) => (text.trim() === '' ? null : text.trim())
  const fields = {
    name: form.name.trim(),
    maker: optional(form.maker),
    model: optional(form.model),
    equipment: form.equipment,
    exerciseIds: [...new Set(form.exerciseIds)],
    loadConvention: form.loadConvention,
    gymId: form.gymId,
    machineModelId: form.machineModelId,
  }
  try {
    if (editingId === null) {
      const id = deps.newId()
      engine.mutate('createStation', { id, ...fields })
      return { status: 'saved', id }
    }
    const before = engine.view().read('stations', editingId)?.loadConvention
    engine.mutate('updateStation', { id: editingId, patch: fields })
    if (before !== fields.loadConvention)
      restampOpenSets(engine, editingId, fields.loadConvention, deps.store)
    return { status: 'saved', id: editingId }
  } catch (error) {
    return { status: 'failed', error }
  }
}

/**
 * Step 3a: a station's convention is fixed at the machine, often mid-session. The sets still to
 * do at it in a workout in progress take the new meaning; a logged set is never rewritten. Their
 * loads are emptied with it, and so are their drafts: a number planned or typed under the old
 * meaning (a total) is not the same number under the new one (per side), so it is entered again
 * rather than relabelled.
 */
function restampOpenSets(
  engine: SyncEngine,
  stationId: string,
  loadConvention: LoadConvention,
  store: Pick<SessionStore, 'clearDraft'> | undefined,
): void {
  const view = engine.view()
  const loadMeans = stationLoadMeans({ loadConvention })
  for (const set of view.list('sets')) {
    if (set.stationId !== stationId || set.completedAt != null || set.loadMeans === loadMeans)
      continue
    const workout = typeof set.workoutId === 'string' ? view.read('workouts', set.workoutId) : null
    if (workout == null || workout.endedAt != null) continue
    engine.mutate('updateSet', { id: set.id, patch: { loadMeans, load: null } })
    // A draft holds a number typed under the old meaning and is shown and logged before the
    // row's own load, so it goes too.
    if (typeof set.id === 'string') store?.clearDraft(set.id)
  }
}

/** Archives the station; items and history that name it keep the name. */
export function deleteStation(
  engine: SyncEngine,
  id: string,
): { status: 'saved' } | { status: 'failed'; error: unknown } {
  try {
    engine.mutate('deleteStation', { id })
    return { status: 'saved' }
  } catch (error) {
    return { status: 'failed', error }
  }
}
