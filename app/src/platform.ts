// Native wiring only: nothing here runs under Vitest.
import type { FetchLike } from '@gym-next/core'
import Constants from 'expo-constants'
import { deleteItemAsync, getItem, setItemAsync } from 'expo-secure-store'
import { serverUrlFrom } from './config.ts'
import { createSessionStore, type SessionStore } from './features/train/session-store.ts'
import { randomBytes } from './random.ts'
import { openExpoSqlDb } from './storage/expo-sql-db.ts'
import type { SqlDb } from './storage/sql-db.ts'
import { createSqliteReplica } from './storage/sqlite-replica.ts'
import { createEngineHost, type EngineHost, type TokenStore } from './sync/engine-host.ts'

const TOKEN_KEY = 'session_token'

/**
 * The session token in the keychain. Reads are served from memory so a sign-out takes effect at
 * once. Keychain writes run one after another and each stores the latest token, so a sign-out's
 * delete can never land after, and wipe, the token of a sign-in that followed it.
 */
function secureTokenStore(): TokenStore {
  let token = getItem(TOKEN_KEY)
  let writes: Promise<void> = Promise.resolve()
  const persist = () =>
    token === null ? deleteItemAsync(TOKEN_KEY) : setItemAsync(TOKEN_KEY, token)
  return {
    get: () => token,
    set(next) {
      token = next
      writes = writes.then(persist).catch(() => {}) // a failed write is retried by the next set
    },
  }
}

const fetchLike: FetchLike = (url, init) => fetch(url, init)

/** The server base URL this build talks to (app.json `expo.extra.serverUrl`). */
export function appServerUrl(): string {
  return serverUrlFrom(Constants.expoConfig?.extra)
}

let appDb: SqlDb | null = null

/** The app's one SQLite file: the synced replica and device-local tables (drafts) share it. */
function appSqlDb(): SqlDb {
  appDb ??= openExpoSqlDb('mvpgym.db')
  return appDb
}

/** Train's device-local drafts and session UI state (never synced). */
export function createAppSessionStore(): SessionStore {
  return createSessionStore(appSqlDb())
}

export function createAppHost(): EngineHost {
  return createEngineHost({
    storage: createSqliteReplica(appSqlDb()),
    baseUrl: appServerUrl(),
    tokenStore: secureTokenStore(),
    fetch: fetchLike,
    now: () => Date.now(),
    random: () => randomBytes(10),
    setTimer: (fn, ms) => setTimeout(fn, ms),
  })
}
