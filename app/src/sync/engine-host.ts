import {
  createHttpTransport,
  createSyncEngine,
  type FetchLike,
  LoginError,
  login,
  type ReplicaStorage,
  type SyncEngine,
  type SyncTransport,
  setUpAccount,
  signUp,
  updateNeeded,
} from '@mvpgym/core'
import { originOf } from './session-tokens.ts'
import type { SyncStatus } from './sync-status.ts'

export type { SyncStatus } from './sync-status.ts'

export interface TokenStore {
  get(): string | null
  /** `origin`: the server the token came from (the login's own address). */
  set(token: string | null, origin?: string): void
  /** The token for a request to `url` only; stores without it use `get`. */
  tokenFor?(url: string): string | null
  /**
   * Saves a token for the next launch without handing it out: `get` and `tokenFor` answer as
   * before until `set` is called with the same token and origin. True once it is certain to be
   * there at the next launch. Stores without it are taken to save at once.
   */
  prepareSession?(token: string, origin: string): Promise<boolean>
}

export interface EngineHost {
  /** The engine, wrapped so a mutate, discard or retry notifies subscribers and requests a sync. */
  engine: SyncEngine
  status(): SyncStatus
  /**
   * True only when a sync finished cleanly since launch and none is running: then the replica
   * holds the whole server history (while a new one loads, it still holds the old copy).
   */
  replicaComplete(): boolean
  /** Fires after mutate and sync. Returns the unsubscribe function. */
  subscribe(listener: () => void): () => void
  /** Debounced 2 s, never awaited by UI. A no-op while signed out. */
  requestSync(): void
  /** The app came to the foreground: sync unless the last attempt was under a minute ago. */
  foreground(): void
  /** Diagnostics' "Sync now": runs at once; resolves when that sync ends. */
  syncNow(): Promise<void>
  /** The history-reset notice was shown; it is not shown again. */
  acknowledgeHistoryReset(): void
  /**
   * `other_account`: this phone's data belongs to another login; it is never pushed under this
   * one. `not_saved`: the server accepted, but this phone could not store the session; nothing
   * is kept and signing in again is safe.
   */
  signIn(
    login: string,
    password: string,
  ): Promise<
    'ok' | 'bad_credentials' | 'too_many' | 'busy' | 'offline' | 'other_account' | 'not_saved'
  >
  /**
   * An invited person's first sign-in: sets their password with the operator's one-time setup
   * code. A good answer is handled exactly as `signIn` handles one. `bad_code`: the server did
   * not accept the code for this login (it never says which was wrong). `offline` also covers a
   * server from before this route. After `other_account` and `not_saved` the password is set
   * and the code is spent: the way in from there is `signIn`.
   */
  setUp(
    login: string,
    code: string,
    password: string,
  ): Promise<
    | 'ok'
    | 'bad_code'
    | 'bad_password'
    | 'too_many'
    | 'busy'
    | 'offline'
    | 'other_account'
    | 'not_saved'
  >
  /**
   * Makes a new account on the server and signs in to it, handling a good answer exactly as
   * `signIn` does. `closed`: the operator is not taking accounts.
   * `phone_in_use`: this phone holds an account's training, so nothing was sent. After `other_account` and
   * `not_saved` the account exists: the way in from there is `signIn`.
   */
  signUp(account: {
    login: string
    displayName: string
    unit: 'kg' | 'lb'
    password: string
  }): Promise<
    | 'ok'
    | 'closed'
    | 'login_taken'
    | 'bad_details'
    | 'phone_in_use'
    | 'too_many'
    | 'busy'
    | 'offline'
    | 'other_account'
    | 'not_saved'
  >
  /** Clears the token only, keeps the replica and queue. */
  signOut(): void
}

/**
 * Where the last successful sync time is kept on this phone (beside the replica, never synced),
 * so the badge shows it after a relaunch instead of "never synced".
 */
export interface LastSyncStore {
  get(): string | null
  set(iso: string): void
  /** Sign-out or another account: the stored time belongs to a session that is gone. */
  clear(): void
}

/**
 * Keeps, across a relaunch, that the server had no room for this account's writes. Opaque text;
 * the host records whose account and which server it was about, and ignores it for any other.
 */
export interface StorageFullStore {
  get(): string | null
  set(value: string): void
  clear(): void
}

export const SYNC_DEBOUNCE_MS = 2000
/** Retry delays after an offline sync: 15 s, doubling, at most 5 minutes. */
export const RETRY_BASE_MS = 15_000
export const RETRY_MAX_MS = 5 * 60_000
/** A return to the foreground syncs only when the last attempt is at least this old. */
export const FOREGROUND_SYNC_MS = 60_000
const DEVICE = 'iPhone'

export function createEngineHost(deps: {
  storage: ReplicaStorage
  /** The server address; a getter follows a change made in Settings (D23) without a relaunch. */
  baseUrl: string | (() => string)
  tokenStore: TokenStore
  fetch: FetchLike
  now: () => number
  random: () => Uint8Array
  setTimer: (fn: () => void, ms: number) => unknown
  lastSync?: LastSyncStore
  storageFull?: StorageFullStore
  /** This build: its number, or null when it has none, and the text that names it. */
  appBuild?: number | null
  appVersion?: string
}): EngineHost {
  const { storage, tokenStore } = deps
  const baseUrl = typeof deps.baseUrl === 'string' ? () => deps.baseUrl as string : deps.baseUrl
  // Every request asks for the token for its own destination (the session-tokens choke point).
  // A refusal (null) from tokenFor means no token: never fall back to get().
  const tokenAt = (url: string) => () =>
    tokenStore.tokenFor ? tokenStore.tokenFor(url) : tokenStore.get()
  /** The last sync was turned away with a 429: the server is there, only busy. */
  let busy = false
  const syncFetch: FetchLike = async (url, init) => {
    const res = await deps.fetch(url, init)
    if (res.status === 429) busy = true
    return res
  }
  const httpAt = (url: string) =>
    createHttpTransport({ baseUrl: url, token: tokenAt(url), fetch: syncFetch })
  // Each bind captures the address (and token) current at that moment, like the session.
  const transport: SyncTransport = {
    bindSession: () => httpAt(baseUrl()).bindSession?.() ?? httpAt(baseUrl()),
    push: (batch) => httpAt(baseUrl()).push(batch),
    pull: (cursor, limit) => httpAt(baseUrl()).pull(cursor, limit),
  }
  const inner = createSyncEngine({
    storage,
    transport,
    now: deps.now,
    random: deps.random,
    ...(deps.appVersion !== undefined && { appVersion: deps.appVersion }),
  })
  let update: SyncStatus['update'] = null
  const listeners = new Set<() => void>()
  let lastSyncedAt: string | null = readLastSync(deps.lastSync)
  let lastOutcome: 'synced' | 'full' | 'offline' | null = null
  /** The account and server that had no room, as `fullKey` writes it; null when none did. */
  let fullFor: string | null = readStorageFull(deps.storageFull)
  /** A person asked for a sync while one was running: the next one may push to a full account. */
  let manualWanted = false
  let lastAttemptMs: number | null = null
  let blocked = 0
  let historyResetAt: string | null = null
  /** A sign-in found this phone's data belongs to another account; cleared by a good sign-in. */
  let unbound = false
  let timerPending = false
  let running = false
  let rerun = false
  let failures = 0
  let retryPending = false

  const notify = () => {
    for (const listener of [...listeners]) listener()
  }
  /** Open SyncEngine.transaction levels; writes inside one announce once, when it ends. */
  let depth = 0
  let changed = false
  let syncWanted = false
  /** A write happened: announce it now, or when the outermost transaction ends. */
  const wrote = (sync: boolean) => {
    if (depth > 0) {
      changed = true
      syncWanted ||= sync
      return
    }
    notify()
    if (sync) requestSync()
  }

  /** Names this phone's account at the current server; null while nobody owns the replica. */
  function fullKey(): string | null {
    try {
      const owner = storage.userId()
      return owner === null ? null : JSON.stringify([owner, originOf(baseUrl())])
    } catch {
      return null // the database is busy: say nothing rather than guess
    }
  }
  const isFull = () => fullFor !== null && fullFor === fullKey()
  function setFull(key: string | null): void {
    if (fullFor === key) return
    fullFor = key
    try {
      if (key === null) deps.storageFull?.clear()
      else deps.storageFull?.set(key)
    } catch {
      // Only the warning's relaunch depends on it; a refused push brings it back.
    }
  }

  function forgetLastSync(): void {
    lastSyncedAt = null
    try {
      deps.lastSync?.clear()
    } catch {
      // Only the badge's relaunch text depends on it.
    }
  }

  // A stored token is only kept with the account the replica is bound to; adopt guarantees it.
  const owner = storage.userId()
  if (tokenStore.get() !== null) {
    if (owner === null) tokenStore.set(null)
    else inner.bindUser(owner)
  }

  /** `manual`: a person asked. Only that may push to an account the server had no room for. */
  async function runSync(manual = false): Promise<void> {
    if (running) {
      rerun = true
      manualWanted ||= manual
      return
    }
    running = true
    busy = false
    lastAttemptMs = deps.now()
    notify()
    const push = manual || manualWanted || !isFull()
    manualWanted = false
    const key = fullKey()
    const historyBefore = storage.historyId()
    // An unauthorized answer speaks only for the token this run started with.
    const tokenAtStart = tokenStore.get()
    try {
      const report = await inner.sync({ push })
      if (report.storageFull) setFull(key)
      else if (report.outcome === 'synced' && fullFor === key) setFull(null)
      blocked = report.blocked.length
      if (report.app) update = updateNeeded(deps.appBuild ?? null, report.app)
      const historyAfter = storage.historyId()
      if (historyBefore !== null && historyAfter !== null && historyAfter !== historyBefore)
        historyResetAt = new Date(deps.now()).toISOString()
      if (report.outcome === 'synced') {
        lastOutcome = 'synced'
        lastSyncedAt = new Date(deps.now()).toISOString()
        try {
          deps.lastSync?.set(lastSyncedAt)
        } catch {
          // Only the badge's relaunch text depends on it; the sync itself succeeded.
        }
        failures = 0
      } else if (report.outcome === 'full') {
        lastOutcome = 'full' // reached the server, but not fully synced: that time stays
        failures = 0
      } else if (report.outcome === 'offline') {
        lastOutcome = 'offline'
        failures += 1
      } else if (report.outcome === 'unauthorized') {
        if (tokenStore.get() === tokenAtStart) {
          tokenStore.set(null)
          forgetLastSync()
        }
      }
    } catch {
      lastOutcome = 'offline' // storage or engine failure: keep the queue, try again later
      failures += 1
    } finally {
      running = false
    }
    notify()
    if (lastOutcome === 'offline' && failures > 0) scheduleRetry()
    if (rerun) {
      rerun = false
      requestSync()
    }
  }

  /** While offline with writes still queued, try again with backoff until a sync gets through. */
  function scheduleRetry(): void {
    // A full account is not retried on a timer: waiting does not make room.
    if (retryPending || isFull() || tokenStore.get() === null || inner.pending().length === 0)
      return
    retryPending = true
    const ms = Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** Math.min(failures - 1, 10))
    deps.setTimer(() => {
      retryPending = false
      if (tokenStore.get() !== null) void runSync()
    }, ms)
  }

  function requestSync(): void {
    if (timerPending || unbound || tokenStore.get() === null) return
    timerPending = true
    deps.setTimer(() => {
      timerPending = false
      if (tokenStore.get() !== null) void runSync()
    }, SYNC_DEBOUNCE_MS)
  }

  const engine: SyncEngine = {
    ...inner,
    mutate(name, args) {
      const result = inner.mutate(name, args)
      wrote(true)
      return result
    },
    transaction(fn) {
      if (depth === 0) {
        changed = false
        syncWanted = false
      }
      depth += 1
      let committed = false
      try {
        const result = inner.transaction(fn)
        committed = true
        return result
      } finally {
        depth -= 1
        if (depth === 0 && changed) {
          // One announcement for the whole transaction; a rollback also announces, since the
          // view moved under any listener that read it mid-way. Only a commit has work to push.
          const sync = committed && syncWanted
          changed = false
          syncWanted = false
          notify()
          if (sync) requestSync()
        }
      }
    },
    discard(mutationId) {
      inner.discard(mutationId)
      wrote(false)
    },
    retry(mutationId) {
      inner.retry(mutationId)
      wrote(true)
    },
  }

  /**
   * A session the server just issued for a request sent to `url` (a sign-in or a first password
   * setup): store its token for that address and bind this phone's replica to its account.
   *
   * A stored token is trusted at the next launch as the replica owner's, so one is only ever
   * stored for the account that owns the replica, or for a replica nobody owns yet. Until the
   * keychain holds the token it exists for nothing else on the phone: no status shows it, no
   * request carries it and the replica is not bound to its account. `not_saved`: the replica
   * could not be read or bound, or the keychain did not keep the token; no session is kept.
   */
  async function adopt(
    session: { token: string; userId: string },
    url: string,
  ): Promise<'ok' | 'other_account' | 'not_saved'> {
    // The server has already said yes, so from here on the caller always gets an answer it can
    // show: nothing below may throw, whatever the local database or the keychain does.
    const dropToken = () => {
      try {
        tokenStore.set(null)
      } catch {
        // Recording the delete failed; the delete itself is still tried. What is left can only
        // be this replica owner's own token, or one for a replica nobody owns, which the next
        // launch drops.
      }
    }
    const announce = () => {
      try {
        notify()
      } catch {
        // A subscriber that cannot read the database right now reads it at the next change.
      }
    }
    /** This replica's queue belongs to another account; never push it under this login. */
    const refuse = () => {
      unbound = true
      dropToken()
      forgetLastSync()
      announce()
      return 'other_account' as const
    }
    const origin = originOf(url)
    try {
      // Read the owner before anything is stored: another account's token is never held, even
      // for a moment, so neither a failure below nor a crash leaves one for the next launch.
      const owner = storage.userId()
      // bindUser answers 'mismatch' for that owner, and leaves the engine bound to no session.
      if (owner !== null && owner !== session.userId && inner.bindUser(session.userId) !== 'ok')
        return refuse()
      // Signed in means still signed in at the next launch, so the keychain comes first. The
      // token stays out of sight while it does: a sync that ends meanwhile, or a return to the
      // foreground, finds no session, and a refused save leaves nothing to take back.
      if (
        tokenStore.prepareSession !== undefined &&
        !(await tokenStore.prepareSession(session.token, origin))
      )
        return 'not_saved'
    } catch {
      // Nothing is announced: subscribers saw no session before and see none now.
      return 'not_saved'
    }
    let bound: 'ok' | 'mismatch'
    try {
      // Publish the token and bind the replica in one step, with nothing awaited between: the
      // transport binds the token current at bindUser time, and no one sees one without the other.
      tokenStore.set(session.token, origin)
      bound = inner.bindUser(session.userId)
    } catch {
      dropToken()
      return 'not_saved'
    }
    if (bound === 'mismatch') return refuse() // the owner changed while the save was out
    unbound = false
    lastOutcome = null
    announce()
    requestSync()
    return 'ok'
  }

  return {
    engine,
    status() {
      const pending = inner.pending()
      const state: SyncStatus['state'] = unbound
        ? 'unbound'
        : tokenStore.get() === null
          ? 'signed_out'
          : running
            ? 'syncing'
            : lastOutcome === 'offline'
              ? 'offline'
              : 'idle'
      return {
        state,
        lastSyncedAt,
        pending: pending.filter((m) => m.state !== 'quarantined').length,
        queued: pending.filter((m) => m.state === 'queued').length,
        acked: pending.filter((m) => m.state === 'acked').length,
        quarantined: pending.filter((m) => m.state === 'quarantined'),
        blocked,
        lastAttemptAt: lastAttemptMs === null ? null : new Date(lastAttemptMs).toISOString(),
        historyId: storage.historyId(),
        historyResetAt,
        storageFull: isFull(),
        busy: state === 'offline' && busy,
        update,
      }
    },
    replicaComplete: () => !running && (lastOutcome === 'synced' || lastOutcome === 'full'),
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    requestSync,
    foreground() {
      if (lastAttemptMs !== null && deps.now() - lastAttemptMs < FOREGROUND_SYNC_MS) return
      requestSync()
    },
    async syncNow() {
      if (unbound || tokenStore.get() === null) return
      await runSync(true)
    },
    acknowledgeHistoryReset() {
      if (historyResetAt === null) return
      historyResetAt = null
      notify()
    },
    async signIn(loginName, password) {
      let session: { token: string; userId: string }
      // The address the password actually goes to; the token is bound to it, not to whatever
      // address is current when the answer arrives.
      const loginUrl = baseUrl()
      try {
        session = await login({
          baseUrl: loginUrl,
          fetch: deps.fetch,
          login: loginName,
          password,
          device: DEVICE,
        })
      } catch (error) {
        // 401 is a wrong login or password and 400 an unusable one; anything else (network,
        // a 429, 5xx, an unreadable body) is worth retrying later.
        const refused =
          error instanceof LoginError && (error.status === 401 || error.status === 400)
        return refused ? 'bad_credentials' : waitOr(error)
      }
      return adopt(session, loginUrl)
    },
    async setUp(loginName, code, password) {
      let session: { token: string; userId: string }
      const setupUrl = baseUrl() // as in signIn: the token belongs to the address asked
      try {
        session = await setUpAccount({
          baseUrl: setupUrl,
          fetch: deps.fetch,
          login: loginName,
          code,
          password,
          device: DEVICE,
        })
      } catch (error) {
        // Anything else is worth retrying later: the network, 5xx, an unreadable body, or the
        // 404 of a server from before this route.
        const status = error instanceof LoginError ? error.status : null
        if (status === 401) return 'bad_code'
        if (status === 400) return 'bad_password'
        return waitOr(error)
      }
      return adopt(session, setupUrl)
    },
    async signUp(account) {
      // Its session could not be kept here, so the account would be made for nothing.
      try {
        if (storage.userId() !== null) return 'phone_in_use'
      } catch {
        return 'offline' // The phone could not tell, so nothing was sent: worth trying again.
      }
      let session: { token: string; userId: string }
      const signupUrl = baseUrl() // as in signIn: the token belongs to the address asked
      try {
        session = await signUp({
          ...account,
          baseUrl: signupUrl,
          fetch: deps.fetch,
          device: DEVICE,
        })
      } catch (error) {
        const code = error instanceof LoginError ? error.code : null
        if (code === 'signup_closed') return 'closed'
        if (code === 'login_taken') return 'login_taken'
        if (code === 'invalid_input') return 'bad_details'
        return waitOr(error)
      }
      return adopt(session, signupUrl)
    },
    signOut() {
      tokenStore.set(null)
      forgetLastSync()
      notify()
    },
  }
}

/** What was stored about a full account; a store that fails to read means nothing was. */
function readStorageFull(store: StorageFullStore | undefined): string | null {
  try {
    return store?.get() ?? null
  } catch {
    return null
  }
}

/** Why a sign-in could not be tried just now: too many tries, a busy server, or no answer. */
function waitOr(error: unknown): 'too_many' | 'busy' | 'offline' {
  if (!(error instanceof LoginError) || error.status !== 429) return 'offline'
  return error.code === 'too_many_requests' ? 'busy' : 'too_many'
}

/** The stored last sync time; a store that fails to read means none, never a failed launch. */
function readLastSync(store: LastSyncStore | undefined): string | null {
  try {
    return store?.get() ?? null
  } catch {
    return null
  }
}
