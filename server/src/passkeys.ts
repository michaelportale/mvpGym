import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { isIP } from 'node:net'
import type { DatabaseSync } from 'node:sqlite'
import {
  type AuthenticationResponseJSON,
  generateAuthenticationOptions,
  generateRegistrationOptions,
  type RegistrationResponseJSON,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from '@simplewebauthn/server'
import { decodeAttestationObject, decodeClientDataJSON } from '@simplewebauthn/server/helpers'
import { type Actor, type createAuth, type SessionActor, sessionActor } from './auth.ts'
import { transaction } from './db.ts'
import { HttpError } from './http.ts'

export interface PasskeyConfig {
  rpId: string
  origin: string
}

const CHALLENGE_MS = 5 * 60_000
const MAX_REGISTRATION_CHALLENGES = 256
const MAX_LOGIN_CEREMONY_LENGTH = 128
const CHALLENGE_ENCODING_LENGTH = 43
const MAX_PASSKEYS_PER_USER = 16
const transports = new Set(['ble', 'hybrid', 'internal', 'nfc', 'smart-card', 'usb'])

function validateConfig({ rpId, origin }: PasskeyConfig): void {
  try {
    const url = new URL(origin)
    const dnsName =
      rpId.length <= 253 &&
      rpId.includes('.') &&
      !isIP(rpId) &&
      rpId.split('.').every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))
    if (
      url.protocol === 'https:' &&
      url.origin === origin &&
      dnsName &&
      (url.hostname === rpId || url.hostname.endsWith(`.${rpId}`))
    ) {
      return
    }
  } catch {
    // Report malformed URLs with the same configuration error as invalid RP IDs.
  }
  throw new RangeError('Passkeys require an exact HTTPS origin and an RP ID matching its domain')
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function base64url(value: unknown, maxLength: number): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= maxLength &&
    Buffer.from(value, 'base64url').toString('base64url') === value
  )
}

function normalizeTransports(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return [
    ...new Set(
      value.filter((item): item is string => typeof item === 'string' && transports.has(item)),
    ),
  ]
}

function invalidResponse(): HttpError {
  return new HttpError(400, 'invalid_passkey_response')
}

function invalidCeremony(): HttpError {
  return new HttpError(400, 'invalid_passkey_ceremony')
}

function invalidCredentials(): HttpError {
  return new HttpError(401, 'invalid_credentials')
}

function readResponseEnvelope(value: unknown) {
  if (
    !record(value) ||
    value.type !== 'public-key' ||
    !base64url(value.id, 1364) ||
    value.id !== value.rawId ||
    !record(value.response) ||
    !record(value.clientExtensionResults) ||
    !base64url(value.response.clientDataJSON, 8192)
  ) {
    throw invalidResponse()
  }
  return {
    id: value.id,
    rawId: value.id,
    type: 'public-key' as const,
    data: value.response,
    clientDataJSON: value.response.clientDataJSON,
    extensions: value.clientExtensionResults,
  }
}

function readRegistrationResponse(value: unknown): RegistrationResponseJSON {
  const { data, clientDataJSON, extensions, ...credential } = readResponseEnvelope(value)
  const { credProps } = extensions
  if (
    !base64url(data.attestationObject, 65_536) ||
    (credProps !== undefined &&
      (!record(credProps) || (credProps.rk !== undefined && credProps.rk !== true)))
  ) {
    throw invalidResponse()
  }
  return {
    ...credential,
    response: {
      clientDataJSON,
      attestationObject: data.attestationObject,
      transports: normalizeTransports(data.transports),
    },
    clientExtensionResults: {},
  }
}

function readAuthenticationResponse(value: unknown): AuthenticationResponseJSON {
  const {
    data,
    clientDataJSON,
    extensions: _extensions,
    ...credential
  } = readResponseEnvelope(value)
  if (
    !base64url(data.authenticatorData, 8192) ||
    !base64url(data.signature, 8192) ||
    !base64url(data.userHandle, 86)
  ) {
    throw invalidResponse()
  }
  return {
    ...credential,
    response: {
      clientDataJSON,
      authenticatorData: data.authenticatorData,
      signature: data.signature,
      userHandle: data.userHandle,
    },
    clientExtensionResults: {},
  }
}

function requireFirstParty(clientDataJSON: string): void {
  const data = decodeClientDataJSON(clientDataJSON)
  if (
    (data.crossOrigin !== undefined && data.crossOrigin !== false) ||
    data.topOrigin !== undefined
  ) {
    throw invalidResponse()
  }
}

export function createPasskeys(
  db: DatabaseSync,
  auth: ReturnType<typeof createAuth>,
  config: PasskeyConfig,
  now: () => number = Date.now,
  monotonicNow: () => number = () => performance.now(),
) {
  validateConfig(config)
  const { rpId, origin } = config
  const loginSigningKey = randomBytes(32)
  const loginContext = `gym-next/passkey-login/v1\0${rpId}\0${origin}\0`
  let loginTimeOffset = now() - monotonicNow()
  const liveAccount = db.prepare(`
    SELECT users.login, users.display_name FROM users JOIN sessions ON sessions.user_id = users.id
    WHERE users.id = ? AND sessions.token_hash = ? AND sessions.expires_at > ?
  `)
  const userPasskeys = db.prepare(
    'SELECT credential_id, transports FROM passkeys WHERE user_id = ? ORDER BY credential_id',
  )
  const countPasskeys = db.prepare('SELECT count(*) AS count FROM passkeys WHERE user_id = ?')
  const getPasskey = db.prepare(
    'SELECT user_id, public_key, counter FROM passkeys WHERE credential_id = ?',
  )
  const insertPasskey = db.prepare(`
    INSERT INTO passkeys (credential_id, user_id, public_key, counter, transports, created_at)
    VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(credential_id) DO NOTHING
  `)
  const advanceCounter = db.prepare(`
    UPDATE passkeys SET counter = ? WHERE credential_id = ? AND user_id = ? AND counter = ? AND public_key = ?
  `)
  const removeExpired = db.prepare('DELETE FROM passkey_challenges WHERE expires_at <= ?')
  const removeRegistration = db.prepare('DELETE FROM passkey_challenges WHERE session_hash = ?')
  const countChallenges = db.prepare('SELECT count(*) AS count FROM passkey_challenges')
  const insertChallenge = db.prepare(`
    INSERT INTO passkey_challenges (id, challenge, user_id, session_hash, expires_at)
    VALUES (?, ?, ?, ?, ?)
  `)
  const takeChallenge = db.prepare(`
    DELETE FROM passkey_challenges
    WHERE id = ? AND user_id = ? AND session_hash = ? AND expires_at > ?
    RETURNING challenge
  `)
  const findClaim = db.prepare('SELECT 1 FROM passkey_login_claims WHERE challenge = ?')
  const removeExpiredClaims = db.prepare('DELETE FROM passkey_login_claims WHERE expires_at <= ?')
  const claimChallenge = db.prepare(`
    INSERT INTO passkey_login_claims (challenge, expires_at) VALUES (?, ?)
    ON CONFLICT(challenge) DO NOTHING
  `)

  function loginTime(): number {
    // Keep accruing elapsed time after a wall clock rollback, even for newly issued ceremonies.
    const elapsed = monotonicNow()
    loginTimeOffset = Math.max(loginTimeOffset, now() - elapsed)
    return Math.floor(loginTimeOffset + elapsed)
  }

  function signLoginCeremony(payload: string): Buffer {
    return createHmac('sha256', loginSigningKey).update(loginContext).update(payload).digest()
  }

  function readLoginCeremony(ceremonyId: string) {
    if (typeof ceremonyId !== 'string' || ceremonyId.length > MAX_LOGIN_CEREMONY_LENGTH) {
      throw invalidCeremony()
    }
    const [issued, expires, challenge, mac, extra] = ceremonyId.split('.')
    if (
      !issued ||
      !expires ||
      extra !== undefined ||
      !base64url(challenge, CHALLENGE_ENCODING_LENGTH) ||
      challenge.length !== CHALLENGE_ENCODING_LENGTH ||
      !base64url(mac, CHALLENGE_ENCODING_LENGTH) ||
      mac.length !== CHALLENGE_ENCODING_LENGTH
    ) {
      throw invalidCeremony()
    }
    const expectedMac = signLoginCeremony(`${issued}.${expires}.${challenge}`)
    if (!timingSafeEqual(Buffer.from(mac, 'base64url'), expectedMac)) throw invalidCeremony()

    const issuedAt = Number.parseInt(issued, 36)
    const expiresAt = Number.parseInt(expires, 36)
    const time = loginTime()
    if (!(issuedAt <= time && expiresAt > time && expiresAt - issuedAt === CHALLENGE_MS)) {
      throw invalidCeremony()
    }
    return { challenge, expiresAt }
  }

  function requireSession(actor: SessionActor, time: string) {
    const row = liveAccount.get(actor.userId, actor.sessionHash, time)
    if (typeof row?.login !== 'string' || typeof row.display_name !== 'string') {
      throw new HttpError(401, 'session_required')
    }
    return { login: row.login, displayName: row.display_name }
  }

  function saveRegistration(challenge: string, actor: SessionActor): string {
    return transaction(db, () => {
      const timestamp = now()
      const time = new Date(timestamp).toISOString()
      removeExpired.run(time)
      requireSession(actor, time)
      removeRegistration.run(actor.sessionHash)
      if (Number(countChallenges.get()?.count) >= MAX_REGISTRATION_CHALLENGES) {
        throw new HttpError(429, 'too_many_passkey_challenges')
      }
      const id = randomUUID()
      const expiresAt = new Date(timestamp + CHALLENGE_MS).toISOString()
      insertChallenge.run(id, challenge, actor.userId, actor.sessionHash, expiresAt)
      return id
    })
  }

  function consumeRegistration(id: string, actor: SessionActor): string {
    if (typeof id !== 'string' || id.length !== 36) throw invalidCeremony()
    const time = new Date(now()).toISOString()
    requireSession(actor, time)
    const row = takeChallenge.get(id, actor.userId, actor.sessionHash, time)
    if (typeof row?.challenge !== 'string') throw invalidCeremony()
    return row.challenge
  }

  async function registrationOptions(caller: Actor) {
    const actor = sessionActor(caller)
    const account = requireSession(actor, new Date(now()).toISOString())
    const registered = userPasskeys.all(actor.userId)
    if (registered.length >= MAX_PASSKEYS_PER_USER) throw new HttpError(409, 'too_many_passkeys')
    const options = await generateRegistrationOptions({
      rpName: 'Gym Next',
      rpID: rpId,
      userID: Buffer.from(actor.userId, 'utf8'),
      userName: account.login,
      userDisplayName: account.displayName,
      timeout: CHALLENGE_MS,
      authenticatorSelection: {
        residentKey: 'required',
        requireResidentKey: true,
        userVerification: 'required',
      },
      attestationType: 'none',
      extensions: { credProps: true },
      excludeCredentials: registered.map((row) => ({
        id: row.credential_id as string,
        transports: normalizeTransports(JSON.parse(row.transports as string)),
      })),
    })
    return { ceremonyId: saveRegistration(options.challenge, actor), options }
  }

  async function register(caller: Actor, ceremonyId: string, response: unknown) {
    const actor = sessionActor(caller)
    const expectedChallenge = consumeRegistration(ceremonyId, actor)
    const attestation = readRegistrationResponse(response)
    let verification: Awaited<ReturnType<typeof verifyRegistrationResponse>>
    try {
      requireFirstParty(attestation.response.clientDataJSON)
      const object = decodeAttestationObject(
        Buffer.from(attestation.response.attestationObject, 'base64url'),
      )
      const format = object.get('fmt')
      // We request no device attestation. Self-attestation also needs no certificate or network lookup.
      if (
        format !== 'none' &&
        !(format === 'packed' && object.get('attStmt').get('x5c') === undefined)
      ) {
        throw invalidResponse()
      }
      verification = await verifyRegistrationResponse({
        response: attestation,
        expectedChallenge,
        expectedOrigin: origin,
        expectedRPID: rpId,
        requireUserPresence: true,
        requireUserVerification: true,
      })
    } catch {
      throw invalidResponse()
    }
    if (!verification.verified || verification.registrationInfo.credential.id !== attestation.id) {
      throw invalidResponse()
    }
    const credential = verification.registrationInfo.credential
    return transaction(db, () => {
      const timestamp = new Date(now()).toISOString()
      requireSession(actor, timestamp)
      if (Number(countPasskeys.get(actor.userId)?.count) >= MAX_PASSKEYS_PER_USER) {
        throw new HttpError(409, 'too_many_passkeys')
      }
      const result = insertPasskey.run(
        credential.id,
        actor.userId,
        credential.publicKey,
        credential.counter,
        JSON.stringify(credential.transports ?? []),
        timestamp,
      )
      if (result.changes !== 1) throw new HttpError(409, 'passkey_exists')
      return { registered: true as const }
    })
  }

  async function authenticationOptions() {
    const options = await generateAuthenticationOptions({
      rpID: rpId,
      timeout: CHALLENGE_MS,
      userVerification: 'required',
    })
    const issuedAt = loginTime()
    const expiresAt = issuedAt + CHALLENGE_MS
    const payload = `${issuedAt.toString(36)}.${expiresAt.toString(36)}.${options.challenge}`
    const mac = signLoginCeremony(payload).toString('base64url')
    return { ceremonyId: `${payload}.${mac}`, options }
  }

  async function login(ceremonyId: string, response: unknown, device: string) {
    const { challenge, expiresAt } = readLoginCeremony(ceremonyId)
    if (findClaim.get(challenge)) throw invalidCeremony()
    const assertion = readAuthenticationResponse(response)
    const key = getPasskey.get(assertion.id)
    if (
      typeof key?.user_id !== 'string' ||
      !(key.public_key instanceof Uint8Array) ||
      typeof key.counter !== 'number' ||
      assertion.response.userHandle !== Buffer.from(key.user_id, 'utf8').toString('base64url')
    ) {
      throw invalidCredentials()
    }
    const userId = key.user_id
    const publicKey = key.public_key
    const counter = key.counter
    let verification: Awaited<ReturnType<typeof verifyAuthenticationResponse>>
    try {
      requireFirstParty(assertion.response.clientDataJSON)
      verification = await verifyAuthenticationResponse({
        response: assertion,
        expectedChallenge: challenge,
        expectedOrigin: origin,
        expectedRPID: rpId,
        credential: { id: assertion.id, publicKey: Uint8Array.from(publicKey), counter },
        requireUserVerification: true,
      })
    } catch {
      throw invalidCredentials()
    }
    if (!verification.verified) throw invalidCredentials()

    return transaction(db, () => {
      const time = loginTime()
      if (expiresAt <= time) throw invalidCeremony()
      removeExpiredClaims.run(time)
      if (claimChallenge.run(challenge, expiresAt).changes !== 1) throw invalidCeremony()
      const result = advanceCounter.run(
        verification.authenticationInfo.newCounter,
        assertion.id,
        userId,
        counter,
        publicKey,
      )
      if (result.changes !== 1) throw invalidCredentials()
      return auth.issueSession(userId, device)
    })
  }

  return { registrationOptions, register, authenticationOptions, login }
}
