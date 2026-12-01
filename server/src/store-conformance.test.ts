import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { afterEach } from 'vitest'
import { storeConformance } from '../../core/src/testing/store-conformance.ts'
import { openDatabase } from './db.ts'
import { trainingStore } from './training-store.ts'

const userId = '019adc00-0000-7000-8000-000000000201'
const cleanups: Array<() => void> = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
})

storeConformance('sqlite', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gym-next-conformance-'))
  const db: DatabaseSync = openDatabase(join(dir, 'app.db'))
  cleanups.push(() => {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  db.prepare('INSERT INTO users(id,login,display_name,unit,created_at) VALUES(?,?,?,?,?)').run(
    userId,
    'conformance-login',
    'Tester',
    'kg',
    '2026-11-30T12:00:00Z',
  )
  return {
    tx: trainingStore(db, userId, '2026-11-30T12:00:00Z'),
    list: (table) =>
      db
        .prepare(`SELECT body FROM ${table} WHERE owner_id=? AND deleted_at IS NULL`)
        .all(userId)
        .map((found) => JSON.parse(String(found.body))),
  }
})
