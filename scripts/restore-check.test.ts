import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdtempSync, rmSync, statSync, truncateSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { SYNCED_TABLES } from '@gym-next/core'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { createAuth } from '../server/src/auth.ts'
import { openDatabase, SCHEMA_VERSION } from '../server/src/db.ts'
import { backupDatabase } from './backup.ts'
import { SNAPSHOT_TABLES, verifySnapshot } from './restore-check.ts'

let dir: string
let dbPath: string
let db: DatabaseSync
let userId: string

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'gym-next-restore-'))
  dbPath = join(dir, 'app.db')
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

function snapshot(): string {
  return backupDatabase({ databasePath: dbPath, destinationDir: dir, now: new Date(), keep: 30 })
    .file
}

function restoreCheck(args: string[]) {
  // No secret env vars: the restore check must run with only PATH.
  return spawnSync(process.execPath, ['scripts/restore-check.ts', ...args], {
    env: { PATH: process.env.PATH },
    encoding: 'utf8',
  })
}

it('counts every synced table, with users standing in for the settings and plan views', () => {
  const tables = SYNCED_TABLES.filter((t) => t !== 'settings' && t !== 'plan')
  expect([...SNAPSHOT_TABLES].sort()).toEqual([...tables, 'users'].sort())
  expect(SNAPSHOT_TABLES).toEqual(
    expect.arrayContaining(['exercises', 'routines', 'routine_items', 'workouts', 'sets', 'users']),
  )
  expect(SNAPSHOT_TABLES).not.toContain('settings')
  expect(SNAPSHOT_TABLES).not.toContain('plan')
  const snap = verifySnapshot(snapshot())
  expect(Object.keys(snap.counts)).toEqual(SNAPSHOT_TABLES)
  expect(snap.schemaVersion).toBe(SCHEMA_VERSION)
  expect(snap.counts.users).toBe(1)
  expect(snap.counts.exercises).toBeGreaterThan(0)
})

it('a table from the sync list is counted by live rows only', () => {
  const insert = db.prepare(
    'INSERT INTO routines (id, owner_id, body, deleted_at) VALUES (?,?,?,?)',
  )
  insert.run('live', userId, JSON.stringify({ id: 'live' }), null)
  insert.run('gone', userId, JSON.stringify({ id: 'gone' }), '2026-12-01T00:00:00.000Z')
  expect(verifySnapshot(snapshot()).counts.routines).toBe(1)
})

it('verifySnapshot throws on a truncated file', () => {
  const file = snapshot()
  const broken = join(dir, 'broken.db')
  copyFileSync(file, broken)
  truncateSync(broken, Math.floor(statSync(broken).size / 2))
  expect(() => verifySnapshot(broken)).toThrow()
})

it('verifySnapshot throws on a missing file', () => {
  expect(() => verifySnapshot(join(dir, 'missing.db'))).toThrow()
})

it('CLI prints JSON and exits 0 when --compare counts match', () => {
  const r = restoreCheck([snapshot(), '--compare', dbPath])
  expect(r.stderr).toBe('')
  expect(r.status).toBe(0)
  expect(JSON.parse(r.stdout)).toMatchObject({ integrity: 'ok', schemaVersion: SCHEMA_VERSION })
})

it('CLI exits 1 when --compare counts differ', () => {
  const file = snapshot()
  db.prepare('INSERT INTO routines (id, owner_id, body) VALUES (?,?,?)').run(
    'late',
    userId,
    JSON.stringify({ id: 'late' }),
  )
  const r = restoreCheck([file, '--compare', dbPath])
  expect(r.status).toBe(1)
  expect(r.stderr).toContain('routines')
})

it('CLI exits 1 on bad arguments', () => {
  const r = restoreCheck([])
  expect(r.status).toBe(1)
  expect(r.stderr).toContain('Usage')
})
