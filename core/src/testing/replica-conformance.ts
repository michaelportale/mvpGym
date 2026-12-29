import { describe, expect, it } from 'vitest'
import type { PendingMutation, ReplicaStorage } from '../replica.ts'
import type { TrainingTable } from '../training-mutations.ts'

const T = '2026-11-30T12:00:00Z'
const id = (n: number) => `019adc00-0000-7000-8000-${String(n).padStart(12, '0')}`
const workoutRow = {
  id: id(1),
  routineId: null,
  startedAt: T,
  endedAt: null,
  name: null,
  note: null,
}
const entry = (over: Partial<PendingMutation> = {}): PendingMutation => ({
  id: 'm1',
  name: 'logSet',
  args: { id: id(2) },
  state: 'queued',
  appliedSeq: null,
  error: null,
  ...over,
})

/** Only the RowState fields; a backend may carry extra bookkeeping on what `get` returns. */
const stateOf = (storage: ReplicaStorage, table: TrainingTable, rowId: string) => {
  const found = storage.get(table, rowId)
  return found && { row: found.row, deletedAt: found.deletedAt }
}

/**
 * Runs the replica-specific storage contract (queue, cursor, base changes, reset, transactions)
 * against any `ReplicaStorage`. Row rules are covered by `storeConformance`.
 */
export function replicaConformance(name: string, makeStorage: () => ReplicaStorage): void {
  describe(`replica conformance: ${name}`, () => {
    it('keeps enqueue order and hands out copies, never live references', () => {
      const storage = makeStorage()
      const a = entry({ id: 'a', args: { id: id(2), nested: { reps: 5 } } })
      storage.enqueue(a)
      storage.enqueue(entry({ id: 'b' }))
      a.state = 'acked'
      ;(a.args as { nested: { reps: number } }).nested.reps = 99
      const [first] = storage.pending()
      expect(storage.pending().map((m) => m.id)).toEqual(['a', 'b'])
      expect(first).toMatchObject({ state: 'queued', args: { nested: { reps: 5 } } })
      if (!first) throw new Error('queue is empty')
      first.state = 'quarantined'
      ;(first.args as { nested: { reps: number } }).nested.reps = 42
      expect(storage.pending()[0]).toMatchObject({ state: 'queued', args: { nested: { reps: 5 } } })
    })

    it('setPending replaces by id in place and drop removes', () => {
      const storage = makeStorage()
      for (const n of ['a', 'b', 'c']) storage.enqueue(entry({ id: n }))
      storage.setPending(entry({ id: 'b', state: 'acked', appliedSeq: 4 }))
      storage.setPending(entry({ id: 'a', state: 'quarantined', error: 'x' }))
      expect(storage.pending().map((m) => [m.id, m.state, m.appliedSeq, m.error])).toEqual([
        ['a', 'quarantined', null, 'x'],
        ['b', 'acked', 4, null],
        ['c', 'queued', null, null],
      ])
      storage.drop(['a', 'c', 'missing'])
      expect(storage.pending().map((m) => m.id)).toEqual(['b'])
    })

    it('starts at cursor 0 and keeps the cursor it is given', () => {
      const storage = makeStorage()
      expect(storage.cursor()).toBe(0)
      storage.setCursor(17)
      expect(storage.cursor()).toBe(17)
    })

    it('applies put, delete, archived delete, revive and a tombstone for an unseen delete', () => {
      const storage = makeStorage()
      storage.applyChange({ id: id(1), op: 'put', table: 'workouts', row: workoutRow })
      expect(stateOf(storage, 'workouts', id(1))).toEqual({ row: workoutRow, deletedAt: null })
      expect(storage.list('workouts')).toEqual([workoutRow])
      storage.applyChange({ id: id(1), op: 'delete', table: 'workouts', deletedAt: T })
      expect(stateOf(storage, 'workouts', id(1))).toEqual({ row: workoutRow, deletedAt: T })
      expect(storage.list('workouts')).toEqual([])

      const ex = { id: id(7), name: 'Old lift' }
      storage.applyChange({
        id: id(7),
        op: 'delete',
        table: 'exercises',
        deletedAt: T,
        archivedRow: ex,
      })
      expect(stateOf(storage, 'exercises', id(7))).toEqual({ row: ex, deletedAt: T })
      expect(storage.list('exercises')).toEqual([])
      storage.applyChange({ id: id(7), op: 'put', table: 'exercises', row: ex })
      expect(stateOf(storage, 'exercises', id(7))).toEqual({ row: ex, deletedAt: null })

      // The server deleted a row this replica never saw: it leaves a tombstone, not a live row.
      storage.applyChange({ id: id(8), op: 'delete', table: 'sets', deletedAt: T })
      expect(stateOf(storage, 'sets', id(8))).toEqual({ row: { id: id(8) }, deletedAt: T })
      expect(storage.list('sets')).toEqual([])
    })

    it('resetBase clears live and soft-deleted rows and the cursor but keeps the queue', () => {
      const storage = makeStorage()
      storage.applyChange({ id: id(1), op: 'put', table: 'workouts', row: workoutRow })
      storage.applyChange({
        id: id(7),
        op: 'delete',
        table: 'exercises',
        deletedAt: T,
        archivedRow: { id: id(7), name: 'Old' },
      })
      storage.setCursor(12)
      storage.enqueue(entry({ state: 'acked', appliedSeq: 9 }))
      storage.resetBase()
      expect(storage.get('workouts', id(1))).toBeUndefined()
      expect(storage.get('exercises', id(7))).toBeUndefined()
      expect(storage.list('workouts')).toEqual([])
      expect(storage.cursor()).toBe(0)
      expect(storage.pending()).toEqual([entry({ state: 'acked', appliedSeq: 9 })])
    })

    it('transaction returns the result, and on a throw restores base, queue and cursor', () => {
      const storage = makeStorage()
      storage.applyChange({ id: id(1), op: 'put', table: 'workouts', row: workoutRow })
      storage.enqueue(entry())
      expect(storage.historyId()).toBeNull()
      storage.setHistoryId('before')
      storage.setCursor(3)
      expect(() =>
        storage.transaction(() => {
          storage.applyChange({ id: id(1), op: 'delete', table: 'workouts', deletedAt: T })
          storage.applyChange({ id: id(9), op: 'put', table: 'sets', row: { id: id(9) } })
          storage.enqueue(entry({ id: 'm9' }))
          storage.setPending(entry({ state: 'acked', appliedSeq: 4 }))
          storage.drop(['m1'])
          storage.setHistoryId('after')
          storage.setCursor(42)
          storage.setUserId('someone-else')
          throw new Error('boom')
        }),
      ).toThrow('boom')
      expect(stateOf(storage, 'workouts', id(1))).toEqual({ row: workoutRow, deletedAt: null })
      expect(storage.get('sets', id(9))).toBeUndefined()
      expect(storage.pending()).toEqual([entry()])
      expect(storage.historyId()).toBe('before')
      expect(storage.cursor()).toBe(3)
      expect(storage.userId()).toBeNull()
      expect(storage.transaction(() => 7)).toBe(7)
      storage.transaction(() => storage.setCursor(5))
      expect(storage.cursor()).toBe(5)
    })

    it('remembers which build skipped something, and rolls that back with a transaction', () => {
      const storage = makeStorage()
      expect(storage.skippedBy()).toBeNull()
      storage.setSkippedBy('1.0 (1)')
      expect(storage.skippedBy()).toBe('1.0 (1)')
      expect(() =>
        storage.transaction(() => {
          storage.setSkippedBy(null)
          throw new Error('boom')
        }),
      ).toThrow('boom')
      expect(storage.skippedBy()).toBe('1.0 (1)')
      storage.setSkippedBy(null)
      expect(storage.skippedBy()).toBeNull()
    })

    it('starts unbound, keeps the user id it is given, and keeps it through resetBase', () => {
      const storage = makeStorage()
      expect(storage.userId()).toBeNull()
      storage.setUserId('user-a')
      expect(storage.userId()).toBe('user-a')
      storage.setCursor(4)
      storage.resetBase()
      expect(storage.userId()).toBe('user-a')
    })
  })
}
