// Operator command: create an account with no password and print its one-time setup code, or
// print a fresh code for an account that is not set up yet. Nothing is read from stdin: the
// person chooses their own password in the app (POST /v1/auth/setup).
import { existsSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { createAuth } from './auth.ts'
import { openDatabase, SCHEMA_VERSION, schemaVersion } from './db.ts'
import { HttpError } from './http.ts'

/**
 * This command never creates or migrates a database. A missing file is a mistyped path, and
 * the code printed for an empty new database would work nowhere. A database on another schema
 * belongs to a server running other code, which would refuse to start once it was migrated.
 */
function requireCurrentDatabase(path: string): void {
  if (!existsSync(path)) throw new HttpError(404, 'database_not_found')
  const db = new DatabaseSync(path, { readOnly: true })
  try {
    if (schemaVersion(db) !== SCHEMA_VERSION) throw new HttpError(409, 'database_schema_mismatch')
  } finally {
    db.close()
  }
}

const [, , login, displayName, unit, ...extra] = process.argv
const path = process.env.DATABASE_PATH
if (
  !path ||
  !login ||
  !displayName ||
  extra.length > 0 ||
  (unit !== undefined && unit !== 'kg' && unit !== 'lb')
) {
  console.error(
    'Usage: DATABASE_PATH=<file> node server/src/invite.ts <login> <display-name> [kg|lb]',
  )
  process.exitCode = 1
} else {
  try {
    requireCurrentDatabase(path)
    // SQLite may create WAL and shared-memory files beside the database; keep them owner-only.
    process.umask(process.umask() | 0o077)
    const db = openDatabase(path)
    try {
      console.log(JSON.stringify(createAuth(db).invite({ login, displayName, unit })))
    } finally {
      db.close()
    }
  } catch (error) {
    const reason = error instanceof HttpError ? ` (${error.code})` : ''
    console.error(`Invite failed${reason}.`)
    process.exitCode = 1
  }
}
