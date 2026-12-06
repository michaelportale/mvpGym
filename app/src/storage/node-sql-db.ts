import { DatabaseSync } from 'node:sqlite'
import { type SqlDb, type SqlValue, savepointTransactions } from './sql-db.ts'

/** Tests only: node:sqlite stands in for expo-sqlite behind the same port. */
export function nodeSqlDb(path: string): SqlDb {
  const db = new DatabaseSync(path)
  const exec = (sql: string) => db.exec(sql)
  return {
    exec,
    run: (sql: string, ...params: SqlValue[]) => {
      db.prepare(sql).run(...params)
    },
    get: <T>(sql: string, ...params: SqlValue[]) => db.prepare(sql).get(...params) as T | undefined,
    all: <T>(sql: string, ...params: SqlValue[]) => db.prepare(sql).all(...params) as T[],
    transaction: savepointTransactions(exec),
  }
}
