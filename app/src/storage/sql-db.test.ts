import { describe, expect, it } from 'vitest'
import { nodeSqlDb } from './node-sql-db.ts'

describe('savepointTransactions', () => {
  it('a commit that fails rolls back and leaves later transactions working', () => {
    const db = nodeSqlDb(':memory:')
    db.exec('PRAGMA foreign_keys = ON')
    db.exec('CREATE TABLE parent (id TEXT PRIMARY KEY)')
    db.exec(
      'CREATE TABLE child (id TEXT PRIMARY KEY, parent TEXT REFERENCES parent(id) DEFERRABLE INITIALLY DEFERRED)',
    )
    // The deferred foreign key fails only when the outermost savepoint commits.
    expect(() =>
      db.transaction(() => db.run('INSERT INTO child VALUES (?, ?)', 'c1', 'none')),
    ).toThrow(/FOREIGN KEY/)
    expect(db.all('SELECT * FROM child')).toEqual([])
    db.transaction(() => db.run('INSERT INTO parent VALUES (?)', 'p1'))
    expect(db.all('SELECT id FROM parent')).toEqual([{ id: 'p1' }])
  })

  it('an inner throw rolls back only the inner block', () => {
    const db = nodeSqlDb(':memory:')
    db.exec('CREATE TABLE t (v TEXT)')
    db.transaction(() => {
      db.run('INSERT INTO t VALUES (?)', 'outer')
      expect(() =>
        db.transaction(() => {
          db.run('INSERT INTO t VALUES (?)', 'inner')
          throw new Error('inner')
        }),
      ).toThrow('inner')
    })
    expect(db.all('SELECT v FROM t')).toEqual([{ v: 'outer' }])
  })
})
