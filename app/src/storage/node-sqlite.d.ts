// The slice of node:sqlite that node-sql-db.ts uses. The app compiles without @types/node, and
// node:sqlite only ever runs under Vitest.
declare module 'node:sqlite' {
  type SqlInput = string | number | null
  interface StatementSync {
    run(...params: SqlInput[]): unknown
    get(...params: SqlInput[]): unknown
    all(...params: SqlInput[]): unknown[]
  }
  export class DatabaseSync {
    constructor(path: string)
    exec(sql: string): void
    prepare(sql: string): StatementSync
  }
}
