import { DatabaseSync } from 'node:sqlite'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { can, createAuth, OWNER_ACTIONS, removeUnusedSetupCodes, TOKEN_SCOPES } from './auth.ts'
import { migrate } from './db.ts'
import { normalizeOneTimeCode, tokenHash } from './secrets.ts'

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
      storage_limit_bytes: null,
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
      'loss_limits:lift',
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

describe('invite and setup code', () => {
  const WEEK = 7 * DAY
  const invalid = { status: 401, code: 'invalid_credentials' }
  const newPassword = 'fifteen chars!!'
  let serial = 0
  /** A login no other test has used: accounts made here stay in the shared database. */
  const fresh = () => `carol${++serial}`
  const invite = (login: string) => auth.invite({ login, displayName: 'Carol Doe', unit: 'kg' })
  const setUp = (login: string, code: string, pass = newPassword, client = 'client-a') =>
    auth.setUp({ login, code, password: pass, device: 'Phone' }, client)
  const signIn = (login: string, pass: string, client = 'client-b') =>
    auth.login({ login, password: pass, device: 'Phone' }, client)
  const credentials = (userId: string) =>
    db.prepare('SELECT count(*) AS n FROM credentials WHERE user_id = ?').get(userId)?.n
  const codeRow = (userId: string) =>
    db.prepare('SELECT * FROM setup_codes WHERE user_id = ?').get(userId)
  const everything = () =>
    JSON.stringify(
      db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all()
        .map(({ name }) => db.prepare(`SELECT * FROM "${String(name)}"`).all()),
    )

  it('invite creates an account without a password, which no password signs in to', async () => {
    const invited = auth.invite({ login: 'Carol', displayName: ' Carol Doe ', unit: 'lb' })
    expect(invited).toEqual({
      userId: expect.stringMatching(/^[0-9a-f-]{36}$/),
      code: expect.stringMatching(/^[0-9A-HJKMNP-TV-Z]{5}-[0-9A-HJKMNP-TV-Z]{5}$/),
      expiresAt: new Date(NOW + WEEK).toISOString(),
    })
    expect(db.prepare('SELECT * FROM users WHERE id = ?').get(invited.userId)).toMatchObject({
      login: 'carol',
      display_name: 'Carol Doe',
      unit: 'lb',
      created_at: '2026-12-01T12:00:00.000Z',
      disabled_at: null,
    })
    expect(credentials(invited.userId)).toBe(0)
    for (const guess of [password, invited.code, 'x', ' '.repeat(15)])
      await expect(signIn('carol', guess)).rejects.toMatchObject(invalid)
    expect(db.prepare('SELECT token_hash FROM sessions').all()).toEqual([])
  })

  it('invite validates the login, display name and unit as provisioning does', () => {
    const before = db.prepare('SELECT count(*) AS n FROM users').get()?.n
    for (const bad of [
      { login: 'no spaces', displayName: 'Carol', unit: 'kg' },
      { login: '', displayName: 'Carol', unit: 'kg' },
      { login: fresh(), displayName: '   ', unit: 'kg' },
      { login: fresh(), displayName: 'Carol', unit: 'stone' },
    ])
      expect(() => auth.invite(bad as never)).toThrow(
        expect.objectContaining({ status: 400, code: 'invalid_input' }),
      )
    expect(db.prepare('SELECT count(*) AS n FROM users').get()?.n).toBe(before)
    // The unit is optional and defaults to kg.
    const { userId } = auth.invite({ login: fresh(), displayName: 'Carol' })
    expect(db.prepare('SELECT unit FROM users WHERE id = ?').get(userId)).toEqual({ unit: 'kg' })
  })

  it('stores only the hash of the code', () => {
    const { userId, code } = invite(fresh())
    const canonical = normalizeOneTimeCode(code) as string
    expect(codeRow(userId)).toEqual({
      user_id: userId,
      code_hash: tokenHash(canonical),
      created_at: '2026-12-01T12:00:00.000Z',
      expires_at: new Date(NOW + WEEK).toISOString(),
      used_at: null,
    })
    // The whole code, as shown and as compared. Half a code is five symbols, which a random
    // code can share with an id, a hash or a timestamp without anything being stored.
    const stored = everything()
    for (const raw of [code, canonical]) expect(stored).not.toContain(raw)
  })

  it('setup with the code and a 15-character password signs in, and the password then logs in', async () => {
    const login = fresh()
    const { userId, code } = invite(login)
    expect([...newPassword]).toHaveLength(15)
    time += 1000
    const session = await setUp(login.toUpperCase(), code)
    expect(session).toEqual({
      token: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
      expiresAt: new Date(time + 30 * DAY).toISOString(),
      userId,
    })
    expect(auth.authenticate(session.token)).toMatchObject({ kind: 'session', userId })
    expect(db.prepare('SELECT * FROM credentials WHERE user_id = ?').get(userId)).toEqual({
      user_id: userId,
      password_hash: expect.stringMatching(/^scrypt-v1\$/),
    })
    expect(codeRow(userId)).toMatchObject({ used_at: new Date(time).toISOString() })
    await expect(signIn(login, newPassword)).resolves.toMatchObject({ userId })
  })

  it('the code works once: a second setup is refused and the first password stays', async () => {
    const login = fresh()
    const { userId, code } = invite(login)
    await setUp(login, code)
    await expect(setUp(login, code, 'another long password')).rejects.toMatchObject(invalid)
    expect(credentials(userId)).toBe(1)
    await expect(signIn(login, 'another long password')).rejects.toMatchObject(invalid)
    await expect(signIn(login, newPassword, 'client-c')).resolves.toMatchObject({ userId })
  })

  it('accepts the code in lower case, without the dash, and with spaces', async () => {
    // Known codes with letters in them: a random one can be all digits, which has no lower case.
    const typed = [
      ['ABCDE-FGHJK', 'abcde-fghjk'],
      ['MNPQR-STVWX', 'MNPQRSTVWX'],
      ['YZ012-3456A', ' yz0 12 3456a '],
    ] as const
    for (const [issued, retyped] of typed) {
      const login = fresh()
      const { userId } = invite(login)
      // Give the account that code, as an invite would have stored it.
      const canonical = normalizeOneTimeCode(issued) as string
      expect(canonical).toBe(issued.replace('-', ''))
      db.prepare('UPDATE setup_codes SET code_hash = ? WHERE user_id = ?').run(
        tokenHash(canonical),
        userId,
      )
      await expect(setUp(login, retyped)).resolves.toMatchObject({ userId })
    }
  }, 15_000)

  it('every refusal is the same 401: wrong, expired or malformed code, unknown login, an account with a password, a disabled one', async () => {
    const failure = async (run: Promise<unknown>) => {
      const error = await run.then(
        () => null,
        (e: unknown) => e as { status: number; code: string; detail: unknown },
      )
      return error && { status: error.status, code: error.code, detail: error.detail }
    }
    const pending = fresh()
    const { userId, code } = invite(pending)
    const other = invite(fresh())
    const disabled = fresh()
    const disabledInvite = invite(disabled)
    db.prepare('UPDATE users SET disabled_at = ? WHERE id = ?').run(
      new Date(NOW).toISOString(),
      disabledInvite.userId,
    )
    const expired = fresh()
    const expiredInvite = auth.invite({ login: expired, displayName: 'Carol' })
    const spent = () => [
      db.prepare('SELECT count(*) AS n FROM credentials').get()?.n,
      db.prepare('SELECT count(*) AS n FROM setup_codes WHERE used_at IS NOT NULL').get()?.n,
    ]
    const before = spent()
    const users = db.prepare('SELECT count(*) AS n FROM users').get()?.n
    const outcomes = [
      await failure(setUp(pending, other.code)), // a real code, of another account
      await failure(setUp(pending, 'ZZZZZ-ZZZZZ')),
      await failure(setUp(pending, 'not a code')),
      await failure(setUp('nobody-here', code)),
      await failure(setUp('not a login', code)),
      await failure(setUp('alice', code)), // has a password
      await failure(setUp(disabled, disabledInvite.code)),
    ]
    time = NOW + WEEK // the instant it expires
    outcomes.push(await failure(setUp(expired, expiredInvite.code)))
    for (const outcome of outcomes) expect(outcome).toEqual({ ...invalid, detail: {} })
    // No refusal made an account: only the operator's invite does.
    expect(db.prepare('SELECT count(*) AS n FROM users').get()?.n).toBe(users)
    // None of them set a password or spent the code they named.
    expect(spent()).toEqual(before)
    for (const id of [userId, other.userId, disabledInvite.userId, expiredInvite.userId]) {
      expect(credentials(id)).toBe(0)
      expect(codeRow(id)).toMatchObject({ used_at: null })
    }
    expect(db.prepare('SELECT token_hash FROM sessions').all()).toEqual([])
  })

  it('a code is good until the instant it expires, and a disabled account can set up once enabled', async () => {
    const login = fresh()
    const { userId, code } = invite(login)
    db.prepare('UPDATE users SET disabled_at = ? WHERE id = ?').run(
      new Date(NOW).toISOString(),
      userId,
    )
    await expect(setUp(login, code)).rejects.toMatchObject(invalid)
    db.prepare('UPDATE users SET disabled_at = NULL WHERE id = ?').run(userId)
    time = NOW + WEEK - 1
    await expect(setUp(login, code, newPassword, 'client-c')).resolves.toMatchObject({ userId })
  })

  it('a password under 15 code points or over 1024 bytes is 400 and does not spend the code', async () => {
    const login = fresh()
    const { userId, code } = invite(login)
    for (const bad of ['💪'.repeat(14), 'fourteen chars', 'a'.repeat(1025), ''])
      await expect(setUp(login, code, bad)).rejects.toMatchObject({
        status: 400,
        code: 'invalid_input',
      })
    // The same answer whatever the code or the login: it says nothing about either.
    await expect(setUp(login, 'ZZZZZ-ZZZZZ', 'short', 'client-c')).rejects.toMatchObject({
      status: 400,
    })
    await expect(setUp('nobody-here', code, 'short')).rejects.toMatchObject({ status: 400 })
    expect(credentials(userId)).toBe(0)
    expect(codeRow(userId)).toMatchObject({ used_at: null })
    expect(
      db.prepare("SELECT count(*) AS n FROM audit_events WHERE kind = 'login.failed'").get(),
    ).toEqual({ n: 0 })
    await expect(setUp(login, code, '💪'.repeat(15))).resolves.toMatchObject({ userId })
  })

  it('a second invite for an account not yet set up replaces its code', async () => {
    const login = fresh()
    const first = invite(login)
    time += DAY
    const second = auth.invite({ login: login.toUpperCase(), displayName: 'Renamed', unit: 'lb' })
    expect(second).toEqual({
      userId: first.userId,
      code: expect.not.stringMatching(first.code),
      expiresAt: new Date(time + WEEK).toISOString(),
    })
    // Only the code is new: the account keeps the name and unit it was created with.
    expect(
      db.prepare('SELECT display_name, unit FROM users WHERE id = ?').get(first.userId),
    ).toEqual({ display_name: 'Carol Doe', unit: 'kg' })
    expect(
      db.prepare('SELECT count(*) AS n FROM setup_codes WHERE user_id = ?').get(first.userId),
    ).toEqual({ n: 1 })
    await expect(setUp(login, first.code)).rejects.toMatchObject(invalid)
    await expect(setUp(login, second.code)).resolves.toMatchObject({ userId: first.userId })
  })

  it('a second invite revives an expired code', async () => {
    const login = fresh()
    const first = invite(login)
    time += WEEK
    await expect(setUp(login, first.code)).rejects.toMatchObject(invalid)
    const second = invite(login)
    await expect(setUp(login, second.code)).resolves.toMatchObject({ userId: first.userId })
  })

  it('after a restore, retiring every unused code refuses them all for good, until a new invite', async () => {
    // A restored snapshot brings codes back as they were: one since replaced is good again.
    const waiting = fresh()
    const old = invite(waiting)
    const done = fresh()
    const spent = invite(done)
    await setUp(done, spent.code)
    const usedRow = codeRow(spent.userId)
    const unused = () =>
      Number(db.prepare('SELECT count(*) AS n FROM setup_codes WHERE used_at IS NULL').get()?.n)
    const before = unused()
    expect(before).toBeGreaterThanOrEqual(1)
    const people = db.prepare('SELECT count(*) AS n FROM users').get()
    const passwords = db.prepare('SELECT count(*) AS n FROM credentials').get()

    // The restored host's clock runs an hour fast when the operator retires the codes.
    time += 60 * 60 * 1000
    expect(removeUnusedSetupCodes(db)).toBe(before)
    expect(unused()).toBe(0)
    expect(codeRow(old.userId)).toBeUndefined()
    await expect(setUp(waiting, old.code)).rejects.toMatchObject(invalid)
    // The clock is then corrected to before that moment. A retired code stays retired.
    time = NOW + 59 * 60 * 1000
    await expect(setUp(waiting, old.code, newPassword, 'client-d')).rejects.toMatchObject(invalid)
    expect(credentials(old.userId)).toBe(0)
    // Nothing else moved: a used code, the accounts, their passwords.
    expect(codeRow(spent.userId)).toEqual(usedRow)
    expect(db.prepare('SELECT count(*) AS n FROM users').get()).toEqual(people)
    expect(db.prepare('SELECT count(*) AS n FROM credentials').get()).toEqual(passwords)
    await expect(signIn(done, newPassword)).resolves.toMatchObject({ userId: spent.userId })
    expect(removeUnusedSetupCodes(db)).toBe(0)
    // The operator then invites again whoever was still waiting.
    const again = invite(waiting)
    await expect(setUp(waiting, again.code, newPassword, 'client-c')).resolves.toMatchObject({
      userId: old.userId,
    })
  })

  it('invite for a login that has a password is 409 and changes nothing', async () => {
    const login = fresh()
    const { code } = invite(login)
    await setUp(login, code)
    const before = everything()
    for (const taken of ['alice', 'ALICE', 'bob', login])
      expect(() => invite(taken)).toThrow(
        expect.objectContaining({ status: 409, code: 'login_taken' }),
      )
    expect(everything()).toBe(before)
  })

  it('invite for a disabled account that is not set up is refused and keeps its code', () => {
    const login = fresh()
    const { userId } = invite(login)
    db.prepare('UPDATE users SET disabled_at = ? WHERE id = ?').run(
      new Date(NOW).toISOString(),
      userId,
    )
    const before = everything()
    expect(() => invite(login)).toThrow(
      expect.objectContaining({ status: 409, code: 'account_disabled' }),
    )
    expect(everything()).toBe(before)
  })

  it('the sixth attempt in a minute for one login and client is 429, shared with password login', async () => {
    const login = fresh()
    const { userId, code } = invite(login)
    for (let attempt = 0; attempt < 4; attempt++)
      await expect(setUp(login, 'ZZZZZ-ZZZZZ', newPassword, 'shared')).rejects.toMatchObject(
        invalid,
      )
    await expect(signIn(login, 'a wrong password', 'shared')).rejects.toMatchObject(invalid)
    // The right code, but the limit is spent.
    await expect(setUp(login.toUpperCase(), code, newPassword, 'shared')).rejects.toMatchObject({
      status: 429,
      code: 'too_many_attempts',
    })
    expect(credentials(userId)).toBe(0)
    expect(codeRow(userId)).toMatchObject({ used_at: null })
    time += 60_000
    await expect(setUp(login, code, newPassword, 'shared')).resolves.toMatchObject({ userId })
  })

  it('a refused setup costs the password work a failed login costs, so refusals cannot flood the limiter', async () => {
    // Two password jobs may run at once. A refusal holds one for as long as a login does, so a
    // third request arriving meanwhile is turned away before it can take a place in the limiter.
    const outcomes = await Promise.allSettled([
      setUp('nobody-one', 'ZZZZZ-ZZZZZ'),
      setUp('nobody-two', 'ZZZZZ-ZZZZZ'),
      setUp('nobody-three', 'ZZZZZ-ZZZZZ'),
      signIn('alice', password),
    ])
    expect(outcomes).toMatchObject([
      { status: 'rejected', reason: invalid },
      { status: 'rejected', reason: invalid },
      { status: 'rejected', reason: { status: 429, code: 'too_many_attempts' } },
      { status: 'rejected', reason: { status: 429, code: 'too_many_attempts' } },
    ])
    await expect(signIn('alice', password)).resolves.toMatchObject({ userId: aliceId })
  })

  it('an unusable password is refused without counting as an attempt', async () => {
    const login = fresh()
    const { userId, code } = invite(login)
    // More than the five attempts a minute allows, and more than two at once: none is counted.
    const refused = await Promise.allSettled(
      Array.from({ length: 12 }, () => setUp(login, code, 'short')),
    )
    for (const outcome of refused)
      expect(outcome).toMatchObject({ status: 'rejected', reason: { status: 400 } })
    await expect(setUp(login, code)).resolves.toMatchObject({ userId })
  })

  it('releases its password job after a success and after each kind of failure', async () => {
    const login = fresh()
    const { code } = invite(login)
    await expect(setUp(login, code, 'short')).rejects.toMatchObject({ status: 400 })
    await expect(setUp(login, 'ZZZZZ-ZZZZZ')).rejects.toMatchObject(invalid)
    await expect(setUp('nobody-here', code)).rejects.toMatchObject(invalid)
    await expect(setUp(login, code)).resolves.toBeTruthy()
    await expect(setUp(login, code)).rejects.toMatchObject(invalid)
    // Two password jobs may run at once. One leaked job would refuse the second of these.
    const outcomes = await Promise.allSettled([signIn('alice', password), signIn('bob', password)])
    expect(outcomes).toMatchObject([
      { status: 'fulfilled', value: { userId: aliceId } },
      { status: 'fulfilled', value: { userId: bobId } },
    ])
  })

  it('rolls back the password, the code and the audit when the session cannot be issued, and the code still works', async () => {
    const login = fresh()
    const { userId, code } = invite(login)
    const before = codeRow(userId)
    db.exec(`
      CREATE TEMP TRIGGER reject_session BEFORE INSERT ON sessions
      BEGIN SELECT RAISE(ABORT, 'test session insertion failure'); END;
    `)
    try {
      await expect(setUp(login, code)).rejects.toThrow('test session insertion failure')
    } finally {
      db.exec('DROP TRIGGER reject_session')
    }
    expect(credentials(userId)).toBe(0)
    expect(codeRow(userId)).toEqual(before)
    expect(db.prepare("SELECT kind FROM audit_events WHERE kind = 'account.setup'").all()).toEqual(
      [],
    )
    await expect(signIn(login, newPassword)).rejects.toMatchObject(invalid)
    // The same code is still good, and the password job was released.
    await expect(setUp(login, code, newPassword, 'client-c')).resolves.toMatchObject({ userId })
    expect(credentials(userId)).toBe(1)
  })

  it('two setups racing with one code: one succeeds, one is refused, one password is stored', async () => {
    const login = fresh()
    const { userId, code } = invite(login)
    const passwords = ['the first long password', 'the second long password']
    const outcomes = await Promise.allSettled(passwords.map((pass) => setUp(login, code, pass)))
    const won = outcomes.flatMap((outcome, index) =>
      outcome.status === 'fulfilled' ? [index] : [],
    )
    expect(won).toHaveLength(1)
    expect(outcomes.find((outcome) => outcome.status === 'rejected')).toMatchObject({
      reason: invalid,
    })
    expect(credentials(userId)).toBe(1)
    expect(db.prepare('SELECT count(*) AS n FROM sessions WHERE user_id = ?').get(userId)).toEqual({
      n: 1,
    })
    const [winner] = won as [number]
    await expect(signIn(login, passwords[winner] as string)).resolves.toMatchObject({ userId })
    await expect(signIn(login, passwords[1 - winner] as string, 'client-c')).rejects.toMatchObject(
      invalid,
    )
  })

  it('audits the invite, the setup and failed tries without the code, the password or the login', async () => {
    const login = fresh()
    const { userId, code } = invite(login)
    await expect(setUp(login, 'ZZZZZ-ZZZZZ')).rejects.toMatchObject(invalid)
    await expect(setUp('nobody-here', code)).rejects.toMatchObject(invalid)
    await setUp(login, code)
    const second = invite(`${login}-again`)
    invite(`${login}-again`)
    expect(db.prepare('SELECT user_id, kind, detail FROM audit_events ORDER BY seq').all()).toEqual(
      [
        { user_id: userId, kind: 'account.invited', detail: '{}' },
        { user_id: userId, kind: 'login.failed', detail: '{"reason":"setup"}' },
        { user_id: null, kind: 'login.failed', detail: '{"reason":"setup"}' },
        { user_id: userId, kind: 'account.setup', detail: '{}' },
        { user_id: userId, kind: 'login.ok', detail: '{}' },
        { user_id: second.userId, kind: 'account.invited', detail: '{}' },
        { user_id: second.userId, kind: 'account.invited', detail: '{}' },
      ],
    )
    const stored = JSON.stringify(db.prepare('SELECT * FROM audit_events').all())
    for (const secret of [code, normalizeOneTimeCode(code) as string, newPassword, login, 'Phone'])
      expect(stored).not.toContain(secret)
  })
})
