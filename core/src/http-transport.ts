import { z } from 'zod'
import type { PullResult, PushResult, SyncTransport } from './sync-engine.ts'
import { pullResponseSchema, pushResponseSchema } from './sync-wire.ts'

export type FetchLike = (
  url: string,
  init: { method: 'GET' | 'POST'; headers: Record<string, string>; body?: string },
) => Promise<{ status: number; json(): Promise<unknown> }>

/** Login failed with an HTTP error; `code` is the server's `error` field. */
export class LoginError extends Error {
  readonly status: number
  readonly code: string

  constructor(status: number, code: string) {
    super(code)
    this.name = 'LoginError'
    this.status = status
    this.code = code
  }
}

const errorBody = z.looseObject({ error: z.string() })
const sessionSchema = z.looseObject({
  token: z.string(),
  expiresAt: z.string(),
  userId: z.string(),
})

/**
 * Statuses that blame the mutations themselves; the engine bisects and quarantines on these.
 * Anything else (403, 429, other 4xx, 5xx) is transient and must never quarantine.
 */
const REJECTED: ReadonlySet<number> = new Set([400, 404, 409, 413, 422])

const trimSlash = (url: string) => url.replace(/\/+$/, '')

async function errorCode(res: { status: number; json(): Promise<unknown> }): Promise<string> {
  try {
    const parsed = errorBody.safeParse(await res.json())
    if (parsed.success) return parsed.data.error
  } catch {
    // fall through to the status-derived code
  }
  return `http_${res.status}`
}

/** Fetch and decode a 2xx body, or classify the failure. Never throws. */
async function request<T>(
  fetch: FetchLike,
  url: string,
  init: Parameters<FetchLike>[1],
  schema: z.ZodType<T>,
): Promise<
  | { kind: 'ok'; data: T }
  | { kind: 'rejected'; status: number; code: string }
  | { kind: 'unauthorized' }
  | { kind: 'unavailable' }
> {
  try {
    const res = await fetch(url, init)
    if (res.status === 401) return { kind: 'unauthorized' }
    if (REJECTED.has(res.status))
      return { kind: 'rejected', status: res.status, code: await errorCode(res) }
    if (res.status < 200 || res.status >= 300) return { kind: 'unavailable' }
    const parsed = schema.safeParse(await res.json())
    // A 2xx body we cannot read is never treated as an ack.
    return parsed.success ? { kind: 'ok', data: parsed.data } : { kind: 'unavailable' }
  } catch {
    return { kind: 'unavailable' }
  }
}

export function createHttpTransport(opts: {
  baseUrl: string
  token: () => string | null
  fetch: FetchLike
}): SyncTransport {
  const base = trimSlash(opts.baseUrl)
  return {
    async push(batch): Promise<PushResult> {
      const token = opts.token()
      if (token === null) return { kind: 'unauthorized' }
      const res = await request(
        opts.fetch,
        `${base}/v1/sync/push`,
        {
          method: 'POST',
          headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
          body: JSON.stringify({
            mutations: batch.map(({ id, name, args }) => ({ id, name, args })),
          }),
        },
        pushResponseSchema,
      )
      if (res.kind !== 'ok') return res
      return {
        kind: 'ok',
        receipts: res.data.receipts.map(({ id, appliedSeq }) => ({ id, appliedSeq })),
      }
    },
    async pull(cursor, limit): Promise<PullResult> {
      const token = opts.token()
      if (token === null) return { kind: 'unauthorized' }
      const query = `cursor=${cursor}&limit=${limit}` // integers: no encoding needed
      const res = await request(
        opts.fetch,
        `${base}/v1/sync/pull?${query}`,
        { method: 'GET', headers: { authorization: `Bearer ${token}` } },
        pullResponseSchema,
      )
      if (res.kind === 'ok') return { kind: 'ok', ...res.data }
      // Pull has no per-request rejection: treat it as a transient failure.
      return res.kind === 'rejected' ? { kind: 'unavailable' } : res
    },
  }
}

export async function login(opts: {
  baseUrl: string
  fetch: FetchLike
  login: string
  password: string
  device: string
}): Promise<{ token: string; expiresAt: string; userId: string }> {
  const res = await opts.fetch(`${trimSlash(opts.baseUrl)}/v1/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ login: opts.login, password: opts.password, device: opts.device }),
  })
  if (res.status !== 200) throw new LoginError(res.status, await errorCode(res))
  const { token, expiresAt, userId } = sessionSchema.parse(await res.json())
  return { token, expiresAt, userId }
}
