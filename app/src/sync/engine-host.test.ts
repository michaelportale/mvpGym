import {
  type Change,
  createMemoryReplicaStorage,
  type FetchLike,
  type ReplicaStorage,
} from '@mvpgym/core'
import { describe, expect, it } from 'vitest'
import { createDevicePrefs } from '../storage/device-prefs.ts'
import { nodeSqlDb } from '../storage/node-sql-db.ts'
import { createSqliteReplica } from '../storage/sqlite-replica.ts'
import {
  createEngineHost,
  type EngineHost,
  type LastSyncStore,
  type StorageFullStore,
  SYNC_DEBOUNCE_MS,
} from './engine-host.ts'
import { createSecureValue, type Keychain } from './secure-value.ts'
import { createSessionTokens, decodeSession, originOf } from './session-tokens.ts'
import { syncLabel } from './sync-status.ts'

const BASE = 'http://server.test'
const T0 = Date.parse('2026-12-01T10:00:00Z')
const USER = 'user-a'
const id = (n: number) => `019adc00-0000-7000-8000-${String(n).padStart(12, '0')}`
const workout = (n: number) => ({
  id: id(n),
  routineId: null,
  startedAt: '2026-12-01T10:00:00Z',
  endedAt: null,
  name: null,
  note: null,
})

type Reply = { status: number; body?: unknown } | 'network_error'

/** A one-account server: applies startWorkout pushes and serves them back as pull changes. */
function fakeServer() {
  const log: Change[] = []
  const calls: { method: string; url: string; body: unknown; auth: string | undefined }[] = []
  let override: ((url: string) => Reply | undefined) | null = null
  let historyId = 'h1'
  let app: { minimum: number; recommended: number } | undefined
  let gate: Promise<void> | null = null
  const fetch: FetchLike = async (url, init) => {
    const body = init.body === undefined ? undefined : JSON.parse(init.body)
    calls.push({ method: init.method, url, body, auth: init.headers.authorization })
    if (gate !== null && url.endsWith('/v1/sync/push')) {
      const held = gate
      gate = null
      await held
    }
    const reply = override?.(url) ?? route(url, body)
    if (reply === 'network_error') throw new TypeError('Network request failed')
    return { status: reply.status, json: async () => reply.body }
  }
  function route(url: string, body: unknown): Reply {
    const path = url.slice(BASE.length)
    if (path === '/v1/auth/login') {
      const { password } = body as { password: string }
      return password === 'right'
        ? { status: 200, body: { token: 'tok-1', expiresAt: '2027-01-01T00:00:00Z', userId: USER } }
        : { status: 401, body: { error: 'invalid_credentials' } }
    }
    if (path === '/v1/auth/setup') {
      const { code, password } = body as { code: string; password: string }
      if ([...password].length < 15) return { status: 400, body: { error: 'invalid_input' } }
      return code === 'GOOD0-C0DE1'
        ? { status: 200, body: { token: 'tok-2', expiresAt: '2027-01-01T00:00:00Z', userId: USER } }
        : { status: 401, body: { error: 'invalid_credentials' } }
    }
    if (path === '/v1/auth/signup')
      return {
        status: 200,
        body: { token: 'tok-3', expiresAt: '2027-01-01T00:00:00Z', userId: USER },
      }
    if (path === '/v1/sync/push') {
      const { mutations } = body as { mutations: { id: string; name: string; args: never }[] }
      const receipts = mutations.map((m) => {
        const rowId = (m.args as { id: string }).id
        if (m.name === 'startWorkout')
          log.push({ id: rowId, op: 'put', table: 'workouts', row: m.args })
        return { id: m.id, appliedSeq: log.length, result: { id: rowId } }
      })
      return { status: 200, body: { historyId, receipts } }
    }
    if (path.startsWith('/v1/sync/pull')) {
      const cursor = Number(new URL(url).searchParams.get('cursor'))
      return {
        status: 200,
        body: { historyId, app, cursor: log.length, hasMore: false, changes: log.slice(cursor) },
      }
    }
    return { status: 404, body: { error: 'not_found' } }
  }
  return {
    fetch,
    calls,
    pushes: () => calls.filter((c) => c.url.endsWith('/v1/sync/push')),
    fail(reply: ((url: string) => Reply | undefined) | null) {
      override = reply
    },
    askFor(builds: typeof app) {
      app = builds
    },
    /** The next push waits until the returned release is called. */
    holdNextPush(): () => void {
      let release = () => {}
      gate = new Promise<void>((resolve) => {
        release = resolve
      })
      return release
    },
    /** A restore from backup: a new history that has lost everything. */
    restore() {
      historyId = 'h2'
      log.length = 0
    },
  }
}

/** A keychain that outlives a host, and remembers every token it was ever asked to hold. */
function keychain() {
  let token: string | null = null
  const everHeld: string[] = []
  return {
    get: () => token,
    set: (t: string | null) => {
      if (t !== null) everHeld.push(t)
      token = t
    },
    everHeld,
  }
}

/** A replica whose owner cannot be read or written while `locked`, as a busy database refuses. */
function lockable(inner: ReplicaStorage) {
  const lock = { locked: false }
  const refuse = () => {
    if (lock.locked) throw new Error('database is locked')
  }
  const storage: ReplicaStorage = {
    ...inner,
    userId: () => {
      refuse()
      return inner.userId()
    },
    setUserId: (id) => {
      refuse()
      inner.setUserId(id)
    },
  }
  return { storage, lock }
}

function setup(
  opts: {
    signedIn?: boolean
    storage?: ReplicaStorage
    lastSync?: LastSyncStore
    storageFull?: StorageFullStore
    baseUrl?: string
    /** The phone's keychain, kept across a relaunch; `signedIn` is then whatever it holds. */
    tokenStore?: ReturnType<typeof keychain>
    appBuild?: number
  } = {},
) {
  const server = fakeServer()
  const storage = opts.storage ?? createMemoryReplicaStorage()
  const tokenStore = opts.tokenStore ?? keychain()
  if (opts.tokenStore === undefined && (opts.signedIn ?? true)) {
    tokenStore.set('tok-0')
    storage.setUserId(USER)
  }
  let now = T0
  let minted = 0
  // Distinct bytes per call, so mutation ids minted in the same millisecond still differ.
  const random = () => Uint8Array.of(0, 0, 0, 0, 0, 0, 0, 0, 0, ++minted)
  const timers: { fn: () => void; ms: number }[] = []
  const host = createEngineHost({
    storage,
    baseUrl: opts.baseUrl ?? BASE,
    tokenStore,
    fetch: server.fetch,
    now: () => now,
    random,
    setTimer: (fn, ms) => timers.push({ fn, ms }),
    ...(opts.storageFull ? { storageFull: opts.storageFull } : {}),
    ...(opts.lastSync ? { lastSync: opts.lastSync } : {}),
    ...(opts.appBuild ? { appBuild: opts.appBuild } : {}),
  })
  /** Fire every debounce timer and let the sync it starts finish; offline retries stay queued. */
  async function flush() {
    const due = () => timers.filter((t) => t.ms === SYNC_DEBOUNCE_MS)
    while (due().length > 0) {
      for (const timer of due()) {
        timers.splice(timers.indexOf(timer), 1)
        timer.fn()
      }
      await settle()
    }
  }
  /** Fire the queued offline retry and let its sync finish. */
  async function retry() {
    const timer = timers.find((t) => t.ms !== SYNC_DEBOUNCE_MS)
    if (!timer) throw new Error('no retry queued')
    timers.splice(timers.indexOf(timer), 1)
    timer.fn()
    await settle()
  }
  return {
    host,
    server,
    storage,
    timers,
    flush,
    retry,
    tokenStore,
    advance: (ms: number) => {
      now += ms
    },
  }
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('engine host', () => {
  it('three quick mutates trigger one sync', async () => {
    const { host, server, timers, flush } = setup()
    for (const n of [1, 2, 3]) host.engine.mutate('startWorkout', workout(n))
    expect(timers).toHaveLength(1)
    expect(timers[0]?.ms).toBe(2000)
    await flush()
    expect(server.pushes()).toHaveLength(1)
    expect(server.pushes()[0]?.body).toMatchObject({ mutations: [{}, {}, {}] })
    expect(host.status()).toMatchObject({
      state: 'idle',
      pending: 0,
      lastSyncedAt: '2026-12-01T10:00:00.000Z',
    })
  })

  it('a mutate during a sync schedules another sync for it', async () => {
    const { host, server, timers } = setup()
    host.engine.mutate('startWorkout', workout(1))
    timers.splice(0)[0]?.fn()
    expect(host.status().state).toBe('syncing')
    host.engine.mutate('startWorkout', workout(2))
    await settle()
    // The in-flight sync only carried the first mutation; the second gets its own timer.
    expect(server.pushes()).toHaveLength(1)
    expect(timers).toHaveLength(1)
    timers.splice(0)[0]?.fn()
    await settle()
    expect(server.pushes()).toHaveLength(2)
    expect(host.status().pending).toBe(0)
  })

  it('a timer that fires mid-sync runs one more sync after it', async () => {
    const { host, server, timers, flush } = setup()
    host.engine.mutate('startWorkout', workout(1))
    timers.splice(0)[0]?.fn()
    host.engine.mutate('startWorkout', workout(2))
    timers.splice(0)[0]?.fn() // the first sync is still in flight
    await settle()
    expect(server.pushes()).toHaveLength(1)
    expect(timers).toHaveLength(1) // queued by the first sync as it finished
    await flush()
    expect(server.pushes()).toHaveLength(2)
    expect(host.status()).toMatchObject({ state: 'idle', pending: 0 })
  })

  it('a stored token resumes syncing for the account the replica belongs to', async () => {
    const storage = createMemoryReplicaStorage()
    storage.setUserId(USER)
    const { host, server, flush } = setup({ signedIn: false, storage })
    expect(host.status().state).toBe('signed_out')
    const resumed = setup({ storage })
    resumed.host.requestSync()
    await resumed.flush()
    expect(resumed.server.calls[0]?.auth).toBe('Bearer tok-0')
    expect(resumed.host.status().state).toBe('idle')
    host.requestSync()
    await flush()
    expect(server.calls).toEqual([])
  })

  it('a stored token without a bound replica is dropped', () => {
    const storage = createMemoryReplicaStorage()
    const server = fakeServer()
    let token: string | null = 'stale'
    const host = createEngineHost({
      storage,
      baseUrl: BASE,
      tokenStore: { get: () => token, set: (t) => (token = t) },
      fetch: server.fetch,
      now: () => T0,
      random: () => new Uint8Array(10),
      setTimer: () => {},
    })
    expect(token).toBeNull()
    expect(host.status().state).toBe('signed_out')
  })

  it('subscribe fires after mutate and after sync, and unsubscribes', async () => {
    const { host, flush } = setup()
    const seen: string[] = []
    const off = host.subscribe(() => seen.push(host.status().state))
    host.engine.mutate('startWorkout', workout(1))
    expect(seen).toEqual(['idle'])
    await flush()
    expect(seen).toEqual(['idle', 'syncing', 'idle'])
    off()
    host.engine.mutate('startWorkout', workout(2))
    expect(seen).toHaveLength(3)
  })

  it('a transaction notifies once when its outermost level ends, not per write', () => {
    const { host, timers } = setup()
    let calls = 0
    host.subscribe(() => calls++)
    host.engine.transaction(() => {
      host.engine.mutate('startWorkout', workout(1))
      host.engine.transaction(() => {
        host.engine.mutate('startWorkout', workout(2))
      })
      expect(calls).toBe(0)
      host.engine.mutate('startWorkout', workout(3))
      expect(calls).toBe(0)
    })
    expect(calls).toBe(1)
    expect(timers).toHaveLength(1)
  })

  it('a rolled-back transaction notifies once if it wrote anything, and never syncs', () => {
    const { host, timers } = setup()
    let calls = 0
    host.subscribe(() => calls++)
    expect(() =>
      host.engine.transaction(() => {
        host.engine.mutate('startWorkout', workout(1))
        throw new Error('boom')
      }),
    ).toThrow('boom')
    expect(calls).toBe(1)
    expect(host.engine.pending()).toHaveLength(0)
    expect(timers).toHaveLength(0)
    expect(() =>
      host.engine.transaction(() => {
        throw new Error('nothing written')
      }),
    ).toThrow('nothing written')
    expect(calls).toBe(1)
  })

  it('an inner rollback inside a committed transaction notifies once and syncs the rest', () => {
    const { host, timers } = setup()
    let calls = 0
    host.subscribe(() => calls++)
    host.engine.transaction(() => {
      host.engine.mutate('startWorkout', workout(1))
      expect(() =>
        host.engine.transaction(() => {
          host.engine.mutate('startWorkout', workout(2))
          throw new Error('inner')
        }),
      ).toThrow('inner')
      expect(calls).toBe(0)
    })
    expect(calls).toBe(1)
    expect(host.engine.pending()).toHaveLength(1)
    expect(timers).toHaveLength(1)
  })

  it('a transaction that writes nothing does not notify', () => {
    const { host } = setup()
    let calls = 0
    host.subscribe(() => calls++)
    expect(host.engine.transaction(() => 7)).toBe(7)
    expect(calls).toBe(0)
  })

  it('unauthorized sync signs out and keeps pending', async () => {
    const { host, server, flush, tokenStore } = setup()
    server.fail(() => ({ status: 401, body: { error: 'unauthorized' } }))
    host.engine.mutate('startWorkout', workout(1))
    await flush()
    expect(tokenStore.get()).toBeNull()
    expect(host.status()).toMatchObject({ state: 'signed_out', pending: 1 })
    expect(host.engine.pending()).toHaveLength(1)
  })

  it('a store that refuses the token for a destination sends no token at all', async () => {
    const server = fakeServer()
    const storage = createMemoryReplicaStorage()
    storage.setUserId(USER)
    const host = createEngineHost({
      storage,
      baseUrl: BASE,
      // The choke point refuses this destination; get() still holds a token for somewhere else.
      tokenStore: { get: () => 'tok-0', set: () => {}, tokenFor: () => null },
      fetch: server.fetch,
      now: () => T0,
      random: () => new Uint8Array(10),
      setTimer: () => {},
    })
    host.engine.mutate('startWorkout', workout(1))
    await host.syncNow()
    // Refused means no token: nothing goes out carrying one (the transport sends nothing at all).
    expect(server.calls.filter((c) => c.auth !== undefined)).toEqual([])
  })

  it('a sync cut off by a sign-out and sign-in ends unbound and leaves the new session alone', async () => {
    const { host, server, flush, tokenStore } = setup()
    host.engine.mutate('startWorkout', workout(1))
    const release = server.holdNextPush()
    server.fail((url) =>
      url.endsWith('/v1/sync/push') ? { status: 401, body: { error: 'unauthorized' } } : undefined,
    )
    await flush() // the sync is now waiting on its push, sent with the old token
    expect(host.status().state).toBe('syncing')
    host.signOut()
    expect(await host.signIn('lifter', 'right')).toBe('ok')
    expect(tokenStore.get()).toBe('tok-1')
    release()
    await settle()
    await settle()
    // The rebind ended the old run as 'unbound' (not the token guard, covered by the next test):
    // it is not 'unauthorized', so the new token stays, and it neither synced nor went offline.
    expect(host.status().state).toBe('idle')
    expect(tokenStore.get()).toBe('tok-1')
  })

  it('an unauthorized answer to an old token never clears a token stored since', async () => {
    const { host, server, flush, tokenStore } = setup()
    host.engine.mutate('startWorkout', workout(1))
    const release = server.holdNextPush()
    server.fail((url) =>
      url.endsWith('/v1/sync/push') ? { status: 401, body: { error: 'unauthorized' } } : undefined,
    )
    await flush()
    // A new token arrives by a path that does not rebind the engine (the guard must not rely on it).
    tokenStore.set('tok-2')
    release()
    await settle()
    await settle()
    expect(host.status().state).not.toBe('syncing')
    expect(tokenStore.get()).toBe('tok-2')
  })

  it('a relaunch shows the last sync from before it, not never synced', async () => {
    const saved: string[] = []
    const lastSync: LastSyncStore = {
      get: () => saved.at(-1) ?? null,
      set: (iso) => {
        saved.push(iso)
      },
      clear: () => {
        saved.length = 0
      },
    }
    const first = setup({ lastSync })
    expect(first.host.status().lastSyncedAt).toBeNull()
    first.host.requestSync()
    await first.flush()
    expect(saved).toEqual(['2026-12-01T10:00:00.000Z'])
    // An offline attempt keeps the stored time.
    first.server.fail(() => 'network_error')
    first.advance(60_000)
    first.host.engine.mutate('startWorkout', workout(1))
    await first.flush()
    expect(saved).toEqual(['2026-12-01T10:00:00.000Z'])
    const relaunched = setup({ storage: first.storage, lastSync })
    expect(relaunched.host.status().lastSyncedAt).toBe('2026-12-01T10:00:00.000Z')
  })

  it('signing out or finding another account forgets the last sync time', async () => {
    const saved: (string | null)[] = []
    const lastSync: LastSyncStore = {
      get: () => saved.at(-1) ?? null,
      set: (iso) => {
        saved.push(iso)
      },
      clear: () => {
        saved.push(null)
      },
    }
    const first = setup({ lastSync })
    first.host.requestSync()
    await first.flush()
    expect(first.host.status().lastSyncedAt).toBe('2026-12-01T10:00:00.000Z')
    first.host.signOut()
    expect(first.host.status().lastSyncedAt).toBeNull()
    expect(lastSync.get()).toBeNull()
    // Another account's sign-in on this replica: its time is not this account's either.
    const storage = createMemoryReplicaStorage()
    storage.setUserId('someone-else')
    saved.push('2026-11-30T10:00:00.000Z')
    const other = setup({ signedIn: false, storage, lastSync })
    expect(await other.host.signIn('lifter', 'right')).toBe('other_account')
    expect(other.host.status().lastSyncedAt).toBeNull()
    expect(lastSync.get()).toBeNull()
  })

  it('a broken last-sync store never fails a sync or the launch', async () => {
    const broken: LastSyncStore = {
      get: () => {
        throw new Error('disk')
      },
      set: () => {
        throw new Error('disk')
      },
      clear: () => {
        throw new Error('disk')
      },
    }
    const { host, flush } = setup({ lastSync: broken })
    expect(host.status().lastSyncedAt).toBeNull()
    host.requestSync()
    await flush()
    expect(host.status()).toMatchObject({ state: 'idle', lastSyncedAt: '2026-12-01T10:00:00.000Z' })
    host.signOut()
    expect(host.status()).toMatchObject({ state: 'signed_out', lastSyncedAt: null })
  })

  it('offline sets state offline and keeps lastSyncedAt', async () => {
    const { host, server, flush, advance } = setup()
    host.requestSync()
    await flush()
    expect(host.status()).toMatchObject({ state: 'idle', lastSyncedAt: '2026-12-01T10:00:00.000Z' })
    server.fail(() => 'network_error')
    advance(60_000)
    host.engine.mutate('startWorkout', workout(1))
    await flush()
    expect(host.status()).toMatchObject({
      state: 'offline',
      lastSyncedAt: '2026-12-01T10:00:00.000Z',
      pending: 1,
    })
    server.fail(null)
    host.requestSync()
    await flush()
    expect(host.status()).toMatchObject({
      state: 'idle',
      lastSyncedAt: '2026-12-01T10:01:00.000Z',
      pending: 0,
    })
  })

  it('the replica counts as complete only after a clean sync this launch and while none runs', async () => {
    const { host, server, timers, flush } = setup()
    // A relaunch may follow a reset that was cut off half way through refilling the base.
    expect(host.replicaComplete()).toBe(false)
    host.requestSync()
    timers.splice(0)[0]?.fn()
    expect(host.replicaComplete()).toBe(false) // syncing
    await settle()
    expect(host.replicaComplete()).toBe(true)
    server.fail(() => 'network_error')
    host.engine.mutate('startWorkout', workout(1))
    await flush()
    expect(host.replicaComplete()).toBe(false)
  })

  it('offline with queued writes retries with backoff until a sync gets through', async () => {
    const { host, server, timers, flush, retry } = setup()
    server.fail(() => 'network_error')
    host.engine.mutate('startWorkout', workout(1))
    await flush()
    expect(timers.map((t) => t.ms)).toEqual([15_000])
    await retry()
    expect(timers.map((t) => t.ms)).toEqual([30_000])
    for (let i = 0; i < 8; i++) await retry()
    expect(timers.map((t) => t.ms)).toEqual([300_000])
    server.fail(null)
    await retry()
    expect(host.status()).toMatchObject({ state: 'idle', pending: 0 })
    expect(timers).toEqual([])
  })

  it('offline with nothing queued waits for the next request instead of retrying', async () => {
    const { host, server, timers, flush } = setup()
    server.fail(() => 'network_error')
    host.requestSync()
    await flush()
    expect(host.status().state).toBe('offline')
    expect(timers).toEqual([])
  })

  it('requestSync does nothing while signed out', async () => {
    const { host, server, timers, flush } = setup({ signedIn: false })
    expect(host.status().state).toBe('signed_out')
    host.engine.mutate('startWorkout', workout(1))
    host.requestSync()
    await flush()
    expect(server.calls).toEqual([])
    expect(timers).toEqual([])
    expect(host.status()).toMatchObject({ state: 'signed_out', pending: 1 })
  })

  it('signIn bad password returns bad_credentials', async () => {
    const { host, tokenStore } = setup({ signedIn: false })
    expect(await host.signIn('lifter', 'wrong')).toBe('bad_credentials')
    expect(tokenStore.get()).toBeNull()
    expect(host.status().state).toBe('signed_out')
  })

  it('signIn without a reachable server returns offline', async () => {
    const { host, server, tokenStore } = setup({ signedIn: false })
    server.fail(() => 'network_error')
    expect(await host.signIn('lifter', 'right')).toBe('offline')
    server.fail(() => ({ status: 503 }))
    expect(await host.signIn('lifter', 'right')).toBe('offline')
    expect(tokenStore.get()).toBeNull()
  })

  it('signIn stores the token, binds the replica and syncs what was queued while signed out', async () => {
    const { host, server, storage, flush, tokenStore } = setup({ signedIn: false })
    host.engine.mutate('startWorkout', workout(1))
    expect(await host.signIn('lifter', 'right')).toBe('ok')
    expect(tokenStore.get()).toBe('tok-1')
    expect(storage.userId()).toBe(USER)
    const login = server.calls.find((c) => c.url.endsWith('/v1/auth/login'))
    expect(login?.body).toEqual({ login: 'lifter', password: 'right', device: 'iPhone' })
    await flush()
    expect(server.pushes()[0]?.auth).toBe('Bearer tok-1')
    expect(host.status()).toMatchObject({ state: 'idle', pending: 0 })
  })

  it('signIn as a different account than the replica belongs to is refused', async () => {
    const storage = createMemoryReplicaStorage()
    storage.setUserId('someone-else')
    const { host, tokenStore } = setup({ signedIn: false, storage })
    expect(await host.signIn('lifter', 'right')).toBe('other_account')
    expect(tokenStore.get()).toBeNull()
    expect(storage.userId()).toBe('someone-else')
  })

  const NEW_PASSWORD = 'fifteen chars!!'

  it('setUp stores the token, binds the replica and syncs what was queued, as signIn does', async () => {
    const { host, server, storage, flush, tokenStore } = setup({ signedIn: false })
    host.engine.mutate('startWorkout', workout(1))
    expect(await host.setUp('bob', 'GOOD0-C0DE1', NEW_PASSWORD)).toBe('ok')
    expect(tokenStore.get()).toBe('tok-2')
    expect(storage.userId()).toBe(USER)
    expect(server.calls.map((c) => c.url)).toEqual([`${BASE}/v1/auth/setup`])
    expect(server.calls[0]?.body).toEqual({
      login: 'bob',
      code: 'GOOD0-C0DE1',
      password: NEW_PASSWORD,
      device: 'iPhone',
    })
    expect(host.status().state).not.toBe('signed_out')
    await flush()
    expect(server.pushes()[0]?.auth).toBe('Bearer tok-2')
    expect(host.status()).toMatchObject({ state: 'idle', pending: 0 })
  })

  it('setUp tells a refused code, a refused password and too many tries apart', async () => {
    const { host, server, tokenStore } = setup({ signedIn: false })
    expect(await host.setUp('bob', 'WRONG-C0DE1', NEW_PASSWORD)).toBe('bad_code')
    expect(await host.setUp('bob', 'GOOD0-C0DE1', 'fourteen chars')).toBe('bad_password')
    server.fail(() => ({ status: 429, body: { error: 'too_many_attempts' } }))
    expect(await host.setUp('bob', 'GOOD0-C0DE1', NEW_PASSWORD)).toBe('too_many')
    expect(tokenStore.get()).toBeNull()
    expect(host.status().state).toBe('signed_out')
  })

  it('setUp against an unreachable server, or one from before the setup route, returns offline', async () => {
    const { host, server, tokenStore } = setup({ signedIn: false })
    server.fail(() => 'network_error')
    expect(await host.setUp('bob', 'GOOD0-C0DE1', NEW_PASSWORD)).toBe('offline')
    // An older server has no such route: it answers 404 not_found.
    server.fail(() => ({ status: 404, body: { error: 'not_found' } }))
    expect(await host.setUp('bob', 'GOOD0-C0DE1', NEW_PASSWORD)).toBe('offline')
    server.fail(() => ({ status: 503 }))
    expect(await host.setUp('bob', 'GOOD0-C0DE1', NEW_PASSWORD)).toBe('offline')
    // A 200 that is not a session is not a sign-in either.
    server.fail(() => ({ status: 200, body: { ok: true } }))
    expect(await host.setUp('bob', 'GOOD0-C0DE1', NEW_PASSWORD)).toBe('offline')
    expect(tokenStore.get()).toBeNull()
  })

  it('setUp on a phone that holds another account is refused and keeps that data', async () => {
    const storage = createMemoryReplicaStorage()
    storage.setUserId('someone-else')
    const { host, tokenStore } = setup({ signedIn: false, storage })
    expect(await host.setUp('bob', 'GOOD0-C0DE1', NEW_PASSWORD)).toBe('other_account')
    expect(tokenStore.get()).toBeNull()
    expect(storage.userId()).toBe('someone-else')
    expect(host.status().state).toBe('unbound')
  })

  const NEW_ACCOUNT = {
    login: 'bea',
    displayName: 'Bea',
    unit: 'lb',
    password: NEW_PASSWORD,
  } as const

  it('signUp stores the token, binds the replica and syncs what was queued', async () => {
    const { host, server, storage, flush, tokenStore } = setup({ signedIn: false })
    host.engine.mutate('startWorkout', workout(1))
    expect(await host.signUp(NEW_ACCOUNT)).toBe('ok')
    expect(tokenStore.get()).toBe('tok-3')
    expect(storage.userId()).toBe(USER)
    expect(server.calls[0]).toMatchObject({
      url: `${BASE}/v1/auth/signup`,
      body: { ...NEW_ACCOUNT, device: 'iPhone' },
    })
    await flush()
    expect(server.pushes()[0]?.auth).toBe('Bearer tok-3')
  })

  it('signUp on a phone that holds a training log sends nothing, so no account is made', async () => {
    const storage = createMemoryReplicaStorage()
    storage.setUserId('someone-else')
    const { host, server, tokenStore } = setup({ signedIn: false, storage })
    expect(await host.signUp(NEW_ACCOUNT)).toBe('phone_in_use')
    storage.userId = () => {
      throw new Error('database is locked')
    }
    expect(await host.signUp(NEW_ACCOUNT)).toBe('offline')
    expect(server.calls).toEqual([])
    expect(tokenStore.get()).toBeNull()
  })

  it('signUp says busy or too many tries, and sends the password once', async () => {
    for (const [error, result] of [
      ['too_many_requests', 'busy'],
      ['too_many_attempts', 'too_many'],
    ] as const) {
      const { host, server, timers } = setup({ signedIn: false })
      let sent = 0
      server.fail(() => {
        sent++
        return { status: 429, body: { error } }
      })
      expect(await host.signUp(NEW_ACCOUNT), error).toBe(result)
      expect(sent, error).toBe(1)
      expect(timers, error).toHaveLength(0)
    }
  })

  it('signUp tells each refusal apart and stores nothing', async () => {
    const { host, server, tokenStore } = setup({ signedIn: false })
    for (const [status, error, result] of [
      [403, 'signup_closed', 'closed'],
      [409, 'login_taken', 'login_taken'],
      [400, 'invalid_input', 'bad_details'],
      [429, 'too_many_attempts', 'too_many'],
      [429, 'too_many_requests', 'busy'],
      [404, 'not_found', 'offline'], // a server from before this route
      [503, 'unavailable', 'offline'],
    ] as const) {
      server.fail(() => ({ status, body: { error } }))
      expect(await host.signUp(NEW_ACCOUNT), error).toBe(result)
    }
    server.fail(() => 'network_error')
    expect(await host.signUp(NEW_ACCOUNT)).toBe('offline')
    expect(tokenStore.get()).toBeNull()
  })

  // The server has issued a session, so only this phone can still refuse it. Both ways in.
  const WAYS_IN = [
    ['signIn', (host: EngineHost) => host.signIn('lifter', 'right'), 'tok-1', '/v1/auth/login'],
    [
      'setUp',
      (host: EngineHost) => host.setUp('bob', 'GOOD0-C0DE1', NEW_PASSWORD),
      'tok-2',
      '/v1/auth/setup',
    ],
  ] as const

  for (const [way, enter, issued] of WAYS_IN) {
    it(`${way} on a phone that holds another account never stores the new session, even for a moment`, async () => {
      const storage = createMemoryReplicaStorage()
      storage.setUserId('someone-else')
      const tokenStore = keychain()
      const { host } = setup({ storage, tokenStore })
      expect(await enter(host)).toBe('other_account')
      // A crash between storing and checking would leave it for the next launch to trust.
      expect(tokenStore.everHeld).not.toContain(issued)
    })

    it(`${way} while the replica cannot be read keeps no session, and a relaunch sends nothing under it`, async () => {
      // Another account's workout waits in this phone's queue, signed out.
      const replica = lockable(createMemoryReplicaStorage())
      replica.storage.setUserId('someone-else')
      const tokenStore = keychain()
      const first = setup({ storage: replica.storage, tokenStore })
      first.host.engine.mutate('startWorkout', workout(1))
      replica.lock.locked = true
      expect(await enter(first.host)).toBe('not_saved')
      expect(tokenStore.get()).toBeNull()
      expect(tokenStore.everHeld).not.toContain(issued)
      // The database answers again and the app is opened again.
      replica.lock.locked = false
      const relaunched = setup({ storage: replica.storage, tokenStore })
      expect(relaunched.host.status()).toMatchObject({ state: 'signed_out', pending: 1 })
      relaunched.host.requestSync()
      await relaunched.host.syncNow()
      await relaunched.flush()
      expect(relaunched.server.calls).toEqual([])
      expect(replica.storage.userId()).toBe('someone-else')
    })

    it(`${way} on a new phone whose replica cannot be bound drops the session it had stored`, async () => {
      const inner = createMemoryReplicaStorage()
      let locked = false
      const storage: ReplicaStorage = {
        ...inner,
        setUserId: (id) => {
          if (locked) throw new Error('database is locked')
          inner.setUserId(id)
        },
      }
      const tokenStore = keychain()
      const first = setup({ storage, tokenStore })
      locked = true
      expect(await enter(first.host)).toBe('not_saved')
      expect(tokenStore.get()).toBeNull()
      expect(storage.userId()).toBeNull()
      expect(first.host.status().state).toBe('signed_out')
      // Trying again once the database answers works: nothing was left half done.
      locked = false
      first.server.fail(null)
      const again = setup({ storage, tokenStore })
      expect(await again.host.signIn('lifter', 'right')).toBe('ok')
      expect(tokenStore.get()).toBe('tok-1')
      expect(storage.userId()).toBe(USER)
    })
  }

  it('signOut clears the token only and keeps the replica and queue', async () => {
    const { host, storage, tokenStore } = setup()
    host.engine.mutate('startWorkout', workout(1))
    host.signOut()
    expect(tokenStore.get()).toBeNull()
    expect(host.status()).toMatchObject({ state: 'signed_out', pending: 1 })
    expect(storage.userId()).toBe(USER)
    expect(host.engine.view().list('workouts')).toHaveLength(1)
  })

  it('lists quarantined mutations, and discard updates the status', async () => {
    const { host, server, flush } = setup()
    server.fail((url) =>
      url.endsWith('/v1/sync/push') ? { status: 409, body: { error: 'id_taken' } } : undefined,
    )
    const { mutationId } = host.engine.mutate('startWorkout', workout(1))
    await flush()
    expect(host.status().quarantined.map((m) => m.id)).toEqual([mutationId])
    expect(host.status().pending).toBe(0)
    let notified = 0
    host.subscribe(() => {
      notified += 1
    })
    host.engine.discard(mutationId)
    expect(notified).toBe(1)
    expect(host.status().quarantined).toEqual([])
  })

  it('status is offline not error when transport is unavailable', async () => {
    const { host, server, flush } = setup()
    server.fail(() => ({ status: 503, body: {} }))
    host.engine.mutate('startWorkout', workout(1))
    await flush()
    expect(host.status()).toMatchObject({ state: 'offline', pending: 1, quarantined: [] })
    expect(host.status().lastAttemptAt).toBe('2026-12-01T10:00:00.000Z')
  })

  it('pending count equals queued plus unpulled acks, zero when queue empty', async () => {
    const { host, server, flush } = setup()
    expect(host.status()).toMatchObject({ pending: 0, queued: 0, acked: 0 })
    // The push lands but the pull fails: one acked, not yet pulled; one more queued after it.
    server.fail((url) => (url.includes('/v1/sync/pull') ? 'network_error' : undefined))
    host.engine.mutate('startWorkout', workout(1))
    await flush()
    host.engine.mutate('startWorkout', workout(2))
    expect(host.status()).toMatchObject({ pending: 2, queued: 1, acked: 1 })
    server.fail(null)
    host.requestSync()
    await flush()
    expect(host.status()).toMatchObject({ pending: 0, queued: 0, acked: 0 })
  })

  it('unbound outcome surfaces as another-account state and blocks sync', async () => {
    const storage = createMemoryReplicaStorage()
    storage.setUserId('user-b')
    const { host, server, flush } = setup({ signedIn: false, storage })
    expect(await host.signIn('lifter', 'right')).toBe('other_account')
    expect(host.status().state).toBe('unbound')
    host.engine.mutate('startWorkout', workout(1))
    host.requestSync()
    await flush()
    expect(server.pushes()).toEqual([])
    expect(syncLabel(host.status(), T0)).toContain("another account's data")
  })

  it('historyId change records a one-time reset notice and keeps queued writes', async () => {
    const { host, server, flush, advance } = setup()
    host.engine.mutate('startWorkout', workout(1))
    await flush()
    expect(host.status().historyResetAt).toBeNull()
    server.fail(() => 'network_error')
    host.engine.mutate('startWorkout', workout(2))
    await flush()
    server.fail(null)
    server.restore()
    advance(60_000)
    host.requestSync()
    await flush()
    expect(host.status().historyResetAt).toBe('2026-12-01T10:01:00.000Z')
    // The write queued before the restore was pushed to the new history.
    expect(host.engine.view().read('workouts', id(2))).toBeDefined()
    host.acknowledgeHistoryReset()
    expect(host.status().historyResetAt).toBeNull()
    host.requestSync()
    await flush()
    expect(host.status().historyResetAt).toBeNull() // once, not on every sync
  })

  it('says when the server asks for a newer app, and keeps logging', async () => {
    const { host, server, flush } = setup({ appBuild: 202611010000 })
    expect(host.status().update).toBeNull()
    server.askFor({ minimum: 202612010000, recommended: 202612010000 })
    host.engine.mutate('startWorkout', workout(1))
    await flush()
    expect(host.status()).toMatchObject({ update: 'required', state: 'idle', pending: 0 })
    server.askFor({ minimum: 0, recommended: 202612010000 })
    await host.syncNow()
    expect(host.status().update).toBe('recommended')
  })

  it('foreground sync skipped when last attempt under 60 s', async () => {
    const { host, server, flush, advance } = setup()
    host.requestSync()
    await flush()
    const before = server.calls.length
    advance(59_000)
    host.foreground()
    await flush()
    expect(server.calls.length).toBe(before)
    advance(2_000)
    host.foreground()
    await flush()
    expect(server.calls.length).toBeGreaterThan(before)
  })

  it('sync now runs at once, without the debounce', async () => {
    const { host, server } = setup()
    await host.syncNow()
    expect(server.calls.some((c) => c.url.includes('/v1/sync/pull'))).toBe(true)
    expect(host.status().lastSyncedAt).toBe('2026-12-01T10:00:00.000Z')
  })

  for (const [way, enter, , route] of WAYS_IN) {
    it(`a server change during an in-flight ${way} binds the token to the address the request went to`, async () => {
      const OTHER = 'http://other.test'
      let url = BASE
      const raw = {
        value: null as string | null,
        get: () => raw.value,
        set: (v: string | null) => {
          raw.value = v
        },
      }
      const tokens = createSessionTokens(raw, () => url, BASE)
      const server = fakeServer()
      const calls: { url: string; auth: string | undefined }[] = []
      const host = createEngineHost({
        storage: createMemoryReplicaStorage(),
        baseUrl: () => url,
        tokenStore: tokens,
        fetch: async (u, init) => {
          calls.push({ url: u, auth: init.headers.authorization })
          if (u.endsWith(route)) url = OTHER // the address changes mid-request
          return server.fetch(u.replace(OTHER, BASE), init)
        },
        now: () => T0,
        random: () => new Uint8Array(10),
        setTimer: () => {},
      })
      expect(await enter(host)).toBe('ok')
      expect(decodeSession(raw.value, BASE)?.origin).toBe(originOf(BASE))
      expect(tokens.get()).toBeNull() // bound to the old host, so never used for the new one
      await host.syncNow()
      expect(calls.filter((c) => c.url.startsWith(OTHER) && c.auth !== undefined)).toEqual([])
    })
  }

  // The phone's own stores, as platform.ts builds them: the keychain value, its pending-delete
  // flag kept in the local database, and the session tokens over both.
  function phone(start: { owner: string | null }) {
    const state = {
      locked: 'none' as 'none' | 'writes' | 'all',
      keychainFails: false,
      /** A sign-out's keychain delete that was recorded and never confirmed. */
      deletePending: false,
      /** While set, a keychain call waits for it: the secure store taking its time. */
      keychainHold: null as Promise<void> | null,
    }
    const items = new Map<string, string>()
    /** Each token that reached the keychain, with the account that owned the phone just then. */
    const landed: { token: string | undefined; owner: string | null }[] = []
    const keychain: Keychain = {
      getItem: (key) => items.get(key) ?? null,
      async setItemAsync(key, value) {
        await state.keychainHold
        if (state.keychainFails) throw new Error('keychain unavailable')
        items.set(key, value)
        landed.push({ token: decodeSession(value, BASE)?.token, owner: inner.userId() })
      },
      async deleteItemAsync(key) {
        await state.keychainHold
        if (state.keychainFails) throw new Error('keychain unavailable')
        items.delete(key)
      },
    }
    const busy = (kind: 'read' | 'write') => {
      if (state.locked === 'all' || (state.locked === 'writes' && kind === 'write'))
        throw new Error('database is locked')
    }
    const pendingDelete = {
      get: () => {
        busy('read')
        return state.deletePending
      },
      set: (on: boolean) => {
        busy('write')
        state.deletePending = on
      },
    }
    const inner = createMemoryReplicaStorage()
    if (start.owner !== null) inner.setUserId(start.owner)
    const storage: ReplicaStorage = {
      ...inner,
      userId: () => {
        busy('read')
        return inner.userId()
      },
      setUserId: (id) => {
        busy('write')
        inner.setUserId(id)
      },
      pending: () => {
        busy('read')
        return inner.pending()
      },
    }
    /** Opens the app: new stores over the same keychain and database, and a new host. */
    function launch() {
      const tokens = createSessionTokens(
        createSecureValue('session_token', keychain, pendingDelete),
        () => BASE,
        BASE,
      )
      const server = fakeServer()
      const timers: (() => void)[] = []
      let minted = 0
      const host = createEngineHost({
        storage,
        baseUrl: BASE,
        tokenStore: tokens,
        fetch: server.fetch,
        now: () => T0,
        random: () => Uint8Array.of(0, 0, 0, 0, 0, 0, 0, 0, 0, ++minted),
        setTimer: (fn) => timers.push(fn),
      })
      // The sync badge: every announcement reads the status, which reads the database.
      const seen: string[] = []
      host.subscribe(() => seen.push(host.status().state))
      /** Fire every timer the host has set (debounced syncs) and let what they start settle. */
      async function fire() {
        for (const fn of timers.splice(0)) fn()
        await settle()
      }
      return { host, tokens, server, seen, fire }
    }
    /** Makes keychain writes wait; the returned function lets them through. */
    function holdKeychain(): () => void {
      let release = () => {}
      state.keychainHold = new Promise<void>((resolve) => {
        release = resolve
      })
      return () => {
        state.keychainHold = null
        release()
      }
    }
    return { state, items, landed, launch, holdKeychain, owner: () => inner.userId() }
  }

  for (const [way, enter] of WAYS_IN) {
    it(`${way} answers other_account, not a rejection, when the database cannot be written during the refusal`, async () => {
      const device = phone({ owner: 'someone-else' })
      const { host, tokens } = device.launch()
      device.state.locked = 'writes'
      await expect(enter(host)).resolves.toBe('other_account')
      device.state.locked = 'none'
      expect(tokens.get()).toBeNull()
      expect(device.items.size).toBe(0)
      expect(host.status().state).toBe('unbound')
    })

    it(`${way} answers other_account when SQLite itself refuses the write that records the refusal`, async () => {
      // The phone's real stores over one SQLite database, as platform.ts wires them: the
      // replica, and the device preferences that hold the keychain value's pending delete.
      const db = nodeSqlDb(':memory:')
      const storage = createSqliteReplica(db)
      const prefs = createDevicePrefs(db)
      storage.setUserId('someone-else')
      const keychain: Keychain = {
        getItem: () => null,
        setItemAsync: async () => {},
        deleteItemAsync: async () => {},
      }
      const tokens = createSessionTokens(
        createSecureValue('session_token', keychain, {
          get: () => prefs.get('tokenDeletePending') !== null,
          set: (on) =>
            on ? prefs.set('tokenDeletePending', '1') : prefs.remove('tokenDeletePending'),
        }),
        () => BASE,
        BASE,
      )
      const host = createEngineHost({
        storage,
        baseUrl: BASE,
        tokenStore: tokens,
        fetch: fakeServer().fetch,
        now: () => T0,
        random: () => new Uint8Array(10),
        setTimer: () => {},
      })
      host.subscribe(() => void host.status())
      // Reads still work and every write fails, as while another connection holds the lock.
      db.exec('PRAGMA query_only = ON')
      expect(() => prefs.set('tokenDeletePending', '1')).toThrow()
      await expect(enter(host)).resolves.toBe('other_account')
      db.exec('PRAGMA query_only = OFF')
      expect(tokens.get()).toBeNull()
      expect(storage.userId()).toBe('someone-else')
      expect(host.status().state).toBe('unbound')
    })

    it(`${way} answers not_saved, not a rejection, when the database cannot be read and a screen is watching`, async () => {
      const device = phone({ owner: 'someone-else' })
      const { host, tokens } = device.launch()
      device.state.locked = 'all'
      await expect(enter(host)).resolves.toBe('not_saved')
      device.state.locked = 'none'
      expect(tokens.get()).toBeNull()
      await settle()
      expect(device.items.size).toBe(0)
      expect(device.launch().host.status().state).toBe('signed_out')
    })

    it(`${way} is not_saved when the keychain refuses the session, and the next launch agrees`, async () => {
      const device = phone({ owner: null })
      const { host, tokens } = device.launch()
      device.state.keychainFails = true
      await expect(enter(host)).resolves.toBe('not_saved')
      // Not signed in now, so not "signed in until the app is next opened".
      expect(tokens.get()).toBeNull()
      expect(host.status().state).toBe('signed_out')
      // And the empty phone still belongs to nobody: it was never bound to this account.
      expect(device.owner()).toBeNull()
      await settle()
      device.state.keychainFails = false
      const relaunched = device.launch()
      expect(relaunched.tokens.get()).toBeNull()
      expect(relaunched.host.status().state).toBe('signed_out')
      // The keychain answers again: signing in works and lasts.
      expect(await relaunched.host.signIn('lifter', 'right')).toBe('ok')
      await settle()
      expect(device.launch().host.status().state).not.toBe('signed_out')
    })

    it(`${way}: the session is used by nothing until the keychain holds it, and never if that fails`, async () => {
      // A phone that was signed in and is signed out again, with a workout waiting to be sent.
      const device = phone({ owner: null })
      const { host, tokens, server, seen, fire } = device.launch()
      expect(await host.signIn('lifter', 'right')).toBe('ok')
      await fire()
      host.signOut()
      host.engine.mutate('startWorkout', workout(1))
      await fire()
      const before = server.calls.length

      // Entering again, on a phone whose keychain is slow and then says no.
      const releaseKeychain = device.holdKeychain()
      const entering = enter(host)
      await settle()
      // While the save is out the session does not exist for anything else on the phone.
      expect(tokens.get()).toBeNull()
      expect(host.status().state).toBe('signed_out')
      host.foreground()
      host.requestSync()
      await host.syncNow()
      await fire()
      expect(server.calls.slice(before).filter((c) => !c.url.includes('/v1/auth/'))).toEqual([])
      expect(seen.at(-1)).toBe('signed_out')

      device.state.keychainFails = true
      releaseKeychain()
      await expect(entering).resolves.toBe('not_saved')
      await fire()
      // The answer and the screen agree: the last state any subscriber was given is signed out.
      expect(seen.at(-1)).toBe('signed_out')
      expect(host.status().state).toBe('signed_out')
      expect(tokens.get()).toBeNull()
      expect(server.calls.slice(before).filter((c) => !c.url.includes('/v1/auth/'))).toEqual([])
      device.state.keychainFails = false
      await settle()
      expect(device.launch().host.status().state).toBe('signed_out')
    })

    it(`${way}: a sync that ends while the save is still out leaves the screen signed out until it lands`, async () => {
      const device = phone({ owner: null })
      const { host, tokens, server, seen } = device.launch()
      expect(await host.signIn('lifter', 'right')).toBe('ok')
      host.engine.mutate('startWorkout', workout(1))
      const releasePush = server.holdNextPush()
      const oldRun = host.syncNow() // waits on its push, sent under the first session
      await settle()
      host.signOut()
      expect(seen.at(-1)).toBe('signed_out')

      const releaseKeychain = device.holdKeychain()
      const entering = enter(host)
      await settle()
      releasePush()
      await oldRun
      await settle()
      // The old run's last announcement arrives during the save: it must not show a session.
      expect(seen.at(-1)).toBe('signed_out')
      expect(tokens.get()).toBeNull()

      device.state.keychainFails = true
      releaseKeychain()
      await expect(entering).resolves.toBe('not_saved')
      expect(seen.at(-1)).toBe('signed_out')
      expect(host.status().state).toBe('signed_out')

      // The same, with a keychain that says yes: signed in exactly when the save has landed.
      device.state.keychainFails = false
      await settle()
      const releaseSecond = device.holdKeychain()
      const again = enter(host)
      await settle()
      expect(host.status().state).toBe('signed_out')
      releaseSecond()
      // (a setup code is spent by now on a real server; this one answers the same either way)
      await expect(again).resolves.toBe('ok')
      expect(seen.at(-1)).not.toBe('signed_out')
      expect(tokens.get()).not.toBeNull()
      await settle()
      expect(device.launch().host.status().state).not.toBe('signed_out')
    })

    it(`${way} on a new phone: a save that lands as the database stops taking writes leaves nothing behind`, async () => {
      const device = phone({ owner: null })
      const { host, tokens, seen } = device.launch()
      const releaseKeychain = device.holdKeychain()
      const entering = enter(host)
      await settle()
      device.state.locked = 'writes' // the bind, and the record of the delete, will both fail
      releaseKeychain()
      await expect(entering).resolves.toBe('not_saved')
      expect(tokens.get()).toBeNull()
      expect(device.owner()).toBeNull()
      expect(seen.filter((state) => state !== 'signed_out')).toEqual([])
      await settle()
      // The keychain write had succeeded; the cleanup still takes it out.
      expect(device.items.size).toBe(0)
      device.state.locked = 'none'
      expect(device.launch().host.status().state).toBe('signed_out')
    })

    it(`${way} is not_saved when the record of an earlier sign-out's delete cannot be cleared, and a reopened app agrees`, async () => {
      // The phone's real stores over one SQLite database, as platform.ts wires them. An earlier
      // sign-out recorded its keychain delete and never saw it confirmed.
      const db = nodeSqlDb(':memory:')
      const storage = createSqliteReplica(db)
      const prefs = createDevicePrefs(db)
      storage.setUserId(USER)
      prefs.set('tokenDeletePending', '1')
      const items = new Map<string, string>([['session_token', 'left-behind']])
      let hold: Promise<void> | null = null
      const keychain: Keychain = {
        getItem: (key) => items.get(key) ?? null,
        async setItemAsync(key, value) {
          await hold
          items.set(key, value)
        },
        async deleteItemAsync(key) {
          items.delete(key)
        },
      }
      /** Opens the app: new stores and a new host over the same keychain and database. */
      const open = () => {
        const tokens = createSessionTokens(
          createSecureValue('session_token', keychain, {
            get: () => prefs.get('tokenDeletePending') !== null,
            set: (on) =>
              on ? prefs.set('tokenDeletePending', '1') : prefs.remove('tokenDeletePending'),
          }),
          () => BASE,
          BASE,
        )
        const host = createEngineHost({
          storage,
          baseUrl: BASE,
          tokenStore: tokens,
          fetch: fakeServer().fetch,
          now: () => T0,
          random: () => new Uint8Array(10),
          setTimer: () => {},
        })
        const seen: string[] = []
        host.subscribe(() => seen.push(host.status().state))
        return { host, tokens, seen }
      }
      // Every write is refused from the start, so the launch's own delete cannot clear the
      // record either: it is still there when the new session reaches the keychain.
      db.exec('PRAGMA query_only = ON')
      const first = open()
      await settle()
      let release = () => {}
      hold = new Promise<void>((resolve) => {
        release = resolve
      })
      const entering = enter(first.host)
      await settle()
      hold = null
      release()
      await expect(entering).resolves.toBe('not_saved')
      expect(first.tokens.get()).toBeNull()
      expect(first.seen.filter((state) => state !== 'signed_out')).toEqual([])
      await settle()
      db.exec('PRAGMA query_only = OFF')
      // What the person was told is what the next launch shows.
      const reopened = open()
      expect(reopened.tokens.get()).toBeNull()
      expect(reopened.host.status().state).toBe('signed_out')
      // With the database writable the record clears, and a sign-in then lasts.
      await settle()
      expect(await reopened.host.signIn('lifter', 'right')).toBe('ok')
      await settle()
      expect(prefs.get('tokenDeletePending')).toBeNull()
      expect(open().host.status().state).not.toBe('signed_out')
    })

    it(`${way} waiting behind a slow keychain and followed by a sign-out stays signed out`, async () => {
      const device = phone({ owner: null })
      const { host, tokens, seen } = device.launch()
      expect(await host.signIn('lifter', 'right')).toBe('ok')
      await settle()
      const before = device.landed.length
      const release = device.holdKeychain()
      host.signOut() // its keychain delete is still out
      const entering = enter(host) // so the new session's save waits behind it
      await settle()
      host.signOut() // and the person signs out again before that save has started
      release()
      await expect(entering).resolves.toBe('not_saved')
      expect(tokens.get()).toBeNull()
      expect(seen.at(-1)).toBe('signed_out')
      await settle()
      // The stale session was never sent to the keychain, so there is nothing a launch could find.
      expect(device.landed.slice(before)).toEqual([])
      expect(device.items.size).toBe(0)
      expect(device.launch().host.status().state).toBe('signed_out')
    })
  }

  it('two first sign-ins as different accounts, overlapping on a slow keychain: no token is ever kept for an account the phone does not belong to', async () => {
    const accountOf: Record<string, string> = { 'tok-1': USER, 'tok-b': 'user-b' }
    for (const firstHasStarted of [true, false]) {
      const device = phone({ owner: null })
      const { host, server } = device.launch()
      const release = device.holdKeychain()
      // Not started: a delete goes out first, so the first save waits its turn behind it.
      if (!firstHasStarted) host.signOut()
      const first = host.signIn('lifter', 'right')
      await settle()
      server.fail((url) =>
        url.endsWith('/v1/auth/login')
          ? {
              status: 200,
              body: { token: 'tok-b', expiresAt: '2027-01-01T00:00:00Z', userId: 'user-b' },
            }
          : undefined,
      )
      const second = host.signIn('other', 'right')
      await settle()
      release()
      const answers = [await first, await second]
      await settle()
      // A launch at any moment trusts the keychain's token as the owner's. So at the moment a
      // token lands, the phone belongs to that token's account or to nobody (a launch then
      // drops it).
      for (const { token, owner } of device.landed)
        expect(owner === null || owner === accountOf[token ?? ''], `${token} with ${owner}`).toBe(
          true,
        )
      // One of them is in, the other was told it was not, and the phone agrees with itself.
      expect(answers.filter((answer) => answer === 'ok')).toHaveLength(1)
      const kept = decodeSession(device.items.get('session_token') ?? null, BASE)?.token
      expect(accountOf[kept ?? '']).toBe(device.owner())
      const relaunched = device.launch()
      expect(relaunched.tokens.get()).toBe(kept)
      expect(relaunched.host.status().state).not.toBe('signed_out')
    }
  })
})

describe('a busy server', () => {
  it('is named, keeps the session and the queue, and is tried again later', async () => {
    const { host, server, timers, flush, retry } = setup()
    server.fail(() => ({ status: 429, body: { error: 'too_many_requests' } }))
    host.engine.mutate('startWorkout', workout(1))
    await flush()
    expect(host.status()).toMatchObject({ state: 'offline', busy: true, queued: 1 })
    expect(timers).toHaveLength(1)
    server.fail(() => 'network_error')
    await retry()
    expect(host.status()).toMatchObject({ state: 'offline', busy: false, queued: 1 })
    server.fail(null)
    await retry()
    expect(host.status()).toMatchObject({ state: 'idle', busy: false, pending: 0 })
  })

  it('tells too many sign-in tries from a busy server', async () => {
    const { host, server } = setup({ signedIn: false })
    server.fail(() => ({ status: 429, body: { error: 'too_many_attempts' } }))
    expect(await host.signIn('a', 'right')).toBe('too_many')
    expect(await host.setUp('a', 'GOOD0-C0DE1', 'long enough password')).toBe('too_many')
    server.fail(() => ({ status: 429, body: { error: 'too_many_requests' } }))
    expect(await host.signIn('a', 'right')).toBe('busy')
    expect(await host.setUp('a', 'GOOD0-C0DE1', 'long enough password')).toBe('busy')
  })
})

describe('a full server account', () => {
  const FULL = { status: 507, body: { error: 'storage_full' } }
  const refusePushes = (url: string) => (url.endsWith('/v1/sync/push') ? FULL : undefined)
  function kept() {
    let value: string | null = null
    return {
      get: () => value,
      set: (next: string) => {
        value = next
      },
      clear: () => {
        value = null
      },
    }
  }

  it('warns, stops pushing by itself across edits and a relaunch, and recovers on Sync now', async () => {
    const storage = createMemoryReplicaStorage()
    const storageFull = kept()
    const tokenStore = keychain()
    tokenStore.set('tok-0')
    storage.setUserId(USER)
    const first = setup({ storage, storageFull, tokenStore })
    await first.host.syncNow()
    const syncedAt = first.host.status().lastSyncedAt
    expect(syncedAt).not.toBeNull()

    first.advance(60_000)
    first.server.fail(refusePushes)
    first.host.engine.mutate('startWorkout', workout(1))
    await first.flush()
    expect(first.host.status()).toMatchObject({
      state: 'idle',
      storageFull: true,
      queued: 1,
      lastSyncedAt: syncedAt,
      quarantined: [],
    })
    expect(first.timers).toEqual([]) // no retry timer
    // Another edit still pulls, but does not push.
    const pulls = () => first.server.calls.filter((c) => c.url.includes('/v1/sync/pull')).length
    const before = pulls()
    first.host.engine.mutate('startWorkout', workout(2))
    await first.flush()
    expect(first.server.pushes()).toHaveLength(1)
    expect(pulls()).toBe(before + 1)

    // Relaunched: the warning is still there, and still nothing is pushed.
    const second = setup({ storage, storageFull, tokenStore })
    expect(second.host.status()).toMatchObject({ storageFull: true, queued: 2 })
    second.server.fail(refusePushes)
    second.host.foreground()
    await second.flush()
    second.advance(24 * 3_600_000)
    second.host.foreground()
    await second.flush()
    expect(second.server.pushes()).toHaveLength(0)

    // A manual try that fails keeps the warning, whether refused or offline.
    await second.host.syncNow()
    expect(second.server.pushes()).toHaveLength(1)
    second.server.fail(() => 'network_error')
    await second.host.syncNow()
    expect(second.host.status()).toMatchObject({ state: 'offline', storageFull: true, queued: 2 })
    expect(second.timers).toEqual([])

    second.server.fail(null)
    await second.host.syncNow()
    expect(second.host.status()).toMatchObject({ state: 'idle', storageFull: false, pending: 0 })
    expect(storageFull.get()).toBeNull()
    // Normal scheduling is back.
    second.host.engine.mutate('startWorkout', workout(3))
    await second.flush()
    expect(second.host.status().pending).toBe(0)
  })

  it('a manual sync asked for while another runs still pushes', async () => {
    const storageFull = kept()
    const { host, server, flush } = setup({ storageFull })
    server.fail(refusePushes)
    host.engine.mutate('startWorkout', workout(1))
    await flush()
    server.fail(null)
    host.requestSync()
    const running = flush()
    void host.syncNow()
    await running
    await flush()
    expect(host.status()).toMatchObject({ storageFull: false, pending: 0 })
  })

  it('is about one account on one server only, and any other 5xx is an outage', async () => {
    const storageFull = kept()
    const { host, server, flush } = setup({ storageFull })
    server.fail(refusePushes)
    host.engine.mutate('startWorkout', workout(1))
    await flush()
    expect(storageFull.get()).not.toBeNull()

    const other = createMemoryReplicaStorage()
    other.setUserId('user-b')
    const tokenStore = keychain()
    tokenStore.set('tok-b')
    expect(setup({ storage: other, storageFull, tokenStore }).host.status().storageFull).toBe(false)
    const mine = createMemoryReplicaStorage()
    mine.setUserId(USER)
    const elsewhere = { storage: mine, storageFull, tokenStore, baseUrl: 'http://other.test' }
    expect(setup(elsewhere).host.status().storageFull).toBe(false)

    for (const reply of [
      { status: 507, body: { error: 'something_else' } },
      { status: 507, body: undefined },
      { status: 500, body: { error: 'storage_full' } },
    ]) {
      const broken = setup()
      broken.server.fail(() => reply)
      broken.host.engine.mutate('startWorkout', workout(1))
      await broken.flush()
      expect(broken.host.status()).toMatchObject({ state: 'offline', storageFull: false })
      expect(broken.timers).toHaveLength(1)
    }
  })

  it('survives a sign-out and a restored server without losing or repeating a write', async () => {
    const storageFull = kept()
    const { host, server, flush } = setup({ storageFull })
    server.fail(refusePushes)
    host.engine.mutate('startWorkout', workout(1))
    await flush()
    host.signOut()
    expect(await host.signIn('a', 'right')).toBe('ok')
    await flush()
    expect(host.status()).toMatchObject({ storageFull: true, queued: 1 })
    server.restore()
    host.requestSync()
    await flush()
    expect(server.pushes()).toHaveLength(1)
    server.fail(null)
    await host.syncNow()
    expect(host.status()).toMatchObject({ storageFull: false, pending: 0 })
    expect(host.engine.view().list('workouts')).toHaveLength(1)
    expect(server.pushes()).toHaveLength(2)
  })
})
