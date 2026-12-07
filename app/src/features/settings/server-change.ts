// D23 / F15: changing the server address. The new address must answer /health (checked without
// any credential) before it is saved, and the change signs out first, so the session token issued
// by the old server is never sent to the new one. Signing in again binds the replica (same account
// on the moved server: its queue syncs; another account: refused, data kept).
//
// Defence in depth: sync/session-tokens.ts hands the token only to its own origin.
import { parseServerUrl } from '../../config.ts'
import type { ServerCheck } from '../diagnostics/diagnostics-model.ts'

export type ServerChange =
  | { kind: 'changed'; url: string }
  | { kind: 'unchanged' }
  | { kind: 'cancelled' }
  | { kind: 'refused'; reason: string }

export async function changeServer(input: {
  typed: string
  /** The address in use now. */
  current: string
  /** Writes not yet confirmed by the server; they stay queued for the same account. */
  pending: number
  check: (url: string) => Promise<ServerCheck>
  /** Asked only when work is pending; true to go ahead. */
  confirmPending: () => Promise<boolean>
  signOut: () => void
  /** Saves the address and makes it the current one. */
  apply: (url: string) => void
}): Promise<ServerChange> {
  const parsed = parseServerUrl(input.typed)
  if (!parsed.ok) return { kind: 'refused', reason: parsed.reason }
  if (parsed.url === input.current.replace(/\/+$/, '')) return { kind: 'unchanged' }
  const check = await input.check(parsed.url)
  if (check.kind !== 'reachable')
    return {
      kind: 'refused',
      reason:
        check.kind === 'unhealthy'
          ? 'That server answered, but its database is not working. The address was not changed.'
          : 'No mvpGym server answered at that address. The address was not changed.',
    }
  if (input.pending > 0 && !(await input.confirmPending())) return { kind: 'cancelled' }
  input.signOut()
  try {
    input.apply(parsed.url)
  } catch {
    // The sign-out already happened, so say so rather than blaming the address check.
    return { kind: 'refused', reason: 'Signed out; the address could not be saved.' }
  }
  return { kind: 'changed', url: parsed.url }
}
