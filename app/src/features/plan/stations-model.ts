// Your gym's stations (plan-and-exercises §7): name, maker, model, equipment kind, the exercises
// each supports, and its load convention. A station supports exactly the exercises it lists
// (core stationsFor); writes go through createStation, updateStation and deleteStation.
import {
  type Equipment,
  type RowReader,
  type SyncEngine,
  stationRow,
  stationsFor,
} from '@gym-next/core'

export type Station = ReturnType<typeof stationRow.parse>
export type LoadConvention = Station['loadConvention']

export interface StationForm {
  name: string
  maker: string
  model: string
  equipment: Equipment
  exerciseIds: string[]
  loadConvention: LoadConvention
}

export const LOAD_CONVENTIONS: readonly { id: LoadConvention; name: string }[] = [
  { id: 'total', name: 'Total load' },
  { id: 'perHand', name: 'Per hand' },
  { id: 'perSide', name: 'Per side' },
  { id: 'machineSetting', name: 'Machine setting' },
]

export function blankStation(): StationForm {
  return {
    name: '',
    maker: '',
    model: '',
    equipment: 'machine',
    exerciseIds: [],
    loadConvention: 'total',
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
  }
}

/** Live stations, by name. */
export function stationsOf(view: RowReader): Station[] {
  return view
    .list('stations')
    .map((row) => stationRow.parse(row))
    .sort((a, b) => a.name.localeCompare(b.name))
}

/** The routine item's station picker: only stations that list the exercise. */
export function stationChoices(view: RowReader, exerciseId: string): Station[] {
  return stationsFor(exerciseId, stationsOf(view))
}

/** A station's name for display, including an archived one (history keeps it). */
export function stationName(view: RowReader, id: string | null | undefined): string | null {
  if (id === null || id === undefined) return null
  const row = view.readArchived('stations', id)
  return typeof row?.name === 'string' ? row.name : null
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
  deps: { newId: () => string },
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
  }
  try {
    if (editingId === null) {
      const id = deps.newId()
      engine.mutate('createStation', { id, ...fields })
      return { status: 'saved', id }
    }
    engine.mutate('updateStation', { id: editingId, patch: fields })
    return { status: 'saved', id: editingId }
  } catch (error) {
    return { status: 'failed', error }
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
