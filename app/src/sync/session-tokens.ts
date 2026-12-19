// The one choke point for the session token (D23/F15). The token is kept with the server origin
// that issued it, in ONE keychain value (so a crash can never leave a token bound to the wrong
// address), and handed out only for a request whose destination is that origin while that origin
// is also the current server address. Every authenticated fetch asks `tokenFor(requestUrl)`.
import type { TokenStore } from './engine-host.ts'

export interface BoundSession {
  token: string
  origin: string
}

/** "https://host:port", lowercased; the text itself when it has no recognisable origin. */
export function originOf(url: string): string {
  const match = /^(https?:\/\/[^/?#]+)/i.exec(url.trim())
  return (match?.[1] ?? url).toLowerCase()
}

export function encodeSession(session: BoundSession): string {
  return JSON.stringify({ token: session.token, origin: session.origin })
}

/**
 * Reads the keychain value. A bare token (older builds) was issued by the build's own address,
 * the only one they used. Anything malformed, or missing its origin, gives no session.
 */
export function decodeSession(raw: string | null, legacyUrl: string): BoundSession | null {
  if (raw === null || raw === '') return null
  if (!raw.startsWith('{')) return { token: raw, origin: originOf(legacyUrl) }
  try {
    const value = JSON.parse(raw) as { token?: unknown; origin?: unknown }
    return typeof value.token === 'string' && value.token !== '' && typeof value.origin === 'string'
      ? { token: value.token, origin: value.origin }
      : null
  } catch {
    return null
  }
}

export interface SessionTokens extends TokenStore {
  /** The token for a request to `url`, or null when that is not the token's own origin. */
  tokenFor(url: string): string | null
}

export function createSessionTokens(
  keychain: {
    get(): string | null
    set(value: string | null): void
    prepare?(value: string): Promise<boolean>
  },
  currentUrl: () => string,
  legacyUrl: string,
): SessionTokens {
  const tokenFor = (url: string): string | null => {
    const session = decodeSession(keychain.get(), legacyUrl)
    if (session === null) return null
    const destination = originOf(url)
    return destination === session.origin && destination === originOf(currentUrl())
      ? session.token
      : null
  }
  return {
    tokenFor,
    get: () => tokenFor(currentUrl()),
    set(token, origin) {
      keychain.set(
        token === null ? null : encodeSession({ token, origin: origin ?? originOf(currentUrl()) }),
      )
    },
    // The same text `set` writes, so publishing a prepared session writes nothing more. A
    // keychain that cannot save ahead (tests) is taken to save at once.
    prepareSession: (token, origin) =>
      keychain.prepare?.(encodeSession({ token, origin })) ?? Promise.resolve(true),
  }
}
