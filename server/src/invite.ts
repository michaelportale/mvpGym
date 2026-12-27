// Operator command: create an account with no password and print its one-time setup code, or
// print a fresh code for an account that is not set up yet. Nothing is read from stdin: the
// person chooses their own password in the app (POST /v1/auth/setup).
//
// `--expire-codes` is for a database restored from a backup, before the server starts on it:
// it removes every setup code not yet used (a restore brings replaced codes back), ends every
// session and revokes every agent token, and prints how many. Everybody signs in again. Invite
// again whoever was still waiting.
import {
  createAuth,
  endRestoredAccess,
  type InviteInput,
  removeUnusedSetupCodes,
  SETUP_CODES_SCHEMA,
} from './auth.ts'
import { openExistingDatabase, SCHEMA_VERSION, schemaVersion, transaction } from './db.ts'
import { HttpError } from './http.ts'

/**
 * This command never creates or migrates a database. A missing file is a mistyped path, and
 * the code printed for an empty new database would work nowhere. A database on another schema
 * belongs to a server running other code, which would refuse to start once it was migrated.
 * So the file is opened as it is, and its version is checked on that handle inside the write
 * transaction that does the work: no other file can take its place between check and write.
 *
 * An invite needs this code's own schema. Removing codes is for restored snapshots, which can
 * be older: it runs on any schema up to this one, and a snapshot from before setup codes
 * existed has none to remove. A file that is not this app's database at all is refused.
 */
/** Tables every schema version of this app has had: what tells its snapshot from another file. */
const ACCOUNT_TABLES = ['users', 'credentials']

function work(path: string, asked: Job): unknown {
  const db = openExistingDatabase(path)
  try {
    return transaction(db, () => {
      const version = schemaVersion(db)
      const hasTable = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?")
      const mismatch = new HttpError(409, 'database_schema_mismatch')
      if (asked.expire) {
        if (version > SCHEMA_VERSION) throw mismatch
        // "No codes to remove" is only true of a snapshot of this app. An empty file or some
        // other program's database (a mistyped path) must not read as a finished recovery step.
        if (version < 1 || !ACCOUNT_TABLES.every((table) => hasTable.get(table)))
          throw new HttpError(409, 'database_not_recognized')
        const access =
          hasTable.get('sessions') && hasTable.get('api_tokens')
            ? endRestoredAccess(db)
            : { sessions: 0, tokens: 0 }
        return {
          removed: version < SETUP_CODES_SCHEMA ? 0 : removeUnusedSetupCodes(db),
          ...access,
        }
      }
      if (version !== SCHEMA_VERSION) throw mismatch
      return createAuth(db).invite(asked.invite)
    })
  } finally {
    db.close()
  }
}

type Job = { expire: true } | { expire: false; invite: InviteInput }

/** What the arguments ask for, or null when they ask for neither thing properly. */
function job(args: string[]): Job | null {
  if (args.includes('--expire-codes')) return args.length === 1 ? { expire: true } : null
  const [login, displayName, unit, ...extra] = args
  if (!login || !displayName || extra.length > 0) return null
  if (unit !== undefined && unit !== 'kg' && unit !== 'lb') return null
  return { expire: false, invite: { login, displayName, unit } }
}

const path = process.env.DATABASE_PATH
const asked = job(process.argv.slice(2))
if (!path || asked === null) {
  console.error(
    'Usage: DATABASE_PATH=<file> node server/src/invite.ts <login> <display-name> [kg|lb]\n' +
      '       DATABASE_PATH=<file> node server/src/invite.ts --expire-codes',
  )
  process.exitCode = 1
} else {
  try {
    // SQLite may create WAL and shared-memory files beside the database; keep them owner-only.
    process.umask(process.umask() | 0o077)
    console.log(JSON.stringify(work(path, asked)))
  } catch (error) {
    const reason = error instanceof HttpError ? ` (${error.code})` : ''
    console.error(`${asked.expire ? 'Expire' : 'Invite'} failed${reason}.`)
    process.exitCode = 1
  }
}
