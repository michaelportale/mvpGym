// The signed-in owner's HTTP calls beyond sync (agent tokens, agent review, sessions), sent with
// the session token. Never throws; the token is only ever put in the Authorization header.

export type ApiFetch = (
  url: string,
  init: { method: 'GET' | 'POST' | 'DELETE'; headers: Record<string, string>; body?: string },
) => Promise<{ status: number; json(): Promise<unknown> }>

export type ApiResult =
  | { kind: 'ok'; status: number; body: unknown }
  /** The server answered no (4xx other than 401); `code` is its `error` field. */
  | { kind: 'refused'; status: number; code: string | null }
  | { kind: 'offline' }
  | { kind: 'signed_out' }

export interface Api {
  get(path: string): Promise<ApiResult>
  post(path: string, body?: unknown): Promise<ApiResult>
  del(path: string): Promise<ApiResult>
}

export function createApi(deps: {
  /** Read per call, so a server change applies at once. */
  baseUrl: string | (() => string)
  /** The token for this exact request address (the session-tokens choke point). */
  token: (url: string) => string | null
  fetch: ApiFetch
  /**
   * Opt-in (the WHOOP cards): a 5xx that carries an `error` code is `refused` with that code
   * instead of `offline`, so the caller can name the failing upstream. Off for everyone else,
   * except for a 507 `storage_full`, which is always `refused`.
   */
  serverErrors?: boolean
}): Api {
  const baseOf = () =>
    (typeof deps.baseUrl === 'string' ? deps.baseUrl : deps.baseUrl()).replace(/\/+$/, '')
  async function call(
    method: 'GET' | 'POST' | 'DELETE',
    path: string,
    body?: unknown,
  ): Promise<ApiResult> {
    const url = `${baseOf()}${path}`
    const token = deps.token(url)
    if (token === null) return { kind: 'signed_out' }
    const headers: Record<string, string> = { authorization: `Bearer ${token}` }
    if (body !== undefined) headers['content-type'] = 'application/json'
    let res: Awaited<ReturnType<ApiFetch>>
    try {
      res = await deps.fetch(url, {
        method,
        headers,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      })
    } catch {
      return { kind: 'offline' }
    }
    const read = async (): Promise<unknown> => {
      try {
        return await res.json()
      } catch {
        return null
      }
    }
    if (res.status === 204) return { kind: 'ok', status: 204, body: null }
    if (res.status >= 200 && res.status < 300)
      return { kind: 'ok', status: res.status, body: await read() }
    if (res.status === 401) return { kind: 'signed_out' }
    if (res.status >= 400 && res.status < 500) {
      const error = ((await read()) as { error?: unknown } | null)?.error
      return { kind: 'refused', status: res.status, code: typeof error === 'string' ? error : null }
    }
    // A full account is an answer about this account, not an outage, so every caller hears it.
    if (res.status === 507 || (deps.serverErrors === true && res.status >= 500)) {
      const error = ((await read()) as { error?: unknown } | null)?.error
      if (error === 'storage_full' || (deps.serverErrors === true && typeof error === 'string'))
        return { kind: 'refused', status: res.status, code: error }
    }
    return { kind: 'offline' }
  }
  return {
    get: (path) => call('GET', path),
    post: (path, body) => call('POST', path, body),
    del: (path) => call('DELETE', path),
  }
}
