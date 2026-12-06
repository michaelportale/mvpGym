// F1 Diagnostics: the status headline in plain words, held-write actions, and the server check.
import type { FetchLike, SyncEngine } from '@gym-next/core'
import type { SyncStatus } from '../../sync/sync-status.ts'

const MINUTE = 60_000

const changes = (n: number) => (n === 1 ? '1 change' : `${n} changes`)

function ago(iso: string, nowMs: number): string {
  const minutes = Math.max(0, Math.floor((nowMs - Date.parse(iso)) / MINUTE))
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes}m ago`
  if (minutes < 60 * 24) return `${Math.floor(minutes / 60)}h ago`
  return `${Math.floor(minutes / (60 * 24))}d ago`
}

/** "Is my data safe off this phone?" in one line: synced, syncing, offline, signed out, attention. */
export function statusHeadline(status: SyncStatus, nowMs: number): string {
  if (status.state === 'unbound') return "This phone holds another account's data"
  const held = status.quarantined.length + status.blocked
  if (held > 0) return `Needs attention: ${changes(held)} held back`
  if (status.state === 'signed_out')
    return status.pending === 0
      ? 'Signed out. Nothing is waiting on this phone.'
      : `Signed out. ${changes(status.pending)} ${status.pending === 1 ? 'waits' : 'wait'} on this phone until you sign in.`
  if (status.state === 'syncing') return 'Syncing'
  if (status.state === 'offline')
    return status.pending === 0
      ? 'Server not reachable. Nothing is waiting on this phone.'
      : `Server not reachable. ${changes(status.pending)} ${status.pending === 1 ? 'is' : 'are'} safe on this phone and will sync later.`
  if (status.pending > 0) return `${changes(status.pending)} waiting to sync`
  return status.lastSyncedAt === null
    ? 'Not synced yet'
    : `Synced ${ago(status.lastSyncedAt, nowMs)}`
}

export function retryHeld(engine: SyncEngine, mutationId: string): void {
  engine.retry(mutationId)
}

/** Discarding a held write loses it, so the caller must have asked first. */
export function discardHeld(
  engine: SyncEngine,
  mutationId: string,
  opts: { confirmed: boolean },
): 'discarded' | 'needs_confirmation' {
  if (!opts.confirmed) return 'needs_confirmation'
  engine.discard(mutationId)
  return 'discarded'
}

export type ServerCheck =
  | { kind: 'reachable'; version: string | null; latencyMs: number }
  | { kind: 'unhealthy' }
  | { kind: 'unreachable' }

/** GET /health, which needs no sign-in: the server's version and the round trip. */
export async function checkServer(deps: {
  baseUrl: string
  fetch: FetchLike
  now: () => number
}): Promise<ServerCheck> {
  const started = deps.now()
  try {
    const res = await deps.fetch(`${deps.baseUrl.replace(/\/+$/, '')}/health`, {
      method: 'GET',
      headers: {},
    })
    const latencyMs = deps.now() - started
    if (res.status !== 200)
      return res.status >= 500 ? { kind: 'unhealthy' } : { kind: 'unreachable' }
    const body = (await res.json()) as { version?: unknown } | null
    return {
      kind: 'reachable',
      version: typeof body?.version === 'string' ? body.version : null,
      latencyMs,
    }
  } catch {
    return { kind: 'unreachable' }
  }
}
