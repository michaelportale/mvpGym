import { openDatabaseSync } from 'expo-sqlite'
import { type SqlDb, type SqlValue, savepointTransactions } from './sql-db.ts'

/**
 * expo-sqlite behind the `SqlDb` port. Transactions use the shared savepoint helper rather than
 * `withTransactionSync` (which issues a plain BEGIN and cannot nest or return a value).
 */
export function openExpoSqlDb(name: string): SqlDb {
  const db = openDatabaseSync(name)
  db.execSync('PRAGMA journal_mode = WAL')
  const exec = (sql: string) => db.execSync(sql)
  return {
    exec,
    run: (sql: string, ...params: SqlValue[]) => {
      db.runSync(sql, params)
    },
    get: <T>(sql: string, ...params: SqlValue[]) => db.getFirstSync<T>(sql, params) ?? undefined,
    all: <T>(sql: string, ...params: SqlValue[]) => db.getAllSync<T>(sql, params),
    transaction: savepointTransactions(exec),
  }
}
