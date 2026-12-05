import { randomBytes } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { displayNameSchema, type Unit, uuidv7 } from '@gym-next/core'
import { transaction } from './db.ts'
import { HttpError } from './http.ts'
import {
  hashPassword,
  isPasswordInput,
  newSessionToken,
  tokenHash,
  verifyPassword,
} from './secrets.ts'

const SESSION_MS = 30 * 24 * 60 * 60 * 1000
const LOGIN_WINDOW_MS = 60_000
const LOGIN_ATTEMPTS = 5
const MAX_LOGIN_KEYS = 1024
const MAX_PASSWORD_JOBS = 2
const MIN_PASSWORD_CODE_POINTS = 15
// A valid v1 record makes a well-formed login for an unknown account incur the same scrypt work.
const DUMMY_PASSWORD_HASH = `scrypt-v1$${'0'.repeat(32)}$${'0'.repeat(64)}`
const OWNER_ACTIONS = new Set([
  'training:read',
  'workouts:write',
  'routines:write',
  'exercises:write',
  'settings:write',
  'body:write',
  'nutrition:write',
  'session:manage',
  'passkeys:manage',
])

export interface Actor {
  readonly userId: string
  readonly sessionHash: string
}

interface ProvisionInput {
  login: string
  displayName: string
  password: string
  unit?: Unit
}

interface LoginInput {
  login: string
  password: string
  device: string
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

function label(value: string, maxBytes: number): string {
  if (typeof value !== 'string' || value.length > maxBytes || !value.isWellFormed()) {
    throw new HttpError(400, 'invalid_input')
  }
  const trimmed = value.trim()
  if (!trimmed || Buffer.byteLength(trimmed, 'utf8') > maxBytes) {
    throw new HttpError(400, 'invalid_input')
  }
  return trimmed
}

export function can(actor: Actor | null, action: string, ownerId: string): boolean {
  return actor?.userId === ownerId && OWNER_ACTIONS.has(action)
}

export function createAuth(db: DatabaseSync, now: () => number = Date.now) {
  const insertUser = db.prepare(`
    INSERT INTO users (id, login, display_name, unit, created_at)
    VALUES (?, ?, ?, ?, ?) ON CONFLICT(login) DO NOTHING
  `)
  const insertCredential = db.prepare(
    'INSERT INTO credentials (user_id, password_hash) VALUES (?, ?)',
  )
  const findAccount = db.prepare(`
    SELECT users.id, credentials.password_hash
    FROM users LEFT JOIN credentials ON credentials.user_id = users.id
    WHERE users.login = ?
  `)
  const clearExpired = db.prepare('DELETE FROM sessions WHERE expires_at <= ?')
  const insertSession = db.prepare(`
    INSERT INTO sessions (token_hash, user_id, device, expires_at, created_at) VALUES (?, ?, ?, ?, ?)
  `)
  const findSession = db.prepare(
    'SELECT user_id FROM sessions WHERE token_hash = ? AND expires_at > ?',
  )
  const deleteSession = db.prepare('DELETE FROM sessions WHERE token_hash = ? AND user_id = ?')

  const loginAttempts = new Map<string, number>()
  let windowEndsAt = -Infinity
  let activePasswordJobs = 0

  function reserveLogin(login: string, clientKey: string): void {
    if (activePasswordJobs >= MAX_PASSWORD_JOBS) {
      throw new HttpError(429, 'too_many_attempts')
    }
    const timestamp = now()
    if (timestamp >= windowEndsAt) {
      loginAttempts.clear()
      windowEndsAt = timestamp + LOGIN_WINDOW_MS
    }
    // The transport supplies its network peer, not a client-controlled forwarding header.
    const key = `${clientKey.length <= 128 ? clientKey : ''}:${login}`
    const count = loginAttempts.get(key)
    if (count === LOGIN_ATTEMPTS || (count === undefined && loginAttempts.size >= MAX_LOGIN_KEYS)) {
      throw new HttpError(429, 'too_many_attempts')
    }
    loginAttempts.set(key, (count ?? 0) + 1)
    activePasswordJobs++
  }

  function issueSession(userId: string, device: string): Session {
    const sessionDevice = label(device, 128)
    const timestamp = now()
    const createdAt = new Date(timestamp).toISOString()
    const expiresAt = new Date(timestamp + SESSION_MS).toISOString()
    const token = newSessionToken()

    clearExpired.run(createdAt)
    insertSession.run(tokenHash(token), userId, sessionDevice, expiresAt, createdAt)
    return { token, expiresAt, userId }
  }

  async function provision({
    login,
    displayName,
    password,
    unit = 'kg',
  }: ProvisionInput): Promise<{ userId: string }> {
    const name = canonicalLogin(login)
    const display = displayNameSchema.safeParse(displayName)
    if (
      name === null ||
      !display.success ||
      (unit !== 'kg' && unit !== 'lb') ||
      !isPasswordInput(password) ||
      [...password].length < MIN_PASSWORD_CODE_POINTS
    ) {
      throw new HttpError(400, 'invalid_input')
    }
    const passwordHash = await hashPassword(password)
    const timestamp = now()
    const userId = uuidv7(timestamp, randomBytes(10))
    return transaction(db, () => {
      const result = insertUser.run(
        userId,
        name,
        display.data,
        unit,
        new Date(timestamp).toISOString(),
      )
      if (result.changes === 0) throw new HttpError(409, 'login_taken')
      insertCredential.run(userId, passwordHash)
      return { userId }
    })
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
      if (!verified || !hasCredential || typeof account?.id !== 'string') {
        throw new HttpError(401, 'invalid_credentials')
      }
      return issueSession(account.id, sessionDevice)
    } finally {
      activePasswordJobs--
    }
  }

  function authenticate(token: string | null): Actor {
    if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) {
      throw new HttpError(401, 'unauthorized')
    }
    const sessionHash = tokenHash(token)
    const session = findSession.get(sessionHash, new Date(now()).toISOString())
    if (typeof session?.user_id !== 'string') throw new HttpError(401, 'unauthorized')
    return { userId: session.user_id, sessionHash }
  }

  function logout(actor: Actor): void {
    deleteSession.run(actor.sessionHash, actor.userId)
  }

  return { provision, login, authenticate, logout, issueSession }
}
