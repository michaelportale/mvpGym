import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { createAuth, type SessionActor } from './auth.ts'
import { createCardBuilder } from './card-builder.ts'
import { openDatabase } from './db.ts'
import { buildCardNow } from './friends.ts'
import { pushMutations } from './sync.ts'

const id = (n: number) => `019adc44-0000-7000-8000-${String(n).padStart(12, '0')}`
const NOW = Date.parse('2026-12-01T12:00:00Z')
let dir: string
let db: ReturnType<typeof openDatabase>
let actor: SessionActor
let builder: ReturnType<typeof createCardBuilder>

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'gym-cards-'))
  db = openDatabase(join(dir, 'app.db'))
  const auth = createAuth(db)
  const { userId } = await auth.provision({
    login: 'lifter',
    displayName: 'Lifter',
    password: 'long enough private password',
  })
  actor = auth.authenticate(auth.issueSession(userId, 'Phone').token) as SessionActor
  builder = createCardBuilder(db)
})
afterEach(() => {
  builder.close()
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

const finish = (n: number) =>
  pushMutations(db, actor, [
    {
      id: id(100 + n),
      name: 'startWorkout',
      args: {
        id: id(n),
        routineId: null,
        startedAt: '2026-11-30T12:00:00Z',
        endedAt: '2026-11-30T13:00:00Z',
        name: null,
        note: null,
        rpe: null,
      },
    },
  ])

it('builds the same card off the main thread, and sees every write made before it was asked', async () => {
  for (const n of [1, 2, 3]) {
    finish(n)
    const { card, seq } = await builder.build(actor.userId, NOW)
    const here = buildCardNow(db, actor.userId, NOW)
    expect(card).toEqual(here.card)
    expect(card.totalWorkouts).toBe(n)
    expect(seq).toBe(here.seq)
  }
})

it('an account waits in line once, however often it asks', async () => {
  const running = builder.build(actor.userId, NOW)
  const waiting = builder.build(actor.userId, NOW)
  expect(waiting).not.toBe(running)
  for (let n = 0; n < 50; n++) expect(builder.build(actor.userId, NOW)).toBe(waiting)
  await Promise.all([running, waiting])
})

it('a failed build is an error, not a hang, and the next one works', async () => {
  finish(1)
  const { body } = db.prepare('SELECT body FROM workouts').get() as { body: string }
  const write = db.prepare('UPDATE workouts SET body = ?')
  write.run(JSON.stringify({ ...JSON.parse(body), startedAt: 'never' }))
  await expect(builder.build(actor.userId, NOW)).rejects.toThrow('could not be built')
  write.run(body)
  expect((await builder.build(actor.userId, NOW)).card.totalWorkouts).toBe(1)
})

it('stops a build that takes too long, charges for it, and builds the next one', async () => {
  builder.close()
  const spent: [string, number][] = []
  // One millisecond is less than a worker needs to start.
  builder = createCardBuilder(db, (userId, ms) => spent.push([userId, ms]), 1)
  await expect(builder.build(actor.userId, NOW)).rejects.toThrow('could not be built')
  expect(spent).toEqual([[actor.userId, expect.any(Number)]])
  builder.close()
  spent.length = 0
  builder = createCardBuilder(db, (userId, ms) => spent.push([userId, ms]))
  const running = builder.build(actor.userId, NOW)
  const shared = Array.from({ length: 30 }, () => builder.build(actor.userId, NOW))
  await Promise.all([running, ...shared])
  // Thirty requests that shared one build pay for it once.
  expect(spent).toHaveLength(2)
})

it('closing answers whoever is still waiting', async () => {
  const both = [builder.build(actor.userId, NOW), builder.build(actor.userId, NOW)]
  const settled = Promise.allSettled(both)
  builder.close()
  expect((await settled).map(({ status }) => status)).toEqual(['rejected', 'rejected'])
})
