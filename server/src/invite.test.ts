import { spawn } from 'node:child_process'
import { once } from 'node:events'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { afterAll, expect, it } from 'vitest'
import { z } from 'zod'
import { createAuth } from './auth.ts'
import { migrate, openDatabase, SCHEMA_VERSION, schemaVersion, transaction } from './db.ts'
import { createTokens } from './tokens.ts'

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
    'Usage: DATABASE_PATH=<file> node server/src/invite.ts <login> <display-name> [kg|lb]\n' +
    '       DATABASE_PATH=<file> node server/src/invite.ts --expire-codes\n'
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

it('--expire-codes stops every outstanding code, says how many, and leaves a new invite working', async () => {
  const database = newDatabase()
  const env = { DATABASE_PATH: database }
  const bob = output.parse(JSON.parse((await invite(['bob', 'Bob Doe'], env)).stdout))
  expect((await invite(['carol', 'Carol Doe'], env)).status).toBe(0)

  expect(await invite(['--expire-codes'], env)).toEqual({
    status: 0,
    stdout: '{"removed":2,"sessions":0,"tokens":0}\n',
    stderr: '',
  })
  expect(await invite(['--expire-codes'], env)).toEqual({
    status: 0,
    stdout: '{"removed":0,"sessions":0,"tokens":0}\n',
    stderr: '',
  })
  const again = output.parse(JSON.parse((await invite(['bob', 'Bob Doe'], env)).stdout))
  const db = openDatabase(database)
  try {
    const auth = createAuth(db)
    const setUp = (code: string, client: string) =>
      auth.setUp({ login: 'bob', code, password: 'fifteen chars!!', device: 'Phone' }, client)
    await expect(setUp(bob.code, 'a')).rejects.toMatchObject({ status: 401 })
    await expect(setUp(again.code, 'b')).resolves.toMatchObject({ userId: bob.userId })
  } finally {
    db.close()
  }
}, 40000)

it('--expire-codes signs everybody out and revokes every agent token in the restored file', async () => {
  const database = newDatabase()
  const db = openDatabase(database)
  try {
    const auth = createAuth(db)
    const tokens = createTokens(db)
    const { userId } = await auth.provision({
      login: 'bob',
      displayName: 'Bob Doe',
      password: 'fifteen chars!!',
    })
    const session = auth.issueSession(userId, 'Phone').token
    const agent = tokens.create(auth.authenticate(session), {
      name: 'coach',
      scopes: ['training:read'],
      expiresInDays: 30,
    }).token
    expect(auth.authenticate(agent)).toBeTruthy()
    expect(await invite(['--expire-codes'], { DATABASE_PATH: database })).toMatchObject({
      status: 0,
      stdout: '{"removed":0,"sessions":1,"tokens":1}\n',
    })
    expect(() => auth.authenticate(session)).toThrow()
    expect(() => auth.authenticate(agent)).toThrow()
  } finally {
    db.close()
  }
}, 40000)

it('--expire-codes takes nothing else, and refuses a missing database like an invite', async () => {
  const database = newDatabase()
  const env = { DATABASE_PATH: database }
  expect((await invite(['bob', 'Bob Doe'], env)).status).toBe(0)
  for (const args of [
    ['--expire-codes', 'now'],
    ['bob', '--expire-codes'],
    ['--expire-codes', 'bob', 'kg'],
  ]) {
    const run = await invite(args, env)
    expect(run, args.join(' ')).toMatchObject({ status: 1, stdout: '' })
    expect(run.stderr, args.join(' ')).toMatch(/^Usage: /)
  }
  const db = openDatabase(database)
  try {
    expect(db.prepare('SELECT count(*) AS n FROM setup_codes').get()).toEqual({ n: 1 })
  } finally {
    db.close()
  }
  const missing = join(dir, 'nowhere', 'app.db')
  expect(await invite(['--expire-codes'], { DATABASE_PATH: missing })).toEqual({
    status: 1,
    stdout: '',
    stderr: 'Expire failed (database_not_found).\n',
  })
  expect(existsSync(join(dir, 'nowhere'))).toBe(false)
}, 40000)

it('refuses a missing database instead of making an empty one', async () => {
  const missing = join(dir, 'typo', 'app.db')
  expect(await invite(['carol', 'Carol'], { DATABASE_PATH: missing })).toEqual({
    status: 1,
    stdout: '',
    stderr: 'Invite failed (database_not_found).\n',
  })
  expect(existsSync(join(dir, 'typo'))).toBe(false)
  // A mistyped file name in a folder that exists: nothing is made there either.
  const folder = dirname(newDatabase())
  for (const args of [['carol', 'Carol'], ['--expire-codes']]) {
    const run = await invite(args, { DATABASE_PATH: join(folder, 'ap.db') })
    expect(run, args.join(' ')).toMatchObject({ status: 1, stdout: '' })
    expect(run.stderr, args.join(' ')).toMatch(/ failed \(database_not_found\)\.\n$/)
  }
  expect(readdirSync(folder).filter((name) => !name.startsWith('app.db'))).toEqual([])
}, 40000)

it('--expire-codes reads any snapshot up to its own schema, without migrating it', async () => {
  // The backup taken before the setup-codes migration: no such table, so nothing to remove.
  const older = join(dir, 'pre-codes.db')
  const seed = new DatabaseSync(older)
  transaction(seed, () => migrate(seed, 10))
  seed.close()
  // The first schema had sessions but no agent tokens.
  const oldest = join(dir, 'first-schema.db')
  const first = new DatabaseSync(oldest)
  try {
    transaction(first, () => migrate(first, 1))
    first.exec(`
      INSERT INTO users(id,login,display_name,unit,created_at) VALUES('u','bob','Bob','kg','2026-01-01');
      INSERT INTO sessions SELECT 'x','u','Phone','2026-01-01','2027-01-01';
    `)
    expect(await invite(['--expire-codes'], { DATABASE_PATH: oldest })).toMatchObject({
      stdout: '{"removed":0,"sessions":1,"tokens":0}\n',
    })
    expect(first.prepare('SELECT count(*) AS n FROM sessions').get()?.n).toBe(0)
  } finally {
    first.close()
  }
  expect(await invite(['--expire-codes'], { DATABASE_PATH: older })).toEqual({
    status: 0,
    stdout: '{"removed":0,"sessions":0,"tokens":0}\n',
    stderr: '',
  })
  const after = new DatabaseSync(older)
  try {
    expect(schemaVersion(after)).toBe(10)
    // A database from a later release is not this code's to touch.
    after.exec(`PRAGMA user_version = ${SCHEMA_VERSION + 1}`)
  } finally {
    after.close()
  }
  expect(await invite(['--expire-codes'], { DATABASE_PATH: older })).toEqual({
    status: 1,
    stdout: '',
    stderr: 'Expire failed (database_schema_mismatch).\n',
  })
}, 40000)

it('both commands follow a symlink before "..", to the file the server itself opens', async () => {
  const root = join(dir, 'linked')
  for (const folder of ['real/sub', 'alt']) mkdirSync(join(root, folder), { recursive: true })
  symlinkSync('../real/sub', join(root, 'alt/current'))
  const real = join(root, 'real/active.db')
  const lookalike = join(root, 'alt/active.db')
  for (const file of [real, lookalike]) openDatabase(file).close()
  // Written out, not joined: path.join would fold the ".." away before anything saw it.
  const env = { DATABASE_PATH: `${root}/alt/current/../active.db` }
  const count = (file: string, table: string) => {
    const db = openDatabase(file)
    try {
      return db.prepare(`SELECT count(*) AS n FROM ${table}`).get()?.n
    } finally {
      db.close()
    }
  }

  expect((await invite(['bob', 'Bob Doe'], env)).status).toBe(0)
  expect(count(real, 'users')).toBe(1)
  expect(count(lookalike, 'users')).toBe(0)
  expect(await invite(['--expire-codes'], env)).toMatchObject({
    status: 0,
    stdout: '{"removed":1,"sessions":0,"tokens":0}\n',
  })
  expect(count(real, 'setup_codes')).toBe(0)
}, 40000)

it('--expire-codes refuses a file that is not a snapshot of this app', async () => {
  const refused = {
    status: 1,
    stdout: '',
    stderr: 'Expire failed (database_not_recognized).\n',
  }
  // A typo that lands on an existing empty file.
  const empty = join(dir, 'empty.db')
  writeFileSync(empty, '')
  expect(await invite(['--expire-codes'], { DATABASE_PATH: empty })).toEqual(refused)
  expect(readFileSync(empty).length).toBe(0)
  // Some other program's SQLite database, with a low version number of its own.
  const unrelated = join(dir, 'unrelated.db')
  const other = new DatabaseSync(unrelated)
  other.exec('CREATE TABLE notes (body TEXT); PRAGMA user_version = 2')
  other.close()
  expect(await invite(['--expire-codes'], { DATABASE_PATH: unrelated })).toEqual(refused)
  // A version in range, but none of the app's tables.
  const hollow = join(dir, 'hollow.db')
  const shell = new DatabaseSync(hollow)
  shell.exec(`CREATE TABLE notes (body TEXT); PRAGMA user_version = ${SCHEMA_VERSION}`)
  shell.close()
  expect(await invite(['--expire-codes'], { DATABASE_PATH: hollow })).toEqual(refused)
}, 40000)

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
