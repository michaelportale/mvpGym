import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { isoCBOR } from '@simplewebauthn/server/helpers'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { type Actor, createAuth } from './auth.ts'
import { AUTH_SCHEMA } from './auth-schema.ts'
import { PASSKEY_SCHEMA } from './passkey-schema.ts'
import { createPasskeys } from './passkeys.ts'

it('enforces one account per credential, while allowing multiple credentials per account', () => {
  const db = new DatabaseSync(':memory:')
  try {
    db.exec(
      'CREATE TABLE users (id TEXT PRIMARY KEY); CREATE TABLE sessions (token_hash TEXT PRIMARY KEY)',
    )
    db.exec("INSERT INTO users (id) VALUES ('alice'), ('bob')")
    db.exec(PASSKEY_SCHEMA)
    const insert = db.prepare(`INSERT INTO passkeys
      (credential_id, user_id, public_key, counter, transports, created_at) VALUES (?, ?, x'01', 0, '[]', 'now')`)
    insert.run('a', 'alice')
    insert.run('b', 'alice')
    expect(() => insert.run('a', 'bob')).toThrow(/UNIQUE constraint failed/)
    expect(() => insert.run('c', 'unknown')).toThrow(/FOREIGN KEY constraint failed/)
  } finally {
    db.close()
  }
})

const config = { rpId: 'gym.example.test', origin: 'https://login.gym.example.test:8443' }
const alice = '018fbabe-0000-7000-8000-000000000001'
const bob = '018fbabe-0000-7000-8000-000000000002'

type Cbor = Parameters<typeof isoCBOR.encode>[0]

function localAuthenticator() {
  const keys = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const { x, y } = keys.publicKey.export({ format: 'jwk' })
  if (!x || !y) throw new Error('Expected an EC public key')
  const id = randomBytes(32).toString('base64url')
  const coseKey = isoCBOR.encode(
    new Map<number, Cbor>([
      [1, 2],
      [3, -7],
      [-1, 1],
      [-2, Buffer.from(x, 'base64url')],
      [-3, Buffer.from(y, 'base64url')],
    ]),
  )
  const rpHash = (rpId: string) => createHash('sha256').update(rpId).digest()
  function authData(flags: number, counter: number, rpId: string): Buffer {
    const data = Buffer.concat([rpHash(rpId), Buffer.of(flags), Buffer.alloc(4)])
    data.writeUInt32BE(counter, 33)
    return data
  }
  function clientData(type: string, challenge: string, origin: string): Buffer {
    return Buffer.from(JSON.stringify({ type, challenge, origin }))
  }
  function signature(data: Buffer, clientDataJSON: Buffer): Buffer {
    const hash = createHash('sha256').update(clientDataJSON).digest()
    return sign('sha256', Buffer.concat([data, hash]), keys.privateKey)
  }

  return {
    id,
    registration(
      challenge: string,
      {
        uv = true,
        resident = true,
        origin = config.origin,
        rpId = config.rpId,
        format = 'packed',
      } = {},
    ) {
      const data = clientData('webauthn.create', challenge, origin)
      const credentialId = Buffer.from(id, 'base64url')
      const attestedData = Buffer.concat([
        authData(uv ? 0x45 : 0x41, 0, rpId),
        Buffer.alloc(16),
        Buffer.of(0, credentialId.length),
        credentialId,
        coseKey,
      ])
      const attestationObject = isoCBOR.encode(
        new Map<string, Cbor>([
          ['fmt', format],
          ['authData', attestedData],
          [
            'attStmt',
            format === 'none'
              ? new Map<string, Cbor>()
              : new Map<string, Cbor>([
                  ['alg', -7],
                  ['sig', signature(attestedData, data)],
                ]),
          ],
        ]),
      )
      return {
        id,
        rawId: id,
        type: 'public-key',
        response: {
          clientDataJSON: data.toString('base64url'),
          attestationObject: Buffer.from(attestationObject).toString('base64url'),
          transports: ['internal', 'unknown', 'internal', 'hybrid'],
        },
        clientExtensionResults: { credProps: { rk: resident } },
      }
    },
    assertion(
      challenge: string,
      userHandle: string,
      { uv = true, origin = config.origin, rpId = config.rpId, counter = 1 } = {},
    ) {
      const data = clientData('webauthn.get', challenge, origin)
      const authenticatorData = authData(uv ? 0x05 : 0x01, counter, rpId)
      return {
        id,
        rawId: id,
        type: 'public-key',
        response: {
          clientDataJSON: data.toString('base64url'),
          authenticatorData: authenticatorData.toString('base64url'),
          signature: signature(authenticatorData, data).toString('base64url'),
          userHandle,
        },
        clientExtensionResults: {},
      }
    },
  }
}

const handle = (userId: string) => Buffer.from(userId, 'utf8').toString('base64url')
const invalidCeremony = { status: 400, code: 'invalid_passkey_ceremony' }
const invalidResponse = { status: 400, code: 'invalid_passkey_response' }
const invalidCredentials = { status: 401, code: 'invalid_credentials' }
const sessionRequired = { status: 401, code: 'session_required' }

describe('passkey ceremony service', () => {
  let db: DatabaseSync
  let auth: ReturnType<typeof createAuth>
  let passkeys: ReturnType<typeof createPasskeys>
  let actor: Actor
  let now: number

  beforeEach(() => {
    now = Date.parse('2026-12-01T12:00:00Z')
    db = new DatabaseSync(':memory:')
    db.exec(AUTH_SCHEMA)
    db.exec(PASSKEY_SCHEMA)
    const createUser = db.prepare('INSERT INTO users VALUES (?, ?, ?, ?, ?)')
    createUser.run(alice, 'alice', 'Alice', 'kg', new Date(now).toISOString())
    createUser.run(bob, 'bob', 'Bob', 'kg', new Date(now).toISOString())
    auth = createAuth(db, () => now)
    actor = auth.authenticate(auth.issueSession(alice, 'Phone').token)
    passkeys = createPasskeys(db, auth, config, () => now)
  })

  afterEach(() => db.close())

  async function enroll() {
    const key = localAuthenticator()
    const { ceremonyId, options } = await passkeys.registrationOptions(actor)
    await passkeys.register(actor, ceremonyId, key.registration(options.challenge))
    return key
  }

  it('registers and logs in with real signatures and returns an ordinary bearer session', async () => {
    const key = localAuthenticator()
    const registration = await passkeys.registrationOptions(actor)
    expect(registration.options.user).toEqual({
      id: handle(alice),
      name: 'alice',
      displayName: 'Alice',
    })
    expect(registration.options.rp.id).toBe(config.rpId)
    expect(registration.options.authenticatorSelection).toMatchObject({
      residentKey: 'required',
      requireResidentKey: true,
      userVerification: 'required',
    })
    await expect(
      passkeys.register(
        actor,
        registration.ceremonyId,
        key.registration(registration.options.challenge),
      ),
    ).resolves.toEqual({ registered: true })
    expect((await passkeys.registrationOptions(actor)).options.excludeCredentials).toEqual([
      { type: 'public-key', id: key.id, transports: ['internal', 'hybrid'] },
    ])

    const authentication = await passkeys.authenticationOptions()
    expect(authentication.options.allowCredentials?.length ?? 0).toBe(0)
    expect(authentication.options.userVerification).toBe('required')
    const response = key.assertion(authentication.options.challenge, handle(alice))
    const session = await passkeys.login(authentication.ceremonyId, response, 'iPhone')
    expect(session.userId).toBe(alice)
    expect(auth.authenticate(session.token).userId).toBe(alice)
    expect(db.prepare('SELECT counter FROM passkeys WHERE credential_id = ?').get(key.id)).toEqual({
      counter: 1,
    })
    await expect(
      passkeys.login(authentication.ceremonyId, response, 'iPhone'),
    ).rejects.toMatchObject(invalidCeremony)
  })

  it('binds registration challenges to the active session and never consumes another session’s challenge', async () => {
    const session = await passkeys.registrationOptions(actor)
    const key = localAuthenticator()
    const response = key.registration(session.options.challenge)
    const other = auth.authenticate(auth.issueSession(alice, 'Another phone').token)
    const otherAccount = auth.authenticate(auth.issueSession(bob, 'Another account').token)
    await expect(passkeys.register(other, session.ceremonyId, response)).rejects.toMatchObject(
      invalidCeremony,
    )
    await expect(
      passkeys.register(otherAccount, session.ceremonyId, response),
    ).rejects.toMatchObject(invalidCeremony)
    await expect(passkeys.register(actor, session.ceremonyId, response)).resolves.toEqual({
      registered: true,
    })
    await expect(passkeys.register(actor, session.ceremonyId, response)).rejects.toMatchObject(
      invalidCeremony,
    )
  })

  it('checks that the registration session is still live after verification', async () => {
    const { ceremonyId, options } = await passkeys.registrationOptions(actor)
    const registration = passkeys.register(
      actor,
      ceremonyId,
      localAuthenticator().registration(options.challenge),
    )
    auth.logout(actor)
    await expect(registration).rejects.toMatchObject(sessionRequired)
    expect(db.prepare('SELECT * FROM passkeys').all()).toEqual([])
  })

  it.each([
    { uv: false },
    { resident: false },
    { origin: 'https://login.gym.example.test' },
    { rpId: 'other.example.test' },
  ])('rejects registration with %j', async (settings) => {
    const { ceremonyId, options } = await passkeys.registrationOptions(actor)
    const key = localAuthenticator()
    await expect(
      passkeys.register(actor, ceremonyId, key.registration(options.challenge, settings)),
    ).rejects.toMatchObject(invalidResponse)
    await expect(
      passkeys.register(actor, ceremonyId, key.registration(options.challenge)),
    ).rejects.toMatchObject(invalidCeremony)
  })

  it.each([
    { uv: false },
    { origin: 'https://login.gym.example.test' },
    { rpId: 'other.example.test' },
  ])('rejects login with %j', async (settings) => {
    const key = await enroll()
    const { ceremonyId, options } = await passkeys.authenticationOptions()
    await expect(
      passkeys.login(
        ceremonyId,
        key.assertion(options.challenge, handle(alice), settings),
        'Phone',
      ),
    ).rejects.toMatchObject(invalidCredentials)
  })

  it('rejects a correctly signed assertion that names another user', async () => {
    const key = await enroll()
    const { ceremonyId, options } = await passkeys.authenticationOptions()
    await expect(
      passkeys.login(ceremonyId, key.assertion(options.challenge, handle(bob)), 'Phone'),
    ).rejects.toMatchObject(invalidCredentials)
  })

  it('registers discoverable keys with no attestation and accepts a zero signature counter', async () => {
    const key = localAuthenticator()
    const registration = await passkeys.registrationOptions(actor)
    await passkeys.register(
      actor,
      registration.ceremonyId,
      key.registration(registration.options.challenge, { format: 'none' }),
    )
    for (let attempt = 0; attempt < 2; attempt++) {
      const { ceremonyId, options } = await passkeys.authenticationOptions()
      const response = key.assertion(options.challenge, handle(alice), { counter: 0 })
      expect((await passkeys.login(ceremonyId, response, 'Phone')).userId).toBe(alice)
    }
  })

  it('rejects an assertion signed by a different key', async () => {
    const key = await enroll()
    const other = localAuthenticator()
    const { ceremonyId, options } = await passkeys.authenticationOptions()
    const response = other.assertion(options.challenge, handle(alice))
    await expect(
      passkeys.login(ceremonyId, { ...response, id: key.id, rawId: key.id }, 'Phone'),
    ).rejects.toMatchObject(invalidCredentials)
  })

  it('binds the claimed credential ID to the authenticator data', async () => {
    const key = localAuthenticator()
    const differentId = randomBytes(32).toString('base64url')
    const { ceremonyId, options } = await passkeys.registrationOptions(actor)
    const response = key.registration(options.challenge)
    await expect(
      passkeys.register(actor, ceremonyId, { ...response, id: differentId, rawId: differentId }),
    ).rejects.toMatchObject(invalidResponse)
    expect(db.prepare('SELECT credential_id FROM passkeys').all()).toEqual([])
  })

  it('rolls back the counter if session issuance fails', async () => {
    const key = await enroll()
    const { ceremonyId, options } = await passkeys.authenticationOptions()
    const response = key.assertion(options.challenge, handle(alice))
    await expect(passkeys.login(ceremonyId, response, ' ')).rejects.toMatchObject({
      status: 400,
      code: 'invalid_input',
    })
    expect(db.prepare('SELECT counter FROM passkeys WHERE credential_id = ?').get(key.id)).toEqual({
      counter: 0,
    })
    expect(db.prepare('SELECT count(*) AS count FROM sessions').get()).toEqual({ count: 1 })
  })

  it('compares the current counter atomically before issuing a session', async () => {
    const key = await enroll()
    const first = await passkeys.authenticationOptions()
    const second = await passkeys.authenticationOptions()
    const attempts = await Promise.allSettled([
      passkeys.login(
        first.ceremonyId,
        key.assertion(first.options.challenge, handle(alice)),
        'First phone',
      ),
      passkeys.login(
        second.ceremonyId,
        key.assertion(second.options.challenge, handle(alice)),
        'Second phone',
      ),
    ])
    expect(attempts.filter(({ status }) => status === 'fulfilled')).toHaveLength(1)
    expect(attempts.find(({ status }) => status === 'rejected')).toMatchObject({
      reason: invalidCredentials,
    })
    expect(db.prepare('SELECT count(*) AS count FROM sessions').get()).toEqual({ count: 2 })
  })

  it('expires stored challenges and separates registration and authentication', async () => {
    const registration = await passkeys.registrationOptions(actor)
    const authentication = await passkeys.authenticationOptions()
    const key = localAuthenticator()
    await expect(
      passkeys.register(
        actor,
        authentication.ceremonyId,
        key.registration(authentication.options.challenge),
      ),
    ).rejects.toMatchObject(invalidCeremony)
    await expect(passkeys.login(registration.ceremonyId, {}, 'Phone')).rejects.toMatchObject(
      invalidCeremony,
    )
    now += 6 * 60_000
    await expect(
      passkeys.register(
        actor,
        registration.ceremonyId,
        key.registration(registration.options.challenge),
      ),
    ).rejects.toMatchObject(invalidCeremony)
    await expect(passkeys.login(authentication.ceremonyId, {}, 'Phone')).rejects.toMatchObject(
      invalidCeremony,
    )
  })

  it('turns malformed response objects into client errors and consumes their challenge', async () => {
    const registration = await passkeys.registrationOptions(actor)
    await expect(passkeys.register(actor, registration.ceremonyId, null)).rejects.toMatchObject(
      invalidResponse,
    )
    const { ceremonyId, options } = await passkeys.authenticationOptions()
    await expect(
      passkeys.login(ceremonyId, { response: { authenticatorData: 100 } }, 'Phone'),
    ).rejects.toMatchObject(invalidResponse)
    await expect(
      passkeys.login(
        ceremonyId,
        localAuthenticator().assertion(options.challenge, handle(alice)),
        'Phone',
      ),
    ).rejects.toMatchObject(invalidCeremony)
  })

  it('bounds outstanding challenges and releases capacity when they expire', async () => {
    for (let count = 0; count < 256; count++) await passkeys.authenticationOptions()
    await expect(passkeys.authenticationOptions()).rejects.toMatchObject({
      status: 429,
      code: 'too_many_passkey_challenges',
    })
    await expect(passkeys.registrationOptions(actor)).resolves.toHaveProperty('ceremonyId')
    now += 6 * 60_000
    await expect(passkeys.authenticationOptions()).resolves.toHaveProperty('ceremonyId')
    expect(db.prepare('SELECT count(*) AS count FROM passkey_challenges').get()).toEqual({
      count: 1,
    })
  })

  it.each([
    { ...config, origin: 'http://login.gym.example.test:8443' },
    { ...config, origin: `${config.origin}/unexpected` },
    { ...config, rpId: 'other.example.test' },
    { ...config, rpId: 'test' },
  ])('rejects an invalid HTTPS origin and RP ID configuration %j', (invalid) => {
    expect(() => createPasskeys(db, auth, invalid)).toThrow(RangeError)
  })
})
