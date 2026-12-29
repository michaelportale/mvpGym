import { describe, expect, it } from 'vitest'
import {
  createHttpTransport,
  type FetchLike,
  LoginError,
  login,
  setUpAccount,
  signUp,
} from './http-transport.ts'

type Call = { url: string; init: Parameters<FetchLike>[1] }

function fakeFetch(status: number, body: unknown) {
  const calls: Call[] = []
  const fetch: FetchLike = async (url, init) => {
    calls.push({ url, init })
    return { status, json: async () => body }
  }
  return { fetch, calls }
}

const throwingFetch: FetchLike = async () => {
  throw new TypeError('network down')
}

const batch = [{ id: 'm1', name: 'logSet', args: { id: 'x' } }]
const transport = (fetch: FetchLike, token: string | null = 'tok_123') =>
  createHttpTransport({ baseUrl: 'https://gym.example/', token: () => token, fetch })

describe('http transport', () => {
  it('push posts {mutations} with the bearer header and maps 200 receipts', async () => {
    const f = fakeFetch(200, {
      historyId: 'h1',
      receipts: [{ id: 'm1', appliedSeq: 7, result: { id: 'x' } }],
    })
    expect(await transport(f.fetch).push(batch)).toEqual({
      kind: 'ok',
      historyId: 'h1',
      receipts: [{ id: 'm1', appliedSeq: 7 }],
    })
    expect(f.calls).toEqual([
      {
        url: 'https://gym.example/v1/sync/push',
        init: {
          method: 'POST',
          headers: { authorization: 'Bearer tok_123', 'content-type': 'application/json' },
          body: JSON.stringify({ mutations: batch }),
        },
      },
    ])
  })

  it('pull gets cursor and limit with the bearer header and parses the page', async () => {
    const page = {
      historyId: 'h1',
      cursor: 3,
      hasMore: true,
      changes: [{ id: 's1', op: 'delete', table: 'sets', deletedAt: '2026-11-30T12:00:00Z' }],
    }
    const f = fakeFetch(200, page)
    expect(await transport(f.fetch).pull(2, 250)).toEqual({ kind: 'ok', ...page })
    expect(f.calls).toEqual([
      {
        url: 'https://gym.example/v1/sync/pull?cursor=2&limit=250',
        init: { method: 'GET', headers: { authorization: 'Bearer tok_123' } },
      },
    ])
  })

  it('extra server fields on push and pull responses still read as ok', async () => {
    const push = fakeFetch(200, {
      historyId: 'h1',
      receipts: [{ id: 'm1', appliedSeq: 7, result: { id: 'x' }, serverNote: 1 }],
      serverVersion: '2',
    })
    expect(await transport(push.fetch).push(batch)).toEqual({
      kind: 'ok',
      historyId: 'h1',
      receipts: [{ id: 'm1', appliedSeq: 7 }],
    })
    const pull = fakeFetch(200, {
      cursor: 3,
      hasMore: false,
      changes: [],
      historyId: 'h1',
      serverVersion: '2',
    })
    expect(await transport(pull.fetch).pull(2, 250)).toEqual({
      kind: 'ok',
      historyId: 'h1',
      cursor: 3,
      hasMore: false,
      changes: [],
    })
  })

  it('maps 401 to unauthorized', async () => {
    const f = fakeFetch(401, { error: 'unauthorized' })
    expect(await transport(f.fetch).push(batch)).toEqual({ kind: 'unauthorized' })
    expect(await transport(f.fetch).pull(0, 10)).toEqual({ kind: 'unauthorized' })
  })

  describe('a page from a newer server', () => {
    const at = '2026-12-01T10:00:00Z'
    const workoutId = '019adc00-0000-7000-8000-000000000001'
    const known = {
      id: workoutId,
      routineId: null,
      startedAt: at,
      endedAt: null,
      name: null,
      note: null,
      rpe: null,
    }
    const put = (table: string, row: { id: string }) => ({ table, id: row.id, op: 'put', row })
    const pull = (changes: unknown[], extra: object = {}) =>
      transport(
        fakeFetch(200, { historyId: 'h1', cursor: 1, hasMore: false, changes, ...extra }).fetch,
      ).pull(0, 10)

    it('drops fields this build does not know and says so', async () => {
      expect(await pull([put('workouts', { ...known, mood: 'good' } as never)])).toEqual({
        kind: 'ok',
        historyId: 'h1',
        cursor: 1,
        hasMore: false,
        changes: [put('workouts', known)],
        skipped: true,
      })
    })

    it('drops an unknown field inside a nested value', async () => {
      const profile = { id: workoutId, displayName: 'A', unit: 'kg', nutritionTargets: {} }
      const targets = { kcal: 2000, proteinG: 150, fiberG: 30 }
      const page = await pull([
        put('settings', {
          ...profile,
          nutritionTargets: { training: { ...targets, sodiumMg: 1 }, rest: targets },
        } as never),
      ])
      expect(page).toMatchObject({
        skipped: true,
        changes: [{ row: { nutritionTargets: { training: targets, rest: targets } } }],
      })
      expect(JSON.stringify(page)).not.toContain('sodiumMg')
    })

    it('drops changes of a table this build does not know', async () => {
      expect(await pull([put('moods', { id: 'x' }), put('workouts', known)])).toMatchObject({
        kind: 'ok',
        changes: [put('workouts', known)],
        skipped: true,
      })
    })

    it('still refuses an unknown op on a known table', async () => {
      expect(await pull([{ ...put('workouts', known), op: 'merge' }])).toEqual({
        kind: 'unavailable',
      })
    })

    it('still says which build the server asks for when the page cannot be read', async () => {
      const app = { minimum: 2, recommended: 2 }
      const unreadable = [{ ...put('workouts', known), op: 'merge' }]
      expect(await pull(unreadable, { app })).toEqual({ kind: 'unavailable', app })
    })

    it('passes on the builds the server asks for, and ignores a shape it cannot read', async () => {
      const app = { minimum: 1, recommended: 2 }
      expect(await pull([], { app })).toMatchObject({ kind: 'ok', app })
      expect(await pull([], { app: 'new' })).not.toHaveProperty('app')
    })
  })

  it('maps per-mutation statuses with a known mutation code to rejected', async () => {
    for (const [status, code] of [
      [400, 'invalid_input'],
      [400, 'invalid_json'],
      [400, 'unknown_mutation'],
      [404, 'row_not_found'],
      [409, 'mutation_conflict'],
      [409, 'id_taken'],
      [413, 'payload_too_large'],
    ] as const) {
      const f = fakeFetch(status, { error: code })
      expect(await transport(f.fetch).push(batch)).toEqual({ kind: 'rejected', status, code })
    }
  })

  it('maps route-level or unreadable 4xx bodies to unavailable, never rejected', async () => {
    for (const f of [
      fakeFetch(400, 'not json'),
      fakeFetch(404, { error: 'not_found' }),
      fakeFetch(400, { error: 'invalid_url' }),
      fakeFetch(409, { error: 'something_new' }),
      fakeFetch(422, { error: 'invalid_input' }), // known code, but not a status the server sends
    ]) {
      expect(await transport(f.fetch).push(batch)).toEqual({ kind: 'unavailable' })
    }
  })

  it('pull maps 400 invalid_cursor to reset and other 400s to unavailable', async () => {
    expect(
      await transport(fakeFetch(400, { error: 'invalid_cursor', historyId: 'h1' }).fetch).pull(
        9,
        10,
      ),
    ).toEqual({
      kind: 'reset',
      historyId: 'h1',
    })
    expect(await transport(fakeFetch(400, { error: 'invalid_cursor' }).fetch).pull(9, 10)).toEqual({
      kind: 'unavailable',
    })
    expect(
      await transport(fakeFetch(400, { error: 'invalid_cursor_or_limit' }).fetch).pull(9, 10),
    ).toEqual({ kind: 'unavailable' })
  })

  it('maps 403, 429, other 4xx, 5xx, thrown errors and malformed 200 bodies to unavailable', async () => {
    for (const fetch of [
      fakeFetch(403, { error: 'forbidden' }).fetch,
      fakeFetch(429, { error: 'too_many_attempts' }).fetch,
      fakeFetch(415, { error: 'unsupported_media_type' }).fetch,
      fakeFetch(503, { error: 'internal_error' }).fetch,
      throwingFetch,
      fakeFetch(200, { historyId: 'h1', receipts: 'nope' }).fetch,
      fakeFetch(200, { receipts: [], cursor: 0, hasMore: false, changes: [] }).fetch,
    ]) {
      expect(await transport(fetch).push(batch)).toEqual({ kind: 'unavailable' })
      expect(await transport(fetch).pull(0, 10)).toEqual({ kind: 'unavailable' })
    }
  })

  it('push maps only an exact 507 storage_full to full', async () => {
    const full = fakeFetch(507, { error: 'storage_full' })
    expect(await transport(full.fetch).push(batch)).toEqual({ kind: 'full' })
    for (const [status, body] of [
      [507, { error: 'other' }],
      [507, null],
      [507, 'storage_full'],
      [503, { error: 'storage_full' }],
      [500, { error: 'storage_full' }],
    ] as const)
      expect(await transport(fakeFetch(status, body).fetch).push(batch), `${status}`).toEqual({
        kind: 'unavailable',
      })
  })

  it('without a token it reports unauthorized and sends nothing', async () => {
    const f = fakeFetch(200, {})
    expect(await transport(f.fetch, null).push(batch)).toEqual({ kind: 'unauthorized' })
    expect(await transport(f.fetch, null).pull(0, 10)).toEqual({ kind: 'unauthorized' })
    expect(f.calls).toEqual([])
  })
})

describe('login', () => {
  const opts = { baseUrl: 'https://gym.example', login: 'lifter', password: 'pw', device: 'phone' }

  it('posts credentials and returns the session', async () => {
    const session = { token: 't', expiresAt: '2027-01-01T00:00:00.000Z', userId: 'u1' }
    const f = fakeFetch(200, session)
    expect(await login({ ...opts, fetch: f.fetch })).toEqual(session)
    expect(f.calls).toEqual([
      {
        url: 'https://gym.example/v1/auth/login',
        init: {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ login: 'lifter', password: 'pw', device: 'phone' }),
        },
      },
    ])
  })

  it('throws LoginError with the status and error code on failure', async () => {
    const f = fakeFetch(401, { error: 'invalid_credentials' })
    await expect(login({ ...opts, fetch: f.fetch })).rejects.toMatchObject({
      constructor: LoginError,
      status: 401,
      code: 'invalid_credentials',
    })
  })
})

describe('signUp', () => {
  const details = {
    login: 'bea',
    displayName: 'Bea',
    unit: 'lb',
    password: 'fifteen chars!!',
    device: 'phone',
  } as const
  const opts = { baseUrl: 'https://gym.example/', ...details }

  it('posts the new account and returns the session', async () => {
    const session = { token: 't', expiresAt: '2027-01-01T00:00:00.000Z', userId: 'u1' }
    const f = fakeFetch(200, session)
    expect(await signUp({ ...opts, fetch: f.fetch })).toEqual(session)
    expect(f.calls[0]?.url).toBe('https://gym.example/v1/auth/signup')
    expect(JSON.parse(String(f.calls[0]?.init?.body))).toEqual(details)
  })

  it('throws LoginError with the status and code on a refusal', async () => {
    const f = fakeFetch(403, { error: 'signup_closed' })
    await expect(signUp({ ...opts, fetch: f.fetch })).rejects.toMatchObject({
      constructor: LoginError,
      status: 403,
      code: 'signup_closed',
    })
  })
})

describe('setUpAccount', () => {
  const opts = {
    baseUrl: 'https://gym.example/',
    login: 'bob',
    code: 'ABCDE-12345',
    password: 'fifteen chars!!',
    device: 'phone',
  }

  it('posts the login, code, new password and device, and returns the session', async () => {
    const session = { token: 't', expiresAt: '2027-01-01T00:00:00.000Z', userId: 'u1' }
    const f = fakeFetch(200, { ...session, extra: 'ignored' })
    expect(await setUpAccount({ ...opts, fetch: f.fetch })).toEqual(session)
    expect(f.calls).toEqual([
      {
        url: 'https://gym.example/v1/auth/setup',
        init: {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            login: 'bob',
            code: 'ABCDE-12345',
            password: 'fifteen chars!!',
            device: 'phone',
          }),
        },
      },
    ])
  })

  it('throws LoginError with the status and error code on a refusal', async () => {
    for (const [status, code] of [
      [401, 'invalid_credentials'],
      [400, 'invalid_input'],
      [429, 'too_many_attempts'],
      [404, 'not_found'], // a server from before this route
    ] as const) {
      const f = fakeFetch(status, { error: code })
      await expect(setUpAccount({ ...opts, fetch: f.fetch })).rejects.toMatchObject({
        constructor: LoginError,
        status,
        code,
      })
    }
  })

  it('throws LoginError with the status when the refusal has no readable body', async () => {
    const fetch: FetchLike = async () => ({
      status: 502,
      json: async () => {
        throw new SyntaxError('not json')
      },
    })
    await expect(setUpAccount({ ...opts, fetch })).rejects.toMatchObject({
      constructor: LoginError,
      status: 502,
      code: 'http_502',
    })
  })
})
