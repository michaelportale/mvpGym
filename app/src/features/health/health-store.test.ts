import { describe, expect, it } from 'vitest'
import { nodeSqlDb } from '../../storage/node-sql-db.ts'
import { createSqliteReplica } from '../../storage/sqlite-replica.ts'
import { statusLines, statusOf } from './health-status.ts'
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
  }

  it('status: off, on, write unknown, waiting with error, skipped and counts read correctly', () => {
    expect(statusLines(statusOf({ ...state, enabled: false }, [], 'unknown'))).toEqual([
      'Apple Health is off',
      'Write access: unknown',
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
    const status = statusOf(state, links, 'off')
    expect(status).toEqual({
      on: true,
      write: 'off',
      workouts: 2,
      weighIns: 1,
      waiting: 1,
      skipped: 1,
      error: 'Health save failed',
    })
    expect(statusLines(status)).toEqual([
      'Apple Health is on',
      'Write access: off',
      '2 workouts in Health',
      '1 weigh-in in Health',
      '1 waiting',
      'Last error: Health save failed',
      '1 skipped: the workout ends before it starts',
    ])
    expect(statusOf({ ...state, enabled: false, removeError: 'x' }, [], 'unknown').error).toBe('x')
  })
})
