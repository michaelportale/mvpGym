import type { PendingMutation } from '@gym-next/core'

export interface SyncStatus {
  state: 'idle' | 'syncing' | 'offline' | 'signed_out'
  lastSyncedAt: string | null
  /** Mutations not yet confirmed by a pull (queued or acked); quarantined ones are listed apart. */
  pending: number
  quarantined: PendingMutation[]
}

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

function ago(lastSyncedAt: string | null, nowMs: number): string {
  if (lastSyncedAt === null) return 'never synced'
  const elapsed = Math.max(0, nowMs - Date.parse(lastSyncedAt))
  if (elapsed < MINUTE) return 'synced just now'
  if (elapsed < HOUR) return `synced ${Math.floor(elapsed / MINUTE)}m ago`
  if (elapsed < DAY) return `synced ${Math.floor(elapsed / HOUR)}h ago`
  return `synced ${Math.floor(elapsed / DAY)}d ago`
}

/** One line for the sync badge: state (unless idle), pending count (unless 0), time since sync. */
export function syncLabel(status: SyncStatus, nowMs: number): string {
  const parts: string[] = []
  if (status.state !== 'idle')
    parts.push(status.state === 'signed_out' ? 'signed out' : status.state)
  if (status.pending > 0) parts.push(`${status.pending} pending`)
  parts.push(ago(status.lastSyncedAt, nowMs))
  return parts.join(' · ')
}
