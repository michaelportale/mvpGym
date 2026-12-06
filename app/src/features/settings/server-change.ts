// D23 / F15: changing the server address. The new address must answer /health (checked without
// any credential) before it is saved, and the change signs out first, so the session token issued
// by the old server is never sent to the new one. Signing in again binds the replica (same account
// on the moved server: its queue syncs; another account: refused, data kept).
//
// Defence in depth: the session token is stored with the origin that issued it, and is only ever
// handed out while that origin is the current one.
import { parseServerUrl } from '../../config.ts'
import type { TokenStore } from '../../sync/engine-host.ts'
import type { ServerCheck } from '../diagnostics/diagnostics-model.ts'

/** "https://host:port", lowercased; the URL itself when it has no recognisable origin. */
export function originOf(url: string): string {
  const match = /^(https?:\/\/[^/?#]+)/i.exec(url.trim())
  return (match?.[1] ?? url).toLowerCase()
}

/**
 * A token store bound to the server origin it was issued by. `origin` persists that origin next
 * to the token; a token saved before origins were recorded belongs to `legacyUrl` (the build's own
 * address, the only one older builds used).
 */
export function originBoundTokens(
  raw: TokenStore,
  origin: { get(): string | null; set(value: string | null): void },
  currentUrl: () => string,
  legacyUrl: string,
): TokenStore {
  return {
    get() {
      const token = raw.get()
      if (token === null) return null
      const issuedBy = origin.get() ?? originOf(legacyUrl)
      return issuedBy === originOf(currentUrl()) ? token : null
    },
    set(token) {
      raw.set(token)
      origin.set(token === null ? null : originOf(currentUrl()))
    },
  }
}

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
  input.apply(parsed.url)
  return { kind: 'changed', url: parsed.url }
}
