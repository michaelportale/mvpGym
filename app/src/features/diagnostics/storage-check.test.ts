import { describe, expect, it } from 'vitest'
import { nodeSqlDb } from '../../storage/node-sql-db.ts'
import type { SqlDb } from '../../storage/sql-db.ts'
import { PROBE_TABLE, storageCheck } from './storage-check.ts'

describe('storageCheck', () => {
  it('writes, reads and deletes a probe row and passes', () => {
    const db = nodeSqlDb(':memory:')
    expect(storageCheck(db, 1000)).toEqual({ ok: true })
    expect(db.all(`SELECT * FROM ${PROBE_TABLE}`)).toEqual([])
  })

  it('storage check removes stale probe before writing', () => {
    const db = nodeSqlDb(':memory:')
    storageCheck(db, 1)
    db.run(`INSERT INTO ${PROBE_TABLE} (id, at) VALUES ('probe', 1)`) // left by a crash mid-check
    expect(storageCheck(db, 2000)).toEqual({ ok: true })
    expect(db.all(`SELECT * FROM ${PROBE_TABLE}`)).toEqual([])
  })

  it('a failed write is reported, never shown as passed', () => {
    const db = nodeSqlDb(':memory:')
    const broken: SqlDb = {
      ...db,
      run: (sql, ...params) => {
        if (sql.startsWith('INSERT')) throw new Error('disk full')
        db.run(sql, ...params)
      },
    }
    expect(storageCheck(broken, 1)).toEqual({
      ok: false,
      message: 'This phone could not save to its local storage.',
    })
  })
})
