import { randomBytes, timingSafeEqual } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import {
  displayNameSchema,
  fieldScopes,
  liftsLossLimit,
  ownerOnlyFields,
  type Unit,
  uuidv7,
  withReadScope,
} from '@mvpgym/core'
import { recordAudit } from './audit.ts'
import { transaction } from './db.ts'
import { HttpError } from './http.ts'
import {
  formatOneTimeCode,
  hashPassword,
  isApiToken,
  isPasswordInput,
  newOneTimeCode,
  newSessionToken,
  normalizeOneTimeCode,
  tokenHash,
  verifyPassword,
} from './secrets.ts'

const SESSION_MS = 30 * 24 * 60 * 60 * 1000
/** A setup code lives this long; a new invite replaces it at any time before it is used. */
export const SETUP_CODE_TTL_MS = 7 * 24 * 60 * 60 * 1000
/** A session in use with less than this left is extended to a fresh `SESSION_MS`. */
const RENEW_BELOW_MS = 15 * 24 * 60 * 60 * 1000
/** `last_used_at` is written at most once per this interval, so reads stay mostly read-only. */
const TOUCH_MS = 60_000
const LOGIN_WINDOW_MS = 60_000
const LOGIN_ATTEMPTS = 5
/** Across every login, so one client cannot fill the limiter and shut everyone else out. */
const CLIENT_ATTEMPTS = 20
const MAX_LOGIN_KEYS = 1024
const MAX_PASSWORD_JOBS = 2
const MIN_PASSWORD_CODE_POINTS = 15
// A valid v1 record makes a well-formed login for an unknown account incur the same scrypt work.
const DUMMY_PASSWORD_HASH = `scrypt-v1$${'0'.repeat(32)}$${'0'.repeat(64)}`

/** Scopes an agent token can hold. No scope grants WHOOP data, credentials or the audit log. */
export const TOKEN_SCOPES = [
  'training:read',
  'body:read',
  'nutrition:read',
  'exercises:write',
  'routines:write',
  'workouts:write',
  'workouts:delete',
  'settings:write',
  'body:write',
  'body:delete',
  'nutrition:write',
  // Draft a change for the owner to approve or decline; it applies nothing by itself.
  'proposals:write',
] as const
export type TokenScope = (typeof TOKEN_SCOPES)[number]
const TOKEN_SCOPE_SET: ReadonlySet<string> = new Set(TOKEN_SCOPES)

/** Everything an owner's own session may do. Only sessions reach the actions tokens cannot hold. */
export const OWNER_ACTIONS: ReadonlySet<string> = new Set([
  ...TOKEN_SCOPES,
  'session:manage',
  'passkeys:manage',
  'tokens:manage',
  'agents:review',
  'audit:read',
  'friends:manage',
  'friend_card:read',
  'whoop:manage',
  // Writing heart-rate data on a cardio session (core ownerOnlyFields).
  'cardio:intensity',
  // Turning weight-loss targets back on (core liftsLossLimit).
  'loss_limits:lift',
  // Approving or declining a proposal: the owner's own session only, never a token.
  'proposals:decide',
])

/**
 * Deletes that need a delete scope as well as the area's write scope; a token holds one only if
 * granted. `workouts:delete`: training history (a cardio session may hold heart rate no token
 * could put back). `body:delete`: a goal, a plan version, a day's weigh-in or measurement.
 */
const DELETE_SCOPES: ReadonlyMap<string, TokenScope> = new Map([
  ['deleteWorkout', 'workouts:delete'],
  ['deleteSet', 'workouts:delete'],
  ['deleteCardioSession', 'workouts:delete'],
  ['deleteGoal', 'body:delete'],
  ['deletePlanVersion', 'body:delete'],
  ['removeWeighIn', 'body:delete'],
  ['removeMeasurement', 'body:delete'],
])

/**
 * Actions a mutation needs, in the order they are checked: its scope, the delete scope for a
 * destructive one, then the scope of each patched field another area owns (`fieldScopes`), then
 * the owner-only action when it would write a field no token may write. A body or nutrition
 * write scope brings its read scope with it (`withReadScope`): nothing is written to rows the
 * caller may not read.
 */
export function mutationActions(name: string, scope: string, args?: unknown): string[] {
  const deleting = DELETE_SCOPES.get(name)
  return [
    ...withReadScope(scope),
    ...(deleting === undefined ? [] : [deleting]),
    ...fieldScopes(name, args).flatMap(withReadScope),
    ...(ownerOnlyFields(name, args).length > 0 ? ['cardio:intensity'] : []),
    ...(liftsLossLimit(name, args) ? ['loss_limits:lift'] : []),
    ...(name === 'decideProposal' ? ['proposals:decide'] : []),
  ]
}

export interface SessionActor {
  readonly kind: 'session'
  readonly userId: string
  readonly sessionHash: string
}

export interface TokenActor {
  readonly kind: 'token'
  readonly userId: string
  readonly tokenId: string
  readonly scopes: readonly string[]
}

export type Actor = SessionActor | TokenActor

interface ProvisionInput {
  login: string
  displayName: string
  password: string
  unit?: Unit
}

export interface InviteInput {
  login: string
  displayName: string
  unit?: Unit
}

interface LoginInput {
  login: string
  password: string
  device: string
}

interface SignUpInput extends ProvisionInput {
  unit: Unit
  device: string
}

interface SetUpInput extends LoginInput {
  code: string
}

interface Session {
  token: string
  expiresAt: string
  userId: string
}

function canonicalLogin(login: string): string | null {
  return typeof login === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(login)
    ? login.toLowerCase()
    : null
}

export function label(value: string, maxBytes: number): string {
  if (typeof value !== 'string' || value.length > maxBytes || !value.isWellFormed()) {
    throw new HttpError(400, 'invalid_input')
  }
  const trimmed = value.trim()
  if (!trimmed || Buffer.byteLength(trimmed, 'utf8') > maxBytes) {
    throw new HttpError(400, 'invalid_input')
  }
  return trimmed
}

/** How the actor relates to the owner, looked up by the caller (only friendship exists). */
export interface Relation {
  readonly friend: boolean
}

/**
 * The one permission check. A token never reaches another owner or a session-only action. The
 * only path to another person is a session reading a friend's precomputed card (F13); a
 * friendship opens nothing else, never workouts, sets or any other row.
 */
export function can(
  actor: Actor | null,
  action: string,
  ownerId: string,
  relation?: Relation,
): boolean {
  if (!actor) return false
  if (actor.userId !== ownerId)
    return action === 'friend_card:read' && actor.kind === 'session' && relation?.friend === true
  if (actor.kind === 'session') return OWNER_ACTIONS.has(action)
  return TOKEN_SCOPE_SET.has(action) && actor.scopes.includes(action)
}

/** Throws 403 naming the missing scope. */
export function requireAction(actor: Actor, action: string, ownerId = actor.userId): void {
  if (!can(actor, action, ownerId)) throw new HttpError(403, 'forbidden', { scope: action })
}

export function sessionActor(actor: Actor): SessionActor {
  if (actor.kind !== 'session') throw new HttpError(403, 'forbidden', { scope: 'session:manage' })
  return actor
}

/** A stable public ID for a session that reveals nothing usable about its token. */
export function sessionId(sessionHash: string): string {
  return tokenHash(`session-id:${sessionHash}`).slice(0, 32)
}

const iso = (ms: number) => new Date(ms).toISOString()

/** The first schema version that has the `setup_codes` table. */
export const SETUP_CODES_SCHEMA = 11

/**
 * For the operator, on a database restored from a backup, before the server starts on it: a
 * snapshot brings setup codes back as they were, so one that was replaced or used since is
 * good again until its first expiry. This removes every code not yet used; whoever is still
 * waiting is invited again. The rows are deleted, not marked expired: an expiry is compared
 * with the clock, and a clock set back later would make the code good again. It needs only the
 * `setup_codes` table, so it runs on any schema from `SETUP_CODES_SCHEMA` on. Returns how many
 * codes it removed.
 */
export function removeUnusedSetupCodes(db: DatabaseSync): number {
  return Number(db.prepare('DELETE FROM setup_codes WHERE used_at IS NULL').run().changes)
}

/**
 * Signs everybody out of a restored database: a snapshot also brings back sessions that were ended
 * and agent tokens that were revoked since. The oldest schemas have no tokens (`hasTokens`).
 * Returns how many of each it ended.
 */
export function endRestoredAccess(db: DatabaseSync, hasTokens: boolean) {
  const revoke = 'UPDATE api_tokens SET revoked_at = ? WHERE revoked_at IS NULL'
  return {
    sessions: Number(db.prepare('DELETE FROM sessions').run().changes),
    tokens: hasTokens ? Number(db.prepare(revoke).run(new Date().toISOString()).changes) : 0,
  }
}

const MAX_SIGNUP_ACCOUNTS = 1000

/**
 * How many accounts the server may hold before in-app sign-up closes, from
 * `SIGNUP_MAX_ACCOUNTS`. Unset or empty means sign-up is off. Anything else that is not a whole
 * number stops startup, so a typo never opens the server wider than meant.
 */
export function signupLimitFrom(env: NodeJS.ProcessEnv): number | undefined {
  const value = env.SIGNUP_MAX_ACCOUNTS
  if (value === undefined || value === '') return undefined
  if (!/^\d{1,4}$/.test(value) || Number(value) > MAX_SIGNUP_ACCOUNTS) {
    throw new Error(`SIGNUP_MAX_ACCOUNTS must be a whole number from 0 to ${MAX_SIGNUP_ACCOUNTS}`)
  }
  return Number(value)
}

export interface AuthOptions {
  /** Sign-up is open while the server holds fewer accounts than this; absent means closed. */
  signupAccountLimit?: number | undefined
}

export function createAuth(
  db: DatabaseSync,
  now: () => number = Date.now,
  { signupAccountLimit = 0 }: AuthOptions = {},
) {
  const insertUser = db.prepare(`
    INSERT INTO users (id, login, display_name, unit, created_at)
    VALUES (?, ?, ?, ?, ?) ON CONFLICT(login) DO NOTHING
  `)
  const countUsers = db.prepare('SELECT count(*) AS n FROM users')
  const insertCredential = db.prepare(
    'INSERT INTO credentials (user_id, password_hash) VALUES (?, ?)',
  )
  const findAccount = db.prepare(`
    SELECT users.id, users.disabled_at, credentials.password_hash
    FROM users LEFT JOIN credentials ON credentials.user_id = users.id
    WHERE users.login = ?
  `)
  const findSetup = db.prepare(`
    SELECT users.id, users.disabled_at, setup_codes.code_hash, setup_codes.expires_at,
      setup_codes.used_at,
      EXISTS (SELECT 1 FROM credentials WHERE credentials.user_id = users.id) AS has_password
    FROM users LEFT JOIN setup_codes ON setup_codes.user_id = users.id
    WHERE users.login = ?
  `)
  const putSetupCode = db.prepare(`
    INSERT INTO setup_codes (user_id, code_hash, created_at, expires_at) VALUES (?, ?, ?, ?)
    ON CONFLICT(user_id) DO UPDATE SET code_hash = excluded.code_hash,
      created_at = excluded.created_at, expires_at = excluded.expires_at, used_at = NULL
  `)
  const useSetupCode = db.prepare('UPDATE setup_codes SET used_at = ? WHERE user_id = ?')
  const clearExpired = db.prepare('DELETE FROM sessions WHERE expires_at <= ?')
  const insertSession = db.prepare(`
    INSERT INTO sessions (token_hash, user_id, device, expires_at, created_at) VALUES (?, ?, ?, ?, ?)
  `)
  const findSession = db.prepare(`
    SELECT sessions.user_id, sessions.expires_at FROM sessions
    JOIN users ON users.id = sessions.user_id AND users.disabled_at IS NULL
    WHERE sessions.token_hash = ? AND sessions.expires_at > ?
  `)
  // Guarded so a session that expired or was revoked in the meantime is never extended.
  const renewSession = db.prepare(
    'UPDATE sessions SET expires_at = ? WHERE token_hash = ? AND expires_at > ? AND expires_at < ?',
  )
  const touchSession = db.prepare(`
    UPDATE sessions SET last_used_at = ?
    WHERE token_hash = ? AND (last_used_at IS NULL OR last_used_at <= ?)
  `)
  const findToken = db.prepare(`
    SELECT api_tokens.id, api_tokens.user_id, api_tokens.scopes FROM api_tokens
    JOIN users ON users.id = api_tokens.user_id AND users.disabled_at IS NULL
    WHERE api_tokens.token_hash = ? AND api_tokens.revoked_at IS NULL AND api_tokens.expires_at > ?
  `)
  const touchToken = db.prepare(`
    UPDATE api_tokens SET last_used_at = ?
    WHERE id = ? AND (last_used_at IS NULL OR last_used_at <= ?)
  `)
  const liveUser = db.prepare('SELECT 1 AS live FROM users WHERE id = ? AND disabled_at IS NULL')
  const deleteSession = db.prepare('DELETE FROM sessions WHERE token_hash = ? AND user_id = ?')
  const userSessions = db.prepare(`
    SELECT token_hash, device, created_at, expires_at, last_used_at FROM sessions
    WHERE user_id = ? AND expires_at > ? ORDER BY created_at DESC, token_hash
  `)

  const loginAttempts = new Map<string, number>()
  const clientAttempts = new Map<string, number>()
  let windowEndsAt = -Infinity
  let activePasswordJobs = 0

  function reserveLogin(login: string, clientKey: string): void {
    if (activePasswordJobs >= MAX_PASSWORD_JOBS) {
      throw new HttpError(429, 'too_many_attempts')
    }
    const timestamp = now()
    if (timestamp >= windowEndsAt) {
      loginAttempts.clear()
      clientAttempts.clear()
      windowEndsAt = timestamp + LOGIN_WINDOW_MS
    }
    // The transport works out who the client is (client-key.ts), never from what a client claims.
    const client = clientKey.length <= 128 ? clientKey : ''
    const clientCount = clientAttempts.get(client) ?? 0
    const key = `${client}:${login}`
    const count = loginAttempts.get(key)
    if (
      count === LOGIN_ATTEMPTS ||
      clientCount >= CLIENT_ATTEMPTS ||
      (count === undefined && loginAttempts.size >= MAX_LOGIN_KEYS)
    ) {
      throw new HttpError(429, 'too_many_attempts')
    }
    loginAttempts.set(key, (count ?? 0) + 1)
    clientAttempts.set(client, clientCount + 1)
    activePasswordJobs++
  }

  function issueSession(userId: string, device: string): Session {
    const sessionDevice = label(device, 128)
    const timestamp = now()
    const createdAt = iso(timestamp)
    const expiresAt = iso(timestamp + SESSION_MS)
    const token = newSessionToken()

    return transaction(db, () => {
      if (!liveUser.get(userId)) throw new HttpError(401, 'invalid_credentials')
      clearExpired.run(createdAt)
      insertSession.run(tokenHash(token), userId, sessionDevice, expiresAt, createdAt)
      recordAudit(db, createdAt, userId, 'login.ok')
      return { token, expiresAt, userId }
    })
  }

  function loginFailed(userId: string | null, detail: Record<string, string> = {}): never {
    recordAudit(db, iso(now()), userId, 'login.failed', detail)
    throw new HttpError(401, 'invalid_credentials')
  }

  /** The login, display name and unit of a new account, canonical, or 400. */
  function accountDetails(login: string, displayName: string, unit: Unit) {
    const name = canonicalLogin(login)
    const display = displayNameSchema.safeParse(displayName)
    if (name === null || !display.success || (unit !== 'kg' && unit !== 'lb')) {
      throw new HttpError(400, 'invalid_input')
    }
    return { name, displayName: display.data, unit }
  }

  async function provision({
    login,
    displayName,
    password,
    unit = 'kg',
  }: ProvisionInput): Promise<{ userId: string }> {
    const account = accountDetails(login, displayName, unit)
    if (!isPasswordInput(password) || [...password].length < MIN_PASSWORD_CODE_POINTS) {
      throw new HttpError(400, 'invalid_input')
    }
    const passwordHash = await hashPassword(password)
    const timestamp = now()
    const userId = uuidv7(timestamp, randomBytes(10))
    return transaction(db, () => {
      const result = insertUser.run(
        userId,
        account.name,
        account.displayName,
        account.unit,
        iso(timestamp),
      )
      if (result.changes === 0) throw new HttpError(409, 'login_taken')
      insertCredential.run(userId, passwordHash)
      return { userId }
    })
  }

  /** Every account counts, disabled and not yet set up ones too. */
  function requireSignupOpen(): void {
    if (Number(countUsers.get()?.n) >= signupAccountLimit) {
      throw new HttpError(403, 'signup_closed')
    }
  }

  /**
   * A person makes their own account in the app and is signed in, while the operator has sign-up
   * open. Whether it is open is answered before anything else, so a closed server says nothing
   * about which logins exist. An open one has to say when a login is taken.
   */
  async function signUp(
    { login, displayName, unit, password, device }: SignUpInput,
    clientKey: string,
  ): Promise<Session> {
    requireSignupOpen()
    const account = accountDetails(login, displayName, unit)
    const sessionDevice = label(device, 128)
    if (!isPasswordInput(password) || [...password].length < MIN_PASSWORD_CODE_POINTS) {
      throw new HttpError(400, 'invalid_input')
    }
    reserveLogin(account.name, clientKey)
    try {
      const passwordHash = await hashPassword(password)
      const timestamp = now()
      const at = iso(timestamp)
      const userId = uuidv7(timestamp, randomBytes(10))
      return transaction(db, () => {
        // Again, once the hash is done: another sign-up may have taken the last place.
        requireSignupOpen()
        const { changes } = insertUser.run(
          userId,
          account.name,
          account.displayName,
          account.unit,
          at,
        )
        if (changes === 0) throw new HttpError(409, 'login_taken')
        insertCredential.run(userId, passwordHash)
        recordAudit(db, at, userId, 'account.signup')
        return issueSession(userId, sessionDevice)
      })
    } finally {
      activePasswordJobs--
    }
  }

  /**
   * The operator's way to add a person without choosing their password: an account with no
   * password (so nothing signs in to it) and a one-time setup code for `setUp`. Inviting a login
   * that is not set up yet replaces its code and nothing else, which is how a lost or expired
   * code is reissued. Only the code's hash is stored; the code is returned once, here.
   */
  function invite({ login, displayName, unit = 'kg' }: InviteInput): {
    userId: string
    code: string
    expiresAt: string
  } {
    const account = accountDetails(login, displayName, unit)
    const timestamp = now()
    const at = iso(timestamp)
    const expiresAt = iso(timestamp + SETUP_CODE_TTL_MS)
    const code = newOneTimeCode()
    return transaction(db, () => {
      const existing = findSetup.get(account.name)
      let userId: string
      if (typeof existing?.id === 'string') {
        // This never resets a password: an account that has one is simply taken.
        if (existing.has_password !== 0) throw new HttpError(409, 'login_taken')
        if (existing.disabled_at !== null) throw new HttpError(409, 'account_disabled')
        userId = existing.id
      } else {
        userId = uuidv7(timestamp, randomBytes(10))
        insertUser.run(userId, account.name, account.displayName, account.unit, at)
      }
      putSetupCode.run(userId, tokenHash(code), at, expiresAt)
      recordAudit(db, at, userId, 'account.invited')
      return { userId, code: formatOneTimeCode(code), expiresAt }
    })
  }

  /**
   * An invited person chooses their password with their setup code and is signed in. Every
   * refusal other than an unusable password is the same 401 as a failed login, so the route
   * tells nobody which logins exist, which are waiting for setup, or how close a code was.
   */
  async function setUp(
    { login, code, password, device }: SetUpInput,
    clientKey: string,
  ): Promise<Session> {
    const name = canonicalLogin(login)
    const sessionDevice = label(device, 128)
    // Before anything is looked up or counted: the answer depends on the request alone, so it
    // says nothing of the login or the code, spends no code and takes no place in the limiter.
    if (!isPasswordInput(password) || [...password].length < MIN_PASSWORD_CODE_POINTS) {
      throw new HttpError(400, 'invalid_input')
    }
    if (name === null) throw new HttpError(401, 'invalid_credentials')
    reserveLogin(name, clientKey)
    try {
      const canonical = typeof code === 'string' ? normalizeOneTimeCode(code) : null
      const offered = canonical === null ? null : Buffer.from(tokenHash(canonical), 'hex')
      /** The account, and whether the offered code is its live, unused one. */
      const check = () => {
        const account = findSetup.get(name)
        const userId = typeof account?.id === 'string' ? account.id : null
        const stored = Buffer.from(String(account?.code_hash ?? ''), 'hex')
        const ready =
          userId !== null &&
          offered !== null &&
          account?.has_password === 0 &&
          account.disabled_at === null &&
          account.used_at === null &&
          stored.length === offered.length &&
          timingSafeEqual(stored, offered) &&
          Date.parse(String(account.expires_at)) > now()
        return { userId, ready }
      }
      const found = check()
      if (!found.ready) {
        // The password work a failed login does. Every counted attempt then holds one of the
        // two password jobs for that long, which is what keeps refusals from filling the
        // limiter and shutting everyone's sign-in out; it also takes as long as a success.
        await verifyPassword(password, DUMMY_PASSWORD_HASH)
        return loginFailed(found.userId, { reason: 'setup' })
      }
      // The code is checked again once the hash is done: another request may have used it.
      const passwordHash = await hashPassword(password)
      const session = transaction(db, () => {
        const { userId, ready } = check()
        if (!ready || userId === null) return null
        const at = iso(now())
        insertCredential.run(userId, passwordHash)
        useSetupCode.run(at, userId)
        recordAudit(db, at, userId, 'account.setup')
        return issueSession(userId, sessionDevice)
      })
      // Outside the transaction, so the failed try is recorded: a racing setup took the code.
      return session ?? loginFailed(found.userId, { reason: 'setup' })
    } finally {
      activePasswordJobs--
    }
  }

  async function login(
    { login, password, device }: LoginInput,
    clientKey: string,
  ): Promise<Session> {
    const name = canonicalLogin(login)
    const sessionDevice = label(device, 128)
    if (name === null || !isPasswordInput(password)) {
      throw new HttpError(401, 'invalid_credentials')
    }
    reserveLogin(name, clientKey)
    try {
      const account = findAccount.get(name)
      const passwordHash = account?.password_hash
      const hasCredential = typeof passwordHash === 'string'
      const verified = await verifyPassword(
        password,
        hasCredential ? passwordHash : DUMMY_PASSWORD_HASH,
      )
      const userId = typeof account?.id === 'string' ? account.id : null
      if (!verified || !hasCredential || userId === null) return loginFailed(userId)
      if (account?.disabled_at !== null) return loginFailed(userId, { reason: 'disabled' })
      return issueSession(userId, sessionDevice)
    } finally {
      activePasswordJobs--
    }
  }

  function authenticateToken(token: string, timestamp: number): TokenActor {
    const row = findToken.get(tokenHash(token), iso(timestamp))
    if (typeof row?.id !== 'string' || typeof row.user_id !== 'string') {
      throw new HttpError(401, 'unauthorized')
    }
    touchToken.run(iso(timestamp), row.id, iso(timestamp - TOUCH_MS))
    const scopes: unknown = JSON.parse(String(row.scopes))
    return {
      kind: 'token',
      userId: row.user_id,
      tokenId: row.id,
      scopes: Array.isArray(scopes) ? scopes.filter((scope) => TOKEN_SCOPE_SET.has(scope)) : [],
    }
  }

  function authenticate(token: string | null): Actor {
    const timestamp = now()
    if (typeof token === 'string' && isApiToken(token)) return authenticateToken(token, timestamp)
    if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) {
      throw new HttpError(401, 'unauthorized')
    }
    const sessionHash = tokenHash(token)
    const time = iso(timestamp)
    const session = findSession.get(sessionHash, time)
    if (typeof session?.user_id !== 'string') throw new HttpError(401, 'unauthorized')
    const userId = session.user_id
    if (Date.parse(String(session.expires_at)) - timestamp < RENEW_BELOW_MS) {
      const renewed = renewSession.run(
        iso(timestamp + SESSION_MS),
        sessionHash,
        time,
        iso(timestamp + RENEW_BELOW_MS),
      )
      if (renewed.changes === 1) recordAudit(db, time, userId, 'session.renewed')
    }
    touchSession.run(time, sessionHash, iso(timestamp - TOUCH_MS))
    return { kind: 'session', userId, sessionHash }
  }

  function logout(actor: Actor): void {
    const session = sessionActor(actor)
    const { changes } = deleteSession.run(session.sessionHash, session.userId)
    if (changes === 1) recordAudit(db, iso(now()), session.userId, 'logout')
  }

  /** The caller's own live sessions; the token digest never leaves the server. */
  function listSessions(actor: Actor) {
    const current = sessionActor(actor)
    return userSessions.all(current.userId, iso(now())).map((row) => ({
      id: sessionId(String(row.token_hash)),
      device: String(row.device),
      createdAt: String(row.created_at),
      expiresAt: String(row.expires_at),
      lastUsedAt: row.last_used_at === null ? null : String(row.last_used_at),
      current: row.token_hash === current.sessionHash,
    }))
  }

  function revokeSession(actor: Actor, id: string): void {
    const current = sessionActor(actor)
    const match = userSessions
      .all(current.userId, iso(now()))
      .find((row) => sessionId(String(row.token_hash)) === id)
    if (!match) throw new HttpError(404, 'not_found')
    deleteSession.run(String(match.token_hash), current.userId)
    recordAudit(db, iso(now()), current.userId, 'session.revoked', { sessionId: id })
  }

  return {
    provision,
    signUp,
    invite,
    setUp,
    login,
    authenticate,
    logout,
    issueSession,
    listSessions,
    revokeSession,
  }
}
