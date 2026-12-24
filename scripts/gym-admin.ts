import { existsSync, statfsSync } from 'node:fs'
import { dirname } from 'node:path'
import {
  listStorage,
  listUsers,
  revokeAllTokens,
  setDisabled,
  setStorageLimit,
} from '../server/src/admin.ts'
import { listAudit, pruneAudit } from '../server/src/audit.ts'
import { openDatabase } from '../server/src/db.ts'
import { HttpError } from '../server/src/http.ts'

const USAGE = `Usage: DATABASE_PATH=<file> node scripts/gym-admin.ts <command>
  users                  list accounts (login, created, disabled, live sessions and tokens)
  disable <login>        sign the account out everywhere and block login
  enable <login>         allow login again (old sessions and tokens stay revoked)
  revoke-tokens <login>  revoke every agent token of the account
  storage                list what each account stores and its limit
  storage-limit <login> <MB|default>
                         set one account's limit, 1 to 1000 MB (works without a restart)
  audit [count]          newest audit events, default 50, at most 1000
  audit-prune            apply audit retention now`

const mb = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)}MB`

const [, , command, arg, ...extra] = process.argv
const path = process.env.DATABASE_PATH
const withLogin = new Set(['disable', 'enable', 'revoke-tokens'])
const plain = new Set(['users', 'storage', 'audit-prune'])
const valid =
  path &&
  (command === 'storage-limit'
    ? arg !== undefined &&
      extra.length === 1 &&
      /^(default|[1-9]\d{0,2}|1000)$/.test(String(extra[0]))
    : extra.length === 0) &&
  (command === 'storage-limit' ||
    (command && withLogin.has(command) && arg) ||
    (command && plain.has(command) && arg === undefined) ||
    (command === 'audit' && (arg === undefined || /^[1-9]\d{0,2}$|^1000$/.test(arg))))

if (!valid || !path) {
  console.error(USAGE)
  process.exitCode = 1
} else if (!existsSync(path)) {
  console.error('gym-admin failed (database_not_found).')
  process.exitCode = 1
} else {
  // SQLite may create WAL and shared-memory files beside the database; keep them owner-only.
  process.umask(process.umask() | 0o077)
  const db = openDatabase(path)
  try {
    switch (command) {
      case 'users':
        for (const user of listUsers(db)) {
          console.log(
            `${user.login}\tcreated=${user.createdAt}\tdisabled=${user.disabledAt ?? 'no'}\tsessions=${user.liveSessions}\ttokens=${user.liveTokens}`,
          )
        }
        break
      case 'disable':
      case 'enable': {
        const login = String(arg)
        const { changed } = setDisabled(db, login, command === 'disable')
        console.log(`${changed ? `${command}d` : `already ${command}d`} ${login}`)
        break
      }
      case 'revoke-tokens':
        console.log(`revoked ${revokeAllTokens(db, String(arg))} token(s)`)
        break
      case 'storage':
        for (const { login, used, limit } of listStorage(db))
          console.log(`${login}\tused=${mb(used)}\tlimit=${mb(limit)}`)
        break
      case 'storage-limit': {
        const disk = statfsSync(dirname(path))
        const { before, limit, used } = setStorageLimit(
          db,
          String(arg),
          extra[0] === 'default' ? null : Number(extra[0]),
          disk.bavail * disk.bsize,
        )
        console.log(`limit ${mb(before)} -> ${mb(limit)} (used ${mb(used)}) ${arg}`)
        break
      }
      case 'audit': {
        const logins = new Map(listUsers(db).map(({ id, login }) => [id, login]))
        const events = listAudit(db, null, arg === undefined ? 50 : Number(arg))
        for (const event of events.reverse()) {
          const who = event.userId === null ? '-' : (logins.get(event.userId) ?? event.userId)
          console.log(
            `${event.seq}\t${event.at}\t${who}\t${event.kind}\t${JSON.stringify(event.detail)}`,
          )
        }
        break
      }
      case 'audit-prune':
        console.log(`pruned ${pruneAudit(db, new Date().toISOString())} event(s)`)
        break
    }
  } catch (error) {
    const reason = error instanceof HttpError ? ` (${error.code})` : ''
    console.error(`gym-admin failed${reason}.`)
    process.exitCode = 1
  } finally {
    db.close()
  }
}
