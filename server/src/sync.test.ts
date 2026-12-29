import type { DatabaseSync } from 'node:sqlite'
import { changeSchema } from '@mvpgym/core'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ZodError } from 'zod'
import { openDatabase } from './db.ts'
import { MAX_PUSH_CHANGES, MAX_PUSH_SCAN, pullChanges, pushMutations } from './sync.ts'

let db: DatabaseSync
const time = '2026-11-30T12:00:00Z'
const id = (n: number) => `019adc00-0000-7000-8000-${String(n).padStart(12, '0')}`
const alice = { kind: 'session' as const, userId: id(201), sessionHash: 'a' }
const bob = { kind: 'session' as const, userId: id(202), sessionHash: 'b' }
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
  rpe: null,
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
  parentId: null,
  side: null,
  group: null,
  stationId: null,
  loadMeans: null,
}
/** A settings row after an update, which writes every field with its default. */
const updatedSettings = (userId: string, displayName: string, unit = 'kg') => {
  const change = settings(userId, displayName, unit)
  return {
    ...change,
    row: {
      ...change.row,
      weekStart: 'monday',
      restSeconds: null,
      burstRestSeconds: null,
      bar: null,
      plates: null,
      nutritionTargets: {
        training: { kcal: null, proteinG: null, fiberG: null },
        rest: { kcal: null, proteinG: null, fiberG: null },
      },
      goalWeight: null,
      currentGymId: null,
      noLossTargets: false,
      profile: {
        sex: null,
        birthYear: null,
        heightCm: null,
        maxHr: null,
        injuryLast12Months: null,
        restartingRunning: null,
      },
    },
  }
}
const plan = (userId: string) => ({ table: 'plan', id: userId, op: 'put', row: { id: userId } })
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
  expect(applied.map((x) => x.appliedSeq)).toEqual([5, 6])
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
  expect(pullChanges(db, alice, 0, 10).changes).toHaveLength(4)
})
it('rejects a reused ID with a different operation before validating its arguments', () => {
  const applied = pushMutations(db, alice, [start])
  expect(() => pushMutations(db, alice, [op(101, 'deleteWorkout', {})])).toThrow(
    expect.objectContaining({ status: 409, code: 'mutation_conflict' }),
  )
  expect(pushMutations(db, alice, [start])).toEqual(applied)
})
it('rolls back an entire queue on late failure, including the cursor and receipt', () => {
  const update = op(103, 'updateSettings', { id: alice.userId, patch: { unit: 'lb' } })
  expect(() =>
    pushMutations(db, alice, [start, update, op(102, 'logSet', { ...set, exerciseId: id(77) })]),
  ).toThrow(expect.objectContaining({ status: 404, code: 'row_not_found' }))
  expect(pullChanges(db, alice, 0, 10)).toEqual({
    cursor: 2,
    hasMore: false,
    changes: [settings(alice.userId, 'Alice'), plan(alice.userId)],
  })
  expect(
    pushMutations(db, alice, [start, update, log]).map(({ appliedSeq }) => appliedSeq),
  ).toEqual([5, 6, 7])
  expect(pullChanges(db, alice, 0, 10).changes).toContainEqual(
    updatedSettings(alice.userId, 'Alice', 'lb'),
  )
})
it('keeps users isolated for parent lookup, mutation replay and pull, including reused local IDs', () => {
  pushMutations(db, alice, [start])
  expect(() => pushMutations(db, bob, [log])).toThrow()
  expect(pullChanges(db, bob, 0, 10).changes).toEqual([
    settings(bob.userId, 'Bob'),
    plan(bob.userId),
  ])
  pushMutations(db, bob, [op(101, 'startWorkout', { ...workout, note: 'B only' })])
  const page = pullChanges(db, alice, 0, 10)
  expect(page.changes).toMatchObject([
    settings(alice.userId, 'Alice'),
    plan(alice.userId),
    { table: 'workouts', row: { id: workout.id, note: null } },
  ])
  expect(JSON.stringify(page)).not.toContain('B only')
})
it('syncs independently inserted sets that share a parent and position', () => {
  const second = { ...set, id: id(3), reps: 6 }
  pushMutations(db, alice, [start])
  pushMutations(db, alice, [op(103, 'logSet', second)])
  pushMutations(db, alice, [log])

  const page = pullChanges(db, alice, 0, 10)
  expect(page.changes.filter(({ table }) => table === 'sets')).toEqual([
    { table: 'sets', op: 'put', id: second.id, row: second },
    { table: 'sets', op: 'put', id: set.id, row: set },
  ])
})
it('paginates repeated touches, emits subtree tombstones, and prevents writes to a deleted parent', () => {
  pushMutations(db, alice, [
    start,
    log,
    op(103, 'updateWorkout', { id: workout.id, patch: { note: 'new note' } }),
  ])
  const initial = pullChanges(db, alice, 0, 2)
  expect(initial).toEqual({
    cursor: 2,
    hasMore: true,
    changes: [settings(alice.userId, 'Alice'), plan(alice.userId)],
  })
  const a = pullChanges(db, alice, initial.cursor, 1)
  expect(a).toMatchObject({
    cursor: 5,
    hasMore: true,
    changes: [{ table: 'workouts', row: { note: 'new note' } }],
  })
  const b = pullChanges(db, alice, a.cursor, 1)
  expect(b).toMatchObject({
    cursor: 6,
    hasMore: true,
    changes: [{ table: 'sets', row: { load: { value: 135, unit: 'lb' } } }],
  })
  expect(pullChanges(db, alice, b.cursor, 1)).toMatchObject({ cursor: 7, hasMore: false })
  pushMutations(db, alice, [op(104, 'deleteWorkout', { id: workout.id })])
  expect(pullChanges(db, alice, 7, 10).changes).toEqual([
    { op: 'delete', table: 'sets', id: set.id, deletedAt: expect.any(String) },
    { op: 'delete', table: 'workouts', id: workout.id, deletedAt: expect.any(String) },
  ])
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
  expect(initial.changes).toEqual([settings(alice.userId, 'Alice'), plan(alice.userId)])
  const changes = [
    op(120, 'updateSettings', { id: alice.userId, patch: { displayName: ' Alicia ' } }),
    op(121, 'updateSettings', { id: alice.userId, patch: { unit: 'lb' } }),
  ]
  const receipts = pushMutations(db, alice, changes)
  expect(receipts).toEqual([
    { id: id(120), appliedSeq: 5, result: { id: alice.userId } },
    { id: id(121), appliedSeq: 6, result: { id: alice.userId } },
  ])
  expect(pushMutations(db, alice, changes)).toEqual(receipts)
  expect(pullChanges(db, alice, initial.cursor, 10)).toEqual({
    cursor: 6,
    hasMore: false,
    changes: [updatedSettings(alice.userId, 'Alicia', 'lb')],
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
  expect(pullChanges(db, alice, 0, 10).changes).toEqual([
    settings(alice.userId, 'Alice'),
    plan(alice.userId),
  ])
  expect(pullChanges(db, bob, 0, 10).changes).toEqual([
    settings(bob.userId, 'Bob'),
    plan(bob.userId),
  ])
})

it('replays signed zeros irrespective of key order and detects different values', () => {
  const negativeZero = op(102, 'logSet', { ...set, load: { value: -0, unit: 'lb' } })
  const applied = pushMutations(db, alice, [start, negativeZero])
  expect(pushMutations(db, alice, [negativeZero])).toEqual([applied[1]])
  expect(
    pushMutations(db, alice, [op(102, 'logSet', { ...set, load: { unit: 'lb', value: 0 } })]),
  ).toEqual([applied[1]])
  expect(() =>
    pushMutations(db, alice, [op(102, 'logSet', { ...set, load: { value: 1, unit: 'lb' } })]),
  ).toThrow(expect.objectContaining({ status: 409, code: 'mutation_conflict' }))
  expect(() =>
    pushMutations(db, alice, [
      op(102, 'logSet', { ...set, load: { value: 0, unit: 'lb' }, rir: JSON.parse('1e1000') }),
    ]),
  ).toThrow(ZodError)
  expect(pullChanges(db, alice, 0, 10).cursor).toBe(applied[1]?.appliedSeq)
})

it('compares normalized UUIDs while preserving case of free text', () => {
  const args = { ...workout, note: 'Training Notes' }
  const upper = { ...args, id: args.id.toUpperCase() }
  const applied = pushMutations(db, alice, [op(101, 'startWorkout', upper)])
  const stored = db
    .prepare('SELECT args FROM mutations WHERE user_id = ? AND id = ?')
    .get(alice.userId, id(101))
  expect(JSON.parse(String(stored?.args))).toEqual(args)
  expect(pushMutations(db, alice, [op(101, 'startWorkout', args)])).toEqual(applied)
  expect(() =>
    pushMutations(db, alice, [op(101, 'startWorkout', { ...args, note: 'training notes' })]),
  ).toThrow(expect.objectContaining({ status: 409, code: 'mutation_conflict' }))
})

it('gives a fresh device archived references across owner-scoped pages', () => {
  const exercise = {
    id: id(10),
    name: 'Alice custom exercise',
    equipment: 'dumbbell',
    primary: ['glutes'],
    secondary: [],
    mechanic: null,
    loadKind: 'external',
    perSide: false,
    loadMeans: 'total',
    role: null,
    instructions: ['Alice exercise instructions'],
    images: [],
  }
  const routine = { id: id(11), name: 'Alice routine', note: 'Alice routine note' }
  pushMutations(db, alice, [op(110, 'createExercise', exercise)])
  pushMutations(db, bob, [op(110, 'createExercise', { ...exercise, name: 'Bob private exercise' })])
  pushMutations(db, alice, [op(111, 'createRoutine', routine)])
  pushMutations(db, bob, [op(111, 'createRoutine', { ...routine, note: 'Bob private note' })])
  pushMutations(db, alice, [
    op(101, 'startWorkout', { ...workout, routineId: routine.id }),
    op(102, 'logSet', { ...set, exerciseId: exercise.id }),
    op(112, 'updateExercise', { id: exercise.id, patch: { name: 'Alice archived name' } }),
  ])
  pushMutations(db, bob, [
    op(113, 'deleteExercise', { id: exercise.id }),
    op(114, 'deleteRoutine', { id: routine.id }),
  ])
  pushMutations(db, alice, [
    op(113, 'deleteExercise', { id: exercise.id }),
    op(114, 'deleteRoutine', { id: routine.id }),
  ])

  function pullOneAtATime(actor: typeof alice) {
    let cursor = 0
    const changes = []
    for (;;) {
      const page = pullChanges(db, actor, cursor, 1)
      expect(page.cursor).toBeGreaterThan(cursor)
      expect(page.changes).toHaveLength(1)
      changes.push(...page.changes)
      if (!page.hasMore) return changes
      cursor = page.cursor
    }
  }

  const aliceChanges = pullOneAtATime(alice)
  const archivedExercise = {
    op: 'delete',
    table: 'exercises',
    id: exercise.id,
    deletedAt: expect.any(String),
    archivedRow: { ...exercise, name: 'Alice archived name', source: 'custom' },
  }
  const archivedRoutine = {
    op: 'delete',
    table: 'routines',
    id: routine.id,
    deletedAt: expect.any(String),
    archivedRow: routine,
  }
  expect(aliceChanges).toEqual([
    settings(alice.userId, 'Alice'),
    plan(alice.userId),
    archivedExercise,
    archivedRoutine,
    { op: 'put', table: 'workouts', id: workout.id, row: { ...workout, routineId: routine.id } },
    { op: 'put', table: 'sets', id: set.id, row: { ...set, exerciseId: exercise.id } },
    archivedExercise,
    archivedExercise,
    archivedRoutine,
  ])
  expect(JSON.stringify(aliceChanges)).not.toContain('Bob private')
  expect(JSON.stringify(pullOneAtATime(bob))).not.toContain('Alice archived name')
})

it('limits change pages by serialized UTF-8 bytes and keeps every unreturned event', () => {
  const note = '💪'.repeat(55_000)
  const expectedIds = Array.from({ length: 6 }, (_, index) => id(40 + index))
  for (const [index, rowId] of expectedIds.entries()) {
    pushMutations(db, alice, [op(140 + index, 'startWorkout', { ...workout, id: rowId, note })])
  }

  const seen = []
  let cursor = 0
  let pages = 0
  for (;;) {
    const page = pullChanges(db, alice, cursor, 250)
    expect(page.cursor).toBeGreaterThan(cursor)
    expect(Buffer.byteLength(JSON.stringify(page.changes))).toBeLessThanOrEqual(1024 * 1024)
    seen.push(...page.changes.map(({ id }) => id))
    pages++
    if (!page.hasMore) break
    cursor = page.cursor
  }
  expect(pages).toBeGreaterThan(1)
  expect(seen).toEqual([alice.userId, alice.userId, ...expectedIds])
})

it('returns an oversized first change alone and resumes with the next event', () => {
  const [large, small] = pushMutations(db, alice, [
    op(140, 'startWorkout', { ...workout, id: id(40), note: 'x'.repeat(1024 * 1024) }),
    op(141, 'startWorkout', { ...workout, id: id(41) }),
  ])
  const page = pullChanges(db, alice, 2, 250)
  expect(page.cursor).toBe(large?.appliedSeq)
  expect(page.hasMore).toBe(true)
  expect(page.changes.map(({ id }) => id)).toEqual([id(40)])
  expect(pullChanges(db, alice, page.cursor, 250)).toMatchObject({
    cursor: small?.appliedSeq,
    hasMore: false,
    changes: [{ id: id(41) }],
  })
})

it('requires archived rows for exercise tombstones', () => {
  const deleted = { table: 'sets', id: id(2), op: 'delete', deletedAt: time }
  expect(changeSchema.parse(deleted)).toEqual(deleted)
  expect(() =>
    changeSchema.parse({ table: 'exercises', id: id(3), op: 'delete', deletedAt: time }),
  ).toThrow()
})

it('rules that check a whole table see the writes made earlier in the same batch', () => {
  const exercise = (n: number) => ({
    id: id(n),
    name: `Custom ${n}`,
    equipment: 'dumbbell',
    primary: ['glutes'],
    secondary: [],
    mechanic: null,
    loadKind: 'external',
    perSide: false,
    instructions: [],
    images: [],
  })
  const item = {
    id: id(903),
    routineId: id(902),
    position: 0,
    exerciseId: id(901),
    targetSets: 3,
    reps: { min: 5, max: 8 },
    targetRir: null,
    restSeconds: null,
    progression: { kind: 'none' },
    note: null,
  }
  const inUse = expect.objectContaining({ status: 409, code: 'in_use' })
  const setup = [
    op(910, 'createExercise', exercise(900)),
    op(911, 'createExercise', exercise(901)),
    op(912, 'createRoutine', { id: id(902), name: 'R', note: null }),
    op(913, 'deleteExercise', { id: id(900) }), // reads the items while there are none
    op(914, 'addRoutineItem', item),
  ]
  expect(() =>
    pushMutations(db, alice, [...setup, op(915, 'deleteExercise', { id: id(901) })]),
  ).toThrow(inUse)
  pushMutations(db, alice, [
    ...setup,
    op(916, 'deleteRoutineItem', { id: id(903) }),
    op(917, 'deleteExercise', { id: id(901) }),
  ])
  const live = db.prepare('SELECT 1 FROM exercises WHERE id = ? AND deleted_at IS NULL')
  expect(live.get(id(901))).toBeUndefined()
})

it('a push that would change too many rows is refused whole, and works in halves', () => {
  const half = MAX_PUSH_CHANGES / 2
  const [one, two] = [id(950), id(951)]
  for (const workoutId of [one, two])
    pushMutations(db, alice, [
      op(workoutId === one ? 952 : 953, 'startWorkout', {
        id: workoutId,
        routineId: null,
        startedAt: '2026-11-30T12:00:00Z',
        endedAt: null,
        name: null,
        note: null,
        rpe: null,
      }),
    ])
  const insert = db.prepare('INSERT INTO sets(owner_id,id,body) VALUES(?,?,?)')
  db.exec('BEGIN')
  for (let n = 0; n < 2 * half; n++) {
    const setId = id(100_000 + n)
    const workoutId = n < half ? one : two
    insert.run(
      alice.userId,
      setId,
      JSON.stringify({ id: setId, workoutId, exerciseId: 'x', position: n }),
    )
  }
  db.exec('COMMIT')
  const live = db.prepare(
    'SELECT count(*) AS n FROM sets WHERE workout_id = ? AND deleted_at IS NULL',
  )
  const deletes = [op(954, 'deleteWorkout', { id: one }), op(955, 'deleteWorkout', { id: two })]
  expect(() => pushMutations(db, alice, deletes)).toThrow(
    expect.objectContaining({ status: 413, code: 'payload_too_large' }),
  )
  expect(live.get(one)?.n).toBe(half)
  for (const single of deletes) pushMutations(db, alice, [single])
  expect(live.get(one)?.n).toBe(0)
  expect(live.get(two)?.n).toBe(0)
})

it('a push that would check too many rows is refused whole, but one mutation always may', () => {
  const insert = db.prepare('INSERT INTO supplements(owner_id,id,body) VALUES(?,?,?)')
  db.exec('BEGIN')
  const many = MAX_PUSH_SCAN / 50
  for (let n = 0; n < many; n++) {
    const rowId = id(200_000 + n)
    insert.run(alice.userId, rowId, JSON.stringify({ id: rowId, name: `S${n}` }))
  }
  db.exec('COMMIT')
  const add = (n: number) =>
    op(970 + n, 'createSupplement', { id: id(300_000 + n), name: `New ${n}` })
  const batch = Array.from({ length: 100 }, (_, n) => ({ ...add(n), id: id(400_000 + n) }))
  const count = () => Number(db.prepare('SELECT count(*) AS n FROM supplements').get()?.n)
  expect(() => pushMutations(db, alice, batch)).toThrow(
    expect.objectContaining({ status: 413, code: 'payload_too_large' }),
  )
  expect(count()).toBe(many)
  pushMutations(db, alice, batch.slice(0, 1))
  expect(count()).toBe(many + 1)
})

it('the push limit does not tell a token how many rows a table it may not read has', () => {
  const insert = db.prepare('INSERT INTO weigh_ins(owner_id,id,body) VALUES(?,?,?)')
  const count = MAX_PUSH_SCAN / 25
  db.exec('BEGIN')
  for (let n = 0; n < count; n++) {
    const rowId = id(600_000 + n)
    const day = new Date(Date.UTC(1950, 0, 1 + n)).toISOString().slice(0, 10)
    insert.run(alice.userId, rowId, JSON.stringify({ id: rowId, day }))
  }
  db.exec('COMMIT')
  const scopes = ['training:read', 'proposals:write']
  const at = '2026-12-08T07:00:00Z'
  const tokenId = id(695_000)
  db.prepare(
    'INSERT INTO api_tokens(id,token_hash,user_id,name,scopes,created_at,expires_at) VALUES(?,?,?,?,?,?,?)',
  ).run(tokenId, 'hash', alice.userId, 'coach', JSON.stringify(scopes), at, at)
  const token = { kind: 'token', userId: alice.userId, tokenId, scopes } as const
  const weighIn = {
    id: id(690_000),
    day: '2026-12-08',
    load: { value: 80, unit: 'kg' },
    measuredAt: at,
    source: 'manual',
  }
  const batch = Array.from({ length: 30 }, (_, n) =>
    op(691_000 + n, 'proposeChange', {
      id: id(692_000 + n),
      title: 't',
      why: 'w',
      citation: 'c',
      changes: [{ name: 'setWeighIn', args: weighIn }],
      supersedes: null,
    }),
  )
  // Only the row limit is tested here, not the time limit.
  const clock = vi.spyOn(performance, 'now').mockReturnValue(0)
  try {
    expect(pushMutations(db, token, batch)).toHaveLength(30)
  } finally {
    clock.mockRestore()
    db.prepare('DELETE FROM weigh_ins WHERE id >= ? AND id < ?').run(id(600_000), id(690_000))
  }
})

it('a push that takes too long is refused whole, and its first mutation alone still works', () => {
  const exercise = id(500_000)
  pushMutations(db, alice, [
    op(500_001, 'createExercise', {
      id: exercise,
      name: 'Large',
      primary: [],
      secondary: [],
      equipment: 'barbell',
      mechanic: null,
      loadKind: 'external',
      perSide: false,
      instructions: Array.from({ length: 60_000 }, () => 'a'),
      images: [],
    }),
  ])
  // Each approval rewrites that exercise 20 times: 100 of them took over 8 seconds. The last
  // rewrite puts the name back, so the next proposal still finds what it was written against.
  const proposals = Array.from({ length: 100 }, (_, n) => id(510_000 + n))
  const propose = (n: number) =>
    op(520_000 + n, 'proposeChange', {
      id: proposals[n],
      title: 't',
      why: 'w',
      citation: 'c',
      changes: Array.from({ length: 20 }, (_, i) => ({
        name: 'updateExercise',
        args: { id: exercise, patch: { name: i === 19 ? 'Large' : `Name ${i}` } },
      })),
      supersedes: null,
    })
  pushMutations(db, alice, [propose(0)])
  // Proposing tries the changes out, so it costs as much as approving: the rest are copies.
  const copy = db.prepare(
    "INSERT INTO proposals(owner_id,id,body) SELECT owner_id, ?1, json_set(body, '$.id', ?1) FROM proposals WHERE id = ?2",
  )
  for (const proposal of proposals.slice(1)) copy.run(proposal, String(proposals[0]))
  const approvals = proposals.map((proposal, n) =>
    op(530_000 + n, 'decideProposal', { id: proposal, decision: 'approve' }),
  )
  const began = performance.now()
  expect(() => pushMutations(db, alice, approvals)).toThrow(
    expect.objectContaining({ status: 413, code: 'payload_too_large' }),
  )
  expect(performance.now() - began).toBeLessThan(3_000)
  const approved = () =>
    Number(
      db.prepare("SELECT count(*) AS n FROM proposals WHERE body ->> 'status' = 'approved'").get()
        ?.n,
    )
  expect(approved()).toBe(0)
  pushMutations(db, alice, approvals.slice(0, 1))
  expect(approved()).toBe(1)
})
