import { describe, expect, it } from 'vitest'
import { type SyncStatus, syncLabel } from './sync-status.ts'

const NOW = Date.parse('2026-12-03T12:00:00Z')
const status = (over: Partial<SyncStatus>): SyncStatus => ({
  state: 'idle',
  lastSyncedAt: null,
  pending: 0,
  queued: 0,
  acked: 0,
  quarantined: [],
  blocked: 0,
  lastAttemptAt: null,
  historyId: null,
  historyResetAt: null,
  update: null,
  storageFull: false,
  busy: false,
  ...over,
})

describe('syncLabel', () => {
  it('says how long ago the last sync was', () => {
    expect(syncLabel(status({ lastSyncedAt: '2026-12-03T11:59:40Z' }), NOW)).toBe('synced just now')
    expect(syncLabel(status({ lastSyncedAt: '2026-12-03T11:55:00Z' }), NOW)).toBe('synced 5m ago')
    expect(syncLabel(status({ lastSyncedAt: '2026-12-03T09:00:00Z' }), NOW)).toBe('synced 3h ago')
    expect(syncLabel(status({ lastSyncedAt: '2026-12-01T12:00:00Z' }), NOW)).toBe('synced 2d ago')
  })

  it('names the state and the pending count when there is something to say', () => {
    expect(
      syncLabel(
        status({ state: 'offline', pending: 4, lastSyncedAt: '2026-11-30T12:00:00Z' }),
        NOW,
      ),
    ).toBe('offline · 4 pending · synced 3d ago')
    expect(syncLabel(status({ state: 'syncing', pending: 1 }), NOW)).toBe(
      'syncing · 1 pending · never synced',
    )
    expect(syncLabel(status({ state: 'signed_out' }), NOW)).toBe('signed out · never synced')
  })
})

it('asks for an app update only when the server needs one', () => {
  expect(syncLabel(status({ update: 'required' }), NOW)).toBe('update the app · never synced')
  expect(syncLabel(status({ update: 'recommended' }), NOW)).toBe('never synced')
})

it('names a full server account beside what waits', () => {
  expect(
    syncLabel(status({ storageFull: true, pending: 2, lastSyncedAt: '2026-12-03T11:55:00Z' }), NOW),
  ).toBe('server storage full · 2 pending · synced 5m ago')
})
