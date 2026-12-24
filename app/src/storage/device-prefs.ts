// Settings that belong to this phone only (never synced, so no contract change): the server
// address override (D23), local reminders (D24), the last successful sync time (the badge), a full
// server account (the warning) and whether a sign-out's keychain delete is still unconfirmed.
import type { SqlDb } from './sql-db.ts'

export type DevicePrefKey =
  | 'serverUrl'
  | 'reminders'
  | 'lastSyncedAt'
  | 'storageFull'
  | 'tokenDeletePending'

export interface DevicePrefs {
  get(key: DevicePrefKey): string | null
  set(key: DevicePrefKey, value: string): void
  remove(key: DevicePrefKey): void
}

export function createDevicePrefs(db: SqlDb): DevicePrefs {
  db.exec(
    'CREATE TABLE IF NOT EXISTS local_device_prefs (key TEXT PRIMARY KEY, value TEXT NOT NULL)',
  )
  return {
    get: (key) =>
      db.get<{ value: string }>('SELECT value FROM local_device_prefs WHERE key = ?', key)?.value ??
      null,
    set(key, value) {
      db.run(
        'INSERT INTO local_device_prefs (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
        key,
        value,
      )
    },
    remove(key) {
      db.run('DELETE FROM local_device_prefs WHERE key = ?', key)
    },
  }
}
