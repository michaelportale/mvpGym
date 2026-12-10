import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto'

const SCRYPT_V1_OPTIONS = { N: 2 ** 17, r: 8, p: 1, maxmem: 256 * 1024 * 1024 }
const SALT_BYTES = 16
const KEY_BYTES = 32
export const MAX_PASSWORD_BYTES = 1024
const STORED_PASSWORD = /^scrypt-v1\$([0-9a-f]{32})\$([0-9a-f]{64})$/

function deriveKey(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, KEY_BYTES, SCRYPT_V1_OPTIONS, (error, key) => {
      if (error) reject(error)
      else resolve(key)
    })
  })
}

export function isPasswordInput(password: unknown): password is string {
  return (
    typeof password === 'string' &&
    password.length > 0 &&
    password.length <= MAX_PASSWORD_BYTES &&
    password.isWellFormed() &&
    Buffer.byteLength(password, 'utf8') <= MAX_PASSWORD_BYTES
  )
}

/** Accepts well-formed Unicode passwords from 1 to 1024 UTF-8 bytes. */
export async function hashPassword(password: string): Promise<string> {
  if (!isPasswordInput(password)) {
    throw new RangeError('Password must be well-formed Unicode and contain 1 to 1024 UTF-8 bytes')
  }

  const salt = randomBytes(SALT_BYTES)
  const key = await deriveKey(password, salt)
  return `scrypt-v1$${salt.toString('hex')}$${key.toString('hex')}`
}

export async function verifyPassword(password: string, stored: unknown): Promise<boolean> {
  if (!isPasswordInput(password) || typeof stored !== 'string') return false

  const match = STORED_PASSWORD.exec(stored)
  const saltHex = match?.[1]
  const keyHex = match?.[2]
  if (match?.[0] !== stored || !saltHex || !keyHex) return false

  const salt = Buffer.from(saltHex, 'hex')
  const expected = Buffer.from(keyHex, 'hex')
  const actual = await deriveKey(password, salt)
  return timingSafeEqual(actual, expected)
}

export function newSessionToken(): string {
  return randomBytes(32).toString('base64url')
}

/** Agent tokens carry a recognisable prefix so they are easy to spot and revoke if leaked. */
export const API_TOKEN_PREFIX = 'gnt_'

/** A recognisable prefix plus 256 random bits. */
export function newApiToken(): string {
  return `${API_TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`
}

export function isApiToken(token: string): boolean {
  return /^gnt_[A-Za-z0-9_-]{43}$/.test(token)
}

export function tokenHash(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex')
}

/** Crockford base32: no I, L, O or U, so a code survives being read aloud or retyped. */
const CODE_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
const CODE_LENGTH = 10

/**
 * A one-time code (friend codes, setup codes): 10 symbols from 10 random bytes (256 is a
 * multiple of 32, so no bias), 50 bits. Only its `tokenHash` is ever stored.
 */
export function newOneTimeCode(): string {
  return [...randomBytes(CODE_LENGTH)].map((byte) => CODE_ALPHABET[byte & 31]).join('')
}

/** The canonical code, or null: case, spaces, dashes and Crockford look-alikes are forgiven. */
export function normalizeOneTimeCode(raw: string): string | null {
  const code = raw.toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1')
  return code.length === CODE_LENGTH && [...code].every((c) => CODE_ALPHABET.includes(c))
    ? code
    : null
}

/** How a code is shown to a person: `XXXXX-XXXXX`. */
export function formatOneTimeCode(code: string): string {
  return `${code.slice(0, 5)}-${code.slice(5)}`
}
