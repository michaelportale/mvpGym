import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { createAccountTime } from './account-time.ts'
import { createApp } from './app.ts'
import { createAuth, sessionId } from './auth.ts'
import { openDatabase } from './db.ts'
import { tokenHash } from './secrets.ts'

const password = 'a long synthetic password'
let db: ReturnType<typeof openDatabase>
let server: Server
let base: string
let now: number
let busyId: string
let time: ReturnType<typeof createAccountTime>
const tokens: Record<string, string> = {}

beforeEach(async () => {
  db = openDatabase(':memory:')
  now = 0
  time = createAccountTime(() => now)
  const auth = createAuth(db)
  busyId = (await auth.provision({ login: 'busy', displayName: 'Busy', password })).userId
  const other = await auth.provision({ login: 'other', displayName: 'Other', password })
  for (const name of ['phone', 'tablet', 'lost'])
    tokens[name] = auth.issueSession(busyId, name).token
  tokens.other = auth.issueSession(other.userId, 'phone').token
  server = createApp({ db, version: 'test', accountTime: time })
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterEach(async () => {
  await new Promise((ok) => server.close(ok))
  db.close()
})

async function call(who: string, method: string, path: string, body?: object) {
  const res = await fetch(base + path, {
    method,
    headers: {
      authorization: `Bearer ${tokens[who]}`,
      ...(body && { 'content-type': 'application/json' }),
    },
    body: body && JSON.stringify(body),
  })
  const text = await res.text()
  return { status: res.status, body: text === '' ? null : JSON.parse(text) }
}
const busy = { status: 429, body: { error: 'too_many_requests' } }

it('one share for every device, and signing out and revoking still work past it', async () => {
  const agent = await call('phone', 'POST', '/v1/tokens', {
    name: 'coach',
    scopes: ['training:read'],
  })
  tokens.agent = agent.body.token
  time.charge(busyId, 6_000)
  for (const who of ['phone', 'tablet', 'agent'])
    expect(await call(who, 'GET', '/v1/sync/pull?cursor=0'), who).toEqual(busy)
  for (const [method, path, body] of [
    [
      'POST',
      '/v1/sync/push',
      {
        mutations: [
          {
            id: '019adc77-0000-7000-8000-000000000001',
            name: 'removeWeighIn',
            args: { day: '2026-11-30' },
          },
        ],
      },
    ],
    ['GET', '/v1/agent-mutations', undefined],
    ['GET', '/v1/friends/cards', undefined],
    ['POST', '/v1/friends/codes', undefined],
  ] as const)
    expect(await call('phone', method, path, body), path).toEqual(busy)
  expect((await call('other', 'GET', '/v1/sync/pull?cursor=0')).status).toBe(200)

  const { id } = agent.body
  expect((await call('phone', 'DELETE', `/v1/tokens/${id}`)).status).toBe(204)
  const lost = sessionId(tokenHash(tokens.lost ?? ''))
  expect((await call('phone', 'DELETE', `/v1/sessions/${lost}`)).status).toBe(204)
  expect((await call('tablet', 'POST', '/v1/auth/logout')).status).toBe(204)

  now += 4_001 // the second over the allowance drains at a quarter of the time
  expect((await call('phone', 'GET', '/v1/sync/pull?cursor=0')).status).toBe(200)
})
