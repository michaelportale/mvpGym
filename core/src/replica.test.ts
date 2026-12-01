import { describe, expect, it } from 'vitest'
import { buildView, createMemoryReplicaStorage, type PendingMutation } from './replica.ts'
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
})
