import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { createAuth } from '../server/src/auth.ts'
import { openDatabase } from '../server/src/db.ts'
import { backupDatabase } from './backup.ts'
import { verifySnapshot } from './restore-check.ts'

let dir: string
let dbPath: string
let dest: string
let db: DatabaseSync
let userId: string

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'gym-next-backup-'))
  dbPath = join(dir, 'app.db')
  dest = join(dir, 'backups')
  mkdirSync(dest)
  db = openDatabase(dbPath)
  ;({ userId } = await createAuth(db).provision({
    login: 'tester',
    displayName: 'Tester',
    password: 'long enough synthetic password',
  }))
})
afterEach(() => {
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

function addRoutine(conn: DatabaseSync, id: string): void {
  conn
    .prepare('INSERT INTO routines (id, owner_id, body) VALUES (?, ?, ?)')
    .run(id, userId, JSON.stringify({ id, name: id }))
}

const at = (iso: string) => new Date(iso)

it('backup produces a snapshot whose counts match the source', () => {
  addRoutine(db, 'r1')
  const { file, pruned } = backupDatabase({
    databasePath: dbPath,
    destinationDir: dest,
    now: at('2026-12-05T03:30:00.123Z'),
    keep: 30,
  })
  expect(file).toBe(join(dest, 'gym-next-20261205T033000Z.db'))
  expect(pruned).toEqual([])
  expect(readdirSync(dest)).toEqual(['gym-next-20261205T033000Z.db'])
  const snap = verifySnapshot(file)
  expect(snap).toEqual(verifySnapshot(dbPath))
  expect(snap.counts.users).toBe(1)
  expect(snap.counts.routines).toBe(1)
})

it('missing destinationDir throws and writes nothing', () => {
  const missing = join(dir, 'not-synced-yet')
  const before = readdirSync(dir).sort()
  expect(() =>
    backupDatabase({ databasePath: dbPath, destinationDir: missing, now: new Date(), keep: 30 }),
  ).toThrow(/destination/)
  expect(existsSync(missing)).toBe(false)
  expect(readdirSync(dir).sort()).toEqual(before)
  expect(readdirSync(dest)).toEqual([])
})

it('missing source database throws instead of backing up an empty one', () => {
  expect(() =>
    backupDatabase({
      databasePath: join(dir, 'typo.db'),
      destinationDir: dest,
      now: new Date(),
      keep: 30,
    }),
  ).toThrow()
  expect(existsSync(join(dir, 'typo.db'))).toBe(false)
  expect(readdirSync(dest)).toEqual([])
})

it('keeps exactly keep snapshots and ignores unrelated files', () => {
  const unrelated = ['notes.txt', 'gym-next-manual.db', 'gym-next-20200101T000000Z.db.bak']
  for (const name of unrelated) writeFileSync(join(dest, name), 'x')
  const days = ['01', '02', '03', '04']
  const results = days.map((d) =>
    backupDatabase({
      databasePath: dbPath,
      destinationDir: dest,
      now: at(`2026-12-${d}T03:30:00Z`),
      keep: 2,
    }),
  )
  expect(results.map((r) => r.pruned)).toEqual([
    [],
    [],
    [join(dest, 'gym-next-20261201T033000Z.db')],
    [join(dest, 'gym-next-20261202T033000Z.db')],
  ])
  expect(readdirSync(dest).sort()).toEqual(
    [...unrelated, 'gym-next-20261203T033000Z.db', 'gym-next-20261204T033000Z.db'].sort(),
  )
  expect(() =>
    backupDatabase({ databasePath: dbPath, destinationDir: dest, now: new Date(), keep: 0 }),
  ).toThrow(RangeError)
})

it('snapshot taken between writes on an open connection verifies ok', () => {
  addRoutine(db, 'committed')
  const writer = openDatabase(dbPath)
  try {
    writer.exec('BEGIN IMMEDIATE')
    addRoutine(writer, 'in-flight')
    const { file } = backupDatabase({
      databasePath: dbPath,
      destinationDir: dest,
      now: new Date(),
      keep: 30,
    })
    writer.exec('COMMIT')
    addRoutine(db, 'after')
    const snap = verifySnapshot(file)
    expect(snap.integrity).toBe('ok')
    expect(snap.counts.routines).toBe(1)
    expect(verifySnapshot(dbPath).counts.routines).toBe(3)
  } finally {
    writer.close()
  }
  expect(readdirSync(dest).filter((n) => n.startsWith('.tmp-'))).toEqual([])
})

it('CLI fails loudly when BACKUP_DIR is missing', () => {
  const r = spawnSync(process.execPath, ['scripts/backup.ts'], {
    env: { PATH: process.env.PATH, DATABASE_PATH: dbPath, BACKUP_DIR: join(dir, 'nope') },
    encoding: 'utf8',
  })
  expect(r.status).toBe(1)
  expect(r.stderr).toContain('backup failed')
  expect(existsSync(join(dir, 'nope'))).toBe(false)
})

it('CLI writes a snapshot and prints its path', () => {
  const r = spawnSync(process.execPath, ['scripts/backup.ts'], {
    env: { PATH: process.env.PATH, DATABASE_PATH: dbPath, BACKUP_DIR: dest },
    encoding: 'utf8',
  })
  expect(r.stderr).toBe('')
  expect(r.status).toBe(0)
  const [name] = readdirSync(dest)
  expect(name).toMatch(/^gym-next-\d{8}T\d{6}Z\.db$/)
  expect(r.stdout).toContain(name)
})
