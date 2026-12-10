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

it('an invited person sets a password with the setup code over HTTP, once, and then logs in', async () => {
  const { userId, code } = createAuth(db).invite({ login: 'bob', displayName: 'Bob' })
  const body = { login: 'bob', code, password: 'fifteen chars!!', device: 'test phone' }

  // A password of 14 code points is refused before the code is looked at, and does not spend it.
  const short = await post('/v1/auth/setup', { ...body, password: '💪'.repeat(14) })
  expect(short.status).toBe(400)
  expect(await short.json()).toEqual({ error: 'invalid_input' })
  // The body is strict and bounded, like login's.
  for (const malformed of [
    { ...body, ownerId: 'leak' },
    { ...body, code: 'A'.repeat(33) },
    { login: 'bob', password: body.password, device: body.device },
  ])
    expect((await post('/v1/auth/setup', malformed)).status).toBe(400)

  const done = await post('/v1/auth/setup', body)
  expect(done.status).toBe(200)
  expect(done.headers.get('cache-control')).toContain('no-store')
  const session = z
    .strictObject({ token: z.string(), expiresAt: z.iso.datetime(), userId: z.string() })
    .parse(await done.json())
  expect(session.userId).toBe(userId)
  const me = await fetch(`${url}/v1/me`, { headers: { authorization: `Bearer ${session.token}` } })
  expect(await me.json()).toMatchObject({ userId, kind: 'session' })

  const again = await post('/v1/auth/setup', { ...body, password: 'another long password' })
  expect(again.status).toBe(401)
  expect(await again.json()).toEqual({ error: 'invalid_credentials' })
  const login = await post('/v1/auth/login', {
    login: 'bob',
    password: body.password,
    device: 'test',
  })
  expect(login.status).toBe(200)
  expect(await login.json()).toMatchObject({ userId })
})

it('every refused setup answers with the identical 401, whatever was wrong', async () => {
  const auth = createAuth(db)
  const pending = auth.invite({ login: 'carol', displayName: 'Carol' })
  const expired = auth.invite({ login: 'dave', displayName: 'Dave' })
  db.prepare('UPDATE setup_codes SET expires_at = ? WHERE user_id = ?').run(
    new Date(Date.now() - 1000).toISOString(),
    expired.userId,
  )
  const disabled = auth.invite({ login: 'erin', displayName: 'Erin' })
  db.prepare('UPDATE users SET disabled_at = ? WHERE id = ?').run(
    new Date().toISOString(),
    disabled.userId,
  )
  const attempt = (login: string, code: string) =>
    post('/v1/auth/setup', { login, code, password: 'fifteen chars!!', device: 'test' })
  const answers = []
  for (const [login, code] of [
    ['carol', 'ZZZZZ-ZZZZZ'], // wrong code
    ['carol', 'not a code'],
    ['dave', expired.code], // expired code
    ['nobody', pending.code], // unknown login
    ['alice', pending.code], // an account that already has a password
    ['erin', disabled.code], // a disabled account
  ] as const) {
    const res = await attempt(login, code)
    answers.push({
      status: res.status,
      type: res.headers.get('content-type'),
      length: res.headers.get('content-length'),
      body: await res.text(),
    })
  }
  expect(answers[0]).toMatchObject({ status: 401, body: '{"error":"invalid_credentials"}' })
  for (const answer of answers) expect(answer).toEqual(answers[0])
  // The same body a failed login gets.
  const failedLogin = await post('/v1/auth/login', {
    login: 'carol',
    password: 'fifteen chars!!',
    device: 'test',
  })
  expect(await failedLogin.text()).toBe(answers[0]?.body)
  // The untouched code still works: nothing above spent it.
  expect((await attempt('carol', pending.code)).status).toBe(200)
})

it('the sixth setup attempt in a minute for one login is 429', async () => {
  const { code } = createAuth(db).invite({ login: 'frank', displayName: 'Frank' })
  const attempt = (tried: string) =>
    post('/v1/auth/setup', {
      login: 'frank',
      code: tried,
      password: 'fifteen chars!!',
      device: 'test',
    })
  for (let n = 0; n < 5; n++) expect((await attempt('ZZZZZ-ZZZZZ')).status).toBe(401)
  const limited = await attempt(code)
  expect(limited.status).toBe(429)
  expect(await limited.json()).toEqual({ error: 'too_many_attempts' })
  // The limit is per login: another person still signs in.
  const other = await post('/v1/auth/login', {
    login: 'alice',
    password: 'long enough private password',
    device: 'test',
  })
  expect(other.status).toBe(200)
})
