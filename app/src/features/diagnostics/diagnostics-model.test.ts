import { createMemoryReplicaStorage, createSyncEngine, type SyncTransport } from '@mvpgym/core'
import { describe, expect, it } from 'vitest'
import type { SyncStatus } from '../../sync/sync-status.ts'
import {
  checkServer,
  discardHeld,
  retryHeld,
  statusHeadline,
  storageWarning,
  updateNotice,
} from './diagnostics-model.ts'

const id = (n: number) => `019adc00-0000-7000-8000-${String(n).padStart(12, '0')}`
const status = (over: Partial<SyncStatus>): SyncStatus => ({
  state: 'idle',
  lastSyncedAt: '2026-12-05T11:59:00.000Z',
  pending: 0,
  queued: 0,
  acked: 0,
  quarantined: [],
  blocked: 0,
  lastAttemptAt: null,
  historyId: 'h1',
  historyResetAt: null,
  update: null,
  storageFull: false,
  busy: false,
  ...over,
})
const NOW = Date.parse('2026-12-05T12:00:00Z')

describe('diagnostics', () => {
  it('says the server is busy when it answered so', () => {
    expect(statusHeadline(status({ state: 'offline', busy: true, pending: 1 }), NOW)).toBe(
      'Server is busy. 1 change is safe on this phone and will sync later.',
    )
  })

  it('says what to do about a full server account, whatever else is going on', () => {
    expect(storageWarning(status({}))).toBeNull()
    for (const state of ['idle', 'offline', 'syncing', 'signed_out'] as const)
      expect(storageWarning(status({ state, storageFull: true, pending: 3 }))).toBe(
        'Server storage is full. Your changes are saved on this phone. 3 changes waiting. Ask the server operator for more space, then tap Sync now.',
      )
    expect(storageWarning(status({ state: 'unbound', storageFull: true }))).toBeNull()
  })

  it('says what to do about an app the server finds too old, and that logging still works', () => {
    expect(updateNotice(status({}))).toBeNull()
    expect(updateNotice(status({ update: 'required' }))).toContain('Logging and export still work')
    expect(updateNotice(status({ update: 'recommended' }))).toContain('newer version')
  })

  it('retry moves quarantined to queued; discard requires confirmation flag', async () => {
    const refuse: SyncTransport = {
      push: async () => ({ kind: 'rejected', status: 409, code: 'id_taken' }),
      pull: async () => ({ kind: 'ok', historyId: 'h1', cursor: 0, hasMore: false, changes: [] }),
    }
    const storage = createMemoryReplicaStorage()
    const engine = createSyncEngine({
      storage,
      transport: refuse,
      now: () => NOW,
      random: () => new Uint8Array(10),
    })
    engine.bindUser('u')
    const { mutationId } = engine.mutate('startWorkout', {
      id: id(1),
      routineId: null,
      startedAt: '2026-12-05T10:00:00Z',
      endedAt: null,
      name: null,
      note: null,
    })
    await engine.sync()
    expect(engine.pending()[0]?.state).toBe('quarantined')

    expect(discardHeld(engine, mutationId, { confirmed: false })).toBe('needs_confirmation')
    expect(engine.pending()).toHaveLength(1)
    retryHeld(engine, mutationId)
    expect(engine.pending()[0]?.state).toBe('queued')
    await engine.sync()
    expect(discardHeld(engine, mutationId, { confirmed: true })).toBe('discarded')
    expect(engine.pending()).toEqual([])
  })

  it('headline names each of the five states in plain words', () => {
    expect(statusHeadline(status({}), NOW)).toBe('Synced 1m ago')
    expect(statusHeadline(status({ state: 'syncing' }), NOW)).toBe('Syncing')
    expect(statusHeadline(status({ state: 'offline', pending: 2 }), NOW)).toBe(
      'Server not reachable. 2 changes are safe on this phone and will sync later.',
    )
    expect(statusHeadline(status({ state: 'signed_out', pending: 1 }), NOW)).toBe(
      'Signed out. 1 change waits on this phone until you sign in.',
    )
    expect(statusHeadline(status({ blocked: 1 }), NOW)).toBe('Needs attention: 1 change held back')
    expect(statusHeadline(status({ state: 'unbound' }), NOW)).toBe(
      "This phone holds another account's data",
    )
  })

  it('health check reports version and latency without auth, unreachable otherwise', async () => {
    let t = 1000
    const calls: { url: string; auth: string | undefined }[] = []
    const ok = await checkServer({
      baseUrl: 'http://s.test/',
      now: () => t,
      fetch: async (url, init) => {
        calls.push({ url, auth: init.headers.authorization })
        t += 42
        return { status: 200, json: async () => ({ ok: true, version: '0.4.0', db: 'ok' }) }
      },
    })
    expect(ok).toEqual({ kind: 'reachable', version: '0.4.0', latencyMs: 42 })
    expect(calls).toEqual([{ url: 'http://s.test/health', auth: undefined }])
    const down = await checkServer({
      baseUrl: 'http://s.test',
      now: () => t,
      fetch: async () => {
        throw new TypeError('Network request failed')
      },
    })
    expect(down).toEqual({ kind: 'unreachable' })
    const sick = await checkServer({
      baseUrl: 'http://s.test',
      now: () => t,
      fetch: async () => ({ status: 503, json: async () => ({ ok: false, db: 'error' }) }),
    })
    expect(sick).toEqual({ kind: 'unhealthy' })
  })
})
