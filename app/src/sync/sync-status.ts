import type { PendingMutation } from '@mvpgym/core'

export interface SyncStatus {
  /** `unbound`: this phone holds another account's data, so nothing syncs under this login. */
  state: 'idle' | 'syncing' | 'offline' | 'signed_out' | 'unbound'
  lastSyncedAt: string | null
  /** Mutations not yet confirmed by a pull (queued or acked); quarantined ones are listed apart. */
  pending: number
  /** Not yet pushed. */
  queued: number
  /** Pushed and acknowledged, not yet pulled back. */
  acked: number
  quarantined: PendingMutation[]
  /** Writes a safety-brake trip left unpushed in the last sync; they are pushed again next time. */
  blocked: number
  /** When the last sync attempt started, or null before the first. */
  lastAttemptAt: string | null
  /** The server history this phone follows. */
  historyId: string | null
  /** Set once when the server's history changed (restored); cleared when acknowledged. */
  historyResetAt: string | null
  /** The server had no room for this account's writes, so they wait here until someone asks. */
  storageFull: boolean
  /** `offline`, but because the server answered that it is busy; it is tried again later. */
  busy: boolean
  /** The server asks for a newer app; nothing on this phone stops working because of it. */
  update: 'required' | 'recommended' | null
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
  if (status.state === 'unbound') return "This phone holds another account's data"
  if (status.state !== 'idle')
    parts.push(
      status.state === 'signed_out' ? 'signed out' : status.busy ? 'server busy' : status.state,
    )
  if (status.update === 'required') parts.push('update the app')
  if (status.storageFull) parts.push('server storage full')
  if (status.pending > 0) parts.push(`${status.pending} pending`)
  parts.push(ago(status.lastSyncedAt, nowMs))
  return parts.join(' · ')
}
