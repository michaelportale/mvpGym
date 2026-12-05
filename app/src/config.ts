/** The server base URL from app.json `expo.extra.serverUrl`; set locally, never committed. */
export function serverUrlFrom(extra: Record<string, unknown> | undefined): string {
  const url = extra?.serverUrl
  if (typeof url !== 'string' || !/^https?:\/\//.test(url))
    throw new Error('app.json expo.extra.serverUrl must be an http(s) URL')
  return url
}
