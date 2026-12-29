// Native wiring only: nothing here runs under Vitest.
import { type FetchLike, type ReplicaStorage, uuidv7 } from '@mvpgym/core'
import Constants from 'expo-constants'
import { deleteItemAsync, getItem, setItemAsync } from 'expo-secure-store'
import { type Api, type ApiFetch, createApi } from './api/api-client.ts'
import { effectiveServerUrl, serverUrlFrom } from './config.ts'
import { type ExportResult, exportFromStorage } from './export/export-bundle.ts'
import { createPhotoStore, type PhotoStore } from './features/body/photo-store.ts'
import { checkServer, type ServerCheck } from './features/diagnostics/diagnostics-model.ts'
import { type StorageCheck, storageCheck } from './features/diagnostics/storage-check.ts'
import { createStills, type Stills } from './features/exercises/stills-model.ts'
import { createCardioImporter, parseWhoopWorkouts } from './features/health/cardio-import.ts'
import { createHealthEngine, type HealthEngine } from './features/health/health-engine.ts'
import { createHealthStore } from './features/health/health-store.ts'
import { createReminderStore, type ReminderStore } from './features/reminders/reminders-model.ts'
import { accountFrom } from './features/settings/account.ts'
import { type AgentChange, fetchAgentChanges } from './features/today/agent-model.ts'
import { createSessionStore, type SessionStore } from './features/train/session-store.ts'
import { createExpoHealth } from './native/expo-health.ts'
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
import { createEngineHost, type EngineHost } from './sync/engine-host.ts'
import { createSecureValue, type SecureValue } from './sync/secure-value.ts'
import { createSessionTokens, type SessionTokens } from './sync/session-tokens.ts'

/** One keychain value: the session token and the origin that issued it (sync/session-tokens). */
const TOKEN_KEY = 'session_token'

/** The session token's keychain value; an unconfirmed sign-out delete is remembered in SQLite. */
function secureValue(key: string): SecureValue {
  return createSecureValue(
    key,
    { getItem, setItemAsync, deleteItemAsync },
    {
      get: () => appDevicePrefs().get('tokenDeletePending') !== null,
      set: (on) =>
        on
          ? appDevicePrefs().set('tokenDeletePending', '1')
          : appDevicePrefs().remove('tokenDeletePending'),
    },
  )
}

let tokens: SessionTokens | null = null

/**
 * The one keychain-backed token store, shared by sync, the stills cache and the owner API. It
 * hands out the token only while the server that issued it is the current address.
 */
function appTokenStore(): SessionTokens {
  tokens ??= createSessionTokens(secureValue(TOKEN_KEY), appServerUrl, buildServerUrl())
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

let serverUrl: string | null = null

/** The server address in use: one saved in Settings (D23), else the build's. */
export function appServerUrl(): string {
  serverUrl ??= effectiveServerUrl(Constants.expoConfig?.extra, appDevicePrefs().get('serverUrl'))
  return serverUrl
}

/** Saves a checked address (or null for the build's own) and uses it from now on. */
export function setAppServerUrl(url: string | null): void {
  if (url === null || url === buildServerUrl()) appDevicePrefs().remove('serverUrl')
  else appDevicePrefs().set('serverUrl', url)
  serverUrl = null
}

/** "1.0.0 (7)": the app version and the iOS build number. */
export function appVersion(): string {
  const config = Constants.expoConfig
  return `${config?.version ?? '?'} (${config?.ios?.buildNumber ?? 'dev'})`
}

/** The build number as a number, or null for a build without one. */
function appBuild(): number | null {
  const build = Number(Constants.expoConfig?.ios?.buildNumber)
  return Number.isSafeInteger(build) ? build : null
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

/**
 * Owner-only HTTP calls (tokens, agent review, sessions) with the signed-in session's token.
 * `serverErrors`: see `createApi` (only the WHOOP cards opt in).
 */
export function appApi(options: { serverErrors?: boolean } = {}): Api {
  const tokenStore = appTokenStore()
  return createApi({
    baseUrl: appServerUrl,
    token: tokenStore.tokenFor,
    fetch: apiFetch,
    serverErrors: options.serverErrors,
  })
}

/** Train's device-local drafts and session UI state (never synced). */
export function createAppSessionStore(): SessionStore {
  return createSessionStore(appSqlDb())
}

export function createAppHost(): EngineHost {
  return createEngineHost({
    storage: appReplica(),
    baseUrl: appServerUrl,
    tokenStore: appTokenStore(),
    fetch: fetchLike,
    now: () => Date.now(),
    random: () => randomBytes(10),
    setTimer: (fn, ms) => setTimeout(fn, ms),
    appBuild: appBuild(),
    appVersion: appVersion(),
    lastSync: {
      get: () => appDevicePrefs().get('lastSyncedAt'),
      set: (iso) => appDevicePrefs().set('lastSyncedAt', iso),
      clear: () => appDevicePrefs().remove('lastSyncedAt'),
    },
    storageFull: {
      get: () => appDevicePrefs().get('storageFull'),
      set: (value) => appDevicePrefs().set('storageFull', value),
      clear: () => appDevicePrefs().remove('storageFull'),
    },
  })
}

/** Exercise stills cached on the phone, fetched with the signed-in session's token. */
export function createAppStills(): Stills {
  const tokenStore = appTokenStore()
  return createStills(createExpoStillFiles(), {
    baseUrl: appServerUrl,
    token: tokenStore.tokenFor,
  })
}

/** Today's agent-change banner: the newest agent writes, read with the session token. */
export function fetchAppAgentChanges(): Promise<AgentChange[] | null> {
  const tokenStore = appTokenStore()
  return fetchAgentChanges({
    baseUrl: appServerUrl,
    token: tokenStore.tokenFor,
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

let health: { engine: HealthEngine | null } | null = null

/**
 * Apple Health (B2) over the host's engine, or null where HealthKit is not available, so Settings
 * shows it as unavailable. One engine for the app's life.
 */
export function appHealth(host: EngineHost): HealthEngine | null {
  if (health === null) {
    const port = createExpoHealth()
    health = {
      engine:
        port === null
          ? null
          : createHealthEngine({
              port,
              store: createHealthStore(appSqlDb()),
              sync: host.engine,
              nowMs: () => Date.now(),
              offsetMinutes: () => -new Date().getTimezoneOffset(),
              unit: () => accountFrom(host.engine.view().list('settings'))?.unit ?? 'kg',
              newId: () => uuidv7(Date.now(), randomBytes(10)),
              replicaComplete: host.replicaComplete,
              cardio: createCardioImporter({
                port,
                sync: host.engine,
                // Not connected, switched off or unreachable all mean "no wearable data now".
                async whoopWorkouts(from, to) {
                  const result = await appApi().get(`/v1/whoop/workouts?from=${from}&to=${to}`)
                  return result.kind === 'ok' ? parseWhoopWorkouts(result.body) : null
                },
                nowMs: () => Date.now(),
                offsetMinutes: () => -new Date().getTimezoneOffset(),
                replicaComplete: host.replicaComplete,
              }),
            }),
    }
  }
  return health.engine
}
