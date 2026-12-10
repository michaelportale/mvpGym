import { describe, expect, it } from 'vitest'
import { nodeSqlDb } from '../../storage/node-sql-db.ts'
import { createSqliteReplica } from '../../storage/sqlite-replica.ts'
import {
  enableOutcome,
  HEALTH_ACCESS_HINT,
  statusLines,
  statusOf,
  TURN_OFF_PROMPT,
} from './health-status.ts'
import { createHealthStore, type HealthLink } from './health-store.ts'

const link = (over: Partial<HealthLink>): HealthLink => ({
  kind: 'w',
  key: 'k',
  syncId: 'mvpgym-w-k',
  version: 1,
  hash: 'h',
  state: 'exported',
  error: null,
  updatedAtMs: 0,
  ...over,
})

describe('health store', () => {
  it('store: links, state and readings survive a reopen and a logout', () => {
    const db = nodeSqlDb(':memory:')
    const store = createHealthStore(db)
    store.setState({ enabled: true, sinceDay: '2026-12-05', anchor: 'a-1' })
    store.putLink(link({ key: 'w1', version: 42 }))
    store.putReading({
      sampleId: 's1',
      day: '2026-12-05',
      kg: 80,
      startedAt: '2026-12-05T07:00:00+01:00',
      imported: true,
    })
    // Sign-out keeps the replica and this phone's tables; a new account binding does too.
    createSqliteReplica(db).setUserId('someone-else')
    const reopened = createHealthStore(db)
    expect(reopened.state()).toEqual({
      enabled: true,
      sinceDay: '2026-12-05',
      anchor: 'a-1',
      lastError: null,
      removeError: null,
      cardio: false,
    })
    expect(reopened.links()).toEqual([link({ key: 'w1', version: 42 })])
    expect(reopened.readings()).toMatchObject([{ sampleId: 's1', imported: true }])
  })
})

describe('health status', () => {
  const state = {
    enabled: true,
    sinceDay: '2026-12-05',
    anchor: null,
    lastError: null,
    removeError: null,
    cardio: false,
  }

  const unknown = { workouts: 'unknown', bodyMass: 'unknown' } as const
  const on = { workouts: 'on', bodyMass: 'on' } as const

  it('status: off, on, access per type, waiting with error, skipped and counts read correctly', () => {
    expect(statusLines(statusOf({ ...state, enabled: false }, [], unknown))).toEqual([
      'Apple Health is off',
      '0 workouts in Health',
      '0 weigh-ins in Health',
    ])
    const links = [
      link({ key: 'a' }),
      link({ key: 'b' }),
      link({ key: 'c', state: 'pending', error: 'Health save failed' }),
      link({ key: 'd', state: 'skipped' }),
      link({ kind: 'bw', key: '2026-12-05' }),
    ]
    const access = { workouts: 'on', bodyMass: 'off' } as const
    const status = statusOf(state, links, access)
    expect(status).toEqual({
      on: true,
      access,
      workouts: 2,
      weighIns: 1,
      waiting: 1,
      skipped: 1,
      cardio: false,
      error: 'Health save failed',
    })
    expect(statusLines(status)).toEqual([
      'Apple Health is on',
      'Workouts: saving on',
      'Body weight: saving off',
      'Body weight: reading not shown (Apple keeps it private)',
      'Runs, rides and swims: not reading yet',
      HEALTH_ACCESS_HINT,
      '2 workouts in Health',
      '1 weigh-in in Health',
      '1 waiting',
      'Last error: Health save failed',
      '1 skipped: the workout ends before it starts',
    ])
    expect(statusOf({ ...state, enabled: false, removeError: 'x' }, [], unknown).error).toBe('x')
  })

  it('enable outcome: on only when no type is denied; a denial says how to allow it', () => {
    expect(enableOutcome(statusOf({ ...state, enabled: false }, [], unknown))).toEqual({
      ok: false,
      message: 'Apple Health not turned on',
    })
    expect(enableOutcome(statusOf(state, [], on))).toEqual({ ok: true, message: 'Apple Health on' })
    // HealthKit could not be asked: do not claim a denial.
    expect(enableOutcome(statusOf(state, [], unknown)).ok).toBe(true)
    for (const access of [
      { workouts: 'off', bodyMass: 'on' },
      { workouts: 'on', bodyMass: 'off' },
    ] as const)
      expect(enableOutcome(statusOf(state, [], access))).toEqual({
        ok: false,
        message: `Apple Health on, but Health access is off. ${HEALTH_ACCESS_HINT}`,
      })
  })

  it('turning off says removal reaches every device on the Apple Account', () => {
    expect(TURN_OFF_PROMPT.message).toContain('from every device signed in to your Apple Account')
    expect(TURN_OFF_PROMPT.message).toContain('Your training in mvpGym is kept either way.')
    expect(TURN_OFF_PROMPT.remove).toBe('Also remove everything mvpGym wrote to Health')
  })
})
