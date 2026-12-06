export type SqlValue = string | number | null

/** The synchronous SQLite surface the replica needs: expo-sqlite in the app, node:sqlite in tests. */
export interface SqlDb {
  exec(sql: string): void
  run(sql: string, ...params: SqlValue[]): void
  get<T>(sql: string, ...params: SqlValue[]): T | undefined
  all<T>(sql: string, ...params: SqlValue[]): T[]
  /** Nestable: an inner throw rolls back only the inner block. Returns `fn`'s result. */
  transaction<T>(fn: () => T): T
}

/**
 * A nestable transaction over plain `exec`, shared by both adapters so they behave the same.
 * Each level is a savepoint; the outermost one opens and commits the transaction.
 */
export function savepointTransactions(exec: (sql: string) => void): SqlDb['transaction'] {
  let depth = 0
  return <T>(fn: () => T): T => {
    const name = `tx_${depth}`
    exec(`SAVEPOINT ${name}`)
    depth += 1
    try {
      const result = fn()
      exec(`RELEASE ${name}`)
      return result
    } catch (error) {
      // Also reached when the RELEASE (the commit, at depth 0) fails: the savepoint is still open.
      exec(`ROLLBACK TO ${name}`)
      exec(`RELEASE ${name}`)
      throw error
    } finally {
      depth -= 1
    }
  }
}
