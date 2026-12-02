import { randomBytes } from 'node:crypto'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import {
  createHttpTransport,
  createMemoryReplicaStorage,
  createSyncEngine,
  login,
  type SyncEngine,
  type SyncTransport,
  uuidv7,
} from '@gym-next/core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from './app.ts'
import { createAuth } from './auth.ts'
import { openDatabase } from './db.ts'

const PASSWORD = 'long enough private password'
const db = openDatabase(':memory:')
let server: Server
let baseUrl: string

beforeAll(async () => {
  await createAuth(db).provision({ login: 'alice', displayName: 'Alice', password: PASSWORD })
  server = createApp({ db, version: 'test' })
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok))
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterAll(async () => {
  if (server) await new Promise<void>((ok, fail) => server.close((err) => (err ? fail(err) : ok())))
  db.close()
})

const newId = () => uuidv7(Date.now(), randomBytes(10))

async function replica(wrap?: (real: SyncTransport) => SyncTransport) {
  const session = await login({ baseUrl, fetch, login: 'alice', password: PASSWORD, device: 'e2e' })
  const real = createHttpTransport({ baseUrl, token: () => session.token, fetch })
  const engine = createSyncEngine({
    storage: createMemoryReplicaStorage(),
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
    const a = await replica((real) => ({
      pull: (cursor, limit) => real.pull(cursor, limit),
      async push(batch) {
        const res = await real.push(batch)
        if (!dropped) {
          dropped = true
          return { kind: 'unavailable' }
        }
        return res
      },
    }))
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
