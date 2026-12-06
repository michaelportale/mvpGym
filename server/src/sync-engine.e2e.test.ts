import { randomBytes } from 'node:crypto'
import { mkdtempDisposableSync } from 'node:fs'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { backup, type DatabaseSync } from 'node:sqlite'
import {
  createHttpTransport,
  createMemoryReplicaStorage,
  createSyncEngine,
  login,
  SYNCED_TABLES,
  type SyncEngine,
  type SyncTransport,
  uuidv7,
} from '@gym-next/core'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createApp } from './app.ts'
import { createAuth } from './auth.ts'
import { openDatabase } from './db.ts'

const PASSWORD = 'long enough private password'
let db: DatabaseSync
let server: Server
let baseUrl: string

beforeEach(async () => {
  db = openDatabase(':memory:')
  await createAuth(db).provision({ login: 'alice', displayName: 'Alice', password: PASSWORD })
  server = createApp({ db, version: 'test' })
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok))
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterEach(async () => {
  if (server) await new Promise<void>((ok, fail) => server.close((err) => (err ? fail(err) : ok())))
  db.close()
})

const newId = () => uuidv7(Date.now(), randomBytes(10))

async function replica({
  wrap,
  baseUrl: url = baseUrl,
  storage = createMemoryReplicaStorage(),
}: {
  wrap?: (real: SyncTransport) => SyncTransport
  baseUrl?: string
  storage?: ReturnType<typeof createMemoryReplicaStorage>
} = {}) {
  const session = await login({
    baseUrl: url,
    fetch,
    login: 'alice',
    password: PASSWORD,
    device: 'e2e',
  })
  const real = createHttpTransport({ baseUrl: url, token: () => session.token, fetch })
  const engine = createSyncEngine({
    storage,
    transport: wrap ? wrap(real) : real,
    now: () => Date.now(),
    random: () => randomBytes(10),
  })
  expect(engine.bindUser(session.userId)).toBe('ok')
  return { engine, session }
}

function logSession(engine: SyncEngine, name: string, sets = 3) {
  const workoutId = newId()
  engine.mutate('startWorkout', {
    id: workoutId,
    routineId: null,
    startedAt: new Date().toISOString(),
    endedAt: null,
    name,
    note: null,
  })
  for (let position = 0; position < sets; position++)
    engine.mutate('logSet', {
      id: newId(),
      workoutId,
      position,
      exerciseId: 'Barbell_Bench_Press_-_Medium_Grip',
      kind: 'working',
      load: { value: 100, unit: 'kg' },
      reps: 5,
      rir: null,
      completedAt: new Date().toISOString(),
    })
  return workoutId
}

describe('sync engine against the real server', () => {
  it('two replicas converge after a session is logged on one', async () => {
    const a = await replica()
    const b = await replica()
    const workoutId = logSession(a.engine, 'e2e converge')
    expect(await a.engine.sync()).toMatchObject({ outcome: 'synced', pushed: 4 })
    expect(a.engine.pending()).toEqual([])
    expect(await b.engine.sync()).toMatchObject({ outcome: 'synced' })
    expect(b.engine.view().read('workouts', workoutId)).toMatchObject({ name: 'e2e converge' })
    const sets = b.engine
      .view()
      .list('sets')
      .filter((s) => 'workoutId' in s && s.workoutId === workoutId)
    expect(sets).toHaveLength(3)
  })

  it('replaying a push whose response was dropped creates no duplicate sets', async () => {
    let dropped = false
    const a = await replica({
      wrap: (real) => ({
        pull: (cursor, limit) => real.pull(cursor, limit),
        async push(batch) {
          const res = await real.push(batch)
          if (!dropped) {
            dropped = true
            return { kind: 'unavailable' }
          }
          return res
        },
      }),
    })
    const workoutId = logSession(a.engine, 'e2e dropped')
    expect(await a.engine.sync()).toMatchObject({ outcome: 'offline' })
    expect(a.engine.pending().length).toBeGreaterThan(0)
    expect(await a.engine.sync()).toMatchObject({ outcome: 'synced' })
    expect(a.engine.pending()).toEqual([])
    const fresh = await replica()
    await fresh.engine.sync()
    const sets = fresh.engine
      .view()
      .list('sets')
      .filter((s) => 'workoutId' in s && s.workoutId === workoutId)
    expect(sets).toHaveLength(3)
  })

  it('rebuilds a cached replica after a restored database reuses its cursor', async () => {
    using dir = mkdtempDisposableSync(join(tmpdir(), 'gym-restore-'))
    const backupPath = join(dir.path, 'restored.db')
    const storage = createMemoryReplicaStorage()
    const original = await replica({ storage })
    await backup(db, backupPath)
    const lostId = logSession(original.engine, 'original history', 0)
    expect((await original.engine.sync()).outcome).toBe('synced')
    expect(original.engine.pending()).toEqual([])

    using restoredDb = openDatabase(backupPath)
    await using restoredServer = createApp({ db: restoredDb, version: 'test' })
    await new Promise<void>((ok) => restoredServer.listen(0, '127.0.0.1', ok))
    const restoredUrl = `http://127.0.0.1:${(restoredServer.address() as AddressInfo).port}`
    const writerStorage = createMemoryReplicaStorage()
    const writer = await replica({ baseUrl: restoredUrl, storage: writerStorage })
    const replacementId = logSession(writer.engine, 'restored history', 0)
    expect((await writer.engine.sync()).outcome).toBe('synced')
    expect(writerStorage.cursor()).toBe(storage.cursor())

    const returning = await replica({ baseUrl: restoredUrl, storage })
    expect(returning.engine.view().read('workouts', lostId)).toBeDefined()
    expect((await returning.engine.sync()).outcome).toBe('synced')
    expect(returning.engine.view().read('workouts', lostId)).toBeUndefined()
    expect(returning.engine.view().read('workouts', replacementId)).toMatchObject({
      name: 'restored history',
    })
  })

  it('contract-v2 rows converge and two devices racing one day keep one weigh-in', async () => {
    const a = await replica()
    const b = await replica()
    expect((await a.engine.sync()).outcome).toBe('synced')
    expect((await b.engine.sync()).outcome).toBe('synced')
    const day = new Date().toISOString().slice(0, 10)
    const weighIn = (value: number) => ({
      id: newId(),
      day,
      load: { value, unit: 'kg' },
      measuredAt: new Date().toISOString(),
      source: 'manual',
      healthSampleId: null,
    })
    // Both devices log the same day before either syncs: the second push updates the first row.
    a.engine.mutate('setWeighIn', weighIn(80))
    b.engine.mutate('setWeighIn', weighIn(81))
    const accountId = a.session.userId
    a.engine.mutate('updatePlan', { id: accountId, patch: { mode: 'week' } })
    b.engine.mutate('updateSettings', { id: accountId, patch: { restSeconds: 150 } })
    const stationId = newId()
    a.engine.mutate('createStation', {
      id: stationId,
      name: 'Rack',
      maker: null,
      model: null,
      equipment: 'barbell',
      exerciseIds: ['Barbell_Bench_Press_-_Medium_Grip'],
      loadConvention: 'total',
    })
    const workoutId = logSession(a.engine, 'e2e v2', 1)
    const [main] = a.engine
      .view()
      .list('sets')
      .filter((s) => s.workoutId === workoutId)
    a.engine.mutate('logSet', {
      id: newId(),
      workoutId,
      position: 1,
      exerciseId: 'Barbell_Bench_Press_-_Medium_Grip',
      kind: 'drop',
      load: { value: 80, unit: 'kg' },
      reps: 6,
      rir: null,
      completedAt: new Date().toISOString(),
      parentId: main?.id,
      stationId,
    })
    b.engine.mutate('removeMeasurement', { day }) // nothing to remove: a no-op receipt

    expect((await a.engine.sync()).outcome).toBe('synced')
    expect((await b.engine.sync()).outcome).toBe('synced')
    expect((await a.engine.sync()).outcome).toBe('synced')
    expect([...a.engine.pending(), ...b.engine.pending()]).toEqual([])

    for (const table of SYNCED_TABLES)
      expect(b.engine.view().list(table), table).toEqual(a.engine.view().list(table))
    expect(a.engine.view().list('weigh_ins')).toEqual([
      expect.objectContaining({ day, load: { value: 81, unit: 'kg' } }),
    ])
    expect(a.engine.view().read('plan', accountId)).toMatchObject({ mode: 'week' })
    expect(a.engine.view().read('settings', accountId)).toMatchObject({ restSeconds: 150 })
    expect(
      a.engine
        .view()
        .list('sets')
        .filter((s) => s.parentId === main?.id),
    ).toEqual([expect.objectContaining({ kind: 'drop', stationId })])
  })

  it('after logout sync returns unauthorized and pending() still holds the queue', async () => {
    const a = await replica()
    const res = await fetch(`${baseUrl}/v1/auth/logout`, {
      method: 'POST',
      headers: { authorization: `Bearer ${a.session.token}`, 'content-type': 'application/json' },
      body: '{}',
    })
    expect(res.status).toBe(204)
    logSession(a.engine, 'e2e logout')
    expect(await a.engine.sync()).toMatchObject({ outcome: 'unauthorized' })
    expect(a.engine.pending()).toHaveLength(4)
    expect(a.engine.pending().every((m) => m.state === 'queued')).toBe(true)
  })
})
