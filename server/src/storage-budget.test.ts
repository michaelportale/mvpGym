import { beforeEach, describe, expect, it } from 'vitest'
import { createAgentReview } from './agent-review.ts'
import { createAuth, type SessionActor, TOKEN_SCOPES } from './auth.ts'
import { openDatabase } from './db.ts'
import { chargeStorage, storageUsed } from './storage-budget.ts'
import { pullChanges, pushMutations } from './sync.ts'
import { createTokens } from './tokens.ts'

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

  /** The bytes an account is billed for, added up here without the code under test. */
  function billed(actor: SessionActor): number {
    const sum = (sql: string) => Number(db.prepare(sql).get(actor.userId)?.n ?? 0)
    return (
      sum('SELECT sum(octet_length(body)) AS n FROM workouts WHERE owner_id = ?') +
      sum('SELECT octet_length(body) AS n FROM settings WHERE owner_id = ?') +
      sum('SELECT octet_length(body) AS n FROM plan WHERE owner_id = ?') +
      sum('SELECT sum(octet_length(body)) AS n FROM sets WHERE owner_id = ?') +
      sum('SELECT sum(octet_length(args)) AS n FROM mutations WHERE user_id = ?') +
      sum('SELECT sum(octet_length(reason)) AS n FROM mutations WHERE user_id = ?') +
      sum('SELECT sum(octet_length(before_body)) AS n FROM mutation_effects WHERE user_id = ?') +
      512 * sum('SELECT count(*) AS n FROM mutations WHERE user_id = ?') +
      512 * sum('SELECT count(*) AS n FROM changes WHERE user_id = ?')
    )
  }

  it('bills settings, the plan and multibyte text once, to the byte', () => {
    push(first, start(1, 'é'.repeat(1_000)))
    push(first, { id: id(4000), name: 'deleteWorkout', args: { id: id(1) } })
    const total = billed(first)
    // Forget the running total, as a restart does.
    const reopened = new Proxy(db, {
      get: (target, key) => {
        const value = Reflect.get(target, key)
        return typeof value === 'function' ? value.bind(target) : value
      },
    })
    expect(() => chargeStorage(reopened, first.userId, 0, 0, total)).not.toThrow()
    expect(() => chargeStorage(reopened, first.userId, 0, 0, total - 1)).toThrow(full)
  })

  it('bills an agent write, its reason, its before-values and its undo', () => {
    push(first, start(1, 'before'))
    const auth = createAuth(db)
    const { token } = createTokens(db).create(first, {
      name: 'coach',
      scopes: [...TOKEN_SCOPES],
      expiresInDays: 30,
    })
    const edit = {
      id: id(5000),
      name: 'updateWorkout',
      args: { id: id(1), patch: { note: 'é'.repeat(500) } },
      reason: 'ü'.repeat(50),
    }
    pushMutations(db, auth.authenticate(token), [edit], BUDGET)
    expect(storageUsed(db, first.userId)).toBe(billed(first))
    const edited = billed(first)
    createAgentReview(db).revert(first, edit.id)
    expect(storageUsed(db, first.userId)).toBe(billed(first))
    // The row is short again and one change longer.
    expect(billed(first)).toBeLessThan(edited)
    expect(billed(first)).toBeGreaterThan(edited - 1_000)
  })

  it('takes an exact fit and refuses one byte less, whole', () => {
    push(first, start(1, null))
    push(second, start(1, null))
    push(first, start(2, 'x'.repeat(500)))
    const fits = billed(first)
    // The same login length and writes, so the second account needs the same bytes, but for its name.
    const names = 2 * (Buffer.byteLength('second') - Buffer.byteLength('first'))
    const needs = fits + names / 2
    expect(() => pushMutations(db, second, [start(2, 'x'.repeat(500))], needs - 1)).toThrow(full)
    expect(billed(second)).toBeLessThan(needs)
    pushMutations(db, second, [start(2, 'x'.repeat(500))], needs)
    expect(billed(second)).toBe(needs)
  })

  it('follows a limit changed by the operator at once, and keeps what is stored', () => {
    const limit = (bytes: number | null) =>
      db.prepare('UPDATE users SET storage_limit_bytes = ? WHERE id = ?').run(bytes, first.userId)
    push(first, start(1, 'x'.repeat(1_000)))
    limit(1)
    expect(() => push(first, start(2, null))).toThrow(full)
    // What was applied is still answered, still there and still readable.
    expect(push(first, start(1, 'x'.repeat(1_000)))).toHaveLength(1)
    expect(pullChanges(db, first, 0, 100).changes.map(({ table }) => table)).toContain('workouts')
    push(second, start(2, null))
    limit(null)
    push(first, start(2, null))
    expect(workouts()).toBe(3)
  })

  it('does not bill an account for changes other accounts made in between', () => {
    push(first, start(1, null))
    // Enough of them that billing the gap would pass the budget and force a recount.
    pushMutations(db, second, [start(1, null)])
    for (let n = 0; n < 700; n++)
      pushMutations(db, second, [
        {
          id: id(5000 + n),
          name: 'updateWorkout',
          args: { id: id(1), patch: { name: `Day ${n}` } },
        },
      ])
    const before = billed(first)
    const prepared: string[] = []
    const prepare = db.prepare.bind(db)
    db.prepare = (sql: string) => {
      prepared.push(sql)
      return prepare(sql)
    }
    push(first, start(2, null))
    db.prepare = prepare
    expect(billed(first) - before).toBeLessThan(5_000)
    // The running total was enough: nothing was counted afresh.
    expect(prepared.filter((sql) => sql.includes('sqlite_master'))).toEqual([])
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
