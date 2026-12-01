import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, expect, it } from 'vitest'
import { openDatabase, schemaVersion } from './db.ts'

const dirs: string[] = []
function path() {
  const dir = mkdtempSync(join(tmpdir(), 'gym-db-'))
  dirs.push(dir)
  return join(dir, 'data.db')
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})
it('upgrades a version-zero database once and preserves its rows on reopen', () => {
  const file = path()
  const old = new DatabaseSync(file)
  old.exec("CREATE TABLE sentinel (value TEXT); INSERT INTO sentinel VALUES ('keep')")
  old.close()
  for (let i = 0; i < 2; i++) {
    const db = openDatabase(file)
    try {
      expect(schemaVersion(db)).toBe(1)
      expect(db.prepare('SELECT value FROM sentinel').get()?.value).toBe('keep')
      expect(
        db.prepare('SELECT count(*) AS n FROM exercises WHERE owner_id IS NULL').get()?.n,
      ).toBe(678)
      expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([])
    } finally {
      db.close()
    }
  }
})
it('refuses a database from a newer version', () => {
  const file = path()
  const old = new DatabaseSync(file)
  old.exec('PRAGMA user_version=2')
  old.close()
  expect(() => openDatabase(file)).toThrow(/version/i)
})
it('rolls back the whole migration if a table already conflicts', () => {
  const file = path()
  const old = new DatabaseSync(file)
  old.exec('CREATE TABLE changes (sentinel TEXT)')
  old.close()
  expect(() => openDatabase(file)).toThrow()
  const reopened = new DatabaseSync(file)
  try {
    expect(schemaVersion(reopened)).toBe(0)
    expect(reopened.prepare("SELECT name FROM sqlite_master WHERE type='table'").all()).toEqual([
      { name: 'changes' },
    ])
  } finally {
    reopened.close()
  }
})
