import { describe, expect, it } from 'vitest'
import { createMemoryStore } from './memory-store.ts'
import {
  applyUndoable,
  buildView,
  createMemoryReplicaStorage,
  type PendingMutation,
} from './replica.ts'
import { createTrainingTx } from './store-rules.ts'
import { storeConformance } from './testing/store-conformance.ts'

const NOW = '2026-11-30T12:00:00Z'
const id = (n: number) => `019adc00-0000-7000-8000-${String(n).padStart(12, '0')}`
const workoutRow = {
  id: id(1),
  routineId: null,
  startedAt: NOW,
  endedAt: null,
  name: null,
  note: null,
}
const setArgs = {
  id: id(2),
  workoutId: id(1),
  position: 0,
  exerciseId: 'Barbell_Bench_Press_-_Medium_Grip',
  kind: 'working',
  load: { value: 100, unit: 'kg' },
  reps: 5,
  rir: null,
  completedAt: NOW,
}
const logSet = (over: Partial<PendingMutation> = {}): PendingMutation => ({
  id: 'm1',
  name: 'logSet',
  args: setArgs,
  state: 'queued',
  appliedSeq: null,
  error: null,
  ...over,
})

function seeded() {
  const storage = createMemoryReplicaStorage()
  storage.applyChange({ id: id(1), op: 'put', table: 'workouts', row: workoutRow })
  return storage
}

storeConformance('memory replica storage', () => {
  const storage = createMemoryReplicaStorage()
  storage.applyChange({
    id: id(999),
    op: 'put',
    table: 'settings',
    row: { id: id(999), displayName: 'Tester', unit: 'kg' },
  })
  return { tx: createTrainingTx(storage, NOW), list: (table) => storage.list(table) }
})

describe('replica', () => {
  it('queued logSet is visible in view, not in base', () => {
    const storage = seeded()
    storage.enqueue(logSet())
    const { view, failed } = buildView(storage, NOW)
    expect(failed).toEqual([])
    expect(view.list('sets')).toHaveLength(1)
    expect(storage.list('sets')).toEqual([])
  })

  it('buildView never mutates base', () => {
    const storage = seeded()
    storage.enqueue(logSet())
    const before = JSON.stringify(storage.list('workouts'))
    buildView(storage, NOW)
    expect(JSON.stringify(storage.list('workouts'))).toBe(before)
    expect(storage.list('sets')).toEqual([])
    expect(storage.pending()).toHaveLength(1)
  })

  it('after applyChange with the same row and cursor past appliedSeq, the acked mutation no longer replays', () => {
    const storage = seeded()
    storage.enqueue(logSet({ state: 'acked', appliedSeq: 5 }))
    storage.setCursor(4)
    expect(buildView(storage, NOW).view.list('sets')).toHaveLength(1)
    storage.applyChange({ id: id(2), op: 'put', table: 'sets', row: { ...setArgs } })
    storage.setCursor(5)
    const { view, failed } = buildView(storage, NOW)
    expect(failed).toEqual([])
    expect(view.list('sets')).toHaveLength(1)
    expect(view.read('sets', id(2))).toEqual(setArgs)
  })

  it('remote delete of the workout makes a queued logSet fail into failed[] with code row_not_found', () => {
    const storage = seeded()
    storage.enqueue(logSet())
    storage.applyChange({ id: id(1), op: 'delete', table: 'workouts', deletedAt: NOW })
    const { view, failed } = buildView(storage, NOW)
    expect(failed).toEqual([{ id: 'm1', code: 'row_not_found' }])
    expect(view.list('sets')).toEqual([])
  })

  it('skips quarantined mutations and reports invalid args', () => {
    const storage = seeded()
    storage.enqueue(logSet({ state: 'quarantined' }))
    storage.enqueue(logSet({ id: 'm2', args: { nope: 1 } }))
    const { view, failed } = buildView(storage, NOW)
    expect(view.list('sets')).toEqual([])
    expect(failed).toEqual([{ id: 'm2', code: 'invalid' }])
  })

  it('a replay that throws a non-store error is reported as replay_error without partial writes', () => {
    const storage = seeded()
    storage.enqueue(logSet({ id: 'bad', args: undefined }))
    storage.enqueue(logSet())
    const { view, failed } = buildView(storage, NOW)
    expect(failed).toEqual([{ id: 'bad', code: 'replay_error' }])
    expect(view.list('sets')).toHaveLength(1)
  })

  it('applyChange: delete with archivedRow keeps the archived body; plain delete of absent row is ignored; put revives', () => {
    const storage = createMemoryReplicaStorage()
    const ex = { id: id(7), name: 'Old lift' }
    storage.applyChange({
      id: id(7),
      op: 'delete',
      table: 'exercises',
      deletedAt: NOW,
      archivedRow: ex,
    })
    expect(storage.get('exercises', id(7))).toMatchObject({ row: ex, deletedAt: NOW })
    expect(storage.list('exercises')).toEqual([])
    storage.applyChange({ id: id(8), op: 'delete', table: 'sets', deletedAt: NOW })
    expect(storage.get('sets', id(8))).toBeUndefined()
    storage.applyChange({ id: id(7), op: 'put', table: 'exercises', row: ex })
    expect(storage.get('exercises', id(7))).toMatchObject({ row: ex, deletedAt: null })
  })

  it('setPending replaces by id, drop removes, order is preserved', () => {
    const storage = createMemoryReplicaStorage()
    storage.enqueue(logSet({ id: 'a' }))
    storage.enqueue(logSet({ id: 'b' }))
    storage.setPending(logSet({ id: 'a', state: 'quarantined', error: 'x' }))
    expect(storage.pending().map((m) => [m.id, m.state])).toEqual([
      ['a', 'quarantined'],
      ['b', 'queued'],
    ])
    storage.drop(['a'])
    expect(storage.pending().map((m) => m.id)).toEqual(['b'])
  })

  it('resetBase clears live and deleted base rows and the cursor but keeps the queue', () => {
    const storage = seeded()
    storage.applyChange({
      id: id(7),
      op: 'delete',
      table: 'exercises',
      deletedAt: NOW,
      archivedRow: { id: id(7), name: 'Old' },
    })
    storage.setCursor(12)
    storage.enqueue(logSet())
    storage.resetBase()
    expect(storage.get('workouts', id(1))).toBeUndefined()
    expect(storage.get('exercises', id(7))).toBeUndefined()
    expect(storage.cursor()).toBe(0)
    expect(storage.pending().map((m) => m.id)).toEqual(['m1'])
  })

  it('transaction restores base, queue and cursor when fn throws', () => {
    const storage = seeded()
    storage.enqueue(logSet())
    expect(() =>
      storage.transaction(() => {
        storage.applyChange({ id: id(1), op: 'delete', table: 'workouts', deletedAt: NOW })
        storage.enqueue(logSet({ id: 'm9' }))
        storage.drop(['m1'])
        storage.setCursor(42)
        throw new Error('boom')
      }),
    ).toThrow('boom')
    expect(storage.list('workouts')).toHaveLength(1)
    expect(storage.pending().map((m) => m.id)).toEqual(['m1'])
    expect(storage.cursor()).toBe(0)
    expect(storage.transaction(() => 7)).toBe(7)
  })

  it('a failing replay mid-queue leaves no partial writes and later entries still apply', () => {
    const storage = seeded()
    storage.enqueue(logSet({ id: 'a' }))
    // Fails at validation after nothing was written, then a duplicate id, then bad args.
    storage.enqueue(logSet({ id: 'dup' }))
    storage.enqueue(logSet({ id: 'bad', args: { ...setArgs, id: id(3), workoutId: id(99) } }))
    storage.enqueue(logSet({ id: 'b', args: { ...setArgs, id: id(4), position: 1 } }))
    storage.enqueue({
      id: 'del',
      name: 'deleteWorkout',
      args: { id: id(1) },
      state: 'queued',
      appliedSeq: null,
      error: null,
    })
    storage.enqueue(logSet({ id: 'late', args: { ...setArgs, id: id(5), position: 2 } }))
    const { view, failed, overlay } = buildView(storage, NOW)
    expect(failed).toEqual([
      { id: 'dup', code: 'id_taken' },
      { id: 'bad', code: 'row_not_found' },
      { id: 'late', code: 'row_not_found' },
    ])
    expect(view.read('sets', id(3))).toBeUndefined()
    expect(overlay.get('sets', id(3))).toBeUndefined()
    expect(view.list('workouts')).toEqual([])
    expect(overlay.get('sets', id(2))?.deletedAt).toBe(NOW)
    expect(overlay.get('sets', id(4))?.deletedAt).toBe(NOW)
    // Only the successful replays logged changes: a, b, and the cascade of del (2 sets + workout).
    expect(overlay.changes()).toHaveLength(5)
  })

  it('applyUndoable restores exactly the touched keys and the change log on a throw', () => {
    const store = createMemoryStore()
    store.insert('workouts', workoutRow)
    store.insert('sets', { ...setArgs })
    store.recordChange('sets', id(2), 'put')
    const before = JSON.stringify([store.get('workouts', id(1)), store.get('sets', id(2))])
    expect(() =>
      applyUndoable(store, (backend) => {
        backend.insert('sets', { ...setArgs, id: id(3) })
        backend.recordChange('sets', id(3), 'put')
        backend.write('sets', { ...setArgs, reps: 9 })
        backend.softDelete('workouts', id(1), NOW)
        backend.recordChange('workouts', id(1), 'delete')
        throw new Error('boom')
      }),
    ).toThrow('boom')
    expect(store.get('sets', id(3))).toBeUndefined()
    expect(JSON.stringify([store.get('workouts', id(1)), store.get('sets', id(2))])).toBe(before)
    expect(store.changes()).toEqual([{ table: 'sets', id: id(2), op: 'put' }])
    expect(applyUndoable(store, (backend) => backend.list('sets').length)).toBe(1)
  })

  it('buildView stays fast with a long history and a full queue', () => {
    const storage = seeded()
    for (let n = 0; n < 5000; n++)
      storage.applyChange({
        id: id(1000 + n),
        op: 'put',
        table: 'sets',
        row: { ...setArgs, id: id(1000 + n), position: n },
      })
    for (let q = 0; q < 30; q++)
      storage.enqueue(logSet({ id: `q${q}`, args: { ...setArgs, id: id(100 + q), position: q } }))
    // core has no ambient DOM or Node types; the test runner provides a high-resolution clock.
    const clock = (globalThis as unknown as { performance: { now(): number } }).performance
    const start = clock.now()
    const { view, failed } = buildView(storage, NOW)
    const elapsed = clock.now() - start
    expect(failed).toEqual([])
    expect(view.list('sets')).toHaveLength(5030)
    // Was ~170 ms when each replay cloned the overlay; now a few ms. Generous for slow CI.
    expect(elapsed).toBeLessThan(500)
  })
})
