import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import {
  assembleWorkouts,
  cardioSessionRow,
  goalRow,
  gymRow,
  planRow,
  planRuns,
  planVersionRow,
  proposalRow,
  settingsRow,
  stationRow,
} from '@mvpgym/core'
import { afterEach, expect, it } from 'vitest'
import {
  migrate,
  openDatabase,
  openExistingDatabase,
  SCHEMA_VERSION,
  schemaVersion,
  transaction,
} from './db.ts'
import { pullChanges, pushMutations } from './sync.ts'

const dirs: string[] = []
function path() {
  const dir = mkdtempSync(join(tmpdir(), 'gym-db-'))
  dirs.push(dir)
  return join(dir, 'data.db')
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})
it('upgrades a version-zero database once and preserves its rows on reopen', () => {
  const file = path()
  const old = new DatabaseSync(file)
  old.exec("CREATE TABLE sentinel (value TEXT); INSERT INTO sentinel VALUES ('keep')")
  old.close()
  for (let i = 0; i < 2; i++) {
    const db = openDatabase(file)
    try {
      expect(schemaVersion(db)).toBe(SCHEMA_VERSION)
      expect(db.prepare('SELECT value FROM sentinel').get()?.value).toBe('keep')
      expect(
        db.prepare('SELECT count(*) AS n FROM exercises WHERE owner_id IS NULL').get()?.n,
      ).toBe(678)
      expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([])
    } finally {
      db.close()
    }
  }
})
it('openExistingDatabase opens the file that is there, for writing, and never makes or migrates one', () => {
  const missing = path()
  expect(() => openExistingDatabase(missing)).toThrow(
    expect.objectContaining({ status: 404, code: 'database_not_found' }),
  )
  expect(existsSync(missing)).toBe(false)

  const older = path()
  const seed = new DatabaseSync(older)
  transaction(seed, () => migrate(seed, SCHEMA_VERSION - 1))
  seed.close()
  const db = openExistingDatabase(older)
  try {
    // Left as found: checking the version is the caller's job, on this same handle.
    expect(schemaVersion(db)).toBe(SCHEMA_VERSION - 1)
    expect(db.prepare('PRAGMA foreign_keys').get()).toEqual({ foreign_keys: 1 })
    expect(db.prepare('PRAGMA busy_timeout').get()).toEqual({ timeout: 5000 })
    db.exec('BEGIN IMMEDIATE; COMMIT') // a read-only handle refuses this
  } finally {
    db.close()
  }
  const after = new DatabaseSync(older, { readOnly: true })
  try {
    expect(schemaVersion(after)).toBe(SCHEMA_VERSION - 1)
  } finally {
    after.close()
  }
})
it('openExistingDatabase opens the file the server would, when a symlink comes before ".."', () => {
  // alt/current -> ../real/sub, so alt/current/../active.db is real/active.db to the filesystem
  // (and to the server), though the text of the path reads as alt/active.db.
  const root = dirname(path())
  for (const folder of ['real/sub', 'alt']) mkdirSync(join(root, folder), { recursive: true })
  symlinkSync('../real/sub', join(root, 'alt/current'))
  for (const file of ['real/active.db', 'alt/active.db']) openDatabase(join(root, file)).close()
  // Written out, not joined: path.join would fold the ".." away before anything saw it.
  const asConfigured = `${root}/alt/current/../active.db`

  const server = new DatabaseSync(asConfigured)
  server.exec('CREATE TABLE opened_by_server (x)')
  server.close()
  const operator = openExistingDatabase(asConfigured)
  try {
    expect(
      operator.prepare("SELECT name FROM sqlite_master WHERE name LIKE 'opened_by_%'").all(),
    ).toEqual([{ name: 'opened_by_server' }])
  } finally {
    operator.close()
  }
  // A missing file behind the same kind of path is still only "not found", and makes nothing.
  expect(() => openExistingDatabase(`${root}/alt/current/../typo.db`)).toThrow(
    expect.objectContaining({ code: 'database_not_found' }),
  )
  expect(existsSync(join(root, 'real/typo.db'))).toBe(false)
  expect(existsSync(join(root, 'alt/typo.db'))).toBe(false)
})
it('refuses a database from a newer version', () => {
  const file = path()
  const old = new DatabaseSync(file)
  old.exec(`PRAGMA user_version=${SCHEMA_VERSION + 1}`)
  old.close()
  expect(() => openDatabase(file)).toThrow(/version/i)
})
it('rolls back the whole migration if a table already conflicts', () => {
  const file = path()
  const old = new DatabaseSync(file)
  old.exec('CREATE TABLE changes (sentinel TEXT)')
  old.close()
  expect(() => openDatabase(file)).toThrow()
  const reopened = new DatabaseSync(file)
  try {
    expect(schemaVersion(reopened)).toBe(0)
    expect(reopened.prepare("SELECT name FROM sqlite_master WHERE type='table'").all()).toEqual([
      { name: 'changes' },
    ])
  } finally {
    reopened.close()
  }
})

const T = '2026-11-30T12:00:00Z'
const uid = (n: number) => `019adc00-0000-7000-8000-${String(n).padStart(12, '0')}`
const BENCH = 'Barbell_Bench_Press_-_Medium_Grip'

/** A database left at schema v1 with rows in the v1 shapes. */
function seedV1(file: string) {
  const db = new DatabaseSync(file)
  db.exec('PRAGMA foreign_keys = ON')
  transaction(db, () => migrate(db, 1))
  const user = db.prepare(
    'INSERT INTO users(id,login,display_name,unit,created_at) VALUES(?,?,?,?,?)',
  )
  user.run(uid(1), 'first-login', 'First', 'kg', T)
  user.run(uid(2), 'second-login', 'Second', 'lb', T)
  const row = (table: string, owner: string, body: Record<string, unknown> & { id: string }) =>
    db
      .prepare(`INSERT INTO ${table}(owner_id,id,body) VALUES(?,?,?)`)
      .run(owner, body.id, JSON.stringify(body))
  row('routines', uid(1), { id: uid(10), name: 'Push', note: null })
  row('routine_items', uid(1), {
    id: uid(11),
    routineId: uid(10),
    position: 0,
    exerciseId: BENCH,
    targetSets: 3,
    reps: { min: 5, max: 8 },
    targetRir: null,
    restSeconds: null,
    progression: { kind: 'none' },
    note: null,
  })
  row('workouts', uid(1), {
    id: uid(12),
    routineId: uid(10),
    startedAt: T,
    endedAt: null,
    name: null,
    note: null,
  })
  row('sets', uid(1), {
    id: uid(13),
    workoutId: uid(12),
    position: 0,
    exerciseId: BENCH,
    kind: 'working',
    load: { value: 100, unit: 'kg' },
    reps: 5,
    rir: null,
    completedAt: T,
  })
  db.close()
}

it('migration v1 to v2 keeps every existing row and adds the v2 tables', () => {
  const file = path()
  seedV1(file)
  const db = openDatabase(file)
  try {
    expect(schemaVersion(db)).toBe(SCHEMA_VERSION)
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([])
    const bodies = (table: string) =>
      db
        .prepare(`SELECT body FROM ${table} WHERE owner_id=? ORDER BY id`)
        .all(uid(1))
        .map(({ body }) => JSON.parse(String(body)))
    const [workout] = assembleWorkouts(bodies('workouts'), bodies('sets'))
    expect(workout?.sets[0]).toMatchObject({ reps: 5, parentId: null, side: null })
    expect(bodies('routine_items')).toHaveLength(1)
    expect(settingsRow.parse(bodies('settings')[0])).toMatchObject({
      id: uid(1),
      displayName: 'First',
      unit: 'kg',
      weekStart: 'monday',
    })
    expect(planRow.parse(bodies('plan')[0])).toMatchObject({ id: uid(1), mode: 'none' })
    for (const table of ['stations', 'weigh_ins', 'measurements', 'nutrition_days', 'supplements'])
      expect(bodies(table)).toEqual([])

    // Both existing users get their plan row in the change feed, after their settings.
    const actor = { kind: 'session' as const, userId: uid(2), sessionHash: 'test' }
    const page = pullChanges(db, actor, 0, 250)
    expect(page.changes.map(({ table }) => table)).toEqual(['settings', 'plan'])
  } finally {
    db.close()
  }
})

it('stores v2 settings fields in preferences and keeps the v1 columns in step', () => {
  const file = path()
  seedV1(file)
  const db = openDatabase(file)
  try {
    const actor = { kind: 'session' as const, userId: uid(1), sessionHash: 'test' }
    pushMutations(db, actor, [
      {
        id: uid(30),
        name: 'updateSettings',
        args: { id: uid(1), patch: { unit: 'lb', weekStart: 'sunday' } },
      },
    ])
    expect(db.prepare('SELECT unit, preferences FROM users WHERE id=?').get(uid(1))).toEqual({
      unit: 'lb',
      preferences: expect.stringContaining('"weekStart":"sunday"'),
    })
    const page = pullChanges(db, actor, 0, 250)
    const settings = page.changes.find(({ table }) => table === 'settings')
    expect(settings).toMatchObject({ op: 'put', row: { unit: 'lb', weekStart: 'sunday' } })
  } finally {
    db.close()
  }
})

it('a user from the previous schema keeps their settings and syncs a goal weight (D17)', () => {
  const file = path()
  seedV1(file)
  const db = openDatabase(file)
  try {
    const actor = { kind: 'session' as const, userId: uid(1), sessionHash: 'test' }
    const settingsOf = () => {
      const change = pullChanges(db, actor, 0, 250).changes.findLast(
        ({ table }) => table === 'settings',
      )
      return change?.op === 'put' ? change : undefined
    }
    expect(settingsRow.parse(settingsOf()?.row)).toMatchObject({
      displayName: 'First',
      unit: 'kg',
      goalWeight: null,
    })
    pushMutations(db, actor, [
      {
        id: uid(31),
        name: 'updateSettings',
        args: { id: uid(1), patch: { goalWeight: { value: 78, unit: 'kg' } } },
      },
    ])
    expect(settingsOf()).toMatchObject({
      op: 'put',
      row: { displayName: 'First', goalWeight: { value: 78, unit: 'kg' } },
    })
    pushMutations(db, actor, [
      { id: uid(32), name: 'updateSettings', args: { id: uid(1), patch: { goalWeight: null } } },
    ])
    expect(settingsOf()?.row).toMatchObject({ goalWeight: null })
  } finally {
    db.close()
  }
})

it('allows one live row per owner and day in the per-day tables', () => {
  const db = openDatabase(path())
  try {
    db.prepare('INSERT INTO users(id,login,display_name,unit,created_at) VALUES(?,?,?,?,?)').run(
      uid(1),
      'only-login',
      'Only',
      'kg',
      T,
    )
    db.prepare('INSERT INTO users(id,login,display_name,unit,created_at) VALUES(?,?,?,?,?)').run(
      uid(2),
      'other-login',
      'Other',
      'kg',
      T,
    )
    const insert = (owner: string, id: string) =>
      db
        .prepare('INSERT INTO weigh_ins(owner_id,id,body) VALUES(?,?,?)')
        .run(owner, id, JSON.stringify({ id, day: '2026-11-30' }))
    insert(uid(1), uid(10))
    expect(() => insert(uid(1), uid(11))).toThrow(/UNIQUE/)
    insert(uid(2), uid(12))
    db.prepare('UPDATE weigh_ins SET deleted_at=? WHERE id=?').run(T, uid(10))
    insert(uid(1), uid(13))
  } finally {
    db.close()
  }
})

it('migration v2 to v3 keeps every existing row and adds the agent, audit and vault tables', () => {
  const file = path()
  seedV1(file)
  const v2 = new DatabaseSync(file)
  v2.exec('PRAGMA foreign_keys = ON')
  transaction(v2, () => migrate(v2, 2))
  v2.prepare(
    'INSERT INTO sessions(token_hash,user_id,device,expires_at,created_at) VALUES(?,?,?,?,?)',
  ).run('h'.repeat(64), uid(1), 'phone', '2027-01-01T00:00:00.000Z', T)
  v2.prepare(
    'INSERT INTO mutations(user_id,id,name,args,applied_seq,result) VALUES(?,?,?,?,?,?)',
  ).run(uid(1), uid(40), 'updateRoutine', '{}', 1, '{"id":null}')
  v2.close()

  const db = openDatabase(file)
  try {
    expect(schemaVersion(db)).toBe(SCHEMA_VERSION)
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([])
    expect(db.prepare('SELECT count(*) AS n FROM sets WHERE owner_id=?').get(uid(1))?.n).toBe(1)
    expect(db.prepare('SELECT disabled_at FROM users WHERE id=?').get(uid(1))).toEqual({
      disabled_at: null,
    })
    expect(db.prepare('SELECT device, last_used_at FROM sessions').get()).toEqual({
      device: 'phone',
      last_used_at: null,
    })
    expect(
      db.prepare('SELECT actor_kind, token_id, applied_at, reverted_at FROM mutations').get(),
    ).toEqual({ actor_kind: 'session', token_id: null, applied_at: null, reverted_at: null })
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table'")
      .all()
      .map(({ name }) => name)
    const added = ['api_tokens', 'mutation_effects', 'audit_events', 'whoop_tokens']
    expect(tables).toEqual(expect.arrayContaining(added))
    for (const table of added)
      expect(db.prepare(`SELECT count(*) AS n FROM ${table}`).get()?.n).toBe(0)
    expect(() =>
      db.prepare('UPDATE mutations SET actor_kind=? WHERE id=?').run('robot', uid(40)),
    ).toThrow(/CHECK/)
  } finally {
    db.close()
  }
})

it('migration v3 to v4 keeps every existing row and adds the friends tables', () => {
  const file = path()
  seedV1(file)
  const v3 = new DatabaseSync(file)
  v3.exec('PRAGMA foreign_keys = ON')
  transaction(v3, () => migrate(v3, 3))
  v3.prepare(
    'INSERT INTO api_tokens(id,token_hash,user_id,name,scopes,created_at,expires_at) VALUES(?,?,?,?,?,?,?)',
  ).run(uid(50), 'h'.repeat(64), uid(1), 'coach', '["training:read"]', T, '2027-01-01T00:00:00Z')
  v3.close()

  const db = openDatabase(file)
  try {
    expect(schemaVersion(db)).toBe(SCHEMA_VERSION)
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([])
    expect(db.prepare('SELECT count(*) AS n FROM sets WHERE owner_id=?').get(uid(1))?.n).toBe(1)
    expect(db.prepare('SELECT name FROM api_tokens').get()).toEqual({ name: 'coach' })
    for (const table of ['friendships', 'friend_cards', 'friend_codes'])
      expect(db.prepare(`SELECT count(*) AS n FROM ${table}`).get()?.n).toBe(0)
    const friendship = db.prepare(
      'INSERT INTO friendships(id,user_a,user_b,created_at) VALUES(?,?,?,?)',
    )
    // One row per pair, stored low id first, never with yourself.
    expect(() => friendship.run(uid(60), uid(2), uid(1), T)).toThrow(/CHECK/)
    expect(() => friendship.run(uid(60), uid(1), uid(1), T)).toThrow(/CHECK/)
    friendship.run(uid(60), uid(1), uid(2), T)
    expect(() => friendship.run(uid(61), uid(1), uid(2), T)).toThrow(/UNIQUE/)
    expect(() =>
      db
        .prepare('INSERT INTO friend_cards(user_id,card,computed_at) VALUES(?,?,?)')
        .run(uid(1), 'x', T),
    ).toThrow(/CHECK/)
  } finally {
    db.close()
  }
})

it('migration v4 to v5 keeps every mutation and adds a nullable reason', () => {
  const file = path()
  seedV1(file)
  const v4 = new DatabaseSync(file)
  v4.exec('PRAGMA foreign_keys = ON')
  transaction(v4, () => migrate(v4, 4))
  v4.prepare(
    'INSERT INTO api_tokens(id,token_hash,user_id,name,scopes,created_at,expires_at) VALUES(?,?,?,?,?,?,?)',
  ).run(uid(50), 'h'.repeat(64), uid(1), 'coach', '["training:write"]', T, '2027-01-01T00:00:00Z')
  v4.prepare(`
    INSERT INTO mutations(user_id,id,name,args,applied_seq,result,actor_kind,token_id,applied_at)
    VALUES(?,?,?,?,?,?,?,?,?)
  `).run(uid(1), uid(40), 'updateRoutine', '{"id":"x"}', 1, '{"id":null}', 'token', uid(50), T)
  v4.close()

  const db = openDatabase(file)
  try {
    expect(schemaVersion(db)).toBe(SCHEMA_VERSION)
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([])
    expect(db.prepare('SELECT count(*) AS n FROM sets WHERE owner_id=?').get(uid(1))?.n).toBe(1)
    expect(
      db.prepare('SELECT name, args, actor_kind, token_id, reason FROM mutations').get(),
    ).toEqual({
      name: 'updateRoutine',
      args: '{"id":"x"}',
      actor_kind: 'token',
      token_id: uid(50),
      reason: null,
    })
    const setReason = db.prepare('UPDATE mutations SET reason=? WHERE id=?')
    setReason.run('Deload week', uid(40))
    expect(() => setReason.run('', uid(40))).toThrow(/CHECK/)
    expect(() => setReason.run('x'.repeat(281), uid(40))).toThrow(/CHECK/)
    setReason.run('x'.repeat(280), uid(40))
  } finally {
    db.close()
  }
})

it('a fresh database has the reason column', () => {
  const db = openDatabase(path())
  try {
    expect(schemaVersion(db)).toBe(SCHEMA_VERSION)
    const columns = db
      .prepare('PRAGMA table_info(mutations)')
      .all()
      .map((c) => ({ name: c.name, notnull: c.notnull }))
    expect(columns).toContainEqual({ name: 'reason', notnull: 0 })
  } finally {
    db.close()
  }
})

/**
 * A v5 database: user 1 has two live stations and an archived one; user 2 has only an archived
 * one, which earns no gym.
 */
function seedV5WithStations(file: string) {
  seedV1(file)
  const db = new DatabaseSync(file)
  db.exec('PRAGMA foreign_keys = ON')
  transaction(db, () => migrate(db, 5))
  const station = (id: string, name: string) => ({
    id,
    name,
    maker: null,
    model: null,
    equipment: 'machine',
    exerciseIds: [BENCH],
    loadConvention: 'perSide',
  })
  const add = db.prepare('INSERT INTO stations(owner_id,id,body,deleted_at) VALUES(?,?,?,?)')
  add.run(uid(1), uid(20), JSON.stringify(station(uid(20), 'Hammer row')), null)
  add.run(uid(1), uid(21), JSON.stringify(station(uid(21), 'Leg press')), null)
  add.run(uid(1), uid(22), JSON.stringify(station(uid(22), 'Sold rack')), T)
  add.run(uid(2), uid(23), JSON.stringify(station(uid(23), 'Old cable')), T)
  db.close()
}

it('migration v5 to v6 gives a user with stations one gym and points their live stations at it', () => {
  const file = path()
  seedV5WithStations(file)
  const before = new DatabaseSync(file)
  const cursor = Number(before.prepare('SELECT max(seq) AS seq FROM changes').get()?.seq)
  const rowsBefore = before.prepare('SELECT count(*) AS n FROM sets').get()?.n
  before.close()

  const actor = (n: number) => ({ kind: 'session' as const, userId: uid(n), sessionHash: 'test' })
  const db = openDatabase(file)
  try {
    expect(schemaVersion(db)).toBe(SCHEMA_VERSION)
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([])
    expect(db.prepare('SELECT count(*) AS n FROM sets').get()?.n).toBe(rowsBefore)

    const gyms = db.prepare('SELECT owner_id, id, body, deleted_at FROM gyms').all()
    expect(gyms).toHaveLength(1)
    const gymId = String(gyms[0]?.id)
    expect(gyms[0]).toMatchObject({ owner_id: uid(1), deleted_at: null })
    expect(gymRow.parse(JSON.parse(String(gyms[0]?.body)))).toEqual({
      id: gymId,
      name: 'My gym',
      note: null,
    })

    const stations = db
      .prepare('SELECT id, body FROM stations ORDER BY id')
      .all()
      .map((row) => stationRow.parse(JSON.parse(String(row.body))))
    // Live stations move to the gym with every other field as it was; the archived one is left.
    expect(stations.map(({ id, name, gymId: gym }) => [id, name, gym])).toEqual([
      [uid(20), 'Hammer row', gymId],
      [uid(21), 'Leg press', gymId],
      [uid(22), 'Sold rack', null],
      [uid(23), 'Old cable', null],
    ])
    expect(stations.every((s) => s.loadConvention === 'perSide')).toBe(true)

    // The owner's devices learn of it on their next pull: the gym first, then its stations.
    const pulled = pullChanges(db, actor(1), cursor, 10).changes
    expect(pulled.map((change) => `${change.op} ${change.table} ${change.id}`)).toEqual([
      `put gyms ${gymId}`,
      `put stations ${uid(20)}`,
      `put stations ${uid(21)}`,
    ])
    expect(pullChanges(db, actor(2), cursor, 10).changes).toEqual([])
    // Settings are untouched: with one gym it is the current gym without being chosen.
    const settings = db.prepare('SELECT body FROM settings WHERE id=?').get(uid(1))
    expect(settingsRow.parse(JSON.parse(String(settings?.body))).currentGymId).toBeNull()
  } finally {
    db.close()
  }

  // Reopening does not run it again.
  const again = openDatabase(file)
  try {
    expect(again.prepare('SELECT count(*) AS n FROM gyms').get()?.n).toBe(1)
  } finally {
    again.close()
  }
})

it('migration v5 to v6 creates no gym and no change for a database without stations', () => {
  const file = path()
  seedV1(file)
  const v5 = new DatabaseSync(file)
  v5.exec('PRAGMA foreign_keys = ON')
  transaction(v5, () => migrate(v5, 5))
  const cursor = Number(v5.prepare('SELECT max(seq) AS seq FROM changes').get()?.seq)
  v5.close()

  const db = openDatabase(file)
  try {
    expect(schemaVersion(db)).toBe(SCHEMA_VERSION)
    expect(db.prepare('SELECT count(*) AS n FROM gyms').get()?.n).toBe(0)
    expect(Number(db.prepare('SELECT max(seq) AS seq FROM changes').get()?.seq)).toBe(cursor)
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([])
  } finally {
    db.close()
  }
})

const TABLE_COUNTS = ['users', 'workouts', 'sets', 'stations', 'gyms', 'changes', 'mutations']
const counts = (db: DatabaseSync) =>
  TABLE_COUNTS.map((table) => db.prepare(`SELECT count(*) AS n FROM ${table}`).get()?.n)

it('migration v6 to v7 adds an empty goals table and touches nothing else on a populated database', () => {
  const file = path()
  seedV5WithStations(file)
  const v6 = new DatabaseSync(file)
  v6.exec('PRAGMA foreign_keys = ON')
  transaction(v6, () => migrate(v6, 6))
  expect(schemaVersion(v6)).toBe(6)
  const before = counts(v6)
  const bodies = v6.prepare('SELECT body FROM stations ORDER BY id').all()
  v6.close()

  const actor = { kind: 'session' as const, userId: uid(1), sessionHash: 'test' }
  const db = openDatabase(file)
  try {
    expect(schemaVersion(db)).toBe(SCHEMA_VERSION)
    expect(db.prepare('SELECT count(*) AS n FROM goals').get()?.n).toBe(0)
    // No row and no change-feed entry is added or altered, so no device re-pulls anything.
    expect(counts(db)).toEqual(before)
    expect(db.prepare('SELECT body FROM stations ORDER BY id').all()).toEqual(bodies)
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([])

    // The new table takes a goal, owner-scoped like every other.
    const goal = { id: uid(40), kind: 'base', ceilingMiles: 25 }
    pushMutations(db, actor, [{ id: uid(41), name: 'createGoal', args: goal }])
    const stored = db.prepare('SELECT owner_id, body, deleted_at FROM goals').all()
    expect(stored).toHaveLength(1)
    expect(stored[0]).toMatchObject({ owner_id: uid(1), deleted_at: null })
    expect(goalRow.parse(JSON.parse(String(stored[0]?.body)))).toMatchObject(goal)
    const other = { kind: 'session' as const, userId: uid(2), sessionHash: 'test' }
    expect(pullChanges(db, other, 0, 250).changes.filter((c) => c.table === 'goals')).toEqual([])
  } finally {
    db.close()
  }
})

it('migration v6 to v7 adds an empty goals table to a database with no training data', () => {
  const file = path()
  seedV1(file)
  const v6 = new DatabaseSync(file)
  v6.exec('PRAGMA foreign_keys = ON')
  transaction(v6, () => migrate(v6, 6))
  const before = counts(v6)
  v6.close()

  const db = openDatabase(file)
  try {
    expect(schemaVersion(db)).toBe(SCHEMA_VERSION)
    expect(db.prepare('SELECT count(*) AS n FROM goals').get()?.n).toBe(0)
    expect(counts(db)).toEqual(before)
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([])
  } finally {
    db.close()
  }
})

it('migration v7 to v8 adds an empty cardio table and touches nothing else on a populated database', () => {
  const file = path()
  seedV5WithStations(file)
  const actor = { kind: 'session' as const, userId: uid(1), sessionHash: 'test' }
  const v7 = new DatabaseSync(file)
  v7.exec('PRAGMA foreign_keys = ON')
  transaction(v7, () => migrate(v7, 7))
  expect(schemaVersion(v7)).toBe(7)
  // A goal made at v7 must come through untouched.
  const goal = { id: uid(40), kind: 'base', ceilingMiles: 25 }
  pushMutations(v7, actor, [{ id: uid(41), name: 'createGoal', args: goal }])
  const before = counts(v7)
  const goals = v7.prepare('SELECT body FROM goals ORDER BY id').all()
  const cursor = Number(v7.prepare('SELECT max(seq) AS seq FROM changes').get()?.seq)
  v7.close()

  const db = openDatabase(file)
  try {
    expect(schemaVersion(db)).toBe(SCHEMA_VERSION)
    expect(db.prepare('SELECT count(*) AS n FROM cardio_sessions').get()?.n).toBe(0)
    // No row and no change-feed entry is added or altered, so no device re-pulls anything.
    expect(counts(db)).toEqual(before)
    expect(db.prepare('SELECT body FROM goals ORDER BY id').all()).toEqual(goals)
    expect(Number(db.prepare('SELECT max(seq) AS seq FROM changes').get()?.seq)).toBe(cursor)
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([])

    // The new table takes a session, owner-scoped like every other.
    const session = {
      id: uid(42),
      source: 'manual',
      sport: 'run',
      startedAt: '2026-12-01T07:00:00Z',
      endedAt: '2026-12-01T07:40:00Z',
      durationS: 2400,
      distanceM: 8000,
    }
    pushMutations(db, actor, [{ id: uid(43), name: 'logCardioSession', args: session }])
    const stored = db.prepare('SELECT owner_id, body, deleted_at FROM cardio_sessions').all()
    expect(stored).toHaveLength(1)
    expect(stored[0]).toMatchObject({ owner_id: uid(1), deleted_at: null })
    expect(cardioSessionRow.parse(JSON.parse(String(stored[0]?.body)))).toMatchObject(session)
    const other = { kind: 'session' as const, userId: uid(2), sessionHash: 'test' }
    expect(
      pullChanges(db, other, 0, 250).changes.filter((c) => c.table === 'cardio_sessions'),
    ).toEqual([])
  } finally {
    db.close()
  }
})

it('migration v7 to v8 adds an empty cardio table to a database with no training data', () => {
  const file = path()
  seedV1(file)
  const v7 = new DatabaseSync(file)
  v7.exec('PRAGMA foreign_keys = ON')
  transaction(v7, () => migrate(v7, 7))
  const before = counts(v7)
  v7.close()

  const db = openDatabase(file)
  try {
    expect(schemaVersion(db)).toBe(SCHEMA_VERSION)
    expect(db.prepare('SELECT count(*) AS n FROM cardio_sessions').get()?.n).toBe(0)
    expect(counts(db)).toEqual(before)
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([])
  } finally {
    db.close()
  }
})

it('migration v8 to v9 adds an empty plan versions table and touches nothing else on a populated database', () => {
  const file = path()
  seedV5WithStations(file)
  const actor = { kind: 'session' as const, userId: uid(1), sessionHash: 'test' }
  const v8 = new DatabaseSync(file)
  v8.exec('PRAGMA foreign_keys = ON')
  transaction(v8, () => migrate(v8, 8))
  expect(schemaVersion(v8)).toBe(8)
  // A goal made at v8 must come through untouched.
  const goal = { id: uid(40), kind: 'base', ceilingMiles: 25 }
  pushMutations(v8, actor, [{ id: uid(41), name: 'createGoal', args: goal }])
  const before = counts(v8)
  const goals = v8.prepare('SELECT body FROM goals ORDER BY id').all()
  const cursor = Number(v8.prepare('SELECT max(seq) AS seq FROM changes').get()?.seq)
  v8.close()

  const db = openDatabase(file)
  try {
    expect(schemaVersion(db)).toBe(SCHEMA_VERSION)
    expect(db.prepare('SELECT count(*) AS n FROM plan_versions').get()?.n).toBe(0)
    // No row and no change-feed entry is added or altered, so no device re-pulls anything.
    expect(counts(db)).toEqual(before)
    expect(db.prepare('SELECT body FROM goals ORDER BY id').all()).toEqual(goals)
    expect(Number(db.prepare('SELECT max(seq) AS seq FROM changes').get()?.seq)).toBe(cursor)
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([])

    // The new table takes a plan version, owner-scoped like every other.
    const planned = planRuns({
      today: '2026-12-09',
      weekStart: 'monday',
      goal: { kind: 'base', ceilingKm: 40 },
      longestKm: 10,
      weeklyKm: 20,
      runsPerWeek: 3,
      conservative: false,
    })
    if (planned.status !== 'planned') throw new Error('expected a plan')
    const version = {
      id: uid(42),
      goalId: goal.id,
      createdAt: '2026-12-09T10:00:00Z',
      cause: 'created',
      kind: 'base',
      startLongestKm: 10,
      startWeeklyKm: 20,
      runsPerWeek: 3,
      conservative: false,
      flags: planned.flags,
      weeks: planned.weeks,
    }
    pushMutations(db, actor, [{ id: uid(43), name: 'createPlanVersion', args: version }])
    const stored = db.prepare('SELECT owner_id, body, deleted_at FROM plan_versions').all()
    expect(stored).toHaveLength(1)
    expect(stored[0]).toMatchObject({ owner_id: uid(1), deleted_at: null })
    expect(planVersionRow.parse(JSON.parse(String(stored[0]?.body)))).toMatchObject(version)
    const other = { kind: 'session' as const, userId: uid(2), sessionHash: 'test' }
    expect(
      pullChanges(db, other, 0, 250).changes.filter((c) => c.table === 'plan_versions'),
    ).toEqual([])
  } finally {
    db.close()
  }
})

it('migration v8 to v9 adds an empty plan versions table to a database with no training data', () => {
  const file = path()
  seedV1(file)
  const v8 = new DatabaseSync(file)
  v8.exec('PRAGMA foreign_keys = ON')
  transaction(v8, () => migrate(v8, 8))
  const before = counts(v8)
  v8.close()

  const db = openDatabase(file)
  try {
    expect(schemaVersion(db)).toBe(SCHEMA_VERSION)
    expect(db.prepare('SELECT count(*) AS n FROM plan_versions').get()?.n).toBe(0)
    expect(counts(db)).toEqual(before)
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([])
  } finally {
    db.close()
  }
})

it('migration v9 to v10 adds an empty proposals table and touches nothing else on a populated database', () => {
  const file = path()
  seedV5WithStations(file)
  const actor = { kind: 'session' as const, userId: uid(1), sessionHash: 'test' }
  const v9 = new DatabaseSync(file)
  v9.exec('PRAGMA foreign_keys = ON')
  transaction(v9, () => migrate(v9, 9))
  expect(schemaVersion(v9)).toBe(9)
  // A goal made at v9 must come through untouched.
  const goal = { id: uid(40), kind: 'base', ceilingMiles: 25 }
  pushMutations(v9, actor, [{ id: uid(41), name: 'createGoal', args: goal }])
  const before = counts(v9)
  const goals = v9.prepare('SELECT body FROM goals ORDER BY id').all()
  const cursor = Number(v9.prepare('SELECT max(seq) AS seq FROM changes').get()?.seq)
  v9.close()

  const db = openDatabase(file)
  try {
    expect(schemaVersion(db)).toBe(SCHEMA_VERSION)
    expect(db.prepare('SELECT count(*) AS n FROM proposals').get()?.n).toBe(0)
    // No row and no change-feed entry is added or altered, so no device re-pulls anything.
    expect(counts(db)).toEqual(before)
    expect(db.prepare('SELECT body FROM goals ORDER BY id').all()).toEqual(goals)
    expect(Number(db.prepare('SELECT max(seq) AS seq FROM changes').get()?.seq)).toBe(cursor)
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([])

    // The new table takes a proposal, owner-scoped like every other; approving applies it.
    const change = { name: 'updateGoal', args: { id: goal.id, patch: { ceilingMiles: 20 } } }
    const proposed = {
      id: uid(42),
      title: 'Lower the ceiling',
      why: 'Two heavy weeks in a row.',
      citation: 'Owner preference',
      changes: [change],
    }
    pushMutations(db, actor, [{ id: uid(43), name: 'proposeChange', args: proposed }])
    const stored = db.prepare('SELECT owner_id, body, deleted_at FROM proposals').all()
    expect(stored).toHaveLength(1)
    expect(stored[0]).toMatchObject({ owner_id: uid(1), deleted_at: null })
    expect(proposalRow.parse(JSON.parse(String(stored[0]?.body)))).toMatchObject({
      ...proposed,
      status: 'pending',
      version: 1,
    })
    expect(JSON.parse(String(db.prepare('SELECT body FROM goals').get()?.body)).ceilingMiles).toBe(
      25,
    )
    pushMutations(db, actor, [
      { id: uid(44), name: 'decideProposal', args: { id: uid(42), decision: 'approve' } },
    ])
    expect(JSON.parse(String(db.prepare('SELECT body FROM goals').get()?.body)).ceilingMiles).toBe(
      20,
    )
    const other = { kind: 'session' as const, userId: uid(2), sessionHash: 'test' }
    expect(pullChanges(db, other, 0, 250).changes.filter((c) => c.table === 'proposals')).toEqual(
      [],
    )
  } finally {
    db.close()
  }
})

it('migration v9 to v10 adds an empty proposals table to a database with no training data', () => {
  const file = path()
  seedV1(file)
  const v9 = new DatabaseSync(file)
  v9.exec('PRAGMA foreign_keys = ON')
  transaction(v9, () => migrate(v9, 9))
  const before = counts(v9)
  v9.close()

  const db = openDatabase(file)
  try {
    expect(schemaVersion(db)).toBe(SCHEMA_VERSION)
    expect(db.prepare('SELECT count(*) AS n FROM proposals').get()?.n).toBe(0)
    expect(counts(db)).toEqual(before)
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([])
  } finally {
    db.close()
  }
})

/** Every table's row count, by name: a migration that only adds a table changes none of them. */
const allCounts = (db: DatabaseSync) =>
  Object.fromEntries(
    db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
      .all()
      .map(({ name }) => [
        String(name),
        Number(db.prepare(`SELECT count(*) AS n FROM "${String(name)}"`).get()?.n),
      ]),
  )

it('migration v10 to v11 adds an empty setup codes table and changes no existing row count', () => {
  const file = path()
  seedV5WithStations(file)
  const actor = { kind: 'session' as const, userId: uid(1), sessionHash: 'test' }
  const v10 = new DatabaseSync(file)
  v10.exec('PRAGMA foreign_keys = ON')
  transaction(v10, () => migrate(v10, 10))
  expect(schemaVersion(v10)).toBe(10)
  // An account with a password and a session, and a goal, made at v10.
  v10
    .prepare('INSERT INTO credentials(user_id,password_hash) VALUES(?,?)')
    .run(uid(1), 'scrypt-v1$synthetic')
  v10
    .prepare(
      'INSERT INTO sessions(token_hash,user_id,device,expires_at,created_at) VALUES(?,?,?,?,?)',
    )
    .run('synthetic-hash', uid(1), 'Phone', '2027-01-01T00:00:00.000Z', T)
  const goal = { id: uid(50), kind: 'base', ceilingMiles: 25 }
  pushMutations(v10, actor, [{ id: uid(51), name: 'createGoal', args: goal }])
  const before = allCounts(v10)
  expect(before).not.toHaveProperty('setup_codes')
  expect(before).toMatchObject({ users: 2, credentials: 1, sessions: 1, goals: 1 })
  const cursor = Number(v10.prepare('SELECT max(seq) AS seq FROM changes').get()?.seq)
  v10.close()

  const db = openDatabase(file)
  try {
    expect(schemaVersion(db)).toBe(SCHEMA_VERSION)
    // One new, empty table; every table that existed keeps its row count and nothing enters the
    // change feed, so no device re-pulls anything.
    expect(allCounts(db)).toEqual({ ...before, setup_codes: 0 })
    expect(Number(db.prepare('SELECT max(seq) AS seq FROM changes').get()?.seq)).toBe(cursor)
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([])
    expect(
      db
        .prepare('PRAGMA table_info(setup_codes)')
        .all()
        .map((c) => [c.name, c.type, c.notnull, c.pk]),
    ).toEqual([
      ['user_id', 'TEXT', 1, 1], // a STRICT table's primary key is NOT NULL
      ['code_hash', 'TEXT', 1, 0],
      ['created_at', 'TEXT', 1, 0],
      ['expires_at', 'TEXT', 1, 0],
      ['used_at', 'TEXT', 0, 0],
    ])

    // One code per account, each hash once, and a code goes with its account.
    const add = db.prepare(
      'INSERT INTO setup_codes(user_id,code_hash,created_at,expires_at) VALUES(?,?,?,?)',
    )
    add.run(uid(2), 'hash-a', T, T)
    expect(() => add.run(uid(2), 'hash-b', T, T)).toThrow(/UNIQUE/)
    expect(() => add.run(uid(1), 'hash-a', T, T)).toThrow(/UNIQUE/)
    expect(() => add.run(uid(99), 'hash-c', T, T)).toThrow(/FOREIGN KEY/)
    expect(Number(db.prepare('SELECT max(seq) AS seq FROM changes').get()?.seq)).toBe(cursor)
  } finally {
    db.close()
  }

  // Opening it again changes nothing.
  const again = openDatabase(file)
  try {
    expect(schemaVersion(again)).toBe(SCHEMA_VERSION)
    expect(allCounts(again)).toEqual({ ...before, setup_codes: 1 })
  } finally {
    again.close()
  }
})

it('migration v11 to v12 adds an unset storage limit and changes nothing else', () => {
  const file = path()
  seedV5WithStations(file)
  const v11 = new DatabaseSync(file)
  v11.exec('PRAGMA foreign_keys = ON')
  transaction(v11, () => migrate(v11, 11))
  const before = allCounts(v11)
  const users = v11.prepare('SELECT * FROM users ORDER BY id').all()
  v11.close()

  const db = openDatabase(file)
  try {
    expect(schemaVersion(db)).toBe(12)
    expect(allCounts(db)).toEqual(before)
    expect(db.prepare('SELECT * FROM users ORDER BY id').all()).toEqual(
      users.map((user) => ({ ...user, storage_limit_bytes: null })),
    )
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([])
    expect(() => db.exec('UPDATE users SET storage_limit_bytes = 0')).toThrow(/CHECK/)
  } finally {
    db.close()
  }
})

it('rethrows the original error when SQLite already rolled the transaction back', () => {
  const db = openDatabase(path())
  try {
    expect(() =>
      transaction(db, () => {
        db.exec('ROLLBACK')
        throw new Error('disk full')
      }),
    ).toThrow('disk full')
    expect(db.isTransaction).toBe(false)
  } finally {
    db.close()
  }
})
