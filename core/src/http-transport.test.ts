import { describe, expect, it } from 'vitest'
import { createHttpTransport, type FetchLike, LoginError, login } from './http-transport.ts'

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
    const f = fakeFetch(200, { receipts: [{ id: 'm1', appliedSeq: 7, result: { id: 'x' } }] })
    expect(await transport(f.fetch).push(batch)).toEqual({
      kind: 'ok',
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

  it('maps 401 to unauthorized', async () => {
    const f = fakeFetch(401, { error: 'unauthorized' })
    expect(await transport(f.fetch).push(batch)).toEqual({ kind: 'unauthorized' })
    expect(await transport(f.fetch).pull(0, 10)).toEqual({ kind: 'unauthorized' })
  })

  it('maps per-mutation 4xx (400, 404, 409, 413, 422) to rejected with the body error code', async () => {
    for (const status of [400, 404, 413, 422]) {
      const f = fakeFetch(status, { error: `e${status}` })
      expect(await transport(f.fetch).push(batch)).toEqual({
        kind: 'rejected',
        status,
        code: `e${status}`,
      })
    }
    const f = fakeFetch(409, { error: 'mutation_conflict' })
    expect(await transport(f.fetch).push(batch)).toEqual({
      kind: 'rejected',
      status: 409,
      code: 'mutation_conflict',
    })
    const bare = fakeFetch(400, 'not json')
    expect(await transport(bare.fetch).push(batch)).toEqual({
      kind: 'rejected',
      status: 400,
      code: 'http_400',
    })
  })

  it('maps 403, 429, other 4xx, 5xx, thrown errors and malformed 200 bodies to unavailable', async () => {
    for (const fetch of [
      fakeFetch(403, { error: 'forbidden' }).fetch,
      fakeFetch(429, { error: 'too_many_attempts' }).fetch,
      fakeFetch(415, { error: 'unsupported_media_type' }).fetch,
      fakeFetch(503, { error: 'internal_error' }).fetch,
      throwingFetch,
      fakeFetch(200, { receipts: 'nope' }).fetch,
    ]) {
      expect(await transport(fetch).push(batch)).toEqual({ kind: 'unavailable' })
      expect(await transport(fetch).pull(0, 10)).toEqual({ kind: 'unavailable' })
    }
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
