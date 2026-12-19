import { describe, expect, it } from 'vitest'
import {
  formatOneTimeCode,
  hashPassword,
  newOneTimeCode,
  newSessionToken,
  normalizeOneTimeCode,
  tokenHash,
  verifyPassword,
} from './secrets.ts'

const password = '  jõu💪訓練  '
// Generated independently with Python hashlib.scrypt for the v1 parameters.
const saltHex = '000102030405060708090a0b0c0d0e0f'
const keyHex = 'd0d5915f9bc34c87289424df03760cdfad537d51c77fcc64065871edbc75d231' // gitleaks:allow (scrypt test vector for a fixed fixture password, not a secret)
const stored = `scrypt-v1$${saltHex}$${keyHex}`

describe('password secrets', () => {
  it('salts each hash independently for the same password', async () => {
    const first = await hashPassword(password)
    const second = await hashPassword(password)

    expect(first).toMatch(/^scrypt-v1\$[0-9a-f]{32}\$[0-9a-f]{64}$/)
    expect(second.split('$')[1]).not.toBe(first.split('$')[1])
    await expect(verifyPassword(password, first)).resolves.toBe(true)
    await expect(verifyPassword(password, second)).resolves.toBe(true)
  })

  it('verifies an independent UTF-8 password fixture', async () => {
    await expect(verifyPassword(password, stored)).resolves.toBe(true)
  })

  it('rejects a different password for a valid stored hash', async () => {
    await expect(verifyPassword(password.trim(), stored)).resolves.toBe(false)
  })

  it.each([
    null,
    '',
    stored.replace('scrypt-v1', 'scrypt-v2'),
    stored.replace(saltHex, saltHex.slice(2)),
    stored.replace(saltHex, saltHex.toUpperCase()),
    stored.replace(keyHex, keyHex.slice(2)),
    stored.replace(keyHex, `z${keyHex.slice(1)}`),
    `${stored}\n`,
    `${stored}$extra`,
  ])('rejects an invalid stored password hash (%j)', async (value) => {
    await expect(verifyPassword(password, value)).resolves.toBe(false)
  })

  it('accepts a 1024-byte UTF-8 password', async () => {
    const maximum = '💪'.repeat(256)
    const hash = await hashPassword(maximum)
    await expect(verifyPassword(maximum, hash)).resolves.toBe(true)
  })

  it.each([
    ['an empty password', ''],
    ['a password over the UTF-8 byte limit', `${'💪'.repeat(256)}a`],
    ['a password with ill-formed Unicode', '\ud800'],
  ])('rejects %s', async (_reason, candidate) => {
    await expect(hashPassword(candidate)).rejects.toBeInstanceOf(RangeError)
    await expect(verifyPassword(candidate, stored)).resolves.toBe(false)
  })
})

describe('session secrets', () => {
  it('issues independent 32-byte bearer tokens in unpadded base64url', () => {
    const token = newSessionToken()

    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(Buffer.from(token, 'base64url')).toHaveLength(32)
    expect(newSessionToken()).not.toBe(token)
  })

  it('derives a stable SHA-256 digest from a bearer token', () => {
    expect(tokenHash('AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8')).toBe(
      'ea866a757e4c38babfa8127cbe9a409d3e1f93a00ff1488ff735fcf917afffd0',
    )
  })
})

describe('one-time codes', () => {
  it('makes 10 Crockford symbols, different each time, shown as two groups of five', () => {
    const codes = Array.from({ length: 50 }, newOneTimeCode)
    for (const code of codes) expect(code).toMatch(/^[0-9A-HJKMNP-TV-Z]{10}$/)
    expect(new Set(codes).size).toBe(codes.length)
    expect(formatOneTimeCode('0123456789')).toBe('01234-56789')
  })

  it('reads a code back whatever its case, spacing, dashes and look-alike letters', () => {
    const code = 'A0B1C2D3E4'
    for (const typed of ['A0B1C-2D3E4', 'a0b1c2d3e4', ' a0b1c 2d3e4 ', 'AOBIC-2D3E4', 'aobLc2d3e4'])
      expect(normalizeOneTimeCode(typed), typed).toBe(code)
    expect(normalizeOneTimeCode(formatOneTimeCode(code))).toBe(code)
  })

  it('refuses a code of the wrong length or with a symbol outside the alphabet', () => {
    for (const typed of ['', 'A0B1C2D3E', 'A0B1C2D3E4F', 'A0B1C2D3EU', 'A0B1C2D3E!'])
      expect(normalizeOneTimeCode(typed), typed).toBeNull()
  })
})
