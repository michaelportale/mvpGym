import { createTrainingTx, type PendingMutation } from '@gym-next/core'
import { describe, expect, it } from 'vitest'
import { replicaConformance } from '../../../core/src/testing/replica-conformance.ts'
import { storeConformance } from '../../../core/src/testing/store-conformance.ts'
import { nodeSqlDb } from './node-sql-db.ts'
import { createSqliteReplica } from './sqlite-replica.ts'

const NOW = '2026-11-30T12:00:00Z'
const id = (n: number) => `019adc00-0000-7000-8000-${String(n).padStart(12, '0')}`
const BENCH = 'Barbell_Bench_Press_-_Medium_Grip'
const workoutRow = {
  id: id(1),
  routineId: null,
  startedAt: NOW,
  endedAt: null,
  name: null,
  note: null,
}
const entry = (n: number): PendingMutation => ({
  id: `m${n}`,
  name: 'logSet',
  args: { id: id(n) },
  state: 'queued',
  appliedSeq: null,
  error: null,
})

storeConformance('sqlite replica', () => {
  const storage = createSqliteReplica(nodeSqlDb(':memory:'))
  storage.applyChange({
    id: id(999),
    op: 'put',
    table: 'settings',
    row: { id: id(999), displayName: 'Tester', unit: 'kg' },
  })
  storage.applyChange({ id: id(999), op: 'put', table: 'plan', row: { id: id(999) } })
  return { tx: createTrainingTx(storage, NOW), list: (table) => storage.list(table) }
})

replicaConformance('sqlite replica', () => createSqliteReplica(nodeSqlDb(':memory:')))

describe('sqlite replica', () => {
  it('reopening a database from an older app creates tables synced since', () => {
    const db = nodeSqlDb(':memory:')
    createSqliteReplica(db)
    db.exec('DROP TABLE row_supplements') // as if written before supplements synced
    const replica = createSqliteReplica(db)
    expect(replica.list('supplements')).toEqual([])
  })

  it('sees a catalogue exercise with no exercises row, and only live own exercises', () => {
    const storage = createSqliteReplica(nodeSqlDb(':memory:'))
    expect(storage.exerciseVisible(BENCH)).toBe(true)
    expect(storage.exerciseVisible(id(5))).toBe(false)
    storage.applyChange({ id: id(5), op: 'put', table: 'exercises', row: { id: id(5) } })
    expect(storage.exerciseVisible(id(5))).toBe(true)
    storage.applyChange({
      id: id(5),
      op: 'delete',
      table: 'exercises',
      deletedAt: NOW,
      archivedRow: { id: id(5) },
    })
    expect(storage.exerciseVisible(id(5))).toBe(false)
  })

  it('pending keeps enqueue order across reopen', () => {
    const db = nodeSqlDb(':memory:')
    const first = createSqliteReplica(db)
    for (const n of [3, 1, 2]) first.enqueue(entry(n))
    first.drop(['m1'])
    first.setPending({ ...entry(3), state: 'acked', appliedSeq: 7 })
    const reopened = createSqliteReplica(db)
    reopened.enqueue(entry(4))
    expect(reopened.pending()).toEqual([
      { ...entry(3), state: 'acked', appliedSeq: 7 },
      entry(2),
      entry(4),
    ])
  })

  it('applyChange delete then put revives the row', () => {
    const storage = createSqliteReplica(nodeSqlDb(':memory:'))
    storage.applyChange({ id: id(1), op: 'put', table: 'workouts', row: workoutRow })
    storage.applyChange({ id: id(1), op: 'delete', table: 'workouts', deletedAt: NOW })
    expect(storage.list('workouts')).toEqual([])
    const revived = { ...workoutRow, name: 'Back' }
    storage.applyChange({ id: id(1), op: 'put', table: 'workouts', row: revived })
    expect(storage.get('workouts', id(1))).toEqual({ row: revived, deletedAt: null })
    expect(storage.list('workouts')).toEqual([revived])
  })

  it('cursor, history and user id persist across reopen', () => {
    const db = nodeSqlDb(':memory:')
    const first = createSqliteReplica(db)
    first.setCursor(42)
    first.setHistoryId('history-a')
    first.setUserId('user-a')
    first.applyChange({ id: id(1), op: 'put', table: 'workouts', row: workoutRow })
    const reopened = createSqliteReplica(db)
    expect(reopened.cursor()).toBe(42)
    expect(reopened.historyId()).toBe('history-a')
    expect(reopened.userId()).toBe('user-a')
    expect(reopened.list('workouts')).toEqual([workoutRow])
  })

  it('a nested transaction that throws rolls back only its own writes', () => {
    const storage = createSqliteReplica(nodeSqlDb(':memory:'))
    storage.transaction(() => {
      storage.setCursor(1)
      expect(() =>
        storage.transaction(() => {
          storage.setCursor(2)
          throw new Error('inner')
        }),
      ).toThrow('inner')
      expect(storage.cursor()).toBe(1)
      storage.setHistoryId('kept')
    })
    expect(storage.cursor()).toBe(1)
    expect(storage.historyId()).toBe('kept')
  })

  it('lists live children by position, then id', () => {
    const storage = createSqliteReplica(nodeSqlDb(':memory:'))
    const set = (n: number, position: number) => ({ id: id(n), workoutId: id(1), position })
    storage.applyChange({ id: id(1), op: 'put', table: 'workouts', row: workoutRow })
    for (const [n, position] of [
      [12, 1],
      [11, 1],
      [10, 0],
      [13, 2],
    ] as const)
      storage.applyChange({ id: id(n), op: 'put', table: 'sets', row: set(n, position) })
    storage.applyChange({ id: id(13), op: 'delete', table: 'sets', deletedAt: NOW })
    storage.applyChange({
      id: id(14),
      op: 'put',
      table: 'sets',
      row: { ...set(14, 0), workoutId: id(2) },
    })
    expect(storage.liveChildIds('sets', id(1))).toEqual([id(10), id(11), id(12)])
  })
})
