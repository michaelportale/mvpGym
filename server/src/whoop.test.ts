import { randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { setDisabled } from './admin.ts'
import { createApp } from './app.ts'
import { listAudit } from './audit.ts'
import { createAuth, TOKEN_SCOPES } from './auth.ts'
import { openDatabase } from './db.ts'
import { createTokens } from './tokens.ts'
import {
  joinDays,
  localDate,
  openSecret,
  parseVaultKey,
  sealSecret,
  takeWhoopConfig,
  vaultKeyId,
  WHOOP_API,
  WHOOP_SCOPES,
  WHOOP_TOKEN_URL,
  type WhoopConfig,
  type WhoopTransport,
  whoopConfigFrom,
} from './whoop.ts'

const KEY_B64 = randomBytes(32).toString('base64')
const KEY = parseVaultKey(KEY_B64)
const CONFIG: WhoopConfig = {
  clientId: 'test-client',
  clientSecret: 'test-client-secret',
  redirectUri: 'https://gym.example.test/v1/whoop/callback',
  vaultKey: KEY,
}
const START = Date.parse('2026-12-07T12:00:00.000Z')
const ALL_SCOPES = WHOOP_SCOPES.join(' ')

// ---- Fake WHOOP -------------------------------------------------------------------------------

interface Call {
  url: string
  method: string
  form: URLSearchParams | null
  bearer: string | null
  signal: unknown
  redirect: unknown
}

type Handler = (call: Call) => Response | Promise<Response>
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

/** A WHOOP that issues numbered tokens, rotates refresh tokens and accepts only the live access. */
function fakeWhoop() {
  let n = 0
  const state = {
    live: new Set<string>(),
    refreshable: new Set<string>(),
    calls: [] as Call[],
    records: {
      cycle: [] as unknown[],
      recovery: [] as unknown[],
      'activity/sleep': [] as unknown[],
      'activity/workout': [] as unknown[],
    },
    /** Overrides for the token endpoint and data endpoints; null uses the default. */
    onToken: null as Handler | null,
    onData: null as Handler | null,
    pageSize: 25,
  }
  const issue = (scope = ALL_SCOPES) => {
    n += 1
    const access = `access-${n}`
    const refresh = `refresh-${n}`
    state.live.add(access)
    state.refreshable.add(refresh)
    return {
      access_token: access,
      refresh_token: refresh,
      expires_in: 3600,
      scope,
      token_type: 'bearer',
    }
  }
  const defaultToken: Handler = (call) => {
    const grant = call.form?.get('grant_type')
    if (call.form?.get('client_id') !== CONFIG.clientId)
      return json(401, { error: 'invalid_client' })
    if (call.form?.get('client_secret') !== CONFIG.clientSecret)
      return json(401, { error: 'invalid_client' })
    if (grant === 'authorization_code') {
      if (call.form?.get('code') !== 'good-code') return json(400, { error: 'invalid_grant' })
      if (call.form?.get('redirect_uri') !== CONFIG.redirectUri)
        return json(400, { error: 'invalid_grant' })
      return json(200, issue())
    }
    if (grant === 'refresh_token') {
      const old = call.form?.get('refresh_token') ?? ''
      if (!state.refreshable.delete(old)) return json(400, { error: 'invalid_grant' })
      if (call.form?.get('scope') !== 'offline') return json(400, { error: 'invalid_scope' })
      return json(200, issue())
    }
    return json(400, { error: 'unsupported_grant_type' })
  }
  const defaultData: Handler = (call) => {
    if (call.bearer === null || !state.live.has(call.bearer)) return json(401, {})
    const url = new URL(call.url)
    const path = url.pathname.slice(new URL(WHOOP_API).pathname.length)
    if (call.method === 'DELETE' && path === 'user/access')
      return new Response(null, { status: 204 })
    const all = state.records[path as keyof typeof state.records]
    if (!all) return json(404, {})
    const offset = Number(url.searchParams.get('nextToken') ?? 0)
    const page = all.slice(offset, offset + state.pageSize)
    const next = offset + state.pageSize < all.length ? String(offset + state.pageSize) : undefined
    return json(200, { records: page, ...(next && { next_token: next }) })
  }
  const transport: WhoopTransport = async (url, init) => {
    const headers = new Headers(init.headers)
    const bearer = /^Bearer (.+)$/.exec(headers.get('authorization') ?? '')?.[1] ?? null
    const call: Call = {
      url,
      method: String(init.method),
      form: typeof init.body === 'string' ? new URLSearchParams(init.body) : null,
      bearer,
      signal: init.signal,
      redirect: init.redirect,
    }
    state.calls.push(call)
    if (url === WHOOP_TOKEN_URL) return (state.onToken ?? defaultToken)(call)
    if (url.startsWith(WHOOP_API)) return (state.onData ?? defaultData)(call)
    throw new Error(`unexpected URL ${url}`)
  }
  return { state, transport, issue, defaultToken, defaultData }
}

// ---- Harness ----------------------------------------------------------------------------------

let dir: string
let db: DatabaseSync
let server: Server
let base: string
let clock: number
let whoop: ReturnType<typeof fakeWhoop>
let alice: string
let bob: string
let agent: string
let aliceId: string
let bobId: string

async function start(config: WhoopConfig | null = CONFIG) {
  server = createApp({
    db,
    version: 'test',
    whoop: { config, transport: whoop.transport, now: () => clock },
  })
  await new Promise<void>((resolve) => server.listen(0, resolve))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'gym-whoop-'))
  db = openDatabase(join(dir, 'app.db'))
  clock = START
  whoop = fakeWhoop()
  const insert = db.prepare(
    "INSERT INTO users (id, login, display_name, unit, created_at) VALUES (?, ?, ?, 'kg', ?)",
  )
  aliceId = '019adc00-0000-7000-8000-000000000001'
  bobId = '019adc00-0000-7000-8000-000000000002'
  insert.run(aliceId, 'alice', 'Alice', new Date(START).toISOString())
  insert.run(bobId, 'bob', 'Bob', new Date(START).toISOString())
  const auth = createAuth(db)
  alice = auth.issueSession(aliceId, 'Phone').token
  bob = auth.issueSession(bobId, 'Phone').token
  const session = auth.authenticate(alice)
  agent = createTokens(db).create(session, {
    name: 'coach',
    scopes: [...TOKEN_SCOPES],
    expiresInDays: 30,
  }).token
  await start()
})

afterEach(async () => {
  await new Promise((resolve) => server.close(resolve))
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

async function call(method: string, path: string, token?: string | null, body?: unknown) {
  const headers: Record<string, string> = {}
  if (token) headers.authorization = `Bearer ${token}`
  if (body !== undefined) headers['content-type'] = 'application/json'
  const res = await fetch(`${base}${path}`, {
    method,
    headers,
    redirect: 'manual',
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await res.text()
  const type = res.headers.get('content-type') ?? ''
  return {
    status: res.status,
    headers: res.headers,
    text,
    body: type.startsWith('application/json') && text ? JSON.parse(text) : null,
  }
}

async function connectUrl(token = alice): Promise<URL> {
  const res = await call('POST', '/v1/whoop/connect', token)
  expect(res.status).toBe(200)
  return new URL(res.body.url)
}

async function land(state: string | null, extra: Record<string, string> = { code: 'good-code' }) {
  const query = new URLSearchParams(extra)
  if (state !== null) query.set('state', state)
  return call('GET', `/v1/whoop/callback?${query}`)
}

const complete = (token: string, state: string, code = 'good-code') =>
  call('POST', '/v1/whoop/complete', token, { code, state })

async function connect(token = alice) {
  const state = (await connectUrl(token)).searchParams.get('state') ?? ''
  expect((await land(state)).status).toBe(200)
  expect((await complete(token, state)).status).toBe(200)
}

async function restart(config: WhoopConfig | null) {
  await new Promise((resolve) => server.close(resolve))
  await start(config)
}

function storedSecret(userId = aliceId) {
  const row = db.prepare('SELECT * FROM whoop_tokens WHERE user_id = ?').get(userId)
  if (!row) return null
  return openSecret(KEY, userId, {
    nonce: row.nonce as Uint8Array,
    ciphertext: row.ciphertext as Uint8Array,
    tag: row.tag as Uint8Array,
    keyId: String(row.key_id),
  })
}

const kinds = (userId = aliceId) =>
  listAudit(db, userId, 50)
    .filter((e) => e.kind.startsWith('whoop.'))
    .map((e) => [e.kind, e.detail])
    .reverse()

const tokenCalls = () => whoop.state.calls.filter((c) => c.url === WHOOP_TOKEN_URL)
const DAYS = '/v1/whoop/days?from=2026-12-06&to=2026-12-07'

// ---- Vault ------------------------------------------------------------------------------------

describe('token vault', () => {
  const secret = { access: 'a', refresh: 'r', scope: ALL_SCOPES }

  it('round-trips with a fresh nonce each time and names the key by its hash prefix', () => {
    const one = sealSecret(KEY, aliceId, secret)
    const two = sealSecret(KEY, aliceId, secret)
    expect(one.nonce).toHaveLength(12)
    expect(one.tag).toHaveLength(16)
    expect(Buffer.from(one.nonce).equals(Buffer.from(two.nonce))).toBe(false)
    expect(one.keyId).toMatch(/^[0-9a-f]{8}$/)
    expect(one.keyId).toBe(vaultKeyId(KEY))
    expect(openSecret(KEY, aliceId, one)).toEqual(secret)
    expect(Buffer.from(one.ciphertext).toString('utf8')).not.toContain('refresh')
  })

  it('detects tampering with the ciphertext, tag or nonce, and a row moved to another user', () => {
    const sealed = sealSecret(KEY, aliceId, secret)
    const flip = (bytes: Uint8Array) => {
      const copy = Buffer.from(bytes)
      copy[0] = (copy[0] ?? 0) ^ 1
      return copy
    }
    expect(openSecret(KEY, aliceId, { ...sealed, ciphertext: flip(sealed.ciphertext) })).toBeNull()
    expect(openSecret(KEY, aliceId, { ...sealed, tag: flip(sealed.tag) })).toBeNull()
    expect(openSecret(KEY, aliceId, { ...sealed, nonce: flip(sealed.nonce) })).toBeNull()
    expect(openSecret(KEY, aliceId, { ...sealed, tag: sealed.tag.subarray(0, 4) })).toBeNull()
    expect(openSecret(KEY, bobId, sealed)).toBeNull()
  })

  it('refuses a different key, even one given the same key id', () => {
    const sealed = sealSecret(KEY, aliceId, secret)
    const other = randomBytes(32)
    expect(openSecret(other, aliceId, sealed)).toBeNull()
    expect(openSecret(other, aliceId, { ...sealed, keyId: vaultKeyId(other) })).toBeNull()
  })

  it('accepts only 32 bytes of standard base64', () => {
    expect(parseVaultKey(KEY_B64)).toHaveLength(32)
    for (const bad of [
      '',
      randomBytes(16).toString('base64'),
      randomBytes(33).toString('base64'),
      randomBytes(32).toString('base64url'),
      `${KEY_B64.slice(0, -1)}`,
    ])
      expect(() => parseVaultKey(bad)).toThrow(RangeError)
  })
})

describe('configuration', () => {
  const env = {
    WHOOP_CLIENT_ID: 'id',
    WHOOP_CLIENT_SECRET: 'secret',
    WHOOP_REDIRECT_URI: 'https://gym.example.test/v1/whoop/callback',
    MVPGYM_VAULT_KEY: KEY_B64,
  }

  it('is off with the missing names when incomplete, and validated when complete', () => {
    expect(whoopConfigFrom({})).toEqual({
      config: null,
      missing: ['WHOOP_CLIENT_ID', 'WHOOP_CLIENT_SECRET', 'WHOOP_REDIRECT_URI', 'MVPGYM_VAULT_KEY'],
    })
    expect(whoopConfigFrom({ ...env, MVPGYM_VAULT_KEY: undefined }).missing).toEqual([
      'MVPGYM_VAULT_KEY',
    ])
    expect(whoopConfigFrom(env).config).toMatchObject({
      clientId: 'id',
      redirectUri: env.WHOOP_REDIRECT_URI,
    })
    expect(() => whoopConfigFrom({ ...env, MVPGYM_VAULT_KEY: 'short' })).toThrow(RangeError)
    for (const uri of [
      'http://gym.example.test/v1/whoop/callback',
      'https://gym.example.test/elsewhere',
      'https://gym.example.test/v1/whoop/callback?x=1',
      'not a url',
    ])
      expect(() => whoopConfigFrom({ ...env, WHOOP_REDIRECT_URI: uri })).toThrow(RangeError)
    expect(
      whoopConfigFrom({ ...env, WHOOP_REDIRECT_URI: 'http://localhost:3000/v1/whoop/callback' })
        .config,
    ).not.toBeNull()
  })

  it('takes the secrets out of the environment once read', () => {
    const live: Record<string, string | undefined> = { ...env, OTHER: 'kept' }
    const { config } = takeWhoopConfig(live)
    expect(config?.clientSecret).toBe('secret')
    expect(config?.vaultKey).toHaveLength(32)
    expect(live).not.toHaveProperty('WHOOP_CLIENT_SECRET')
    expect(live).not.toHaveProperty('MVPGYM_VAULT_KEY')
    expect(live).toMatchObject({ WHOOP_CLIENT_ID: 'id', OTHER: 'kept' })
    const partial: Record<string, string | undefined> = { WHOOP_CLIENT_SECRET: 'secret' }
    expect(takeWhoopConfig(partial).config).toBeNull()
    expect(partial).not.toHaveProperty('WHOOP_CLIENT_SECRET')
  })

  it('still reads the vault key under its old name, prefers the new one, and removes both', () => {
    const { MVPGYM_VAULT_KEY: key, ...rest } = env
    const legacy = { ...rest, GYM_NEXT_VAULT_KEY: key }
    expect(Buffer.from(whoopConfigFrom(legacy).config?.vaultKey ?? []).toString('base64')).toBe(key)
    const other = randomBytes(32).toString('base64')
    const both: Record<string, string | undefined> = { ...env, GYM_NEXT_VAULT_KEY: other }
    expect(Buffer.from(takeWhoopConfig(both).config?.vaultKey ?? []).toString('base64')).toBe(key)
    expect(both).not.toHaveProperty('MVPGYM_VAULT_KEY')
    expect(both).not.toHaveProperty('GYM_NEXT_VAULT_KEY')
  })

  it('reads WHOOP_ALLOWED_LOGINS as a lower-case set; unset or empty allows everyone', () => {
    expect(whoopConfigFrom(env).config?.allowedLogins).toBeNull()
    expect(whoopConfigFrom({ ...env, WHOOP_ALLOWED_LOGINS: ' ' }).config?.allowedLogins).toBeNull()
    expect(
      whoopConfigFrom({ ...env, WHOOP_ALLOWED_LOGINS: ' Alice, bob ,' }).config?.allowedLogins,
    ).toEqual(new Set(['alice', 'bob']))
    expect(() => whoopConfigFrom({ ...env, WHOOP_ALLOWED_LOGINS: 'alice;bob' })).toThrow(RangeError)
  })
})

// ---- Routes -----------------------------------------------------------------------------------

describe('WHOOP routes', () => {
  it('rejects an agent token on every WHOOP route, whatever scopes it holds', async () => {
    const state = (await connectUrl()).searchParams.get('state') ?? ''
    for (const [method, path, body] of [
      ['GET', '/v1/whoop/status', undefined],
      ['POST', '/v1/whoop/connect', undefined],
      ['POST', '/v1/whoop/complete', { code: 'good-code', state }],
      ['POST', '/v1/whoop/disconnect', undefined],
      ['GET', DAYS, undefined],
    ] as const) {
      const res = await call(method, path, agent, body)
      expect(res.status, path).toBe(403)
      expect(res.body).toEqual({ error: 'forbidden', scope: 'whoop:manage' })
      expect((await call(method, path, null, body)).status, path).toBe(401)
    }
    expect(TOKEN_SCOPES.some((scope) => scope.includes('whoop'))).toBe(false)
    // The refused agent did not burn the owner's state, and WHOOP was never called.
    expect(whoop.state.calls).toEqual([])
    expect((await complete(alice, state)).status).toBe(200)
  })

  it('answers 503 whoop_not_configured when settings are incomplete, and everything else works', async () => {
    await restart(null)
    expect((await call('GET', '/v1/whoop/status', alice)).body).toEqual({
      connected: false,
      configured: false,
      allowed: false,
    })
    for (const [method, path, body] of [
      ['POST', '/v1/whoop/connect', undefined],
      ['POST', '/v1/whoop/complete', { code: 'good-code', state: 'x'.repeat(43) }],
      ['POST', '/v1/whoop/disconnect', undefined],
      ['GET', DAYS, undefined],
    ] as const) {
      const res = await call(method, path, alice, body)
      expect(res.status, path).toBe(503)
      expect(res.body).toEqual({ error: 'whoop_not_configured' })
    }
    const page = await land('x'.repeat(43))
    expect(page.status).toBe(503)
    expect(page.headers.get('content-type')).toMatch(/^text\/html/)
    expect((await call('GET', '/v1/catalogue', alice)).status).toBe(200)
    expect((await call('GET', '/health')).status).toBe(200)
    expect(whoop.state.calls).toEqual([])
  })

  it('builds the authorize URL with the scopes and a fresh 256-bit state', async () => {
    const url = await connectUrl()
    expect(url.origin + url.pathname).toBe('https://api.prod.whoop.com/oauth/oauth2/auth')
    expect(url.searchParams.get('response_type')).toBe('code')
    expect(url.searchParams.get('client_id')).toBe(CONFIG.clientId)
    expect(url.searchParams.get('redirect_uri')).toBe(CONFIG.redirectUri)
    expect(url.searchParams.get('scope')).toBe(
      'read:sleep read:recovery read:cycles read:workout offline',
    )
    expect(url.searchParams.get('state')).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(url.href).not.toContain(CONFIG.clientSecret)
    expect((await connectUrl()).searchParams.get('state')).not.toBe(url.searchParams.get('state'))
    expect(await call('GET', '/v1/whoop/status', alice)).toMatchObject({
      body: { connected: false, configured: true },
    })
  })

  it('the callback hands code and state back to the app without exchanging or consuming', async () => {
    const state = (await connectUrl()).searchParams.get('state') ?? ''
    const res = await land(state, { code: 'ory_ac_good.code-1~' })
    expect(res.status).toBe(200)
    const link = `mvpgym://whoop/complete?code=ory_ac_good.code-1~&amp;state=${state}`
    expect(res.text).toContain(`<meta http-equiv="refresh" content="0;url=${link}">`)
    expect(res.text).toContain(`<a href="${link}">`)
    expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8')
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(res.headers.get('content-security-policy')).toContain("default-src 'none'")
    expect(res.headers.get('referrer-policy')).toBe('no-referrer')
    expect(tokenCalls()).toHaveLength(0)
    expect(storedSecret()).toBeNull()
    // Opening the page again (a reload) still works: only /complete consumes the state.
    expect((await land(state, { code: 'ory_ac_good.code-1~' })).status).toBe(200)
  })

  it('the callback refuses unknown, expired, malformed or duplicated input without reflecting it', async () => {
    const state = (await connectUrl()).searchParams.get('state') ?? ''
    for (const query of [
      '',
      '?code=good-code',
      '?state=short&code=good-code',
      `?state=${'A'.repeat(43)}&code=good-code`,
      `?state=${state}&state=${state}&code=good-code`,
      `?state=${state}`,
      `?state=${state}&code=${encodeURIComponent('"><script>x</script>')}`,
      `?state=${state}&code=a&code=b`,
      `?state=${state}&code=${'a'.repeat(2049)}`,
    ]) {
      const res = await call('GET', `/v1/whoop/callback${query}`)
      expect(res.status, query).toBe(400)
      expect(res.text).not.toContain('mvpgym://')
      expect(res.text).not.toContain('script>')
    }
    clock += 10 * 60 * 1000
    expect((await land(state)).status).toBe(400)
    expect(tokenCalls()).toHaveLength(0)
  })

  it('completes in the app session: exchanges the code, stores encrypted tokens and audits', async () => {
    const state = (await connectUrl()).searchParams.get('state') ?? ''
    const res = await complete(alice, state)
    expect(res).toMatchObject({ status: 200, body: { connected: true } })
    for (const secret of ['access-1', 'refresh-1', CONFIG.clientSecret])
      expect(res.text).not.toContain(secret)
    const [exchange] = tokenCalls()
    expect(Object.fromEntries(exchange?.form ?? [])).toEqual({
      grant_type: 'authorization_code',
      code: 'good-code',
      redirect_uri: CONFIG.redirectUri,
      client_id: CONFIG.clientId,
      client_secret: CONFIG.clientSecret,
    })
    expect(storedSecret()).toEqual({ access: 'access-1', refresh: 'refresh-1', scope: ALL_SCOPES })
    const raw = db.prepare('SELECT * FROM whoop_tokens').get() as Record<string, unknown>
    expect(Buffer.from(raw.ciphertext as Uint8Array).toString('latin1')).not.toContain('access-1')
    expect(raw.key_id).toBe(vaultKeyId(KEY))
    expect(raw.expires_at).toBe(new Date(START + 3600_000).toISOString())
    expect(kinds()).toEqual([['whoop.connected', {}]])
    expect((await call('GET', '/v1/whoop/status', alice)).body).toEqual({
      connected: true,
      configured: true,
      allowed: true,
    })
    expect((await call('GET', '/v1/whoop/status', bob)).body.connected).toBe(false)
  })

  it('refuses a replayed state', async () => {
    const state = (await connectUrl()).searchParams.get('state') ?? ''
    expect((await complete(alice, state)).status).toBe(200)
    const replay = await complete(alice, state)
    expect(replay).toMatchObject({ status: 400, body: { error: 'invalid_state' } })
    expect(tokenCalls()).toHaveLength(1)
    expect((await land(state)).status).toBe(400)
  })

  it('refuses an expired state, auditing only a reason code', async () => {
    const state = (await connectUrl()).searchParams.get('state') ?? ''
    clock += 10 * 60 * 1000
    expect(await complete(alice, state)).toMatchObject({
      status: 400,
      body: { error: 'invalid_state' },
    })
    expect(tokenCalls()).toHaveLength(0)
    expect(kinds()).toEqual([['whoop.connect_failed', { reason: 'expired_state' }]])
    expect(storedSecret()).toBeNull()
  })

  it('rejects a forwarded connect link: a state bob asked for cannot be completed by alice', async () => {
    // Bob starts a connect and sends Alice the authorize link; she approves it in WHOOP and her
    // browser lands on the callback, which opens her app with Bob's state and her WHOOP code.
    const bobState = (await connectUrl(bob)).searchParams.get('state') ?? ''
    expect((await land(bobState)).status).toBe(200)
    const res = await complete(alice, bobState)
    expect(res).toMatchObject({ status: 400, body: { error: 'invalid_state' } })
    expect(tokenCalls()).toHaveLength(0)
    expect(storedSecret(aliceId)).toBeNull()
    expect(storedSecret(bobId)).toBeNull()
    expect(kinds(aliceId)).toEqual([['whoop.connect_failed', { reason: 'state_mismatch' }]])
    // The state is burned: Bob cannot complete it with the code he saw either.
    expect((await complete(bob, bobState)).status).toBe(400)
    expect((await call('GET', DAYS, bob)).body).toEqual({ error: 'whoop_not_connected' })
    // Alice's own flow still works.
    const aliceState = (await connectUrl(alice)).searchParams.get('state') ?? ''
    expect((await complete(alice, aliceState)).status).toBe(200)
    expect(storedSecret(aliceId)?.access).toBe('access-1')
    expect(storedSecret(bobId)).toBeNull()
  })

  it('validates the complete body', async () => {
    const state = (await connectUrl()).searchParams.get('state') ?? ''
    for (const body of [
      {},
      { code: 'good-code' },
      { state },
      { code: '', state },
      { code: 'a b', state },
      { code: 'good-code', state: 'short' },
      { code: 'good-code', state, extra: 1 },
    ])
      expect((await call('POST', '/v1/whoop/complete', alice, body)).status).toBe(400)
    expect(tokenCalls()).toHaveLength(0)
    expect((await complete(alice, state)).status).toBe(200)
  })

  it('reports a denied authorization and a failed code exchange without storing anything', async () => {
    const deniedState = (await connectUrl()).searchParams.get('state') ?? ''
    const denied = await land(deniedState, {
      error: 'access_denied',
      error_description: '<script>alert(1)</script>',
    })
    expect(denied.status).toBe(400)
    expect(denied.text).not.toContain('script')
    expect(denied.text).not.toContain('mvpgym://')
    expect((await complete(alice, deniedState)).status).toBe(400)
    const fresh = async () => (await connectUrl()).searchParams.get('state') ?? ''
    const bad = await complete(alice, await fresh(), 'bad-code')
    expect(bad).toMatchObject({ status: 502, body: { error: 'whoop_exchange_failed' } })
    whoop.state.onToken = () => json(500, { error: 'server_error', detail: 'upstream-secret-text' })
    const down = await complete(alice, await fresh())
    expect(down.status).toBe(502)
    expect(down.text).not.toContain('upstream-secret-text')
    whoop.state.onToken = () => Promise.reject(new TypeError('network down'))
    expect((await complete(alice, await fresh())).status).toBe(502)
    whoop.state.onToken = () => json(200, whoop.issue('read:sleep offline'))
    expect((await complete(alice, await fresh())).status).toBe(502)
    expect(storedSecret()).toBeNull()
    expect(kinds()).toEqual([
      ['whoop.connect_failed', { reason: 'denied' }],
      ['whoop.connect_failed', { reason: 'invalid_state' }],
      ['whoop.connect_failed', { reason: 'exchange_failed' }],
      ['whoop.connect_failed', { reason: 'exchange_failed' }],
      ['whoop.connect_failed', { reason: 'exchange_failed' }],
      ['whoop.connect_failed', { reason: 'missing_scope' }],
    ])
  })

  it('still answers with the HTML page when the denied account was deleted meanwhile', async () => {
    const state = (await connectUrl(bob)).searchParams.get('state') ?? ''
    db.exec('PRAGMA foreign_keys = OFF')
    db.prepare('DELETE FROM users WHERE id = ?').run(bobId)
    db.exec('PRAGMA foreign_keys = ON')
    const res = await land(state, { error: 'access_denied' })
    expect(res.status).toBe(400)
    expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8')
  })

  it('keeps at most five pending states per account', async () => {
    const states = []
    for (let i = 0; i < 6; i++) states.push((await connectUrl()).searchParams.get('state') ?? '')
    expect((await complete(alice, states[0] ?? '')).status).toBe(400)
    expect((await complete(alice, states[5] ?? '')).status).toBe(200)
  })

  it('limits WHOOP to the logins in WHOOP_ALLOWED_LOGINS', async () => {
    await restart({ ...CONFIG, allowedLogins: new Set(['alice']) })
    const bobConnect = await call('POST', '/v1/whoop/connect', bob)
    expect(bobConnect).toMatchObject({ status: 403, body: { error: 'whoop_not_allowed' } })
    expect((await call('GET', '/v1/whoop/status', bob)).body).toEqual({
      connected: false,
      configured: true,
      allowed: false,
    })
    expect((await call('GET', DAYS, bob)).status).toBe(403)
    const aliceState = (await connectUrl(alice)).searchParams.get('state') ?? ''
    expect((await complete(bob, aliceState)).status).toBe(403)
    // Bob's refused attempt does not burn Alice's state.
    expect((await complete(alice, aliceState)).status).toBe(200)
    expect((await call('GET', '/v1/whoop/status', alice)).body).toEqual({
      connected: true,
      configured: true,
      allowed: true,
    })
  })

  it('an account created by sign-up gets no WHOOP while the list names someone else', async () => {
    await restart({ ...CONFIG, allowedLogins: new Set(['alice']) })
    const auth = createAuth(db, Date.now, { signupAccountLimit: 100 })
    const { token } = await auth.signUp(
      {
        login: 'newcomer',
        displayName: 'Newcomer',
        unit: 'kg',
        password: 'a long synthetic password',
        device: 'Phone',
      },
      'client',
    )
    expect((await call('GET', '/v1/whoop/status', token)).body).toMatchObject({ allowed: false })
    for (const [method, path, body] of [
      ['POST', '/v1/whoop/connect', undefined],
      ['POST', '/v1/whoop/complete', { code: 'good-code', state: 'x'.repeat(43) }],
      ['GET', DAYS, undefined],
    ] as const)
      expect((await call(method, path, token, body)).status, path).toBe(403)
    expect(whoop.state.calls).toEqual([])
  })

  it('reports tokens kept after an account leaves the allowlist, and lets it disconnect', async () => {
    await connect()
    await restart({ ...CONFIG, allowedLogins: new Set(['bob']) })
    expect((await call('GET', '/v1/whoop/status', alice)).body).toEqual({
      connected: true,
      configured: true,
      allowed: false,
    })
    // Still no data, and no new connect, for a login that is not allowed.
    expect((await call('GET', DAYS, alice)).status).toBe(403)
    expect((await call('POST', '/v1/whoop/connect', alice)).status).toBe(403)
    // But the stored row can be cleaned up: revoked upstream and deleted here.
    expect((await call('POST', '/v1/whoop/disconnect', alice)).status).toBe(204)
    expect(whoop.state.calls.at(-1)).toMatchObject({ method: 'DELETE', bearer: 'access-1' })
    expect(storedSecret()).toBeNull()
    expect(kinds().at(-1)).toEqual(['whoop.disconnected', {}])
    expect((await call('GET', '/v1/whoop/status', alice)).body).toEqual({
      connected: false,
      configured: true,
      allowed: false,
    })
  })

  it('disconnects: revokes upstream, deletes the row and audits; always deletes locally', async () => {
    await connect()
    const res = await call('POST', '/v1/whoop/disconnect', alice)
    expect(res.status).toBe(204)
    const revoke = whoop.state.calls.at(-1)
    expect(revoke).toMatchObject({
      url: `${WHOOP_API}user/access`,
      method: 'DELETE',
      bearer: 'access-1',
    })
    expect(storedSecret()).toBeNull()
    expect(kinds().at(-1)).toEqual(['whoop.disconnected', {}])

    await connect()
    whoop.state.onData = () => Promise.reject(new TypeError('network down'))
    expect((await call('POST', '/v1/whoop/disconnect', alice)).status).toBe(204)
    expect(db.prepare('SELECT count(*) AS n FROM whoop_tokens').get()?.n).toBe(0)
    expect((await call('GET', '/v1/whoop/status', alice)).body.connected).toBe(false)
  })
})

// ---- Refresh and data -------------------------------------------------------------------------

describe('WHOOP refresh and days', () => {
  it('refreshes an expiring token and persists the rotated pair before using it', async () => {
    await connect()
    clock += 3600_000 - 30_000 // within a minute of expiry
    let storedWhenUsed: unknown = 'not called'
    whoop.state.onData = (c) => {
      if (c.bearer === 'access-2') storedWhenUsed = storedSecret()
      return whoop.defaultData(c)
    }
    const res = await call('GET', DAYS, alice)
    expect(res.status).toBe(200)
    expect(storedWhenUsed).toEqual({ access: 'access-2', refresh: 'refresh-2', scope: ALL_SCOPES })
    const refresh = tokenCalls()[1]
    expect(Object.fromEntries(refresh?.form ?? [])).toMatchObject({
      grant_type: 'refresh_token',
      refresh_token: 'refresh-1',
      scope: 'offline',
    })
    expect(db.prepare('SELECT expires_at FROM whoop_tokens').get()?.expires_at).toBe(
      new Date(clock + 3600_000).toISOString(),
    )
  })

  it('runs one refresh for concurrent requests', async () => {
    await connect()
    clock += 2 * 3600_000
    let release: () => void = () => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    whoop.state.onToken = async (c) => {
      await gate
      return whoop.defaultToken(c)
    }
    const pending = Promise.all([1, 2, 3, 4].map(() => call('GET', DAYS, alice)))
    await new Promise((resolve) => setTimeout(resolve, 50))
    release()
    const results = await pending
    expect(results.map((r) => r.status)).toEqual([200, 200, 200, 200])
    expect(tokenCalls().filter((c) => c.form?.get('grant_type') === 'refresh_token')).toHaveLength(
      1,
    )
    expect(storedSecret()?.refresh).toBe('refresh-2')
  })

  it('on a 401 refreshes once and retries once', async () => {
    await connect()
    whoop.state.live.delete('access-1') // WHOOP revoked the access token early
    const res = await call('GET', DAYS, alice)
    expect(res.status).toBe(200)
    const bearers = whoop.state.calls
      .filter((c) => c.url.startsWith(WHOOP_API))
      .map((c) => c.bearer)
    expect(bearers[0]).toBe('access-1')
    expect(bearers.slice(1).every((b) => b === 'access-2')).toBe(true)
    expect(tokenCalls()).toHaveLength(2)

    // A second 401 after the retry is unavailable, not an endless loop.
    whoop.state.onData = () => json(401, {})
    const again = await call('GET', DAYS, alice)
    expect(again.status).toBe(502)
    expect(again.body).toEqual({ error: 'whoop_unavailable' })
    expect(tokenCalls()).toHaveLength(3)
    expect(whoop.state.calls.filter((c) => c.url.startsWith(WHOOP_API)).length).toBe(
      bearers.length + 2,
    )
  })

  it('invalid_grant deletes the tokens, audits and reports disconnected', async () => {
    await connect()
    whoop.state.refreshable.clear()
    clock += 2 * 3600_000
    const res = await call('GET', DAYS, alice)
    expect(res.status).toBe(409)
    expect(res.body).toEqual({ error: 'whoop_not_connected' })
    expect(storedSecret()).toBeNull()
    expect(kinds().at(-1)).toEqual(['whoop.refresh_revoked', {}])
    expect((await call('GET', '/v1/whoop/status', alice)).body.connected).toBe(false)
  })

  it('treats any other 400/401 from the refresh grant as a dead refresh token', async () => {
    const answers: [string, () => Response][] = [
      ['401 token_inactive', () => json(401, { error: 'token_inactive' })],
      ['400 with no body', () => new Response(null, { status: 400 })],
      ['400 with a non-JSON body', () => new Response('nope', { status: 400 })],
      ['401 invalid_token', () => json(401, { error: 'invalid_token' })],
    ]
    for (const [name, answer] of answers) {
      await connect()
      clock += 2 * 3600_000
      whoop.state.onToken = answer
      const res = await call('GET', DAYS, alice)
      expect(res, name).toMatchObject({ status: 409, body: { error: 'whoop_not_connected' } })
      expect(storedSecret(), name).toBeNull()
      expect(kinds().at(-1), name).toEqual(['whoop.refresh_revoked', {}])
      expect((await call('GET', '/v1/whoop/status', alice)).body.connected, name).toBe(false)
      whoop.state.onToken = null
      clock = START
    }
  })

  it('keeps the stored scope when a refresh answer leaves scope out, and uses the new pair', async () => {
    await connect()
    clock += 2 * 3600_000
    whoop.state.onToken = () => {
      whoop.state.live.add('access-9')
      return json(200, {
        access_token: 'access-9',
        refresh_token: 'refresh-9',
        expires_in: 3600,
        token_type: 'bearer',
      })
    }
    expect((await call('GET', DAYS, alice)).status).toBe(200)
    expect(storedSecret()).toEqual({ access: 'access-9', refresh: 'refresh-9', scope: ALL_SCOPES })
    const bearers = whoop.state.calls
      .filter((c) => c.url.startsWith(WHOOP_API))
      .map((c) => c.bearer)
    expect(bearers.every((b) => b === 'access-9')).toBe(true)

    // A scope that is present but narrower is still refused, and the stored pair is kept.
    clock += 2 * 3600_000
    whoop.state.onToken = () =>
      json(200, {
        access_token: 'access-10',
        refresh_token: 'refresh-10',
        expires_in: 3600,
        token_type: 'bearer',
        scope: 'offline',
      })
    expect((await call('GET', DAYS, alice)).status).toBe(502)
    expect(storedSecret()?.refresh).toBe('refresh-9')
  })

  it('keeps the tokens on invalid_client and answers 503 whoop_misconfigured', async () => {
    await connect()
    clock += 2 * 3600_000
    whoop.state.onToken = () => json(401, { error: 'invalid_client' })
    expect(await call('GET', DAYS, alice)).toMatchObject({
      status: 503,
      body: { error: 'whoop_misconfigured' },
    })
    whoop.state.onToken = () => json(400, { error: 'invalid_client' })
    expect((await call('GET', DAYS, alice)).status).toBe(503)
    expect(storedSecret()?.refresh).toBe('refresh-1')
    expect(kinds().map(([kind]) => kind)).not.toContain('whoop.refresh_revoked')
  })

  it('keeps the tokens on a 5xx or network failure and answers 502', async () => {
    await connect()
    clock += 2 * 3600_000
    whoop.state.onToken = () => json(503, { error: 'temporarily_unavailable' })
    expect(await call('GET', DAYS, alice)).toMatchObject({
      status: 502,
      body: { error: 'whoop_unavailable' },
    })
    whoop.state.onToken = () => Promise.reject(new TypeError('timeout'))
    expect((await call('GET', DAYS, alice)).status).toBe(502)
    whoop.state.onToken = () => json(429, { error: 'rate_limited' })
    expect((await call('GET', DAYS, alice)).status).toBe(502)
    expect(storedSecret()?.refresh).toBe('refresh-1')
    whoop.state.onToken = null
    clock = START
    whoop.state.onData = () => json(500, { leaked: 'upstream-secret-text' })
    const data = await call('GET', DAYS, alice)
    expect(data.status).toBe(502)
    expect(data.text).not.toContain('upstream-secret-text')
    expect(storedSecret()?.refresh).toBe('refresh-1')
  })

  it('answers 409 when not connected and 400 for a bad range', async () => {
    expect((await call('GET', DAYS, alice)).body).toEqual({ error: 'whoop_not_connected' })
    await connect()
    for (const query of [
      '',
      '?from=2026-12-01',
      '?from=2026-12-07&to=2026-12-01',
      '?from=2026-11-01&to=2026-12-02',
      '?from=2026-02-30&to=2026-03-01',
      '?from=2026-12-01&to=2026-12-02&x=1',
      '?from=2026-12-01&from=2026-12-01&to=2026-12-02',
    ])
      expect((await call('GET', `/v1/whoop/days${query}`, alice)).status, query).toBe(400)
    expect((await call('GET', '/v1/whoop/days?from=2026-11-01&to=2026-12-01', alice)).status).toBe(
      200,
    )
  })

  it('joins cycles, recoveries and sleeps across pages, with nulls for missing values', async () => {
    await connect()
    whoop.state.pageSize = 1
    const hour = 3_600_000
    whoop.state.records.cycle = [
      {
        id: 2,
        start: '2026-12-07T04:00:00.000Z',
        end: null,
        timezone_offset: '-05:00',
        score_state: 'SCORED',
        score: { strain: 4.2 },
      },
      {
        id: 1,
        start: '2026-12-06T04:30:00.000Z',
        end: '2026-12-07T04:00:00.000Z',
        timezone_offset: '-05:00',
        score_state: 'SCORED',
        score: { strain: 13.6 },
      },
    ]
    whoop.state.records.recovery = [
      {
        cycle_id: 2,
        sleep_id: 'sleep-2',
        score_state: 'SCORED',
        score: { recovery_score: 0, hrv_rmssd_milli: 41.5, resting_heart_rate: 52 },
      },
      { cycle_id: 1, sleep_id: 'sleep-1', score_state: 'PENDING_SCORE' },
    ]
    whoop.state.records['activity/sleep'] = [
      {
        id: 'sleep-2',
        cycle_id: 2,
        nap: false,
        start: '2026-12-07T04:00:00.000Z',
        end: '2026-12-07T12:00:00.000Z',
        timezone_offset: '-05:00',
        score_state: 'SCORED',
        score: {
          sleep_performance_percentage: 88,
          stage_summary: {
            total_light_sleep_time_milli: 4 * hour,
            total_slow_wave_sleep_time_milli: 1.5 * hour,
            total_rem_sleep_time_milli: 1.5 * hour,
          },
        },
      },
      {
        id: 'sleep-1',
        cycle_id: 1,
        nap: false,
        start: '2026-12-06T04:30:00.000Z',
        end: '2026-12-06T11:00:00.000Z',
        timezone_offset: '-05:00',
        score_state: 'SCORED',
        score: { sleep_performance_percentage: 70, stage_summary: {} },
      },
    ]
    const res = await call('GET', '/v1/whoop/days?from=2026-12-05&to=2026-12-07', alice)
    expect(res.status).toBe(200)
    expect(res.body.days).toEqual([
      {
        date: '2026-12-05',
        recoveryScore: null,
        hrvMs: null,
        restingHr: null,
        sleepPerformance: null,
        sleepHours: null,
        strain: null,
      },
      {
        date: '2026-12-06',
        recoveryScore: null,
        hrvMs: null,
        restingHr: null,
        sleepPerformance: 70,
        sleepHours: null,
        strain: 13.6,
      },
      {
        date: '2026-12-07',
        recoveryScore: 0,
        hrvMs: 41.5,
        restingHr: 52,
        sleepPerformance: 88,
        sleepHours: 7,
        strain: 4.2,
      },
    ])
    const recoveryPages = whoop.state.calls.filter((c) => c.url.includes('/recovery?'))
    expect(recoveryPages).toHaveLength(2)
    const first = new URL(recoveryPages[0]?.url ?? '').searchParams
    expect(first.get('start')).toBe('2026-12-03T00:00:00.000Z')
    expect(first.get('end')).toBe('2026-12-09T00:00:00.000Z')
    expect(new URL(recoveryPages[1]?.url ?? '').searchParams.get('nextToken')).toBe('1')
  })

  it('lists scored workouts with only what a cardio session needs', async () => {
    const WORKOUTS = '/v1/whoop/workouts?from=2026-12-06&to=2026-12-07'
    expect((await call('GET', WORKOUTS, alice)).body).toEqual({ error: 'whoop_not_connected' })
    await connect()
    expect((await call('GET', '/v1/whoop/workouts?from=2026-12-07', alice)).status).toBe(400)
    const minute = 60_000
    const scored = {
      id: '11111111-2222-4333-8444-555555555555',
      user_id: 9012,
      start: '2026-12-06T12:00:00.000Z',
      end: '2026-12-06T12:42:10.000Z',
      timezone_offset: '-05:00',
      sport_name: 'running',
      score_state: 'SCORED',
      score: {
        strain: 11.4321,
        average_heart_rate: 151,
        max_heart_rate: 176,
        kilojoule: 2100.5,
        distance_meter: 8000.2,
        zone_durations: {
          zone_zero_milli: 0,
          zone_one_milli: 5 * minute,
          zone_two_milli: 15 * minute + 400,
          zone_three_milli: 15 * minute,
          zone_four_milli: 6 * minute,
          zone_five_milli: minute,
        },
      },
    }
    whoop.state.records['activity/workout'] = [
      scored,
      // Not scored yet: nothing of it is reported, not even as zeros.
      {
        ...scored,
        id: 'pending',
        start: '2026-12-07T12:00:00.000Z',
        end: '2026-12-07T13:00:00.000Z',
        score_state: 'PENDING_SCORE',
        score: undefined,
      },
      // Scored, but a zone is missing: no zones rather than a guessed total.
      {
        ...scored,
        id: 'partial',
        sport_name: 'cycling',
        start: '2026-12-07T15:00:00.000Z',
        end: '2026-12-07T16:00:00.000Z',
        score: { strain: 6, average_heart_rate: 120, zone_durations: { zone_one_milli: 60_000 } },
      },
      // No usable times: dropped.
      { ...scored, id: 'broken', start: 'yesterday' },
    ]
    const res = await call('GET', WORKOUTS, alice)
    expect(res.status).toBe(200)
    expect(res.body.workouts).toEqual([
      {
        sport: 'running',
        start: '2026-12-06T12:00:00.000Z',
        end: '2026-12-06T12:42:10.000Z',
        strain: 11.43,
        avgHr: 151,
        maxHr: 176,
        zoneS: [0, 300, 900, 900, 360, 60],
      },
      {
        sport: 'cycling',
        start: '2026-12-07T15:00:00.000Z',
        end: '2026-12-07T16:00:00.000Z',
        strain: 6,
        avgHr: 120,
        maxHr: null,
        zoneS: null,
      },
    ])
    const page = whoop.state.calls.find((c) => c.url.includes('/activity/workout?'))
    const query = new URL(page?.url ?? '').searchParams
    // A workout is matched by overlap, so the window is a day wider on each side.
    expect(query.get('start')).toBe('2026-12-05T00:00:00.000Z')
    expect(query.get('end')).toBe('2026-12-09T00:00:00.000Z')
    // Nothing fetched is kept on the server.
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE '%whoop%'")
      .all()
      .map((row) => String(row.name))
    for (const table of tables) {
      const text = JSON.stringify(db.prepare(`SELECT * FROM ${table}`).all())
      expect(text).not.toContain('running')
    }
    // An agent token cannot reach it.
    const agent = await call('POST', '/v1/tokens', alice, {
      name: 'reader',
      scopes: ['training:read'],
    })
    expect((await call('GET', WORKOUTS, String(agent.body.token))).status).toBe(403)
  })

  it('gives every upstream call a timeout signal and refuses redirects', async () => {
    await connect()
    clock += 2 * 3600_000
    expect((await call('GET', DAYS, alice)).status).toBe(200)
    expect((await call('POST', '/v1/whoop/disconnect', alice)).status).toBe(204)
    const kindsOfCall = new Set(whoop.state.calls.map((c) => `${c.method} ${c.url.split('?')[0]}`))
    expect(kindsOfCall).toEqual(
      new Set([
        `POST ${WHOOP_TOKEN_URL}`,
        `GET ${WHOOP_API}cycle`,
        `GET ${WHOOP_API}recovery`,
        `GET ${WHOOP_API}activity/sleep`,
        `DELETE ${WHOOP_API}user/access`,
      ]),
    )
    for (const c of whoop.state.calls) {
      expect(c.signal, c.url).toBeInstanceOf(AbortSignal)
      expect(c.redirect, c.url).toBe('error')
    }
  })

  it('stops reading an upstream body past 1 MiB', async () => {
    await connect()
    let pulled = 0
    let cancelled = false
    const chunk = new Uint8Array(64 * 1024).fill(32)
    whoop.state.onData = () =>
      new Response(
        new ReadableStream<Uint8Array>({
          pull(controller) {
            pulled += chunk.length
            controller.enqueue(chunk)
          },
          cancel() {
            cancelled = true
          },
        }),
        { status: 200 },
      )
    const res = await call('GET', DAYS, alice)
    expect(res).toMatchObject({ status: 502, body: { error: 'whoop_unavailable' } })
    expect(cancelled).toBe(true)
    expect(pulled).toBeLessThan(2 * 1024 * 1024)
  })

  it('a failed shared refresh reaches every waiter and frees the slot for the next try', async () => {
    await connect()
    clock += 2 * 3600_000
    let release: () => void = () => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    whoop.state.onToken = async () => {
      await gate
      return json(503, { error: 'temporarily_unavailable' })
    }
    const pending = Promise.all([1, 2, 3].map(() => call('GET', DAYS, alice)))
    await new Promise((resolve) => setTimeout(resolve, 50))
    release()
    const results = await pending
    expect(results.map((r) => r.body)).toEqual([
      { error: 'whoop_unavailable' },
      { error: 'whoop_unavailable' },
      { error: 'whoop_unavailable' },
    ])
    expect(tokenCalls().filter((c) => c.form?.get('grant_type') === 'refresh_token')).toHaveLength(
      1,
    )
    // The slot is free: the next request refreshes again, and succeeds.
    whoop.state.onToken = null
    expect((await call('GET', DAYS, alice)).status).toBe(200)
    expect(tokenCalls().filter((c) => c.form?.get('grant_type') === 'refresh_token')).toHaveLength(
      2,
    )

    // A dead refresh token: every waiter is told it is disconnected.
    clock += 2 * 3600_000
    const gate2 = new Promise<void>((resolve) => {
      release = resolve
    })
    whoop.state.onToken = async () => {
      await gate2
      return json(400, { error: 'invalid_grant' })
    }
    const dead = Promise.all([1, 2, 3].map(() => call('GET', DAYS, alice)))
    await new Promise((resolve) => setTimeout(resolve, 50))
    release()
    expect((await dead).map((r) => r.status)).toEqual([409, 409, 409])
    expect(kinds().filter(([kind]) => kind === 'whoop.refresh_revoked')).toHaveLength(1)
  })

  it('gives up on a pagination loop instead of spinning', async () => {
    await connect()
    whoop.state.onData = () => json(200, { records: [], next_token: 'same' })
    expect((await call('GET', DAYS, alice)).status).toBe(502)
  })
})

describe('WHOOP with several accounts and slow answers', () => {
  const DAYS = '/v1/whoop/days?from=2026-12-01&to=2026-12-07'
  const stored = (id = aliceId) =>
    db.prepare('SELECT 1 AS n FROM whoop_tokens WHERE user_id = ?').get(id) !== undefined
  const post = (path: string, token = alice) => call('POST', path, token)
  /** Holds the next matching upstream call until `release`; `reached` resolves when it arrives. */
  function hold(normal: Handler, matches: (c: Call) => boolean = () => true) {
    let release = () => {}
    let arrive = () => {}
    const reached = new Promise<void>((resolve) => {
      arrive = resolve
    })
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let held = false
    const handler: Handler = async (c) => {
      if (held || !matches(c)) return normal(c)
      held = true
      const answer = await normal(c)
      arrive()
      await gate
      return answer
    }
    return { handler, reached, release: () => release() }
  }
  const revoked = () => whoop.state.calls.filter((c) => c.method === 'DELETE').map((c) => c.bearer)

  it('one account cannot use up the requests WHOOP allows the server', async () => {
    await connect(alice)
    await connect(bob)
    const before = whoop.state.calls.length
    const answers = await Promise.all(Array.from({ length: 30 }, () => call('GET', DAYS, bob)))
    expect(answers.some((a) => a.status === 429)).toBe(true)
    expect(whoop.state.calls.length - before).toBeLessThanOrEqual(40)
    expect((await call('GET', DAYS, alice)).status).toBe(200)
    clock += 60_000
    expect((await call('GET', DAYS, bob)).status).toBe(200)
  })

  it('leaves WHOOP alone after it says too many requests, for as long as it asks', async () => {
    await connect()
    whoop.state.onData = () =>
      new Response('{}', { status: 429, headers: { 'x-ratelimit-reset': '30' } })
    expect((await call('GET', DAYS, alice)).status).toBe(502)
    whoop.state.onData = null
    const before = whoop.state.calls.length
    clock += 29_000
    expect((await call('GET', DAYS, alice)).status).toBe(502)
    expect(whoop.state.calls.length).toBe(before)
    clock += 1_000
    expect((await call('GET', DAYS, alice)).status).toBe(200)
  })

  it.each([
    ['a disconnect', () => post('/v1/whoop/disconnect'), 400],
    ['disabling the account', async () => setDisabled(db, 'alice', true), 401],
  ])('a connect still finishing after %s stores nothing and is revoked', async (_, act, status) => {
    const state = (await connectUrl()).searchParams.get('state') ?? ''
    const slow = hold(whoop.defaultToken)
    whoop.state.onToken = slow.handler
    const finishing = complete(alice, state)
    await slow.reached
    await act()
    slow.release()
    expect((await finishing).status).toBe(status)
    expect(stored()).toBe(false)
    expect(revoked()).toEqual(['access-1'])
  })

  it('a slow disconnect keeps a connection made meanwhile', async () => {
    await connect()
    const slow = hold(whoop.defaultData, (c) => c.method === 'DELETE')
    whoop.state.onData = slow.handler
    const leaving = post('/v1/whoop/disconnect')
    await slow.reached
    await connect()
    slow.release()
    expect((await leaving).status).toBe(204)
    expect(stored()).toBe(true)
    expect((await call('GET', DAYS, alice)).status).toBe(200)
  })

  it('a disconnect refused by WHOOP never revokes a connection made meanwhile', async () => {
    await connect()
    whoop.state.live.delete('access-1')
    const slow = hold(whoop.defaultData, (c) => c.method === 'DELETE')
    whoop.state.onData = slow.handler
    const leaving = post('/v1/whoop/disconnect')
    await slow.reached
    await connect()
    slow.release()
    expect((await leaving).status).toBe(204)
    expect(revoked()).toEqual(['access-1'])
    expect(stored()).toBe(true)
  })

  it('a disconnect that WHOOP answers with 401 refreshes and tries once more', async () => {
    await connect()
    whoop.state.live.delete('access-1')
    expect((await post('/v1/whoop/disconnect')).status).toBe(204)
    expect(revoked()).toEqual(['access-1', 'access-2'])
    expect(stored()).toBe(false)
  })

  it('a disconnect during a refresh revokes the new access, not the old one', async () => {
    await connect()
    clock += 3_600_000
    const slow = hold(whoop.defaultToken)
    whoop.state.onToken = slow.handler
    const reading = call('GET', DAYS, alice)
    await slow.reached
    const leaving = post('/v1/whoop/disconnect')
    slow.release()
    expect((await leaving).status).toBe(204)
    await reading
    expect(revoked()).toEqual(['access-2'])
    expect(stored()).toBe(false)
  })

  it('an old refresh that WHOOP refuses does not hide a connection made meanwhile', async () => {
    await connect()
    clock += 3_600_000
    whoop.state.refreshable.clear()
    const slow = hold(whoop.defaultToken)
    whoop.state.onToken = slow.handler
    const reading = call('GET', DAYS, alice)
    await slow.reached
    await connect()
    const leaving = post('/v1/whoop/disconnect')
    slow.release()
    expect((await leaving).status).toBe(204)
    await reading
    expect(revoked()).toEqual(['access-2'])
    expect(stored()).toBe(false)
  })

  it('disabling an account forgets its WHOOP access and stops a read under way', async () => {
    await connect(alice)
    await connect(bob)
    const slow = hold(whoop.defaultData)
    whoop.state.onData = slow.handler
    const reading = call('GET', DAYS, alice)
    await slow.reached
    setDisabled(db, 'alice', true)
    slow.release()
    expect((await reading).status).not.toBe(200)
    expect(stored()).toBe(false)
    expect(stored(bobId)).toBe(true)
  })
})

describe('day join', () => {
  it('dates a cycle by the local wake day and ignores naps', () => {
    expect(localDate('2026-12-07T03:00:00.000Z', '-05:00')).toBe('2026-12-06')
    expect(localDate('2026-12-07T03:00:00.000Z', 'Z')).toBe('2026-12-07')
    expect(localDate('2026-12-07T03:00:00.000Z', 'bogus')).toBeNull()
    const days = joinDays(
      {
        cycles: [{ id: 1, start: '2026-12-06T22:00:00.000Z', score_state: 'SCORED', score: {} }],
        recoveries: [],
        sleeps: [
          {
            id: 'nap',
            cycle_id: 1,
            nap: true,
            start: '2026-12-06T22:00:00.000Z',
            end: '2026-12-06T22:30:00.000Z',
            score_state: 'SCORED',
            score: { sleep_performance_percentage: 99 },
          },
          {
            id: 'main',
            cycle_id: 1,
            nap: false,
            start: '2026-12-06T23:00:00.000Z',
            end: '2026-12-07T07:00:00.000Z',
            timezone_offset: '+01:00',
            score_state: 'SCORED',
            score: { sleep_performance_percentage: 80 },
          },
        ],
      },
      '2026-12-06',
      '2026-12-07',
    )
    expect(days.map((d) => [d.date, d.sleepPerformance, d.strain])).toEqual([
      ['2026-12-06', null, null],
      ['2026-12-07', 80, null],
    ])
  })
})
