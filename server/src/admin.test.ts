import { DatabaseSync } from 'node:sqlite'
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest'
import { listStorage, listUsers, revokeAllTokens, setDisabled, setStorageLimit } from './admin.ts'
import { createAuth } from './auth.ts'
import { migrate } from './db.ts'
import { createTokens } from './tokens.ts'

const password = 'synthetic password for tests'
let db: DatabaseSync
let auth: ReturnType<typeof createAuth>
let tokens: ReturnType<typeof createTokens>
let first: string
let second: string

beforeAll(async () => {
  db = new DatabaseSync(':memory:')
  migrate(db)
  auth = createAuth(db)
  tokens = createTokens(db)
  first = (await auth.provision({ login: 'first', displayName: 'First', password })).userId
  second = (await auth.provision({ login: 'second', displayName: 'Second', password })).userId
})
afterAll(() => db.close())
beforeEach(() => {
  db.exec('UPDATE users SET disabled_at = NULL; DELETE FROM audit_events')
})

const mint = (userId: string) =>
  tokens.create(auth.authenticate(auth.issueSession(userId, 'Phone').token), {
    name: 'agent',
    scopes: ['training:read'],
    expiresInDays: 30,
  })
const unauthorized = expect.objectContaining({ status: 401, code: 'unauthorized' })

it('disabled account cannot log in and its sessions and tokens fail', async () => {
  const session = auth.issueSession(first, 'Phone')
  const { token } = mint(first)
  const other = mint(second)
  expect(setDisabled(db, 'FIRST', true)).toEqual({ userId: first, changed: true })
  expect(() => auth.authenticate(session.token)).toThrow(unauthorized)
  expect(() => auth.authenticate(token)).toThrow(unauthorized)
  await expect(
    auth.login({ login: 'first', password, device: 'Phone' }, 'cli-test'),
  ).rejects.toMatchObject({ status: 401, code: 'invalid_credentials' })
  expect(auth.authenticate(other.token)).toMatchObject({ userId: second })
  // Signed out everywhere: re-enabling does not bring old credentials back.
  expect(setDisabled(db, 'first', true)).toEqual({ userId: first, changed: false })
  expect(setDisabled(db, 'first', false)).toEqual({ userId: first, changed: true })
  expect(() => auth.authenticate(session.token)).toThrow(unauthorized)
  expect(() => auth.authenticate(token)).toThrow(unauthorized)
  await expect(
    auth.login({ login: 'first', password, device: 'Phone' }, 'cli-test'),
  ).resolves.toMatchObject({ userId: first })
  const kinds = db
    .prepare("SELECT kind, detail FROM audit_events WHERE kind LIKE 'account.%' ORDER BY seq")
    .all()
  expect(kinds).toEqual([
    { kind: 'account.disabled', detail: JSON.stringify({ sessions: 2, tokens: 1 }) },
    { kind: 'account.enabled', detail: '{}' },
  ])
})

it('revokes every live token of one account', () => {
  const a = mint(first)
  const b = mint(first)
  const kept = mint(second)
  expect(revokeAllTokens(db, 'first')).toBe(2)
  expect(revokeAllTokens(db, 'first')).toBe(0)
  for (const { token } of [a, b]) expect(() => auth.authenticate(token)).toThrow(unauthorized)
  expect(auth.authenticate(kept.token)).toMatchObject({ userId: second })
})

it('refuses an unknown login', () => {
  expect(() => setDisabled(db, 'nobody', true)).toThrow(
    expect.objectContaining({ code: 'unknown_login' }),
  )
  expect(() => revokeAllTokens(db, 'nobody')).toThrow(
    expect.objectContaining({ code: 'unknown_login' }),
  )
})

it('lists accounts without secrets or display names', () => {
  const users = listUsers(db)
  expect(users.map(({ login }) => login)).toEqual(['first', 'second'])
  expect(users[0]).toEqual({
    id: first,
    login: 'first',
    createdAt: expect.any(String),
    disabledAt: null,
    liveSessions: expect.any(Number),
    liveTokens: expect.any(Number),
  })
  const text = JSON.stringify(users)
  expect(text).not.toMatch(/scrypt|First|Second/)
})

it('raises one account’s storage limit when the disk has room for every copy', () => {
  const MB = 1024 * 1024
  const plenty = 1024 * 1024 * MB
  const limits = () => listStorage(db).map(({ login, limit }) => [login, limit / MB])
  expect(setStorageLimit(db, 'first', 200, plenty)).toMatchObject({
    before: 100 * MB,
    limit: 200 * MB,
  })
  expect(limits()).toEqual([
    ['first', 200],
    ['second', 100],
  ])
  // What both accounts could still store (300 and 100 MB, less what they hold), in the database,
  // 30 snapshots and 30 encrypted copies, plus 2 GB to spare.
  const held = listStorage(db).reduce((total, { used }) => total + used, 0)
  const needed = 61 * (400 * MB - held) + 2 * 1024 * MB
  expect(() => setStorageLimit(db, 'first', 300, needed - 1)).toThrow(
    expect.objectContaining({ code: 'not_enough_disk' }),
  )
  setStorageLimit(db, 'first', 300, needed)
  for (const bad of [0, -1, 1.5, 501, Number.NaN])
    expect(() => setStorageLimit(db, 'first', bad, plenty)).toThrow(
      expect.objectContaining({ code: 'invalid_limit' }),
    )
  expect(() => setStorageLimit(db, 'nobody', 200, plenty)).toThrow(
    expect.objectContaining({ code: 'unknown_login' }),
  )
  // Lowering needs no disk, and null returns to the default.
  expect(setStorageLimit(db, 'first', 1, 0).limit).toBe(MB)
  expect(setStorageLimit(db, 'first', null, plenty).limit).toBe(100 * MB)
})
