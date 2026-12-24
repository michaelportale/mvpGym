import { randomBytes } from 'node:crypto'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { createHttpTransport, createMemoryReplicaStorage, createSyncEngine } from '@mvpgym/core'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { createApp } from './app.ts'
import { createAuth } from './auth.ts'
import { openDatabase } from './db.ts'
import { storageUsed } from './storage-budget.ts'

const id = (n: number) => `019adc44-0000-7000-8000-${String(n).padStart(12, '0')}`
const workout = (n: number, note: string | null = null) => ({
  id: id(n),
  routineId: null,
  startedAt: '2026-12-01T12:00:00Z',
  endedAt: null,
  name: `Day ${n}`,
  note,
  rpe: null,
})

let db: ReturnType<typeof openDatabase>
let server: Server
let base: string
let userId: string
let auth: ReturnType<typeof createAuth>

beforeEach(async () => {
  db = openDatabase(':memory:')
  server = createApp({ db, version: 'test' })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  auth = createAuth(db)
  const made = await auth.provision({
    login: 'lifter',
    displayName: 'Lifter',
    password: 'long enough private password',
  })
  userId = made.userId
})
afterEach(async () => {
  server.closeAllConnections()
  await new Promise((resolve) => server.close(resolve))
  db.close()
})

function device() {
  const { token } = auth.issueSession(userId, 'Phone')
  const engine = createSyncEngine({
    storage: createMemoryReplicaStorage(),
    transport: createHttpTransport({ baseUrl: base, token: () => token, fetch }),
    now: Date.now,
    random: () => randomBytes(10),
  })
  engine.bindUser(userId)
  return engine
}
const names = (engine: ReturnType<typeof device>) =>
  engine
    .view()
    .list('workouts')
    .map(({ name }) => name)
    .sort()

it('a full account still receives changes, keeps its queue in order, and catches up once', async () => {
  const phone = device()
  const tablet = device()
  phone.mutate('startWorkout', workout(1))
  expect(await phone.sync()).toMatchObject({ outcome: 'synced' })
  tablet.mutate('startWorkout', workout(2))
  await tablet.sync()

  const setLimit = (bytes: number | null) =>
    db.prepare('UPDATE users SET storage_limit_bytes = ? WHERE id = ?').run(bytes, userId)
  setLimit(storageUsed(db, userId) + 100)
  phone.mutate('startWorkout', workout(3, 'x'.repeat(2_000)))
  phone.mutate('updateWorkout', { id: id(3), patch: { name: 'Day 3b' } })
  const queued = phone.pending().map((m) => m.id)
  expect(await phone.sync()).toMatchObject({
    outcome: 'full',
    storageFull: true,
    pushed: 0,
    quarantined: [],
    blocked: [],
  })
  // The other device's workout arrived, and the local ones are still shown.
  expect(names(phone)).toEqual(['Day 1', 'Day 2', 'Day 3b'])
  expect(phone.pending().map((m) => [m.id, m.state])).toEqual(queued.map((m) => [m, 'queued']))

  // Pulling alone reports the same and sends nothing.
  phone.mutate('startWorkout', workout(4))
  const mutations = () => Number(db.prepare('SELECT count(*) AS n FROM mutations').get()?.n)
  const before = mutations()
  setLimit(null)
  expect(await phone.sync({ push: false })).toMatchObject({ outcome: 'full' })
  expect(mutations()).toBe(before)

  expect(await phone.sync()).toMatchObject({ outcome: 'synced', pushed: 3 })
  expect(phone.pending()).toEqual([])
  expect(mutations()).toBe(before + 3)
  await phone.sync()
  expect(mutations()).toBe(before + 3)
  await tablet.sync()
  expect(names(tablet)).toEqual(names(phone))
  expect(names(tablet)).toEqual(['Day 1', 'Day 2', 'Day 3b', 'Day 4'])
})
