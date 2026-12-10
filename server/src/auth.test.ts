import { DatabaseSync } from 'node:sqlite'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { can, createAuth, OWNER_ACTIONS, TOKEN_SCOPES } from './auth.ts'
import { migrate } from './db.ts'
import { tokenHash } from './secrets.ts'

const NOW = Date.parse('2026-12-01T12:00:00Z')
const DAY = 24 * 60 * 60 * 1000
const password = 'correct-horse battery staple'
const alice = { login: 'Alice', displayName: ' Alice Doe ', password }
const bob = { login: 'bob', displayName: 'Bob Doe', password, unit: 'lb' } as const

let db: DatabaseSync
let auth: ReturnType<typeof createAuth>
let aliceId: string
let bobId: string
let time = NOW

beforeAll(async () => {
  db = new DatabaseSync(':memory:')
  migrate(db)
  const start = createAuth(db, () => NOW)
  aliceId = (await start.provision(alice)).userId
  bobId = (await start.provision(bob)).userId
})

beforeEach(() => {
  time = NOW
  db.exec('DELETE FROM sessions; DELETE FROM audit_events; UPDATE users SET disabled_at = NULL')
  auth = createAuth(db, () => time)
})

afterAll(() => db?.close())

describe('account provisioning', () => {
  it('stores canonical account details and keeps password material separate', () => {
    const row = db.prepare('SELECT * FROM users WHERE id = ?').get(aliceId)
    const credential = db.prepare('SELECT * FROM credentials WHERE user_id = ?').get(aliceId)

    expect(row).toEqual({
      id: aliceId,
      login: 'alice',
      display_name: 'Alice Doe',
      unit: 'kg',
      created_at: '2026-12-01T12:00:00.000Z',
      preferences: '{}',
      plan_body: '{}',
      disabled_at: null,
    })
    expect(db.prepare('SELECT unit FROM users WHERE id = ?').get(bobId)).toEqual({ unit: 'lb' })
    expect(credential).toEqual({
      user_id: aliceId,
      password_hash: expect.stringMatching(/^scrypt-v1\$/),
    })
  })

  it('rejects short and oversized new passwords without leaving an account', async () => {
    for (const invalid of ['💪'.repeat(14), 'a'.repeat(1025)]) {
      await expect(
        auth.provision({ ...alice, login: 'new', password: invalid }),
      ).rejects.toMatchObject({ status: 400, code: 'invalid_input' })
    }
    expect(db.prepare("SELECT id FROM users WHERE login = 'new'").get()).toBeUndefined()
  })

  it('rejects duplicate canonical logins and preserves the existing account', async () => {
    await expect(auth.provision({ ...bob, login: 'ALICE' })).rejects.toMatchObject({
      status: 409,
      code: 'login_taken',
    })
    expect(db.prepare("SELECT id FROM users WHERE login = 'alice'").get()).toEqual({ id: aliceId })
  })

  it('rolls back the account when credential insertion fails', async () => {
    db.exec(`
      CREATE TEMP TRIGGER reject_credential BEFORE INSERT ON credentials
      BEGIN SELECT RAISE(ABORT, 'test credential insertion failure'); END;
    `)
    try {
      await expect(auth.provision({ ...alice, login: 'atomic' })).rejects.toThrow(
        'test credential insertion failure',
      )
      expect(db.prepare("SELECT id FROM users WHERE login = 'atomic'").get()).toBeUndefined()
    } finally {
      db.exec('DROP TRIGGER reject_credential')
    }
  })
})

describe('password login', () => {
  it('issues a session and stores only the bearer digest', async () => {
    const session = await auth.login({ login: 'ALICE', password, device: ' iPhone ' }, 'client-a')
    const row = db.prepare('SELECT * FROM sessions WHERE user_id = ?').get(aliceId)

    expect(session).toEqual({
      token: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
      expiresAt: '2026-12-31T12:00:00.000Z',
      userId: aliceId,
    })
    expect(row).toEqual({
      token_hash: tokenHash(session.token),
      user_id: aliceId,
      device: 'iPhone',
      created_at: '2026-12-01T12:00:00.000Z',
      expires_at: session.expiresAt,
      last_used_at: null,
    })
    expect(auth.authenticate(session.token)).toEqual({
      kind: 'session',
      userId: aliceId,
      sessionHash: tokenHash(session.token),
    })
  })

  it('returns the same failure for a wrong password and unknown login', async () => {
    const invalid = { status: 401, code: 'invalid_credentials' }
    await expect(
      auth.login({ login: 'alice', password: 'wrong', device: 'Phone' }, 'client-a'),
    ).rejects.toMatchObject(invalid)
    await expect(
      auth.login({ login: 'unknown', password, device: 'Phone' }, 'client-a'),
    ).rejects.toMatchObject(invalid)
    expect(db.prepare('SELECT token_hash FROM sessions').all()).toEqual([])
  })

  it('throttles each canonical login per client and allows retry after its window', async () => {
    for (let attempt = 0; attempt < 5; attempt++) {
      await expect(
        auth.login({ login: 'alice', password: 'wrong', device: 'Phone' }, 'shared-proxy'),
      ).rejects.toMatchObject({ status: 401, code: 'invalid_credentials' })
    }
    await expect(
      auth.login({ login: 'ALICE', password, device: 'Phone' }, 'shared-proxy'),
    ).rejects.toMatchObject({ status: 429, code: 'too_many_attempts' })
    await expect(
      auth.login({ login: 'bob', password, device: 'Phone' }, 'shared-proxy'),
    ).resolves.toMatchObject({ userId: bobId })
    await expect(
      auth.login({ login: 'alice', password, device: 'Phone' }, 'another-client'),
    ).resolves.toMatchObject({ userId: aliceId })
    time += 60_000
    await expect(
      auth.login({ login: 'alice', password, device: 'Phone' }, 'shared-proxy'),
    ).resolves.toMatchObject({ userId: aliceId })
  }, 15_000)

  it('rejects excess concurrent work across known and unknown accounts', async () => {
    const login = (name: string) =>
      auth.login({ login: name, password, device: 'Phone' }, 'client-a')

    const outcomes = await Promise.allSettled([login('unknown'), login('bob'), login('alice')])
    expect(outcomes).toMatchObject([
      { status: 'rejected', reason: { status: 401, code: 'invalid_credentials' } },
      { status: 'fulfilled', value: { userId: bobId } },
      { status: 'rejected', reason: { status: 429, code: 'too_many_attempts' } },
    ])
    await expect(login('alice')).resolves.toMatchObject({ userId: aliceId })
  })
})

describe('session authorization', () => {
  it('rejects missing, malformed, unknown and expired tokens', () => {
    const session = auth.issueSession(aliceId, 'Phone')
    const unauthorized = { status: 401, code: 'unauthorized' }

    for (const token of [null, '', 'x'.repeat(43), `${session.token}\n`]) {
      expect(() => auth.authenticate(token)).toThrow(expect.objectContaining(unauthorized))
    }

    time += 30 * DAY
    expect(() => auth.authenticate(session.token)).toThrow(expect.objectContaining(unauthorized))
  })

  it('logs out only the current session', () => {
    const phone = auth.issueSession(aliceId, 'Phone')
    const tablet = auth.issueSession(aliceId, 'Tablet')
    const otherAccount = auth.issueSession(bobId, 'Phone')

    auth.logout(auth.authenticate(phone.token))

    expect(() => auth.authenticate(phone.token)).toThrow(
      expect.objectContaining({ status: 401, code: 'unauthorized' }),
    )
    expect(auth.authenticate(tablet.token)).toMatchObject({ userId: aliceId })
    expect(auth.authenticate(otherAccount.token)).toMatchObject({ userId: bobId })
  })

  it('can() table covers session and token actors for every action', () => {
    const session = auth.authenticate(auth.issueSession(aliceId, 'Phone').token)
    const reader = {
      kind: 'token',
      userId: aliceId,
      tokenId: 't',
      scopes: ['training:read'],
    } as const
    const everything = { ...reader, scopes: TOKEN_SCOPES }
    const sessionOnly = [
      'session:manage',
      'passkeys:manage',
      'tokens:manage',
      'agents:review',
      'friends:manage',
      'friend_card:read',
      'whoop:manage',
      'cardio:intensity',
      'proposals:decide',
    ]
    expect([...OWNER_ACTIONS].sort()).toEqual(
      [...TOKEN_SCOPES, ...sessionOnly, 'audit:read'].sort(),
    )
    for (const action of [...OWNER_ACTIONS, 'admin:write', 'whoop:read']) {
      const owner = OWNER_ACTIONS.has(action)
      expect(can(session, action, aliceId)).toBe(owner)
      expect(can(everything, action, aliceId)).toBe(
        (TOKEN_SCOPES as readonly string[]).includes(action),
      )
      expect(can(reader, action, aliceId)).toBe(action === 'training:read')
      for (const actor of [session, everything, reader, null])
        expect(can(actor, action, bobId)).toBe(false)
    }
    // Tokens can never manage credentials, review agents or read the audit log, whatever they hold.
    const forged = { ...reader, scopes: [...sessionOnly, 'audit:read'] as never }
    for (const action of [...sessionOnly, 'audit:read'])
      expect(can(forged, action, aliceId)).toBe(false)
  })
})

describe('session renewal', () => {
  const expiry = (token: string) =>
    db.prepare('SELECT expires_at FROM sessions WHERE token_hash = ?').get(tokenHash(token))
      ?.expires_at

  it('authenticating a session with under 15 days left extends expires_at to now + 30 days', () => {
    const session = auth.issueSession(aliceId, 'Phone')
    time += 15 * DAY + 1
    expect(auth.authenticate(session.token)).toMatchObject({ userId: aliceId })
    expect(expiry(session.token)).toBe(new Date(time + 30 * DAY).toISOString())
    const renewed = db
      .prepare("SELECT user_id, detail FROM audit_events WHERE kind = 'session.renewed'")
      .all()
    expect(renewed).toEqual([{ user_id: aliceId, detail: '{}' }])
    // One event per renewal, not per request.
    auth.authenticate(session.token)
    time += 60_000
    auth.authenticate(session.token)
    expect(
      db.prepare("SELECT count(*) AS n FROM audit_events WHERE kind = 'session.renewed'").get()?.n,
    ).toBe(1)
  })

  it('a session with 15 or more days left is unchanged', () => {
    const session = auth.issueSession(aliceId, 'Phone')
    time += 15 * DAY
    auth.authenticate(session.token)
    expect(expiry(session.token)).toBe(session.expiresAt)
  })

  it('an expired or logged-out session is not extended and still fails', () => {
    const unauthorized = expect.objectContaining({ status: 401, code: 'unauthorized' })
    const expired = auth.issueSession(aliceId, 'Phone')
    const loggedOut = auth.issueSession(aliceId, 'Tablet')
    auth.logout(auth.authenticate(loggedOut.token))
    time += 30 * DAY
    expect(() => auth.authenticate(expired.token)).toThrow(unauthorized)
    expect(expiry(expired.token)).toBe(expired.expiresAt)
    expect(() => auth.authenticate(loggedOut.token)).toThrow(unauthorized)
    expect(expiry(loggedOut.token)).toBeUndefined()
  })

  it('records last use at most once per minute', () => {
    const session = auth.issueSession(aliceId, 'Phone')
    const lastUsed = () =>
      db
        .prepare('SELECT last_used_at FROM sessions WHERE token_hash = ?')
        .get(tokenHash(session.token))?.last_used_at
    auth.authenticate(session.token)
    expect(lastUsed()).toBe(new Date(time).toISOString())
    const first = lastUsed()
    time += 59_000
    auth.authenticate(session.token)
    expect(lastUsed()).toBe(first)
    time += 1_000
    auth.authenticate(session.token)
    expect(lastUsed()).toBe(new Date(time).toISOString())
  })
})

describe('audit and disabled accounts', () => {
  const events = () =>
    db.prepare('SELECT user_id, kind, detail FROM audit_events ORDER BY seq').all()

  it('failed login records an event without password or ip', async () => {
    await expect(
      auth.login({ login: 'alice', password: 'wrong-password', device: 'Phone' }, '100.64.0.9'),
    ).rejects.toMatchObject({ status: 401 })
    await expect(
      auth.login({ login: 'nobody-here', password, device: 'Phone' }, '100.64.0.9'),
    ).rejects.toMatchObject({ status: 401 })
    expect(events()).toEqual([
      { user_id: aliceId, kind: 'login.failed', detail: '{}' },
      { user_id: null, kind: 'login.failed', detail: '{}' },
    ])
    const stored = JSON.stringify(db.prepare('SELECT * FROM audit_events').all())
    for (const secret of ['wrong-password', password, '100.64.0.9', 'nobody-here', 'Phone'])
      expect(stored).not.toContain(secret)
  })

  it('records login and logout', async () => {
    const session = await auth.login({ login: 'alice', password, device: 'Phone' }, 'client-a')
    auth.logout(auth.authenticate(session.token))
    expect(events()).toEqual([
      { user_id: aliceId, kind: 'login.ok', detail: '{}' },
      { user_id: aliceId, kind: 'logout', detail: '{}' },
    ])
  })

  it('a disabled account cannot log in, and its existing sessions fail', async () => {
    const session = auth.issueSession(aliceId, 'Phone')
    db.prepare('UPDATE users SET disabled_at = ? WHERE id = ?').run(
      new Date(time).toISOString(),
      aliceId,
    )
    expect(() => auth.authenticate(session.token)).toThrow(
      expect.objectContaining({ status: 401, code: 'unauthorized' }),
    )
    await expect(
      auth.login({ login: 'alice', password, device: 'Phone' }, 'client-a'),
    ).rejects.toMatchObject({ status: 401, code: 'invalid_credentials' })
    expect(() => auth.issueSession(aliceId, 'Phone')).toThrow(
      expect.objectContaining({ status: 401, code: 'invalid_credentials' }),
    )
    expect(events().at(-1)).toEqual({
      user_id: aliceId,
      kind: 'login.failed',
      detail: '{"reason":"disabled"}',
    })
  })
})
