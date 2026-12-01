import type { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { openDatabase } from './db.ts'
import { pullChanges, pushMutations } from './sync.ts'

let db: DatabaseSync
const time = '2026-11-30T12:00:00Z'
const id = (n: number) => `019adc00-0000-7000-8000-${String(n).padStart(12, '0')}`
const alice = { userId: id(201), sessionHash: 'a' }
const bob = { userId: id(202), sessionHash: 'b' }
const settings = (userId: string, displayName: string, unit = 'kg') => ({
  table: 'settings',
  id: userId,
  op: 'put',
  row: { id: userId, displayName, unit },
})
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
  for (const [actor, login, displayName] of [
    [alice, 'private-alice-login', 'Alice'],
    [bob, 'private-bob-login', 'Bob'],
  ] as const)
    db.prepare('INSERT INTO users(id,login,display_name,unit,created_at) VALUES(?,?,?,?,?)').run(
      actor.userId,
      login,
      displayName,
      'kg',
      time,
    )
})
afterEach(() => db?.close())
it('replays identical mutation receipts after reordered keys and rejects conflicting reuse', () => {
  const applied = pushMutations(db, alice, [start, log])
  expect(applied.map((x) => x.appliedSeq)).toEqual([3, 4])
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
  expect(pullChanges(db, alice, 0, 10).changes).toHaveLength(3)
})
it('rolls back an entire queue on late failure, including the cursor and receipt', () => {
  const update = op(103, 'updateSettings', { id: alice.userId, patch: { unit: 'lb' } })
  expect(() =>
    pushMutations(db, alice, [start, update, op(102, 'logSet', { ...set, exerciseId: id(77) })]),
  ).toThrow(expect.objectContaining({ status: 404, code: 'row_not_found' }))
  expect(pullChanges(db, alice, 0, 10)).toEqual({
    cursor: 1,
    hasMore: false,
    changes: [settings(alice.userId, 'Alice')],
  })
  expect(
    pushMutations(db, alice, [start, update, log]).map(({ appliedSeq }) => appliedSeq),
  ).toEqual([3, 4, 5])
  expect(pullChanges(db, alice, 0, 10).changes).toContainEqual(
    settings(alice.userId, 'Alice', 'lb'),
  )
})
it('keeps users isolated for parent lookup, mutation replay and pull, including reused local IDs', () => {
  pushMutations(db, alice, [start])
  expect(() => pushMutations(db, bob, [log])).toThrow()
  expect(pullChanges(db, bob, 0, 10).changes).toEqual([settings(bob.userId, 'Bob')])
  pushMutations(db, bob, [op(101, 'startWorkout', { ...workout, note: 'B only' })])
  const page = pullChanges(db, alice, 0, 10)
  expect(page.changes).toMatchObject([
    settings(alice.userId, 'Alice'),
    { table: 'workouts', row: { id: workout.id, note: null } },
  ])
  expect(JSON.stringify(page)).not.toContain('B only')
})
it('paginates repeated touches, emits subtree tombstones, and prevents writes to a deleted parent', () => {
  pushMutations(db, alice, [
    start,
    log,
    op(103, 'updateWorkout', { id: workout.id, patch: { note: 'new note' } }),
  ])
  const initial = pullChanges(db, alice, 0, 1)
  expect(initial).toEqual({
    cursor: 1,
    hasMore: true,
    changes: [settings(alice.userId, 'Alice')],
  })
  const a = pullChanges(db, alice, initial.cursor, 1)
  expect(a).toMatchObject({
    cursor: 3,
    hasMore: true,
    changes: [{ table: 'workouts', row: { note: 'new note' } }],
  })
  const b = pullChanges(db, alice, a.cursor, 1)
  expect(b).toMatchObject({
    cursor: 4,
    hasMore: true,
    changes: [{ table: 'sets', row: { load: { value: 135, unit: 'lb' } } }],
  })
  expect(pullChanges(db, alice, b.cursor, 1)).toMatchObject({ cursor: 5, hasMore: false })
  pushMutations(db, alice, [op(104, 'deleteWorkout', { id: workout.id })])
  expect(pullChanges(db, alice, 5, 10).changes).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ op: 'delete', table: 'sets', id: set.id }),
      expect.objectContaining({ op: 'delete', table: 'workouts', id: workout.id }),
    ]),
  )
  expect(() => pushMutations(db, alice, [op(105, 'logSet', { ...set, id: id(3) })])).toThrow()
  expect(() => pushMutations(db, alice, [op(106, 'startWorkout', workout)])).toThrow()
})

it('syncs initial settings and owner patches without exposing auth data', () => {
  db.prepare('INSERT INTO credentials (user_id, password_hash) VALUES (?, ?)').run(
    alice.userId,
    'private-password-hash',
  )
  db.prepare(
    'INSERT INTO sessions (token_hash, user_id, device, expires_at, created_at) VALUES (?, ?, ?, ?, ?)',
  ).run('private-session-hash', alice.userId, 'Private device', '2026-12-30T12:00:00Z', time)

  const initial = pullChanges(db, alice, 0, 10)
  expect(initial.changes).toEqual([settings(alice.userId, 'Alice')])
  const changes = [
    op(120, 'updateSettings', { id: alice.userId, patch: { displayName: ' Alicia ' } }),
    op(121, 'updateSettings', { id: alice.userId, patch: { unit: 'lb' } }),
  ]
  const receipts = pushMutations(db, alice, changes)
  expect(receipts).toEqual([
    { id: id(120), appliedSeq: 3, result: { id: alice.userId } },
    { id: id(121), appliedSeq: 4, result: { id: alice.userId } },
  ])
  expect(pushMutations(db, alice, changes)).toEqual(receipts)
  expect(pullChanges(db, alice, initial.cursor, 10)).toEqual({
    cursor: 4,
    hasMore: false,
    changes: [settings(alice.userId, 'Alicia', 'lb')],
  })
  expect(
    db
      .prepare('SELECT login, display_name, unit, created_at FROM users WHERE id=?')
      .get(alice.userId),
  ).toEqual({
    login: 'private-alice-login',
    display_name: 'Alicia',
    unit: 'lb',
    created_at: time,
  })
})

it('hides another account’s settings from updates and pull', () => {
  expect(() =>
    pushMutations(db, alice, [
      op(120, 'updateSettings', { id: bob.userId, patch: { unit: 'lb' } }),
    ]),
  ).toThrow(expect.objectContaining({ status: 404, code: 'row_not_found' }))
  expect(pullChanges(db, alice, 0, 10).changes).toEqual([settings(alice.userId, 'Alice')])
  expect(pullChanges(db, bob, 0, 10).changes).toEqual([settings(bob.userId, 'Bob')])
})
