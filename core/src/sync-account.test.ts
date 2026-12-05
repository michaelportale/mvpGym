import { describe, expect, it, vi } from 'vitest'
import { createHttpTransport, type FetchLike } from './http-transport.ts'
import { createMemoryReplicaStorage } from './replica.ts'
import { createSyncEngine } from './sync-engine.ts'

function fixture(fetch: FetchLike) {
  const storage = createMemoryReplicaStorage()
  const login = { token: 'session-a' }
  let counter = 0
  const engine = createSyncEngine({
    storage,
    transport: createHttpTransport({
      baseUrl: 'https://gym.example',
      token: () => login.token,
      fetch,
    }),
    now: () => 0,
    random: () => new Uint8Array(10).fill(++counter),
  })
  expect(engine.bindUser('a')).toBe('ok')
  return { storage, engine, login }
}

describe('sync account changes', () => {
  it('stops a 101-write run at its in-flight first batch and leaves its receipts unapplied', async () => {
    const gate = Promise.withResolvers<void>()
    const fetch = vi.fn<FetchLike>(async (_url, init) => {
      const { mutations } = JSON.parse(init.body ?? '{}') as { mutations: { id: string }[] }
      await gate.promise
      return {
        status: 200,
        json: async () => ({
          historyId: 'h',
          receipts: mutations.map(({ id }) => ({ id, appliedSeq: 1, result: { id } })),
        }),
      }
    })
    const { engine, login } = fixture(fetch)
    for (let i = 0; i < 101; i++) {
      engine.mutate('startWorkout', {
        id: `019adc00-0000-7000-8000-${String(i).padStart(12, '0')}`,
        routineId: null,
        startedAt: '2026-01-01T12:00:00Z',
        endedAt: null,
        name: null,
        note: null,
      })
    }
    const before = engine.pending()
    const run = engine.sync()
    expect(fetch).toHaveBeenCalledTimes(1)
    const firstRequest = fetch.mock.calls[0]?.[1]
    expect(firstRequest?.headers.authorization).toBe('Bearer session-a')
    expect(JSON.parse(firstRequest?.body ?? '{}').mutations).toHaveLength(100)
    login.token = 'session-b'
    expect(engine.bindUser('b')).toBe('mismatch')
    gate.resolve()
    expect(await run).toMatchObject({ outcome: 'unbound', pushed: 0, pulled: 0 })
    expect(engine.pending()).toEqual(before)
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('ignores a stale pull page even when the original account is rebound before it arrives', async () => {
    const gate = Promise.withResolvers<void>()
    const started = Promise.withResolvers<void>()
    const fetch = vi.fn<FetchLike>(async () => {
      started.resolve()
      await gate.promise
      return {
        status: 200,
        json: async () => ({
          historyId: 'h',
          cursor: 1,
          hasMore: false,
          changes: [{ op: 'put', table: 'settings', id: 'x', row: { id: 'x' } }],
        }),
      }
    })
    const { engine, storage, login } = fixture(fetch)
    const run = engine.sync()
    await started.promise
    login.token = 'session-b'
    expect(engine.bindUser('b')).toBe('mismatch')
    login.token = 'session-a'
    expect(engine.bindUser('a')).toBe('ok')
    gate.resolve()
    expect(await run).toMatchObject({ outcome: 'unbound', pulled: 0 })
    expect(storage.cursor()).toBe(0)
    expect(storage.get('settings', 'x')).toBeUndefined()
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('requires another successful bind before using a replacement credential', async () => {
    const fetch = vi.fn<FetchLike>(async () => ({ status: 503, json: async () => ({}) }))
    const { engine, login } = fixture(fetch)
    login.token = 'session-b'
    expect(await engine.sync()).toMatchObject({ outcome: 'unauthorized' })
    expect(fetch).not.toHaveBeenCalled()
    login.token = 'refreshed-session-a'
    expect(engine.bindUser('a')).toBe('ok')
    expect(await engine.sync()).toMatchObject({ outcome: 'offline' })
    expect(fetch.mock.calls[0]?.[1].headers.authorization).toBe('Bearer refreshed-session-a')
  })
})
