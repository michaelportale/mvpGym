import { describe, expect, it } from 'vitest'
import { type ApiFetch, createApi } from './api-client.ts'

type Call = { url: string; method: string; auth: string | undefined; body: unknown }

function fake(reply: (call: Call) => { status: number; body?: unknown } | 'network_error') {
  const calls: Call[] = []
  const fetch: ApiFetch = async (url, init) => {
    const call = {
      url,
      method: init.method,
      auth: init.headers.authorization,
      body: init.body === undefined ? undefined : JSON.parse(init.body),
    }
    calls.push(call)
    const r = reply(call)
    if (r === 'network_error') throw new TypeError('Network request failed')
    return { status: r.status, json: async () => r.body }
  }
  return { fetch, calls }
}

describe('createApi', () => {
  it('sends the session token and json, and returns the body', async () => {
    const { fetch, calls } = fake(() => ({ status: 201, body: { ok: 1 } }))
    const api = createApi({ baseUrl: 'http://s.test/', token: () => 'tok', fetch })
    expect(await api.post('/v1/tokens', { name: 'x' })).toEqual({
      kind: 'ok',
      status: 201,
      body: { ok: 1 },
    })
    expect(calls[0]).toMatchObject({
      url: 'http://s.test/v1/tokens',
      method: 'POST',
      auth: 'Bearer tok',
      body: { name: 'x' },
    })
  })

  it('is signed out without a token and sends nothing', async () => {
    const { fetch, calls } = fake(() => ({ status: 200 }))
    const api = createApi({ baseUrl: 'http://s.test', token: () => null, fetch })
    expect(await api.get('/v1/tokens')).toEqual({ kind: 'signed_out' })
    expect(calls).toEqual([])
  })

  it('maps 401 to signed out, a network failure or 5xx to offline, others to their code', async () => {
    const replies = new Map<string, { status: number; body?: unknown } | 'network_error'>([
      ['/a', { status: 401, body: { error: 'unauthorized' } }],
      ['/b', 'network_error'],
      ['/c', { status: 503 }],
      ['/d', { status: 409, body: { error: 'revert_conflict', table: 'routines' } }],
      ['/e', { status: 204 }],
    ])
    const { fetch } = fake(
      (call) => replies.get(call.url.slice('http://s.test'.length)) ?? 'network_error',
    )
    const api = createApi({ baseUrl: 'http://s.test', token: () => 't', fetch })
    expect(await api.get('/a')).toEqual({ kind: 'signed_out' })
    expect(await api.get('/b')).toEqual({ kind: 'offline' })
    expect(await api.get('/c')).toEqual({ kind: 'offline' })
    expect(await api.post('/d')).toEqual({ kind: 'refused', status: 409, code: 'revert_conflict' })
    expect(await api.del('/e')).toEqual({ kind: 'ok', status: 204, body: null })
  })

  it('passes a 5xx error code through only when the caller opts in', async () => {
    const { fetch } = fake((call) =>
      call.url.endsWith('/coded')
        ? { status: 502, body: { error: 'whoop_unavailable' } }
        : { status: 503 },
    )
    const plain = createApi({ baseUrl: 'http://s.test', token: () => 't', fetch })
    expect(await plain.get('/coded')).toEqual({ kind: 'offline' })
    const opted = createApi({
      baseUrl: 'http://s.test',
      token: () => 't',
      fetch,
      serverErrors: true,
    })
    expect(await opted.get('/coded')).toEqual({
      kind: 'refused',
      status: 502,
      code: 'whoop_unavailable',
    })
    // A 5xx without a code (a proxy, a crash) is still offline.
    expect(await opted.get('/bare')).toEqual({ kind: 'offline' })
  })

  it('asks for the token for the exact request address, reading the address per call', async () => {
    const asked: string[] = []
    let base = 'https://a.test'
    const { fetch, calls } = fake(() => ({ status: 200, body: {} }))
    const api = createApi({
      baseUrl: () => base,
      token: (url) => {
        asked.push(url)
        return url.startsWith('https://b.test/') ? 'tok-b' : null
      },
      fetch,
    })
    expect(await api.get('/v1/tokens')).toEqual({ kind: 'signed_out' })
    base = 'https://b.test'
    await api.get('/v1/tokens')
    expect(asked).toEqual(['https://a.test/v1/tokens', 'https://b.test/v1/tokens'])
    expect(calls.map((c) => [c.url, c.auth])).toEqual([
      ['https://b.test/v1/tokens', 'Bearer tok-b'],
    ])
  })
})
