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
  orphanPhotos,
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
    expect(added.photo.file).toBe(`${added.photo.id}.png`)
    expect(files.files.has(added.photo.file)).toBe(true)
    deletePhoto(added.photo.id, deps)
    expect(files.files.size).toBe(0)
    expect(deps.store.list()).toEqual([])
  })

  it('a file that cannot be deleted still removes the photo row and does not throw', async () => {
    const { engine, files, deps } = setup()
    const w = history(engine, null, [], '2026-12-02')
    files.next = picked()
    const added = await addPhoto(engine.view(), w, deps)
    if (added.status !== 'added') throw new Error('not added')
    files.failRemove = true
    expect(() => deletePhoto(added.photo.id, deps)).not.toThrow()
    expect(deps.store.list()).toEqual([])
  })

  it('a failed copy that also cannot clean up its file still resolves failed', async () => {
    const { engine, files, deps } = setup()
    const w = history(engine, null, [], '2026-12-02')
    files.next = picked()
    files.failKeep = true
    files.failRemove = true
    expect((await addPhoto(engine.view(), w, deps)).status).toBe('failed')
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
      file: 'x.jpg',
      ...DIMS,
      addedAtMs: 5,
    })
    expect(createPhotoStore(db).list()).toHaveLength(1)
  })

  it('keeps only the file name, so a moved app container still finds and deletes the file', async () => {
    const { engine, files, deps } = setup()
    const w = history(engine, null, [], '2026-12-02')
    files.next = picked()
    const added = await addPhoto(engine.view(), w, deps)
    if (added.status !== 'added') throw new Error('not added')
    expect(added.photo.file).not.toContain('/')
    expect(deps.store.get(added.photo.id)?.file).toBe(added.photo.file)
    // The container moves: the same name now resolves under a new documents folder.
    files.root = 'file:///moved-container/progress-photos/'
    expect(files.uriOf(added.photo.file)).toBe(
      `file:///moved-container/progress-photos/${added.photo.file}`,
    )
    deletePhoto(added.photo.id, deps)
    expect(files.files.size).toBe(0)
  })

  it('migrates rows that stored an absolute URI to the bare file name', () => {
    const db = nodeSqlDb(':memory:')
    createPhotoStore(db)
    db.run(
      'INSERT INTO local_photos (id, workout_id, day, path, width, height, added_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      'p1',
      'w1',
      '2026-12-01',
      'file:///var/mobile/Containers/Data/Application/OLD/Documents/progress-photos/p1.jpg',
      w,
      h,
      5,
    )
    const store = createPhotoStore(db)
    expect(store.get('p1')?.file).toBe('p1.jpg')
    expect(createPhotoStore(db).get('p1')?.file).toBe('p1.jpg')
  })

  it("deletes the picker's temporary copy once the photo is kept, refused or failed", async () => {
    const { engine, files, deps } = setup()
    const w = history(engine, null, [], '2026-12-02')
    files.next = picked('a.jpg')
    await addPhoto(engine.view(), w, deps)
    files.next = picked('b.heic')
    await addPhoto(engine.view(), w, deps)
    files.next = picked('c.jpg')
    files.failKeep = true
    await addPhoto(engine.view(), w, deps)
    expect([...files.discarded]).toEqual([
      'file:///tmp/a.jpg',
      'file:///tmp/b.heic',
      'file:///tmp/c.jpg',
    ])
  })

  it('lists photos whose workout was deleted, so they can still be removed', async () => {
    const { engine, files, deps } = setup()
    const kept = history(engine, null, [], '2026-12-01')
    const gone = history(engine, null, [], '2026-12-02')
    files.next = picked()
    await addPhoto(engine.view(), kept, deps)
    await addPhoto(engine.view(), gone, deps)
    expect(orphanPhotos(engine.view(), deps.store.list())).toEqual([])
    engine.mutate('deleteWorkout', { id: gone })
    const orphans = orphanPhotos(engine.view(), deps.store.list())
    expect(orphans.map((p) => p.workoutId)).toEqual([gone])
    for (const p of orphans) deletePhoto(p.id, deps)
    expect(files.files.size).toBe(1)
    expect(deps.store.list().map((p) => p.workoutId)).toEqual([kept])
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
