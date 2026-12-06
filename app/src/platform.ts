// Native wiring only: nothing here runs under Vitest.
import type { FetchLike, ReplicaStorage } from '@gym-next/core'
import Constants from 'expo-constants'
import { deleteItemAsync, getItem, setItemAsync } from 'expo-secure-store'
import { type Api, type ApiFetch, createApi } from './api/api-client.ts'
import { effectiveServerUrl, serverUrlFrom } from './config.ts'
import { type ExportResult, exportFromStorage } from './export/export-bundle.ts'
import { createPhotoStore, type PhotoStore } from './features/body/photo-store.ts'
import { checkServer, type ServerCheck } from './features/diagnostics/diagnostics-model.ts'
import { type StorageCheck, storageCheck } from './features/diagnostics/storage-check.ts'
import { createStills, type Stills } from './features/exercises/stills-model.ts'
import { createReminderStore, type ReminderStore } from './features/reminders/reminders-model.ts'
import { type AgentChange, fetchAgentChanges } from './features/today/agent-model.ts'
import { createSessionStore, type SessionStore } from './features/train/session-store.ts'
import { createExpoNotifications } from './native/expo-notifications.ts'
import { createExpoPhotoFiles } from './native/expo-photos.ts'
import { createExpoStillFiles } from './native/expo-stills.ts'
import type { NotificationsPort } from './native/notifications.ts'
import type { PhotoFiles } from './native/photos.ts'
import { randomBytes } from './random.ts'
import { createDevicePrefs, type DevicePrefs } from './storage/device-prefs.ts'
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
const apiFetch: ApiFetch = (url, init) => fetch(url, init)

let appDb: SqlDb | null = null

/** The app's one SQLite file: the synced replica and device-local tables (drafts) share it. */
export function appSqlDb(): SqlDb {
  appDb ??= openExpoSqlDb('mvpgym.db')
  return appDb
}

let prefs: DevicePrefs | null = null

/** Settings for this phone only: the server address override and local reminders. */
export function appDevicePrefs(): DevicePrefs {
  prefs ??= createDevicePrefs(appSqlDb())
  return prefs
}

/** The server address this build was made with (app.json `expo.extra.serverUrl`). */
export function buildServerUrl(): string {
  return serverUrlFrom(Constants.expoConfig?.extra)
}

/** Read once per launch: a new address saved in Settings applies the next time the app opens. */
const launchServerUrl = (() => {
  let url: string | null = null
  return () => {
    url ??= effectiveServerUrl(Constants.expoConfig?.extra, appDevicePrefs().get('serverUrl'))
    return url
  }
})()

/** The server address this launch talks to: one saved in Settings (D23), else the build's. */
export function appServerUrl(): string {
  return launchServerUrl()
}

/** "1.0.0 (7)": the app version and the iOS build number. */
export function appVersion(): string {
  const config = Constants.expoConfig
  return `${config?.version ?? '?'} (${config?.ios?.buildNumber ?? 'dev'})`
}

let replica: ReplicaStorage | null = null

/** The synced replica in the app's SQLite file, shared by the engine and the crash export. */
function appReplica(): ReplicaStorage {
  replica ??= createSqliteReplica(appSqlDb())
  return replica
}

/** F2: the export, read straight from storage so it works even when a screen crashed. */
export function appExport(): ExportResult {
  return exportFromStorage(appReplica(), {
    accountId: null,
    appVersion: appVersion(),
    nowIso: new Date().toISOString(),
  })
}

/** F2: write, read and delete a probe row in the app's SQLite file. */
export function appStorageCheck(): StorageCheck {
  return storageCheck(appSqlDb(), Date.now())
}

/** F1: the server's /health (no sign-in), with the round trip. */
export function checkAppServer(): Promise<ServerCheck> {
  return checkServer({ baseUrl: appServerUrl(), fetch: fetchLike, now: () => Date.now() })
}

/** Owner-only HTTP calls (tokens, agent review, sessions) with the signed-in session's token. */
export function appApi(): Api {
  const tokenStore = appTokenStore()
  return createApi({ baseUrl: appServerUrl(), token: () => tokenStore.get(), fetch: apiFetch })
}

/** Train's device-local drafts and session UI state (never synced). */
export function createAppSessionStore(): SessionStore {
  return createSessionStore(appSqlDb())
}

export function createAppHost(): EngineHost {
  return createEngineHost({
    storage: appReplica(),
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

let reminders: ReminderStore | null = null

/** Local reminder settings (D24), kept on this phone. */
export function appReminderStore(): ReminderStore {
  reminders ??= createReminderStore(appDevicePrefs())
  return reminders
}

let notifications: NotificationsPort | null = null

export function appNotifications(): NotificationsPort {
  notifications ??= createExpoNotifications()
  return notifications
}
