import { describe, expect, it } from 'vitest'
import { createMemoryPhotoFiles } from '../../native/photos.ts'
import { nodeSqlDb } from '../../storage/node-sql-db.ts'
import { history, newId, onDb } from '../train/train-fixtures.ts'
import {
  addPhoto,
  compareView,
  daysBetween,
  deletePhoto,
  gallery,
  MAX_PHOTOS_PER_WORKOUT,
  photoExtension,
} from './photo-model.ts'
import { createPhotoStore } from './photo-store.ts'

/** Synthetic pixel dimensions of a picked photo. */
const [w, h] = [300, 400]
const DIMS = { width: w, height: h }
const picked = (name = 'pick.jpg') => ({ uri: `file:///tmp/${name}`, ...DIMS })

function setup() {
  const s = onDb()
  const store = createPhotoStore(s.db)
  const files = createMemoryPhotoFiles()
  let clock = 1_900_000_000_000
  const deps = { files, store, newId, nowMs: () => clock++ }
  return { ...s, store, files, deps }
}

describe('progress photos (D19, phone only)', () => {
  it('gallery lists every still newest first with same-day ties by the later workout', async () => {
    const { engine, files, deps } = setup()
    const older = history(engine, null, [], '2026-12-01')
    const early = history(engine, null, [], '2026-12-03')
    const late = history(engine, null, [], '2026-12-03')
    engine.mutate('updateWorkout', {
      id: late,
      patch: { startedAt: '2026-12-03T20:00:00+01:00', endedAt: '2026-12-03T21:00:00+01:00' },
    })
    for (const w of [older, late, early]) {
      files.next = picked()
      expect((await addPhoto(engine.view(), w, deps)).status).toBe('added')
    }
    const groups = gallery(engine.view(), deps.store.list())
    expect(groups.map((g) => g.day)).toEqual(['2026-12-03', '2026-12-01'])
    expect(groups[0]?.photos.map((p) => p.workoutId)).toEqual([late, early])
    expect(groups[0]?.date).toBe('Thu 3 Dec')
  })

  it('gallery groups consecutive same-date photos', async () => {
    const { engine, files, deps } = setup()
    const w = history(engine, null, [], '2026-12-02')
    files.next = picked()
    await addPhoto(engine.view(), w, deps)
    await addPhoto(engine.view(), w, deps)
    const groups = gallery(engine.view(), deps.store.list())
    expect(groups).toHaveLength(1)
    expect(groups[0]?.photos).toHaveLength(2)
  })

  it('gallery is empty with no workouts or no photos', async () => {
    const { engine, store } = setup()
    expect(gallery(engine.view(), store.list())).toEqual([])
    history(engine, null, [], '2026-12-02')
    expect(gallery(engine.view(), store.list())).toEqual([])
  })

  it('daysBetween counts whole days in either order', () => {
    expect(daysBetween('2026-11-01', '2026-12-01')).toBe(30)
    expect(daysBetween('2026-12-01', '2026-11-01')).toBe(30)
    expect(daysBetween('2026-12-01', '2026-12-01')).toBe(0)
  })

  it('a workout accepts at most six photos', async () => {
    const { engine, files, deps } = setup()
    const w = history(engine, null, [], '2026-12-02')
    files.next = picked()
    for (let i = 0; i < MAX_PHOTOS_PER_WORKOUT; i++)
      expect((await addPhoto(engine.view(), w, deps)).status).toBe('added')
    expect(await addPhoto(engine.view(), w, deps)).toEqual({
      status: 'refused',
      reason: 'A workout holds at most 6 photos.',
    })
    expect(files.files.size).toBe(MAX_PHOTOS_PER_WORKOUT)
  })

  it('a photo on a deleted workout leaves the gallery', async () => {
    const { engine, files, deps } = setup()
    const w = history(engine, null, [], '2026-12-02')
    files.next = picked()
    await addPhoto(engine.view(), w, deps)
    engine.mutate('deleteWorkout', { id: w })
    expect(gallery(engine.view(), deps.store.list())).toEqual([])
  })

  it('only a finished workout takes photos; a cancelled pick or failed copy stores nothing', async () => {
    const { engine, files, deps } = setup()
    const w = history(engine, null, [], '2026-12-02')
    files.next = null
    expect(await addPhoto(engine.view(), w, deps)).toEqual({ status: 'cancelled' })
    files.next = new Error('picker')
    expect((await addPhoto(engine.view(), w, deps)).status).toBe('failed')
    files.next = picked()
    files.failKeep = true
    expect((await addPhoto(engine.view(), w, deps)).status).toBe('failed')
    files.next = picked('pick.heic')
    files.failKeep = false
    expect(await addPhoto(engine.view(), w, deps)).toEqual({
      status: 'refused',
      reason: 'That file type is not supported. Pick a photo.',
    })
    expect(await addPhoto(engine.view(), 'not-a-workout', deps)).toEqual({
      status: 'refused',
      reason: 'Finish the workout before adding photos.',
    })
    expect(deps.store.list()).toEqual([])
    expect(files.files.size).toBe(0)
  })

  it('deleting a photo deletes its file', async () => {
    const { engine, files, deps } = setup()
    const w = history(engine, null, [], '2026-12-02')
    files.next = picked('pick.PNG')
    const added = await addPhoto(engine.view(), w, deps)
    if (added.status !== 'added') throw new Error('not added')
    expect(added.photo.path.endsWith('.png')).toBe(true)
    expect(files.files.has(added.photo.path)).toBe(true)
    deletePhoto(added.photo.id, deps)
    expect(files.files.size).toBe(0)
    expect(deps.store.list()).toEqual([])
  })

  it('compare puts before on the earlier photo and counts the days between', async () => {
    const { engine, files, deps } = setup()
    const a = history(engine, null, [], '2026-11-01')
    const b = history(engine, null, [], '2026-12-01')
    files.next = picked()
    await addPhoto(engine.view(), b, deps)
    await addPhoto(engine.view(), a, deps)
    const [later, earlier] = deps.store.list().sort((x, y) => (x.day < y.day ? 1 : -1))
    if (later === undefined || earlier === undefined) throw new Error('missing')
    const view = compareView(later, earlier)
    expect(view.before.id).toBe(earlier.id)
    expect(view.after.id).toBe(later.id)
    expect(view.between).toBe('30 days apart')
    expect(compareView(earlier, earlier).between).toBe('Same day')
  })

  it('photos survive a reopen of the phone database', async () => {
    const db = nodeSqlDb(':memory:')
    const store = createPhotoStore(db)
    store.add({
      id: 'p1',
      workoutId: 'w1',
      day: '2026-12-01',
      path: 'file:///x.jpg',
      ...DIMS,
      addedAtMs: 5,
    })
    expect(createPhotoStore(db).list()).toHaveLength(1)
  })

  it('accepts only re-encoded stills: jpeg, png and gif', () => {
    expect(photoExtension('file:///a/b.JPG')).toBe('jpg')
    expect(photoExtension('file:///a/b.jpeg')).toBe('jpg')
    expect(photoExtension('file:///a/b.png')).toBe('png')
    expect(photoExtension('file:///a/b.gif')).toBe('gif')
    expect(photoExtension('file:///a/b.heic')).toBeNull()
    expect(photoExtension('file:///a/b.webp')).toBeNull()
    expect(photoExtension('file:///a/b')).toBeNull()
  })
})
