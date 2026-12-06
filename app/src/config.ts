/** The server base URL from app.json `expo.extra.serverUrl`; set locally, never committed. */
export function serverUrlFrom(extra: Record<string, unknown> | undefined): string {
  const url = extra?.serverUrl
  if (typeof url !== 'string' || !/^https?:\/\//.test(url))
    throw new Error('app.json expo.extra.serverUrl must be an http(s) URL')
  return url
}

export type ServerUrlParse = { ok: true; url: string } | { ok: false; reason: string }

// Parsed by hand: React Native's URL class does not implement every getter.
const URL_RE = /^(https?):\/\/(\[[0-9a-f:.]+\]|[a-z0-9.-]+)(:\d{1,5})?(\/[^?#\s@]*)?$/i

/**
 * Plain http is only for this phone or your own network (a session token would otherwise cross
 * the internet unencrypted): loopback, private IPv4 (10/8, 172.16/12, 192.168/16), Tailscale's
 * 100.64/10 (WireGuard-encrypted) and `.local` names.
 */
export function plainHttpAllowed(host: string): boolean {
  const h = host.toLowerCase()
  if (h === 'localhost' || h === '[::1]' || h.endsWith('.local')) return true
  const ip = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h)
  if (!ip) return false
  const [a, b] = [Number(ip[1]), Number(ip[2])]
  return (
    a === 127 ||
    a === 10 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127)
  )
}

/** D23: an address typed in Settings (for the Mac mini move): a plain http(s) origin or path. */
export function parseServerUrl(input: string): ServerUrlParse {
  const text = input.trim().replace(/\/+$/, '')
  const match = URL_RE.exec(text)
  if (!match)
    return {
      ok: false,
      reason:
        'Enter just the address, starting with https:// (or http:// on your own network), without a name, password, ? or #.',
    }
  const [, scheme, host] = match
  if (scheme?.toLowerCase() === 'http' && !plainHttpAllowed(host ?? ''))
    return {
      ok: false,
      reason: 'Use https:// for this address. Plain http:// is only for your own network.',
    }
  return { ok: true, url: text }
}

/** The address this launch uses: one saved in Settings, else the build's own. */
export function effectiveServerUrl(
  extra: Record<string, unknown> | undefined,
  saved: string | null,
): string {
  if (saved !== null) {
    const parsed = parseServerUrl(saved)
    if (parsed.ok) return parsed.url
  }
  return serverUrlFrom(extra)
}
