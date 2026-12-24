import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { createAuth } from '../server/src/auth.ts'
import { openDatabase } from '../server/src/db.ts'
import { createTokens } from '../server/src/tokens.ts'

const script = new URL('./gym-admin.ts', import.meta.url).pathname
let dir: string
let dbPath: string
let token: string
let sessionToken: string

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'gym-admin-'))
  dbPath = join(dir, 'app.db')
  const db = openDatabase(dbPath)
  const auth = createAuth(db)
  const { userId } = await auth.provision({
    login: 'tester',
    displayName: 'Synthetic Tester',
    password: 'long enough synthetic password',
  })
  sessionToken = auth.issueSession(userId, 'Phone').token
  token = createTokens(db).create(auth.authenticate(sessionToken), {
    name: 'agent',
    scopes: ['training:read'],
    expiresInDays: 30,
  }).token
  db.close()
})
afterAll(() => rmSync(dir, { recursive: true, force: true }))

function run(args: string[], path: string | null = dbPath) {
  const env: NodeJS.ProcessEnv = { ...process.env }
  if (path === null) delete env.DATABASE_PATH
  else env.DATABASE_PATH = path
  const result = spawnSync(process.execPath, [script, ...args], { env, encoding: 'utf8' })
  return { code: result.status, out: result.stdout, err: result.stderr }
}

function assertNoSecrets(text: string) {
  expect(text).not.toContain(token.slice(4))
  expect(text).not.toContain(sessionToken)
  expect(text).not.toMatch(/scrypt|[0-9a-f]{64}|Synthetic Tester/)
}

it('prints usage and fails without a command or database path', () => {
  expect(run([])).toMatchObject({ code: 1, err: expect.stringContaining('Usage') })
  expect(run(['users'], null)).toMatchObject({ code: 1, err: expect.stringContaining('Usage') })
  expect(run(['bogus'])).toMatchObject({ code: 1, err: expect.stringContaining('Usage') })
})

it('refuses a database file that does not exist instead of creating one', () => {
  const missing = join(dir, 'missing.db')
  expect(run(['users'], missing)).toMatchObject({ code: 1 })
  expect(existsSync(missing)).toBe(false)
})

it('lists users, disables, revokes and enables without printing secrets', () => {
  const users = run(['users'])
  expect(users.code).toBe(0)
  expect(users.out).toMatch(/tester\s.*sessions=1\s+tokens=1/)
  assertNoSecrets(users.out)

  expect(run(['revoke-tokens', 'tester'])).toMatchObject({ code: 0, out: 'revoked 1 token(s)\n' })
  expect(run(['disable', 'tester'])).toMatchObject({ code: 0, out: 'disabled tester\n' })
  expect(run(['users']).out).toMatch(/tester\s.*disabled=\S+\s+sessions=0\s+tokens=0/)
  expect(run(['enable', 'tester'])).toMatchObject({ code: 0, out: 'enabled tester\n' })
  expect(run(['disable', 'nobody'])).toMatchObject({
    code: 1,
    err: 'gym-admin failed (unknown_login).\n',
  })

  const audit = run(['audit', '20'])
  expect(audit.code).toBe(0)
  for (const kind of ['token.created', 'token.revoked', 'account.disabled', 'account.enabled'])
    expect(audit.out).toContain(kind)
  assertNoSecrets(audit.out + audit.err)
  expect(run(['audit', 'many'])).toMatchObject({ code: 1 })
  expect(run(['audit-prune'])).toMatchObject({ code: 0, out: 'pruned 0 event(s)\n' })
})

it('shows storage and lowers and restores a limit, refusing anything else', () => {
  expect(run(['storage']).out).toMatch(/^tester\tused=0\.0MB\tlimit=100\.0MB\n$/)
  expect(run(['storage-limit', 'tester', '50'])).toMatchObject({
    code: 0,
    out: 'limit 100.0MB -> 50.0MB (used 0.0MB) tester\n',
  })
  expect(run(['storage']).out).toContain('limit=50.0MB')
  for (const args of [[], ['0'], ['1001'], ['1.5'], ['lots'], ['50', 'more']])
    expect(run(['storage-limit', 'tester', ...args])).toMatchObject({
      code: 1,
      err: expect.stringContaining('Usage'),
    })
  expect(run(['storage-limit', 'nobody', '50'])).toMatchObject({ code: 1 })
})
