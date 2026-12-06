/** The server base URL from app.json `expo.extra.serverUrl`; set locally, never committed. */
export function serverUrlFrom(extra: Record<string, unknown> | undefined): string {
  const url = extra?.serverUrl
  if (typeof url !== 'string' || !/^https?:\/\//.test(url))
    throw new Error('app.json expo.extra.serverUrl must be an http(s) URL')
  return url
}

export type ServerUrlParse = { ok: true; url: string } | { ok: false; reason: string }

/** D23: an address typed in Settings (for the Mac mini move): a plain http(s) origin or path. */
export function parseServerUrl(input: string): ServerUrlParse {
  const text = input.trim()
  const refused = {
    ok: false as const,
    reason: 'Enter the full address, starting with https:// (or http:// on your own network).',
  }
  if (!/^https?:\/\/[^/?#\s]+/i.test(text)) return refused
  let parsed: URL
  try {
    parsed = new URL(text)
  } catch {
    return refused
  }
  if (
    parsed.username !== '' ||
    parsed.password !== '' ||
    parsed.search !== '' ||
    parsed.hash !== ''
  )
    return { ok: false, reason: 'Enter just the address, without a name, password, ? or #.' }
  if (text.includes('?') || text.includes('#') || text.includes('@'))
    return { ok: false, reason: 'Enter just the address, without a name, password, ? or #.' }
  return { ok: true, url: text.replace(/\/+$/, '') }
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
