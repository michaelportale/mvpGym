// Gyms (step 3b): the places you train. A station belongs to one gym or to none (any gym); the
// current gym is the one chosen on Train, or the only one. Writes go through createGym,
// updateGym, deleteGym and updateSettings.
import { gymRow, type RowReader, type SyncEngine, stationsByGym } from '@gym-next/core'
import { currentGymOf, type Station, stationsOf } from './stations-model.ts'

export { currentGymOf }

export type Gym = ReturnType<typeof gymRow.parse>

export interface GymForm {
  name: string
  note: string
}

/** Live gyms, by name. */
export function gymsOf(view: RowReader): Gym[] {
  return view
    .list('gyms')
    .map((row) => gymRow.parse(row))
    .sort((a, b) => a.name.localeCompare(b.name))
}

export function gymName(view: RowReader, id: string | null | undefined): string | null {
  if (id === null || id === undefined) return null
  const row = view.read('gyms', id)
  return typeof row?.name === 'string' ? row.name : null
}

/** The Train gym switcher's rows. */
export function gymChoices(view: RowReader): { id: string; name: string; current: boolean }[] {
  const current = currentGymOf(view)
  return gymsOf(view).map(({ id, name }) => ({ id, name, current: id === current }))
}

export interface StationGroup {
  /** Null for the one group shown when no gym exists. */
  title: string | null
  gymId: string | null
  stations: Station[]
}

/** Plan, Stations: stations by gym, the current gym first, then stations at no gym. */
export function stationGroups(view: RowReader): StationGroup[] {
  const gyms = gymsOf(view)
  return stationsByGym(stationsOf(view), gyms, currentGymOf(view)).map(({ gym, stations }) => ({
    title: gym?.name ?? (gyms.length === 0 ? null : 'Any gym'),
    gymId: gym?.id ?? null,
    stations,
  }))
}

export function gymForm(gym: Gym): GymForm {
  return { name: gym.name, note: gym.note ?? '' }
}

export function checkGym(form: GymForm): { name?: string; note?: string } {
  const errors: { name?: string; note?: string } = {}
  const name = form.name.trim()
  if (name === '') errors.name = 'Enter a name.'
  else if (name.length > 80) errors.name = 'Keep the name to 80 characters.'
  if (form.note.trim().length > 500) errors.note = 'Keep the note to 500 characters.'
  return errors
}

export function saveGym(
  engine: SyncEngine,
  form: GymForm,
  editingId: string | null,
  deps: { newId: () => string },
):
  | { status: 'saved'; id: string }
  | { status: 'invalid'; errors: ReturnType<typeof checkGym> }
  | { status: 'failed'; error: unknown } {
  const errors = checkGym(form)
  if (Object.keys(errors).length > 0) return { status: 'invalid', errors }
  const fields = { name: form.name.trim(), note: form.note.trim() === '' ? null : form.note.trim() }
  try {
    if (editingId === null) {
      const id = deps.newId()
      engine.mutate('createGym', { id, ...fields })
      return { status: 'saved', id }
    }
    engine.mutate('updateGym', { id: editingId, patch: fields })
    return { status: 'saved', id: editingId }
  } catch (error) {
    return { status: 'failed', error }
  }
}

/** Deletes the gym; its stations stay and count at every gym. */
export function deleteGym(
  engine: SyncEngine,
  id: string,
): { status: 'saved' } | { status: 'failed'; error: unknown } {
  try {
    engine.mutate('deleteGym', { id })
    return { status: 'saved' }
  } catch (error) {
    return { status: 'failed', error }
  }
}

/** Train's gym switcher: the gym you are at now. */
export function chooseGym(
  engine: SyncEngine,
  gymId: string,
): { status: 'saved' } | { status: 'failed'; error: unknown } {
  try {
    const settingsId = engine.view().list('settings')[0]?.id
    if (settingsId === undefined) throw new RangeError('no settings row')
    engine.mutate('updateSettings', { id: settingsId, patch: { currentGymId: gymId } })
    return { status: 'saved' }
  } catch (error) {
    return { status: 'failed', error }
  }
}
