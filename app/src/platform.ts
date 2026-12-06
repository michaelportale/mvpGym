// Native wiring only: nothing here runs under Vitest.
import type { FetchLike } from '@gym-next/core'
import Constants from 'expo-constants'
import { deleteItemAsync, getItem, setItemAsync } from 'expo-secure-store'
import { serverUrlFrom } from './config.ts'
import { createPhotoStore, type PhotoStore } from './features/body/photo-store.ts'
import { createStills, type Stills } from './features/exercises/stills-model.ts'
import { type AgentChange, fetchAgentChanges } from './features/today/agent-model.ts'
import { createSessionStore, type SessionStore } from './features/train/session-store.ts'
import { createExpoPhotoFiles } from './native/expo-photos.ts'
import { createExpoStillFiles } from './native/expo-stills.ts'
import type { PhotoFiles } from './native/photos.ts'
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

let tokens: TokenStore | null = null

/** The one keychain-backed token store, shared by sync and the stills cache. */
function appTokenStore(): TokenStore {
  tokens ??= secureTokenStore()
  return tokens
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
    tokenStore: appTokenStore(),
    fetch: fetchLike,
    now: () => Date.now(),
    random: () => randomBytes(10),
    setTimer: (fn, ms) => setTimeout(fn, ms),
  })
}

/** Exercise stills cached on the phone, fetched with the signed-in session's token. */
export function createAppStills(): Stills {
  const tokenStore = appTokenStore()
  return createStills(createExpoStillFiles(), {
    baseUrl: appServerUrl(),
    token: () => tokenStore.get(),
  })
}

/** Today's agent-change banner: the newest agent writes, read with the session token. */
export function fetchAppAgentChanges(): Promise<AgentChange[] | null> {
  const tokenStore = appTokenStore()
  return fetchAgentChanges({
    baseUrl: appServerUrl(),
    token: () => tokenStore.get(),
    fetch: fetchLike,
  })
}

/** Progress photos (D19): their index in the app's SQLite file and the files in documents. */
export function createAppPhotos(): { store: PhotoStore; files: PhotoFiles } {
  return { store: createPhotoStore(appSqlDb()), files: createExpoPhotoFiles() }
}
