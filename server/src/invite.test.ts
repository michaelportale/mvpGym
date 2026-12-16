import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { afterAll, expect, it } from 'vitest'
import { z } from 'zod'
import { createAuth } from './auth.ts'
import { migrate, openDatabase, SCHEMA_VERSION, schemaVersion, transaction } from './db.ts'

const dir = mkdtempSync(join(tmpdir(), 'gym-invite-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

let databases = 0
/**
 * A new, empty database of this schema, as the server makes one: the invite command only ever
 * opens one that exists. Each test has its own, so each runs alone and in any order.
 */
function newDatabase(): string {
  const folder = join(dir, `private-${++databases}`)
  mkdirSync(folder)
  const database = join(folder, 'app.db')
  openDatabase(database).close()
  return database
}

/** Runs `node server/src/invite.ts <args>` to its end, with nothing on stdin. */
async function invite(args: string[], env: Record<string, string>) {
  const { DATABASE_PATH: _inherited, ...clean } = process.env
  const child = spawn(
    process.execPath,
    [fileURLToPath(new URL('./invite.ts', import.meta.url)), ...args],
    { env: { ...clean, ...env }, stdio: ['ignore', 'pipe', 'pipe'] },
  )
  let stdout = ''
  let stderr = ''
  child.stdout.on('data', (chunk) => {
    stdout += String(chunk)
  })
  child.stderr.on('data', (chunk) => {
    stderr += String(chunk)
  })
  const [status] = await once(child, 'exit', { signal: AbortSignal.timeout(15000) })
  return { status: status as number | null, stdout, stderr }
}

const output = z.strictObject({
  userId: z.string().min(1),
  code: z.string().regex(/^[0-9A-HJKMNP-TV-Z]{5}-[0-9A-HJKMNP-TV-Z]{5}$/),
  expiresAt: z.iso.datetime(),
})

it('prints one JSON line with a setup code that sets the password', async () => {
  const database = newDatabase()
  const run = await invite(['Bob', 'Bob Doe', 'lb'], { DATABASE_PATH: database })
  expect(run.stderr).toBe('')
  expect(run.status).toBe(0)
  expect(run.stdout).toMatch(/^\{[^\n]*\}\n$/)
  const invited = output.parse(JSON.parse(run.stdout))
  const week = Date.parse(invited.expiresAt) - Date.now()
  expect(week).toBeGreaterThan(7 * 24 * 60 * 60 * 1000 - 60_000)
  expect(week).toBeLessThanOrEqual(7 * 24 * 60 * 60 * 1000)

  const db = openDatabase(database)
  try {
    expect(db.prepare('SELECT login, display_name, unit FROM users').all()).toEqual([
      { login: 'bob', display_name: 'Bob Doe', unit: 'lb' },
    ])
    const session = await createAuth(db).setUp(
      { login: 'bob', code: invited.code, password: 'fifteen chars!!', device: 'Phone' },
      'test',
    )
    expect(session.userId).toBe(invited.userId)
  } finally {
    db.close()
  }
}, 20000)

it('exits non-zero with the error code for a login that has a password, and prints no code', async () => {
  const database = newDatabase()
  const env = { DATABASE_PATH: database }
  const seed = openDatabase(database)
  try {
    await createAuth(seed).provision({
      login: 'bob',
      displayName: 'Bob Doe',
      password: 'fifteen chars!!',
    })
  } finally {
    seed.close()
  }
  const taken = await invite(['bob', 'Bob Doe'], env)
  expect(taken.status).toBe(1)
  expect(taken.stdout).toBe('')
  expect(taken.stderr).toBe('Invite failed (login_taken).\n')
  const invalid = await invite(['not a login', 'Bob Doe'], env)
  expect(invalid).toMatchObject({
    status: 1,
    stdout: '',
    stderr: 'Invite failed (invalid_input).\n',
  })
  const db = openDatabase(database)
  try {
    expect(db.prepare('SELECT count(*) AS n FROM setup_codes').get()).toEqual({ n: 0 })
    expect(db.prepare('SELECT login FROM users').all()).toEqual([{ login: 'bob' }])
  } finally {
    db.close()
  }
}, 20000)

it('prints its usage and changes nothing when the arguments or the database path are wrong', async () => {
  const database = newDatabase()
  const usage =
    'Usage: DATABASE_PATH=<file> node server/src/invite.ts <login> <display-name> [kg|lb]\n'
  for (const args of [
    [],
    ['carol'],
    ['carol', 'Carol', 'stone'],
    ['carol', 'Carol', 'kg', 'extra'],
  ])
    expect(await invite(args, { DATABASE_PATH: database }), args.join(' ')).toEqual({
      status: 1,
      stdout: '',
      stderr: usage,
    })
  expect(await invite(['carol', 'Carol'], {})).toEqual({ status: 1, stdout: '', stderr: usage })
  const db = openDatabase(database)
  try {
    expect(db.prepare('SELECT login FROM users').all()).toEqual([])
  } finally {
    db.close()
  }
}, 30000)

it('refuses a missing database instead of making an empty one', async () => {
  const missing = join(dir, 'typo', 'app.db')
  expect(await invite(['carol', 'Carol'], { DATABASE_PATH: missing })).toEqual({
    status: 1,
    stdout: '',
    stderr: 'Invite failed (database_not_found).\n',
  })
  expect(existsSync(join(dir, 'typo'))).toBe(false)
}, 20000)

it('refuses a database from an older schema and leaves it unmigrated', async () => {
  const older = join(dir, 'older.db')
  const seed = new DatabaseSync(older)
  transaction(seed, () => migrate(seed, SCHEMA_VERSION - 1))
  seed.close()
  expect(await invite(['carol', 'Carol'], { DATABASE_PATH: older })).toEqual({
    status: 1,
    stdout: '',
    stderr: 'Invite failed (database_schema_mismatch).\n',
  })
  const after = new DatabaseSync(older, { readOnly: true })
  try {
    expect(schemaVersion(after)).toBe(SCHEMA_VERSION - 1)
  } finally {
    after.close()
  }
}, 20000)
