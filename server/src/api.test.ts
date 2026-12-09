import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { pullResponseSchema, pushResponseSchema } from '@gym-next/core'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { z } from 'zod'
import { createApp } from './app.ts'
import { createAuth } from './auth.ts'
import { openDatabase } from './db.ts'

const db = openDatabase(':memory:')
let server: Server
let url: string
let token: string
const id = (n: number) => `019adc44-0000-7000-8000-${String(n).padStart(12, '0')}`
function post(path: string, body: unknown, bearer?: string) {
  return fetch(url + path, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(bearer ? { authorization: `Bearer ${bearer}` } : {}),
    },
    body: JSON.stringify(body),
  })
}
beforeAll(async () => {
  await createAuth(db).provision({
    login: 'alice',
    displayName: 'Alice',
    password: 'long enough private password',
  })
  server = createApp({ db, version: 'test' })
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok))
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterAll(async () => {
  if (server) await new Promise<void>((ok, fail) => server.close((err) => (err ? fail(err) : ok())))
  db.close()
})

it('takes a real password session through write, push replay, pull and revocation', async () => {
  const signed = await post('/v1/auth/login', {
    login: 'alice',
    password: 'long enough private password',
    device: 'test',
  })
  expect(signed.status).toBe(200)
  expect(signed.headers.get('cache-control')).toContain('no-store')
  token = z.object({ token: z.string() }).parse(await signed.json()).token
  const args = {
    id: id(1),
    routineId: null,
    startedAt: '2026-11-30T12:00:00Z',
    endedAt: null,
    name: 'Bench day',
    note: null,
    rpe: null,
  }
  const write = await post('/v1/mutations/startWorkout', { id: id(2), args }, token)
  expect(write.status).toBe(200)
  const receipt = await write.json()
  expect(receipt).toMatchObject({ id: id(2), result: { id: id(1) } })
  const retry = await post(
    '/v1/sync/push',
    { mutations: [{ id: id(2), name: 'startWorkout', args }] },
    token,
  )
  expect(retry.status).toBe(200)
  const pushed = pushResponseSchema.parse(await retry.json())
  expect(pushed.receipts).toEqual([receipt])
  const pulled = await fetch(`${url}/v1/sync/pull?cursor=0`, {
    headers: { authorization: `Bearer ${token}` },
  })
  expect(pulled.status).toBe(200)
  const page = pullResponseSchema.parse(await pulled.json())
  expect(page.historyId).toBe(pushed.historyId)
  expect(page.changes).toContainEqual({
    table: 'workouts',
    id: id(1),
    op: 'put',
    row: args,
  })
  const beyond = await fetch(`${url}/v1/sync/pull?cursor=${page.cursor + 1}`, {
    headers: { authorization: `Bearer ${token}` },
  })
  expect(beyond.status).toBe(400)
  expect(await beyond.json()).toEqual({ error: 'invalid_cursor', historyId: page.historyId })
  const malformed = await fetch(`${url}/v1/sync/pull?cursor=-1`, {
    headers: { authorization: `Bearer ${token}` },
  })
  expect(malformed.status).toBe(400)
  expect(await malformed.json()).toEqual({ error: 'invalid_cursor_or_limit' })
  expect((await post('/v1/auth/logout', {}, token)).status).toBe(204)
  expect(
    (await fetch(`${url}/v1/sync/pull`, { headers: { authorization: `Bearer ${token}` } })).status,
  ).toBe(401)
})
it('publishes a usable contract and rejects malformed, unauthorized and unknown operations', async () => {
  const spec = await fetch(`${url}/openapi.json`)
  expect(spec.status).toBe(200)
  const doc = z
    .object({
      openapi: z.string(),
      paths: z.record(z.string(), z.object({ post: z.unknown().optional() })),
    })
    .parse(await spec.json())
  expect(doc.openapi).toMatch(/^3\.1\./)
  expect(doc.paths['/v1/mutations/startWorkout']?.post).toBeDefined()
  expect(doc.paths['/v1/auth/passkeys/login/options']).toBeUndefined()
  expect((await post('/v1/mutations/startWorkout', {})).status).toBe(401)
  expect((await post('/v1/auth/passkeys/login/options', {})).status).toBe(404)
  expect(
    (await post('/v1/auth/login', { login: 'A', password: 'x', device: 'test', ownerId: 'leak' }))
      .status,
  ).toBe(400)
  expect((await post('/unknown', {})).status).toBe(404)
})

it('uses the configured relying party through HTTP and requires a session for enrollment', async () => {
  const configured = createApp({
    db,
    version: 'test',
    passkeys: { rpId: 'gym.example.com', origin: 'https://gym.example.com:8443' },
  })
  await new Promise<void>((done) => configured.listen(0, '127.0.0.1', done))
  const base = `http://127.0.0.1:${(configured.address() as AddressInfo).port}`
  try {
    const login = await fetch(`${base}/v1/auth/passkeys/login/options`, { method: 'POST' })
    expect(login.status).toBe(200)
    expect(await login.json()).toMatchObject({
      options: { rpId: 'gym.example.com', userVerification: 'required' },
    })
    expect(
      (await fetch(`${base}/v1/auth/passkeys/register/options`, { method: 'POST' })).status,
    ).toBe(401)
    const session = await post('/v1/auth/login', {
      login: 'alice',
      password: 'long enough private password',
      device: 'test phone',
    })
    const { token } = z.object({ token: z.string() }).parse(await session.json())
    const enrollment = await fetch(`${base}/v1/auth/passkeys/register/options`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}` },
    })
    expect(enrollment.status).toBe(200)
    expect(await enrollment.json()).toMatchObject({
      options: {
        rp: { id: 'gym.example.com' },
        authenticatorSelection: { residentKey: 'required' },
      },
    })
  } finally {
    await new Promise<void>((ok, fail) => configured.close((e) => (e ? fail(e) : ok())))
  }
})
