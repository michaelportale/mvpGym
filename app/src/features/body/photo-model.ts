// Progress photos (B6, D19): attached to finished workouts, kept on this phone only. Never synced,
// never uploaded and never part of any export. Gallery order, grouping, limits and compare live
// here; the files sit behind the PhotoFiles port.
import { dayIndex, localDate, offsetMinutesOf, type RowReader, workoutRow } from '@gym-next/core'
import type { PhotoFiles } from '../../native/photos.ts'
import { shortDate } from '../today/adjust-model.ts'
import type { Photo, PhotoStore } from './photo-store.ts'

export const MAX_PHOTOS_PER_WORKOUT = 6

const EXTENSIONS: Readonly<Record<string, string>> = {
  jpg: 'jpg',
  jpeg: 'jpg',
  png: 'png',
  gif: 'gif',
}

/**
 * The stored extension for a picked file, or null when its type is refused. Only formats the
 * picker re-encodes (so no EXIF or GPS survives) are accepted; HEIC, WebP and others are not.
 */
export function photoExtension(uri: string): string | null {
  const match = /\.([a-z0-9]+)$/i.exec(uri)
  return match?.[1] === undefined ? null : (EXTENSIONS[match[1].toLowerCase()] ?? null)
}

interface WorkoutTimes {
  startedAt: string
  endedAt: string | null
}

function finishedWorkouts(view: RowReader): Map<string, WorkoutTimes> {
  const map = new Map<string, WorkoutTimes>()
  for (const raw of view.list('workouts')) {
    const w = workoutRow.parse(raw)
    if (w.endedAt !== null) map.set(w.id, w)
  }
  return map
}

const localDay = (iso: string) => localDate(iso, offsetMinutesOf(iso) ?? 0)

export interface PhotoGroup {
  day: string
  date: string
  photos: Photo[]
}

/**
 * Every photo of a live finished workout, newest day first, same-day ties by the later workout
 * (then the later photo), grouped by date.
 */
export function gallery(view: RowReader, photos: readonly Photo[]): PhotoGroup[] {
  const workouts = finishedWorkouts(view)
  const startMs = (p: Photo) => Date.parse(workouts.get(p.workoutId)?.startedAt ?? '') || 0
  const sorted = photos
    .filter((p) => workouts.has(p.workoutId))
    .sort((a, b) => {
      if (a.day !== b.day) return a.day < b.day ? 1 : -1
      const byWorkout = startMs(b) - startMs(a)
      return byWorkout !== 0 ? byWorkout : b.addedAtMs - a.addedAtMs
    })
  const groups: PhotoGroup[] = []
  for (const photo of sorted) {
    const last = groups.at(-1)
    if (last !== undefined && last.day === photo.day) last.photos.push(photo)
    else groups.push({ day: photo.day, date: shortDate(photo.day), photos: [photo] })
  }
  return groups
}

/** Whole days between two local days, in either order. */
export function daysBetween(a: string, b: string): number {
  const ia = dayIndex(a)
  const ib = dayIndex(b)
  if (ia === null || ib === null) throw new RangeError(`invalid day: ${ia === null ? a : b}`)
  return Math.abs(ia - ib)
}

export interface PhotoDeps {
  files: PhotoFiles
  store: PhotoStore
  newId: () => string
  nowMs: () => number
}

export type AddPhoto =
  | { status: 'added'; photo: Photo }
  | { status: 'cancelled' }
  | { status: 'refused'; reason: string }
  | { status: 'failed'; error: unknown }

/** Picks a photo and keeps a copy for a finished workout (at most six per workout). */
export async function addPhoto(
  view: RowReader,
  workoutId: string,
  deps: PhotoDeps,
): Promise<AddPhoto> {
  const workout = finishedWorkouts(view).get(workoutId)
  if (workout === undefined)
    return { status: 'refused', reason: 'Finish the workout before adding photos.' }
  if (deps.store.list().filter((p) => p.workoutId === workoutId).length >= MAX_PHOTOS_PER_WORKOUT)
    return {
      status: 'refused',
      reason: `A workout holds at most ${MAX_PHOTOS_PER_WORKOUT} photos.`,
    }
  let file: string | null = null
  let picked: Awaited<ReturnType<PhotoFiles['pick']>> = null
  try {
    picked = await deps.files.pick()
    if (picked === null) return { status: 'cancelled' }
    const extension = photoExtension(picked.uri)
    if (extension === null)
      return { status: 'refused', reason: 'That file type is not supported. Pick a photo.' }
    const id = deps.newId()
    const name = `${id}.${extension}`
    file = name
    await deps.files.keep(picked.uri, name)
    const photo: Photo = {
      id,
      workoutId,
      day: localDay(workout.startedAt),
      file: name,
      width: picked.width,
      height: picked.height,
      addedAtMs: deps.nowMs(),
    }
    deps.store.add(photo)
    return { status: 'added', photo }
  } catch (error) {
    if (file !== null) removeFile(deps.files, file)
    return { status: 'failed', error }
  } finally {
    if (picked !== null) deps.files.discard(picked.uri)
  }
}

/** A file that will not delete is harmless; a failure here must never hide the real outcome. */
function removeFile(files: PhotoFiles, name: string): void {
  try {
    files.remove(name)
  } catch {
    // Left behind on the phone; nothing points at it.
  }
}

/**
 * Removes the photo and deletes its file from the phone (resolved by name, so it is found). The
 * index row goes first: a leftover file is harmless, a row pointing at nothing is not.
 */
export function deletePhoto(id: string, deps: Pick<PhotoDeps, 'files' | 'store'>): void {
  const photo = deps.store.get(id)
  if (photo === null) return
  deps.store.remove(id)
  removeFile(deps.files, photo.file)
}

/**
 * Photos whose workout no longer exists (deleted here or by an agent; undo recreates a workout
 * under new ids, so they never re-link). The gallery hides them; this lists them for removal.
 */
export function orphanPhotos(view: RowReader, photos: readonly Photo[]): Photo[] {
  return photos
    .filter((p) => view.read('workouts', p.workoutId) === undefined)
    .sort((a, b) => b.addedAtMs - a.addedAtMs)
}

/** A workout's photos, oldest first. */
export function photosOf(photos: readonly Photo[], workoutId: string): Photo[] {
  return photos.filter((p) => p.workoutId === workoutId).sort((a, b) => a.addedAtMs - b.addedAtMs)
}

export interface CompareView {
  before: Photo
  after: Photo
  beforeLabel: string
  afterLabel: string
  between: string
}

/** Before is always the earlier photo, whichever was picked first. */
export function compareView(a: Photo, b: Photo): CompareView {
  const aFirst = a.day < b.day || (a.day === b.day && a.addedAtMs <= b.addedAtMs)
  const before = aFirst ? a : b
  const after = aFirst ? b : a
  const days = daysBetween(before.day, after.day)
  return {
    before,
    after,
    beforeLabel: `Before · ${shortDate(before.day)}`,
    afterLabel: `After · ${shortDate(after.day)}`,
    between: days === 0 ? 'Same day' : `${days} ${days === 1 ? 'day' : 'days'} apart`,
  }
}
