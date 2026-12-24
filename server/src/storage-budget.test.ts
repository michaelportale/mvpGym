import { beforeEach, describe, expect, it } from 'vitest'
import { createAuth, type SessionActor } from './auth.ts'
import { openDatabase } from './db.ts'
import { pushMutations } from './sync.ts'

const id = (n: number) => `019adc44-0000-7000-8000-${String(n).padStart(12, '0')}`
const BUDGET = 300_000
let db: ReturnType<typeof openDatabase>
let first: SessionActor
let second: SessionActor

beforeEach(async () => {
  db = openDatabase(':memory:')
  const auth = createAuth(db)
  const actor = async (login: string) => {
    const { userId } = await auth.provision({
      login,
      displayName: login,
      password: 'long enough private password',
    })
    return auth.authenticate(auth.issueSession(userId, 'Phone').token) as SessionActor
  }
  first = await actor('first')
  second = await actor('second')
})

const start = (n: number, note: string | null) => ({
  id: id(1000 + n),
  name: 'startWorkout',
  args: {
    id: id(n),
    routineId: null,
    startedAt: '2026-11-30T12:00:00Z',
    endedAt: null,
    name: 'Day',
    note,
    rpe: null,
  },
})
const push = (actor: SessionActor, ...mutations: unknown[]) =>
  pushMutations(db, actor, mutations, BUDGET)
const full = expect.objectContaining({ status: 507, code: 'storage_full' })
const workouts = () => db.prepare('SELECT count(*) AS n FROM workouts').get()?.n

describe('the storage budget of an account', () => {
  it('refuses the write that would pass it, whole, and leaves other accounts alone', () => {
    push(first, start(1, 'x'.repeat(100_000))) // stored twice: the row and the mutation
    expect(() => push(first, start(2, null), start(3, 'x'.repeat(100_000)))).toThrow(full)
    expect(workouts()).toBe(1)
    push(second, start(4, 'x'.repeat(100_000)))
    // What fits is still taken, and a retry of what was applied is still answered.
    push(first, start(2, null))
    expect(push(first, start(1, 'x'.repeat(100_000)))).toHaveLength(1)
    expect(workouts()).toBe(3)
  })

  it('counts mutations that change nothing, with their reasons', () => {
    const nothing = (n: number) => ({
      id: id(3000 + n),
      name: 'removeWeighIn',
      args: { day: '2026-11-30' },
      reason: 'x'.repeat(200),
    })
    expect(() => {
      for (let n = 0; n < 1_000; n++) push(first, nothing(n))
    }).toThrow(full)
    expect(Number(db.prepare('SELECT count(*) AS n FROM mutations').get()?.n)).toBeLessThan(500)
  })

  it('counts what is stored, not every rewrite of the same row', () => {
    push(first, start(1, 'x'.repeat(60_000)))
    const rename = (n: number) => ({
      id: id(2000 + n),
      name: 'updateWorkout',
      args: { id: id(1), patch: { name: `Day ${n}` } },
    })
    for (let n = 0; n < 10; n++) push(first, rename(n))
    expect(workouts()).toBe(1)
  })
})
