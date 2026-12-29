import { z } from 'zod'
import { appBuildsSchema } from './app-builds.ts'
import type { PullResult, PushResult, SyncTransport } from './sync-engine.ts'
import { pullResponseSchema, pushResponseSchema } from './sync-wire.ts'
import { tolerantPage } from './tolerant-page.ts'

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
 * The per-mutation failures the sync push route emits (server/src/sync.ts, training-store.ts,
 * http.ts, app.ts), by status. Only these blame the mutations, so only these may lead the engine
 * to bisect and quarantine. Anything else (a route-level not_found from a wrong base URL or a
 * proxy, an unreadable body, 403, 429, 5xx) is transient and must never quarantine.
 */
/** Per-mutation rejection codes the server can send, by status; anything else is "unavailable". */
export const MUTATION_ERRORS: Readonly<Record<number, readonly string[]>> = {
  400: ['invalid_input', 'invalid_json', 'unknown_mutation', 'invalid_parent'],
  404: ['row_not_found'],
  409: ['mutation_conflict', 'id_taken', 'in_use', 'duplicate_name', 'goal_exists'],
  413: ['payload_too_large'],
}

const appOnly = z.looseObject({ app: appBuildsSchema })

/** A page this build cannot read still says which build could: that is when the notice matters. */
const pullPageSchema = z.unknown().transform((body) => {
  const { page, skipped } = tolerantPage(body)
  const parsed = pullResponseSchema.safeParse(page)
  if (parsed.success) return { ...parsed.data, readable: true as const, skipped }
  return { readable: false as const, app: appOnly.safeParse(body).data?.app }
})

const trimSlash = (url: string) => url.replace(/\/+$/, '')

async function readError(res: { json(): Promise<unknown> }) {
  try {
    const parsed = errorBody.safeParse(await res.json())
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

type Response<T> =
  | { kind: 'ok'; data: T }
  | { kind: 'failed'; status: number; error: z.infer<typeof errorBody> | null }
  | { kind: 'unauthorized' }
  | { kind: 'unavailable' }

/** Fetch and decode a 2xx body, or classify the failure. Never throws. */
async function request<T>(
  fetch: FetchLike,
  url: string,
  init: Parameters<FetchLike>[1],
  schema: z.ZodType<T>,
): Promise<Response<T>> {
  try {
    const res = await fetch(url, init)
    if (res.status === 401) return { kind: 'unauthorized' }
    // 507 is read like a refusal: only its exact code tells a full account from a broken server.
    if ((res.status >= 400 && res.status < 500) || res.status === 507)
      return { kind: 'failed', status: res.status, error: await readError(res) }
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
    bindSession() {
      const boundToken = opts.token()
      return createHttpTransport({
        ...opts,
        token: () => (opts.token() === boundToken ? boundToken : null),
      })
    },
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
      if (opts.token() !== token) return { kind: 'unauthorized' }
      if (res.kind === 'failed') {
        const { status } = res
        const code = res.error?.error
        if (status === 507 && code === 'storage_full') return { kind: 'full' }
        return code !== undefined && MUTATION_ERRORS[status]?.includes(code)
          ? { kind: 'rejected', status, code }
          : { kind: 'unavailable' }
      }
      if (res.kind !== 'ok') return res
      return {
        kind: 'ok',
        historyId: res.data.historyId,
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
        pullPageSchema,
      )
      if (opts.token() !== token) return { kind: 'unauthorized' }
      if (res.kind === 'ok') {
        if (!res.data.readable)
          return { kind: 'unavailable', ...(res.data.app && { app: res.data.app }) }
        const { historyId, cursor: next, hasMore, changes, skipped, app } = res.data // drop unknown envelope fields
        return {
          kind: 'ok',
          historyId,
          cursor: next,
          hasMore,
          changes,
          ...(skipped && { skipped }),
          ...(app && { app }),
        }
      }
      if (res.kind !== 'failed') return res
      // The cursor belongs to a different server history (reset or restore).
      if (res.status === 400 && res.error?.error === 'invalid_cursor') {
        const { historyId } = res.error
        if (typeof historyId === 'string' && historyId.length > 0)
          return { kind: 'reset', historyId }
      }
      return { kind: 'unavailable' }
    },
  }
}

type Session = { token: string; expiresAt: string; userId: string }

/** A public sign-in route: posts `body`, returns the session, or throws `LoginError`. */
async function requestSession(
  opts: { baseUrl: string; fetch: FetchLike },
  path: string,
  body: Record<string, string>,
): Promise<Session> {
  const res = await opts.fetch(`${trimSlash(opts.baseUrl)}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (res.status !== 200)
    throw new LoginError(res.status, (await readError(res))?.error ?? `http_${res.status}`)
  const { token, expiresAt, userId } = sessionSchema.parse(await res.json())
  return { token, expiresAt, userId }
}

export async function login(opts: {
  baseUrl: string
  fetch: FetchLike
  login: string
  password: string
  device: string
}): Promise<Session> {
  const { login, password, device } = opts
  return requestSession(opts, '/v1/auth/login', { login, password, device })
}

/**
 * Makes an account and signs in (`POST /v1/auth/signup`). Throws `LoginError` like `login`: 403
 * while sign-up is closed, 409 for a login already in use, 400 for details the server does not
 * accept, 429 for too many tries.
 */
export async function signUp(opts: {
  baseUrl: string
  fetch: FetchLike
  login: string
  displayName: string
  unit: 'kg' | 'lb'
  password: string
  device: string
}): Promise<Session> {
  const { login, displayName, unit, password, device } = opts
  return requestSession(opts, '/v1/auth/signup', { login, displayName, unit, password, device })
}

/**
 * An invited person sets their first password with the operator's one-time setup code and is
 * signed in (`POST /v1/auth/setup`). Throws `LoginError` like `login`: 401 for a code or login
 * the server does not accept, 400 for a password it does not accept, 429 for too many tries.
 */
export async function setUpAccount(opts: {
  baseUrl: string
  fetch: FetchLike
  login: string
  code: string
  password: string
  device: string
}): Promise<Session> {
  const { login, code, password, device } = opts
  return requestSession(opts, '/v1/auth/setup', { login, code, password, device })
}
