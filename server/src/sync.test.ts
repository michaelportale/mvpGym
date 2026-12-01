import type { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { openDatabase } from './db.ts'
import { pullChanges, pushMutations } from './sync.ts'

let db: DatabaseSync
const alice = { userId: 'alice', sessionHash: 'a' }
const bob = { userId: 'bob', sessionHash: 'b' }
const time = '2026-11-30T12:00:00Z'
const id = (n: number) => '019adc00-0000-7000-8000-' + String(n).padStart(12, '0')
const workout = {
  id: id(1),
  routineId: null,
  startedAt: time,
  endedAt: null,
  name: null,
  note: null,
}
const set = {
  id: id(2),
  workoutId: id(1),
  position: 0,
  exerciseId: 'Barbell_Bench_Press_-_Medium_Grip',
  kind: 'working',
  load: { value: 135, unit: 'lb' },
  reps: 5,
  rir: null,
  completedAt: time,
}
const op = (n: number, name: string, args: object) => ({ id: id(n), name, args })
const start = op(101, 'startWorkout', workout)
const log = op(102, 'logSet', set)
beforeEach(() => {
  db = openDatabase(':memory:')
  for (const { userId } of [alice, bob])
    db.prepare('INSERT INTO users(id,login,display_name,unit,created_at) VALUES(?,?,?,?,?)').run(
      userId,
      userId,
      userId,
      'kg',
      time,
    )
})
afterEach(() => db?.close())
it('replays identical mutation receipts after reordered keys and rejects conflicting reuse', () => {
  const applied = pushMutations(db, alice, [start, log])
  expect(applied.map((x) => x.appliedSeq)).toEqual([1, 2])
  expect(
    pushMutations(db, alice, [
      op(101, 'startWorkout', {
        note: null,
        ...Object.fromEntries(Object.entries(workout).reverse()),
      }),
      log,
    ]),
  ).toEqual(applied)
  expect(() =>
    pushMutations(db, alice, [op(101, 'startWorkout', { ...workout, note: 'different' })]),
  ).toThrow()
  expect(pullChanges(db, alice, 0, 10).changes).toHaveLength(2)
})
it('rolls back an entire queue on late failure, including the cursor and receipt', () => {
  expect(() =>
    pushMutations(db, alice, [start, op(102, 'logSet', { ...set, exerciseId: id(77) })]),
  ).toThrow()
  expect(pullChanges(db, alice, 0, 10)).toEqual({ cursor: 0, hasMore: false, changes: [] })
  expect(pushMutations(db, alice, [start, log])).toHaveLength(2)
})
it('keeps users isolated for parent lookup, mutation replay and pull, including reused local IDs', () => {
  pushMutations(db, alice, [start])
  expect(() => pushMutations(db, bob, [log])).toThrow()
  expect(pullChanges(db, bob, 0, 10).changes).toEqual([])
  pushMutations(db, bob, [op(101, 'startWorkout', { ...workout, note: 'B only' })])
  const page = pullChanges(db, alice, 0, 10)
  expect(page.changes).toMatchObject([{ table: 'workouts', row: { id: workout.id, note: null } }])
  expect(JSON.stringify(page)).not.toContain('B only')
})
it('paginates repeated touches, emits subtree tombstones, and prevents writes to a deleted parent', () => {
  pushMutations(db, alice, [
    start,
    log,
    op(103, 'updateWorkout', { id: workout.id, patch: { note: 'new note' } }),
  ])
  const a = pullChanges(db, alice, 0, 1)
  expect(a).toMatchObject({
    cursor: 1,
    hasMore: true,
    changes: [{ table: 'workouts', row: { note: 'new note' } }],
  })
  const b = pullChanges(db, alice, a.cursor, 1)
  expect(b).toMatchObject({
    cursor: 2,
    hasMore: true,
    changes: [{ table: 'sets', row: { load: { value: 135, unit: 'lb' } } }],
  })
  expect(pullChanges(db, alice, b.cursor, 1)).toMatchObject({ cursor: 3, hasMore: false })
  pushMutations(db, alice, [op(104, 'deleteWorkout', { id: workout.id })])
  expect(pullChanges(db, alice, 3, 10).changes).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ op: 'delete', table: 'sets', id: set.id }),
      expect.objectContaining({ op: 'delete', table: 'workouts', id: workout.id }),
    ]),
  )
  expect(() => pushMutations(db, alice, [op(105, 'logSet', { ...set, id: id(3) })])).toThrow()
  expect(() => pushMutations(db, alice, [op(106, 'startWorkout', workout)])).toThrow()
})
