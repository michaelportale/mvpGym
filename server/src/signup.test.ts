import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createApp } from './app.ts'
import { createAuth, signupLimitFrom } from './auth.ts'
import { openDatabase } from './db.ts'

const password = 'fifteen chars!!'
const account = {
  login: 'Bea',
  displayName: ' Bea Example ',
  unit: 'lb',
  password,
  device: 'Phone',
}

let db: ReturnType<typeof openDatabase>
let time: number
beforeEach(() => {
  db = openDatabase(':memory:')
  time = Date.UTC(2026, 11, 1, 12)
})
afterEach(() => db.close())

const users = () => db.prepare('SELECT login, display_name, unit FROM users ORDER BY login').all()
const count = (table: string) => db.prepare(`SELECT count(*) AS n FROM ${table}`).get()?.n
const closed = { status: 403, code: 'signup_closed' }

describe('signUp', () => {
  const authWith = (signupAccountLimit?: number) =>
    createAuth(db, () => time, signupAccountLimit === undefined ? {} : { signupAccountLimit })
  const signUp = (auth: ReturnType<typeof createAuth>, change = {}, client = 'client-a') =>
    auth.signUp({ ...account, ...change } as never, client)

  it('creates the account, signs it in, and the password then logs in', async () => {
    const auth = authWith(2)
    const session = await signUp(auth)
    expect(auth.authenticate(session.token)).toMatchObject({
      kind: 'session',
      userId: session.userId,
    })
    expect(users()).toEqual([{ login: 'bea', display_name: 'Bea Example', unit: 'lb' }])
    await expect(
      auth.login({ login: 'bea', password, device: 'Phone' }, 'client-b'),
    ).resolves.toMatchObject({ userId: session.userId })
    const events = db.prepare('SELECT kind, detail FROM audit_events ORDER BY seq').all()
    expect(events.slice(0, 2)).toEqual([
      { kind: 'account.signup', detail: '{}' },
      { kind: 'login.ok', detail: '{}' },
    ])
    expect(JSON.stringify(db.prepare('SELECT * FROM credentials').all())).not.toContain(password)
  })

  it('is closed unless the operator set a limit', async () => {
    await expect(signUp(authWith())).rejects.toMatchObject(closed)
    expect(count('users')).toBe(0)
  })

  it('closes at the limit, counting invited and disabled accounts, and names no login', async () => {
    const auth = authWith(2)
    auth.invite({ login: 'invited', displayName: 'Invited' })
    const { userId } = await auth.provision({ login: 'off', displayName: 'Off', password })
    db.prepare('UPDATE users SET disabled_at = ? WHERE id = ?').run('2026-12-01', userId)
    await expect(signUp(auth)).rejects.toMatchObject(closed)
    // A taken login gets the same answer, so a closed server says nothing about who is on it.
    await expect(signUp(auth, { login: 'off' })).rejects.toMatchObject(closed)
    expect(count('users')).toBe(2)
  })

  it('two signups racing for the last place: one gets it', async () => {
    const auth = authWith(1)
    const outcomes = await Promise.allSettled([
      signUp(auth, { login: 'one' }),
      signUp(auth, { login: 'two' }, 'client-b'),
    ])
    expect(outcomes.map((o) => o.status).sort()).toEqual(['fulfilled', 'rejected'])
    expect(outcomes.find((o) => o.status === 'rejected')).toMatchObject({ reason: closed })
    expect([count('users'), count('credentials'), count('sessions')]).toEqual([1, 1, 1])
  })

  it('never touches an account that exists, with or without a password', async () => {
    const auth = authWith(9)
    await auth.provision({
      login: 'alice',
      displayName: 'Alice',
      password: 'her own long password',
    })
    auth.invite({ login: 'invited', displayName: 'Invited' })
    const before = db.prepare('SELECT * FROM credentials').all()
    for (const login of ['ALICE', 'invited'])
      await expect(signUp(auth, { login })).rejects.toMatchObject({
        status: 409,
        code: 'login_taken',
      })
    expect(db.prepare('SELECT * FROM credentials').all()).toEqual(before)
    expect(count('sessions')).toBe(0)
  })

  it('refuses an unusable name, login, unit or password as 400 and stores nothing', async () => {
    const auth = authWith(9)
    for (const bad of [
      { login: 'no spaces' },
      { displayName: '   ' },
      { unit: 'stone' },
      { password: 'fourteen chars' },
      { password: '💪'.repeat(257) },
      { device: ' ' },
    ])
      await expect(signUp(auth, bad), JSON.stringify(bad)).rejects.toMatchObject({
        status: 400,
        code: 'invalid_input',
      })
    expect(count('users')).toBe(0)
    // None of them was counted as an attempt.
    await expect(signUp(auth)).resolves.toBeTruthy()
  })

  it('keeps nothing when the session cannot be issued', async () => {
    const auth = authWith(2)
    db.exec(`CREATE TEMP TRIGGER reject_session BEFORE INSERT ON sessions
      BEGIN SELECT RAISE(ABORT, 'test session failure'); END;`)
    await expect(signUp(auth)).rejects.toThrow('test session failure')
    db.exec('DROP TRIGGER reject_session')
    expect([count('users'), count('credentials'), count('audit_events')]).toEqual([0, 0, 0])
    await expect(signUp(auth)).resolves.toBeTruthy()
  })
})

describe('the sign-in limit per client', () => {
  const attempt = (auth: ReturnType<typeof createAuth>, login: string, client: string) =>
    auth.login({ login, password: 'a wrong password', device: 'Phone' }, client)

  it('one client trying many logins is stopped, and nobody else is', async () => {
    const auth = createAuth(db, () => time)
    const { userId } = await auth.provision({ login: 'alice', displayName: 'Alice', password })
    for (let n = 0; n < 20; n++)
      await expect(attempt(auth, `guess${n}`, 'stranger')).rejects.toMatchObject({ status: 401 })
    await expect(attempt(auth, 'guess20', 'stranger')).rejects.toMatchObject({ status: 429 })
    await expect(
      auth.login({ login: 'alice', password, device: 'Phone' }, 'home'),
    ).resolves.toMatchObject({ userId })
    time += 60_000
    await expect(attempt(auth, 'guess20', 'stranger')).rejects.toMatchObject({ status: 401 })
  }, 20_000)
})

describe('POST /v1/auth/signup', () => {
  let server: Server
  let url: string
  async function start(signupAccountLimit?: number) {
    server = createApp({ db, version: 'test', signupAccountLimit })
    await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok))
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  }
  afterEach(async () => {
    await new Promise((ok) => server.close(ok))
  })
  const post = async (path: string, body: unknown, headers = {}) => {
    const res = await fetch(url + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
    })
    return { status: res.status, body: (await res.json()) as Record<string, string> }
  }

  it('signs a person up, then closes', async () => {
    await start(1)
    expect(await post('/v1/auth/signup', { ...account, admin: true })).toMatchObject({
      status: 400,
    })
    const made = await post('/v1/auth/signup', account)
    expect(made).toMatchObject({ status: 200, body: { token: expect.any(String) } })
    const me = await fetch(`${url}/v1/me`, {
      headers: { authorization: `Bearer ${made.body.token}` },
    })
    expect(await me.json()).toMatchObject({ userId: made.body.userId, kind: 'session' })
    expect(await post('/v1/auth/signup', { ...account, login: 'cat' })).toEqual({
      status: 403,
      body: { error: 'signup_closed' },
    })
  })

  it('is closed on a server without the setting', async () => {
    await start()
    expect(await post('/v1/auth/signup', account)).toMatchObject({ status: 403 })
    expect(count('users')).toBe(0)
  })

  it('a stranger’s wrong guesses do not lock the same login for another visitor', async () => {
    await start(1)
    await post('/v1/auth/signup', account)
    const from = (address: string, pass: string) =>
      post(
        '/v1/auth/login',
        { login: 'bea', password: pass, device: 'x' },
        { 'x-forwarded-for': address },
      )
    for (let n = 0; n < 5; n++) expect((await from('203.0.113.7', 'wrong')).status).toBe(401)
    expect((await from('203.0.113.7', password)).status).toBe(429)
    expect((await from('198.51.100.4', password)).status).toBe(200)
  })
})

describe('signupLimitFrom', () => {
  it('reads a whole number of accounts, and nothing means closed', () => {
    expect(signupLimitFrom({})).toBeUndefined()
    expect(signupLimitFrom({ SIGNUP_MAX_ACCOUNTS: '' })).toBeUndefined()
    expect(signupLimitFrom({ SIGNUP_MAX_ACCOUNTS: '2' })).toBe(2)
  })

  it('stops startup on anything else', () => {
    for (const bad of ['two', '-1', '2.5', '0x2', '1e3', ' 2', '1001'])
      expect(() => signupLimitFrom({ SIGNUP_MAX_ACCOUNTS: bad }), bad).toThrow(
        /SIGNUP_MAX_ACCOUNTS/,
      )
  })
})
