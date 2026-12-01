import { DatabaseSync } from 'node:sqlite'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { can, createAuth } from './auth.ts'
import { AUTH_SCHEMA } from './auth-schema.ts'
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
  db.exec(AUTH_SCHEMA)
  const start = createAuth(db, () => NOW)
  aliceId = (await start.provision(alice)).userId
  bobId = (await start.provision(bob)).userId
})

beforeEach(() => {
  time = NOW
  db.exec('DELETE FROM sessions')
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
    })
    expect(auth.authenticate(session.token)).toEqual({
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

    time += 30 * DAY - 1
    expect(auth.authenticate(session.token)).toMatchObject({ userId: aliceId })
    time++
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

  it('permits only recognized actions for the authenticated owner', () => {
    const actor = auth.authenticate(auth.issueSession(aliceId, 'Phone').token)
    for (const action of [
      'training:read',
      'workouts:write',
      'routines:write',
      'exercises:write',
      'settings:write',
      'session:manage',
      'passkeys:manage',
    ]) {
      expect(can(actor, action, aliceId)).toBe(true)
      expect(can(actor, action, bobId)).toBe(false)
      expect(can(null, action, aliceId)).toBe(false)
    }
    expect(can(actor, 'admin:write', aliceId)).toBe(false)
  })
})
